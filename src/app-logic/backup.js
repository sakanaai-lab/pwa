// appLogic 機能モジュール: backup。全データを1つのファイルに保存し、そのファイルから戻す。
// Dropbox を使っていない人の備え（機種変更・ブラウザのデータが消えたとき）。
// データの集め方と DB への書き戻しは Dropbox 同期と同じ処理（_prepareExportData / clearAndImportData）を使う。
import { dbUtils } from '../db.js';
import { elements } from '../dom-elements.js';
import { state } from '../state.js';
import { uiUtils } from '../ui.js';
import {
    BACKGROUND_ASSET_ID, backupFileName, backupHeader, dropMissingImageIds, formatBytes,
    parseBackup, requiredAssetIds, restoreDeviceSecrets, stripSecrets, withoutSetting,
} from '../utils/backup.js';

export const backupMethods = {

    /** 全データをファイルに保存する（ブラウザのダウンロードとして保存される） */
    async exportBackupFile() {
        if (state.sync && state.sync.isSyncing) {
            return uiUtils.showCustomAlert('Dropbox と同期している最中です。終わってからもう一度押してください。');
        }
        const includeSecrets = !!(elements.backupIncludeKeysToggle && elements.backupIncludeKeysToggle.checked);

        uiUtils.showProgressDialog('データを集めています...');
        try {
            const { metadataJson, localAssets } = await this._prepareExportData();
            const metadata = JSON.parse(metadataJson);
            const data = metadata.data;

            if (!includeSecrets) {
                data.profiles = stripSecrets(data.profiles).profiles;
            }

            // 壁紙は同期用の書き出しでは中身が抜けるので、画像の1つとして入れ直す
            data.settings = withoutSetting(data.settings, 'backgroundImageBlob');
            const assetBlobs = new Map();
            for (const id of requiredAssetIds(data)) {
                const entry = localAssets.get(id);
                if (entry && entry.blob) assetBlobs.set(id, entry.blob);
            }
            const backgroundSetting = await dbUtils.getSetting('backgroundImageBlob');
            const background = backgroundSetting && backgroundSetting.value instanceof Blob ? backgroundSetting.value : null;
            if (background) assetBlobs.set(BACKGROUND_ASSET_ID, background);

            const exportedAt = new Date();
            const header = backupHeader({
                exportedAt: exportedAt.toISOString(),
                includesSecrets: includeSecrets,
                background: background ? BACKGROUND_ASSET_ID : null,
            });
            // 画像が多いと大きくなるので、1本の文字列にせず部品のまま Blob にする
            const headerJson = JSON.stringify(header);
            const parts = [headerJson.slice(0, -1), ',"metadata":', JSON.stringify(metadata), ',"assets":{'];
            let index = 0;
            let written = 0;
            for (const [id, blob] of assetBlobs) {
                index++;
                uiUtils.updateProgressMessage(`画像をまとめています (${index}/${assetBlobs.size})`);
                try {
                    const base64 = await this.fileToBase64(blob);
                    parts.push(`${written > 0 ? ',' : ''}${JSON.stringify(id)}:${JSON.stringify({ type: blob.type || 'application/octet-stream', base64 })}`);
                    written++;
                } catch (e) {
                    console.error(`[Backup] 画像(ID: ${id})をファイルに入れられませんでした。`, e);
                }
            }
            parts.push('}}');

            uiUtils.updateProgressMessage('ファイルを保存しています...');
            const file = new Blob(parts, { type: 'application/json' });
            const fileName = backupFileName(exportedAt);
            const url = URL.createObjectURL(file);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            // すぐ消すと保存が始まる前に無効になるブラウザがあるので、少し待ってから消す
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
            uiUtils.hideProgressDialog();

            const chats = (data.chats || []).length;
            const keyNote = includeSecrets
                ? '⚠️ このファイルには APIキーが入っています。人に渡したり、誰でも見られる場所に置いたりしないでください。'
                : 'APIキーは入れていません。戻すときは、その端末で入力済みのキーがそのまま使われます。';
            await uiUtils.showCustomAlert(
                `ファイルに保存しました。\n\n${fileName}（約${formatBytes(file.size)}）\nチャット ${chats} 件・画像 ${written} 枚\n\n${keyNote}`
            );
        } catch (error) {
            uiUtils.hideProgressDialog();
            console.error('[Backup] ファイルへの保存に失敗しました:', error);
            await uiUtils.showCustomAlert(`ファイルに保存できませんでした: ${error.message || error}`);
        }
    },


    /** ファイルから全データを戻す。この端末のデータはファイルの中身に置き換わる */
    async importBackupFile(file) {
        if (!file) return;
        if (state.sync && state.sync.isSyncing) {
            return uiUtils.showCustomAlert('Dropbox と同期している最中です。終わってからもう一度選んでください。');
        }

        let backup;
        uiUtils.showProgressDialog('ファイルを読み込んでいます...');
        try {
            backup = parseBackup(JSON.parse(await file.text()));
        } catch (error) {
            uiUtils.hideProgressDialog();
            const reason = error instanceof SyntaxError
                ? 'ファイルを読み取れませんでした。壊れているか、別の種類のファイルです。'
                : error.message;
            return uiUtils.showCustomAlert(`このファイルからは戻せません。\n\n${reason}`);
        }
        uiUtils.hideProgressDialog();

        const tokens = await dbUtils.getSetting('dropboxTokens');
        const dropboxConnected = !!(tokens && tokens.value);
        const when = backup.exportedAt ? new Date(backup.exportedAt).toLocaleString('ja-JP') : '不明';
        const { counts } = backup;
        const lines = [
            'この端末のデータを、ファイルの中身に置き換えます。',
            '',
            `保存した日時: ${when}`,
            `チャット ${counts.chats} 件・プロジェクト ${counts.projects} 件・プロファイル ${counts.profiles} 件・画像 ${counts.images} 枚`,
            '',
            '⚠️ この端末にしか無いチャットや設定は消えます（元に戻せません）。心配なら、先にこの端末でも「ファイルに保存」をしておいてください。',
        ];
        if (!backup.includesSecrets) lines.push('', 'このファイルには APIキーが入っていないので、この端末で入力済みのキーをそのまま使います。');
        if (dropboxConnected) lines.push('', 'Dropbox と連携しているので、次の同期でクラウドのデータと合わさります（両方残ります）。');
        lines.push('', '続けますか？');
        if (!await uiUtils.showCustomConfirm(lines.join('\n'))) return;

        let background = null;
        try {
            uiUtils.showProgressDialog('画像を準備しています...');
            const fileBlobs = new Map();
            const entries = Object.entries(backup.assets);
            for (let i = 0; i < entries.length; i++) {
                const [id, asset] = entries[i];
                if (!asset || typeof asset.base64 !== 'string') continue;
                if (i % 10 === 0) uiUtils.updateProgressMessage(`画像を準備しています (${i + 1}/${entries.length})`);
                try {
                    fileBlobs.set(id, await this.base64ToBlob(asset.base64, asset.type || 'application/octet-stream'));
                } catch (e) {
                    console.error(`[Backup] 画像(ID: ${id})を読み取れませんでした。`, e);
                }
            }
            backup.assets = null; // 大きな文字列を早めに手放す

            let data = { ...backup.metadata.data };
            data.settings = withoutSetting(data.settings, 'backgroundImageBlob');

            if (!backup.includesSecrets) {
                const deviceProfiles = await dbUtils.getAllProfiles();
                const active = await dbUtils.getSetting('activeProfileId');
                const activeProfileId = state.activeProfile?.id ?? (active ? active.value : null);
                data.profiles = restoreDeviceSecrets(data.profiles, deviceProfiles, activeProfileId);
            }

            // 画像の実体が無いメッセージがあると取り込み全体が止まるので、先に確かめる
            const deviceBlobs = await this._collectLocalAssetBlobs();
            const available = new Set([...deviceBlobs.keys(), ...fileBlobs.keys()]);
            const probe = dropMissingImageIds(data, available);
            if (probe.removed > 0) {
                uiUtils.hideProgressDialog();
                const goOn = await uiUtils.showCustomConfirm(
                    `画像 ${probe.removed} 枚がファイルにも端末にも見つかりませんでした。\n\nその画像だけ外して戻しますか？（文章はすべて戻ります）`
                );
                if (!goOn) return;
                uiUtils.showProgressDialog('データを戻しています...');
                data = probe.data;
            }

            // 壁紙は、ファイルにあればそれを、無ければこの端末の今の壁紙を残す
            const currentBackground = await dbUtils.getSetting('backgroundImageBlob');
            background = (backup.background && fileBlobs.get(backup.background))
                || (currentBackground && currentBackground.value instanceof Blob ? currentBackground.value : null);

            uiUtils.updateProgressMessage('データを戻しています...');
            // DB の置き換えは一時領域に書いてから1回で入れ替えるので、失敗すれば元のデータのまま残る
            await dbUtils.clearAndImportData(data, deviceBlobs, fileBlobs, requiredAssetIds(data));
        } catch (error) {
            uiUtils.hideProgressDialog();
            console.error('[Backup] ファイルから戻せませんでした:', error);
            return uiUtils.showCustomAlert(`ファイルから戻せませんでした（この端末のデータは変わっていません）。\n\n${error.message || error}`);
        }

        // ここから先はデータを置き換えた後。失敗しても再起動すれば戻したデータで開く
        try {
            if (background) await dbUtils.saveSetting('backgroundImageBlob', background);
            // 同期の記録は消えている。Dropbox 連携中なら、次の同期でクラウドと合わさる
            await dbUtils.saveSetting('activeProjectId', null);
        } catch (error) {
            console.error('[Backup] 戻した後の後片付けに失敗しました:', error);
        }
        uiUtils.hideProgressDialog();
        await uiUtils.showCustomAlert('ファイルから戻しました。アプリを読み込み直します。');
        sessionStorage.setItem('isSyncReload', 'true');
        window.location.reload();
    },
};
