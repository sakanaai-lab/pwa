import { describe, it, expect } from 'vitest';
import {
    BACKUP_KIND, BACKUP_FORMAT_VERSION, BACKGROUND_ASSET_ID,
    isSecretSettingKey, stripSecrets, restoreDeviceSecrets, requiredAssetIds,
    dropMissingImageIds, withoutSetting, backupHeader, parseBackup, backupFileName, formatBytes,
} from '../src/utils/backup.js';
import { state } from '../src/state.js';

describe('isSecretSettingKey', () => {
    it('APIキー・アクセスキー・パスワードを見分ける', () => {
        for (const key of ['apiKey', 'openaiApiKey', 'anthropicApiKey', 'googleSearchApiKey', 'bedrockAccessKey', 'bedrockSecretKey', 'sdApiPassword']) {
            expect(isSecretSettingKey(key)).toBe(true);
        }
    });

    it('ふつうの設定は秘密扱いしない', () => {
        for (const key of ['apiProvider', 'modelName', 'maxTokens', 'topK', 'googleSearchEngineId', 'sdApiUser', 'sdApiUrl', 'bedrockRegion']) {
            expect(isSecretSettingKey(key)).toBe(false);
        }
        expect(isSecretSettingKey(undefined)).toBe(false);
    });

    // 新しいプロバイダーのキー欄を足したとき、ここで見落としに気づけるようにする
    it('設定の既定値にある「キー・パスワードらしい名前」はすべて秘密扱いになる', () => {
        const looksSecret = Object.keys(state.settings)
            .filter(k => /key|password|secret/i.test(k));
        expect(looksSecret.length).toBeGreaterThan(10);
        for (const key of looksSecret) {
            expect(isSecretSettingKey(key), key).toBe(true);
        }
    });
});

describe('stripSecrets', () => {
    const profiles = [
        { id: 1, name: 'A', settings: { apiKey: 'g-key', openaiApiKey: 'o-key', anthropicApiKey: '', modelName: 'x' } },
        { id: 2, name: 'B', settings: { sdApiPassword: 'pw', temperature: 1 } },
        { id: 3, name: 'C' },
    ];

    it('キーとパスワードを空にし、ほかの設定は残す', () => {
        const { profiles: out, removed } = stripSecrets(profiles);
        expect(out[0].settings).toEqual({ apiKey: '', openaiApiKey: '', anthropicApiKey: '', modelName: 'x' });
        expect(out[1].settings).toEqual({ sdApiPassword: '', temperature: 1 });
        expect(out[2]).toEqual({ id: 3, name: 'C' });
        expect(removed).toBe(3); // もともと空だった anthropicApiKey は数えない
    });

    it('元の配列は変えない', () => {
        stripSecrets(profiles);
        expect(profiles[0].settings.apiKey).toBe('g-key');
    });
});

describe('restoreDeviceSecrets', () => {
    const device = [
        { id: 1, settings: { apiKey: 'dev1-g', openaiApiKey: 'dev1-o' } },
        { id: 5, settings: { apiKey: 'dev5-g' } },
    ];

    it('同じIDのプロファイルのキーを引き継ぐ', () => {
        const out = restoreDeviceSecrets([{ id: 5, settings: { apiKey: '', modelName: 'm' } }], device, 1);
        expect(out[0].settings).toEqual({ apiKey: 'dev5-g', modelName: 'm' });
    });

    it('同じIDが無ければ、今使っているプロファイルのキーを使う', () => {
        const out = restoreDeviceSecrets([{ id: 9, settings: { apiKey: '' } }], device, 1);
        expect(out[0].settings).toEqual({ apiKey: 'dev1-g', openaiApiKey: 'dev1-o' });
    });

    it('ファイル側に値があれば上書きしない', () => {
        const out = restoreDeviceSecrets([{ id: 1, settings: { apiKey: 'file-g' } }], device, 1);
        expect(out[0].settings.apiKey).toBe('file-g');
        expect(out[0].settings.openaiApiKey).toBe('dev1-o');
    });

    it('秘密でない設定は端末から持ち込まない', () => {
        const out = restoreDeviceSecrets([{ id: 1, settings: {} }], [{ id: 1, settings: { modelName: 'dev', apiKey: 'k' } }], 1);
        expect(out[0].settings).toEqual({ apiKey: 'k' });
    });

    it('端末にプロファイルが無ければそのまま', () => {
        const imported = [{ id: 1, settings: { apiKey: '' } }];
        expect(restoreDeviceSecrets(imported, [], null)).toEqual(imported);
    });
});

describe('requiredAssetIds', () => {
    it('アイコン・画像素材・メッセージの画像を集める', () => {
        const ids = requiredAssetIds({
            profiles: [{ iconAssetId: 'icon1' }, {}],
            assets: [{ assetId: 'asset1' }, { name: 'no-id' }],
            chats: [
                { messages: [{ imageIds: ['img1', '', null] }, { content: 'text' }] },
                { messages: [{ imageIds: ['img2', 'img1'] }] },
                {},
            ],
        });
        expect([...ids].sort()).toEqual(['asset1', 'icon1', 'img1', 'img2']);
    });

    it('空のデータでも落ちない', () => {
        expect(requiredAssetIds(undefined).size).toBe(0);
        expect(requiredAssetIds({}).size).toBe(0);
    });
});

