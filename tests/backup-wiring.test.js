// 「ファイルに保存・ファイルから戻す」は 設定画面 → dom-elements → ボタンの処理 → appLogic と
// 何ファイルにもまたがる。どれか1つ抜けると「押しても何も起きない」壊れ方をするので、配線の抜けを検出する。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('ファイルでのバックアップの配線', () => {
    const doc = new JSDOM(read('index.html')).window.document;

    it('設定画面のデータ同期の中にボタンとファイル選択がある', () => {
        const group = doc.getElementById('data-sync-group');
        expect(group).not.toBeNull();
        // Dropbox 未連携でも見えるよう、連携前後の表示の外に置く
        const section = group.querySelector('#backup-file-section');
        expect(section).not.toBeNull();
        expect(section.closest('#dropbox-auth-state')).toBeNull();
        expect(section.closest('#dropbox-connected-state')).toBeNull();
        expect(section.querySelector('#backup-export-btn')).not.toBeNull();
        expect(section.querySelector('#backup-import-btn')).not.toBeNull();
        const input = section.querySelector('#backup-import-input');
        expect(input.type).toBe('file');
        expect(input.getAttribute('accept')).toContain('.json');
    });

    // 既定で APIキーを入れると、ファイルを人に渡したときにキーが漏れる
    it('「APIキーも入れる」は既定でオフ', () => {
        const toggle = doc.getElementById('backup-include-keys');
        expect(toggle.type).toBe('checkbox');
        expect(toggle.hasAttribute('checked')).toBe(false);
    });

    it('dom-elements から参照できる', () => {
        const src = read('src/dom-elements.js');
        for (const id of ['backup-export-btn', 'backup-import-btn', 'backup-import-input', 'backup-include-keys']) {
            expect(src).toContain(`getElementById('${id}')`);
        }
    });

    it('ボタンに処理がつながっている', () => {
        const src = read('src/app-logic/lifecycle.js');
        expect(src).toContain('elements.backupExportBtn?.addEventListener');
        expect(src).toContain('appLogic.exportBackupFile()');
        expect(src).toContain('elements.backupImportInput?.addEventListener');
        expect(src).toContain('appLogic.importBackupFile(file)');
    });

    it('appLogic に組み込まれている', () => {
        const src = read('src/app-logic.js');
        expect(src).toContain("import { backupMethods } from './app-logic/backup.js'");
        expect(src).toMatch(/backupMethods\s*\n?\s*\)/);
    });
});
