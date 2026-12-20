// 全データのバックアップファイル（Dropbox を使わずに、この端末のデータを1つのファイルへ保存し、
// あとでそのファイルから戻す機能）の形式まわり。DOM にも DB にも触らない純粋関数だけを置く。
//
// ファイルの中身（JSON）:
//   {
//     kind: 'gemini-pwa-backup', formatVersion: 1, exportedAt: ISO文字列,
//     includesSecrets: APIキーを入れたか, background: 壁紙の画像ID or null,
//     metadata: Dropbox 同期と同じ形（version '2.0', data: { profiles, chats, ... }）,
//     assets: { 画像ID: { type: MIMEタイプ, base64: 中身 } }
//   }
// metadata を Dropbox 同期と同じ形にしているので、取り込みは同期と同じ DB 処理をそのまま使える。

export const BACKUP_KIND = 'gemini-pwa-backup';
export const BACKUP_FORMAT_VERSION = 1;

// 壁紙は設定ストアに Blob のまま入っていて、同期用の書き出しでは JSON にできず抜け落ちる。
// ファイルでは画像の1つとしてこの ID で持つ。
export const BACKGROUND_ASSET_ID = 'setting_backgroundImageBlob';

// 人に渡ると困る設定（APIキー・パスワード）をキー名で見分ける。
// プロファイルの設定に入っている apiKey / openaiApiKey / bedrockSecretKey / sdApiPassword など。
const SECRET_SETTING_PATTERN = /(apikey|accesskey|secretkey|password)$/i;

export function isSecretSettingKey(key) {
    return typeof key === 'string' && SECRET_SETTING_PATTERN.test(key);
}

/**
 * プロファイルの設定から APIキー・パスワードを空にした写しを返す（元の配列は変えない）。
 * @returns {{ profiles: object[], removed: number }} removed は空にした項目の数（空でなかったものだけ数える）
 */
export function stripSecrets(profiles) {
    let removed = 0;
    const result = (profiles || []).map(profile => {
        if (!profile || !profile.settings) return profile;
        const settings = { ...profile.settings };
        for (const key of Object.keys(settings)) {
            if (isSecretSettingKey(key)) {
                if (settings[key]) removed++;
                settings[key] = '';
            }
        }
        return { ...profile, settings };
    });
    return { profiles: result, removed };
}

/**
 * APIキーを入れずに保存したファイルを戻すとき、この端末に入っているキーを引き継ぐ。
 * 同じ ID のプロファイルがあればそのキーを、無ければ今使っているプロファイルのキーを使う。
 * ファイル側にすでに値がある項目は上書きしない。
 */
export function restoreDeviceSecrets(importedProfiles, deviceProfiles, activeProfileId) {
    const byId = new Map((deviceProfiles || []).filter(p => p && p.id != null).map(p => [p.id, p]));
    const fallback = byId.get(activeProfileId) || (deviceProfiles || [])[0] || null;
    return (importedProfiles || []).map(profile => {
        if (!profile || !profile.settings) return profile;
        const source = byId.get(profile.id) || fallback;
        if (!source || !source.settings) return profile;
        const settings = { ...profile.settings };
        for (const [key, value] of Object.entries(source.settings)) {
            if (isSecretSettingKey(key) && value && !settings[key]) settings[key] = value;
        }
        return { ...profile, settings };
    });
}

/**
 * データを戻すのに必要な画像の ID（プロファイルのアイコン・画像素材・メッセージの画像）。
 * Dropbox 同期の取り込みも同じ関数で数える。
 */
export function requiredAssetIds(data) {
    const ids = new Set();
    if (!data) return ids;
    (data.profiles || []).forEach(p => { if (p && p.iconAssetId) ids.add(p.iconAssetId); });
    (data.assets || []).forEach(a => { if (a && a.assetId) ids.add(a.assetId); });
    (data.chats || []).forEach(c => {
        (c && c.messages || []).forEach(m => {
            if (m && Array.isArray(m.imageIds)) m.imageIds.forEach(id => { if (id) ids.add(id); });
        });
    });
    return ids;
}

/**
 * 画像の実体が見つからないメッセージから、その画像の記録だけを外した写しを返す。
 * 取り込みの DB 処理は、メッセージの画像が1枚でも欠けていると全体を中止するため、
 * 「画像なしで取り込む」を選んだときに使う。
 * @param {object} data metadata.data
 * @param {Set<string>|Map<string, any>} available 実体がある画像 ID
 * @returns {{ data: object, removed: number }}
 */
export function dropMissingImageIds(data, available) {
    let removed = 0;
    const chats = (data.chats || []).map(chat => {
        if (!chat || !Array.isArray(chat.messages)) return chat;
        const messages = chat.messages.map(m => {
            if (!m || !Array.isArray(m.imageIds)) return m;
            const kept = m.imageIds.filter(id => id && available.has(id));
            removed += m.imageIds.filter(id => id).length - kept.length;
            return kept.length === m.imageIds.length ? m : { ...m, imageIds: kept };
        });
        return { ...chat, messages };
    });
    return { data: { ...data, chats }, removed };
}

/** 設定ストアの行の配列から、指定したキーの行を除いた写しを返す */
export function withoutSetting(settings, key) {
    return (settings || []).filter(s => s && s.key !== key);
}

/** ファイルの先頭部分（metadata と assets より前）。続けて metadata と assets を書き足す */
export function backupHeader({ exportedAt, includesSecrets, background }) {
    return {
        kind: BACKUP_KIND,
        formatVersion: BACKUP_FORMAT_VERSION,
        exportedAt,
        includesSecrets: !!includesSecrets,
        background: background || null,
    };
}

/**
 * 読み込んだ JSON がこのアプリのバックアップか確かめ、取り込みに使う部分を取り出す。
 * 違うときは、画面にそのまま出せる日本語の Error を投げる。
 */
export function parseBackup(parsed) {
    if (!parsed || typeof parsed !== 'object' || parsed.kind !== BACKUP_KIND) {
        throw new Error('このアプリで保存したバックアップファイルではありません。設定の「データ同期」にある「ファイルに保存」で作ったファイルを選んでください。');
    }
    if (typeof parsed.formatVersion !== 'number' || parsed.formatVersion > BACKUP_FORMAT_VERSION) {
        throw new Error('このファイルは新しい版のアプリで保存されています。アプリを最新にしてから戻してください。');
    }
    const metadata = parsed.metadata;
    if (!metadata || metadata.version !== '2.0' || !metadata.data || typeof metadata.data !== 'object') {
        throw new Error('ファイルの中身が壊れているか、形式が違います。');
    }
    const assets = parsed.assets && typeof parsed.assets === 'object' ? parsed.assets : {};
    const data = metadata.data;
    return {
        metadata,
        assets,
        includesSecrets: parsed.includesSecrets === true,
        background: typeof parsed.background === 'string' && assets[parsed.background] ? parsed.background : null,
        exportedAt: parsed.exportedAt || metadata.exportedAt || null,
        counts: {
            chats: (data.chats || []).length,
            projects: (data.projects || []).length,
            profiles: (data.profiles || []).length,
            images: Object.keys(assets).length,
        },
    };
}

/** 保存するファイルの名前。例: pwa-backup-20261220-1544.json（端末の時刻で付ける） */
export function backupFileName(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `pwa-backup-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.json`;
}

/** ファイルの大きさを「約1.2MB」のような見やすい形にする */
export function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
    return `${(bytes / 1024 / 1024 / 1024).toFixed(2)}GB`;
}