describe('dropMissingImageIds', () => {
    const data = {
        chats: [
            { id: 1, messages: [{ imageIds: ['a', 'b'] }, { content: 'x' }] },
            { id: 2, messages: [{ imageIds: ['c'] }] },
        ],
        profiles: [{ id: 1 }],
    };

    it('実体の無い画像だけ外し、数を返す', () => {
        const { data: out, removed } = dropMissingImageIds(data, new Set(['a', 'c']));
        expect(out.chats[0].messages[0].imageIds).toEqual(['a']);
        expect(out.chats[1].messages[0].imageIds).toEqual(['c']);
        expect(out.chats[0].messages[1]).toEqual({ content: 'x' });
        expect(out.profiles).toBe(data.profiles);
        expect(removed).toBe(1);
    });

    it('全部そろっていれば0', () => {
        expect(dropMissingImageIds(data, new Map([['a', 1], ['b', 1], ['c', 1]])).removed).toBe(0);
    });

    it('元のデータは変えない', () => {
        dropMissingImageIds(data, new Set());
        expect(data.chats[0].messages[0].imageIds).toEqual(['a', 'b']);
    });
});

describe('withoutSetting', () => {
    it('指定した行だけ外す', () => {
        const rows = [{ key: 'activeProfileId', value: 1 }, { key: 'backgroundImageBlob', value: {} }];
        expect(withoutSetting(rows, 'backgroundImageBlob')).toEqual([{ key: 'activeProfileId', value: 1 }]);
        expect(withoutSetting(undefined, 'x')).toEqual([]);
    });
});

describe('backupHeader と parseBackup', () => {
    const metadata = {
        version: '2.0',
        exportedAt: '2026-12-20T06:00:00.000Z',
        data: { chats: [{ id: 1 }, { id: 2 }], projects: [{ id: 1 }], profiles: [{ id: 1 }], settings: [] },
    };

    // 書き出しは header の末尾の } を外して metadata と assets を書き足す。その形が読めること
    it('書き出したときと同じ組み立て方で作ったファイルを読める', () => {
        const header = backupHeader({ exportedAt: '2026-12-20T06:30:00.000Z', includesSecrets: false, background: BACKGROUND_ASSET_ID });
        const json = JSON.stringify(header).slice(0, -1)
            + ',"metadata":' + JSON.stringify(metadata)
            + ',"assets":{' + JSON.stringify('img1') + ':' + JSON.stringify({ type: 'image/webp', base64: 'AAAA' })
            + ',' + JSON.stringify(BACKGROUND_ASSET_ID) + ':' + JSON.stringify({ type: 'image/png', base64: 'BBBB' }) + '}}';
        const parsed = parseBackup(JSON.parse(json));
        expect(parsed.metadata).toEqual(metadata);
        expect(parsed.includesSecrets).toBe(false);
        expect(parsed.background).toBe(BACKGROUND_ASSET_ID);
        expect(parsed.exportedAt).toBe('2026-12-20T06:30:00.000Z');
        expect(parsed.counts).toEqual({ chats: 2, projects: 1, profiles: 1, images: 2 });
        expect(parsed.assets.img1).toEqual({ type: 'image/webp', base64: 'AAAA' });
    });

    it('画像が無いファイルも読める', () => {
        const header = backupHeader({ exportedAt: 'x', includesSecrets: true });
        const json = JSON.stringify(header).slice(0, -1) + ',"metadata":' + JSON.stringify(metadata) + ',"assets":{}}';
        const parsed = parseBackup(JSON.parse(json));
        expect(parsed.includesSecrets).toBe(true);
        expect(parsed.background).toBeNull();
        expect(parsed.counts.images).toBe(0);
    });

    it('壁紙の画像が入っていなければ壁紙は無し扱い', () => {
        const parsed = parseBackup({ ...backupHeader({ background: BACKGROUND_ASSET_ID }), metadata, assets: {} });
        expect(parsed.background).toBeNull();
    });

    it('このアプリのファイルでなければ分かる言葉で断る', () => {
        expect(() => parseBackup({ version: '2.0', data: {} })).toThrow('バックアップファイルではありません');
        expect(() => parseBackup(null)).toThrow('バックアップファイルではありません');
    });

    it('新しい版で保存されたファイルは断る', () => {
        expect(() => parseBackup({ kind: BACKUP_KIND, formatVersion: BACKUP_FORMAT_VERSION + 1, metadata }))
            .toThrow('新しい版のアプリ');
    });

    it('中身が欠けていれば断る', () => {
        expect(() => parseBackup({ kind: BACKUP_KIND, formatVersion: 1 })).toThrow('壊れている');
        expect(() => parseBackup({ kind: BACKUP_KIND, formatVersion: 1, metadata: { version: '1.0', data: {} } })).toThrow('壊れている');
    });

    // 同じ系統の他のアプリとも読み合えるよう、種類名にアプリ固有の名前を入れない
    it('ファイルの種類名にアプリ名を入れない', () => {
        expect(BACKUP_KIND).toBe('gemini-pwa-backup');
    });
});

describe('backupFileName', () => {
    it('端末の時刻で日付と時分を付ける', () => {
        expect(backupFileName(new Date(2026, 11, 20, 15, 4))).toBe('pwa-backup-20261220-1504.json');
    });
});

describe('formatBytes', () => {
    it('KB・MB・GB で見やすくする', () => {
        expect(formatBytes(10)).toBe('1KB');
        expect(formatBytes(2048)).toBe('2KB');
        expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5MB');
        expect(formatBytes(2 * 1024 * 1024 * 1024)).toBe('2.00GB');
        expect(formatBytes(NaN)).toBe('0KB');
    });
});
