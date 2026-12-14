import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getRetirementSuccessor, getScheduledRetirementAt, filterLiveModels } from '../src/utils/retirement.js';
import { modelDisplayLabel } from '../src/utils/model-label.js';
import { OPENAI_MODELS, RETIRED_MODEL_MAP, SCHEDULED_RETIREMENTS, DEFAULT_OPENAI_MODEL } from '../src/constants.js';

const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');

const BEFORE_O4 = Date.UTC(2026, 9, 22, 23, 59);   // o4-mini 終了の直前
const AFTER_O4 = Date.UTC(2026, 9, 23);            // o4-mini 終了
const BEFORE_4O = Date.UTC(2027, 0, 13, 23, 59);   // GPT-4o 終了の直前
const AFTER_4O = Date.UTC(2027, 0, 14);            // GPT-4o 終了

describe('getRetirementSuccessor', () => {
    it('終了済み（RETIRED_MODEL_MAP）は日時に関係なく後継を返す', () => {
        expect(getRetirementSuccessor('gemini-3-pro-preview', BEFORE_O4)).toBe('gemini-3.1-pro-preview');
    });

    // 終了日の前に後継へ移すと、まだ使えるモデルを勝手に変えることになる
    it('終了日の前は null（まだ使える）', () => {
        expect(getRetirementSuccessor('o4-mini', BEFORE_O4)).toBeNull();
        expect(getRetirementSuccessor('gpt-4o', BEFORE_4O)).toBeNull();
    });

    it('終了日を過ぎたら公式の移行先を返す', () => {
        expect(getRetirementSuccessor('o4-mini', AFTER_O4)).toBe('gpt-5.6-terra');
        for (const m of ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini']) {
            expect(getRetirementSuccessor(m, AFTER_4O)).toBe('gpt-6-luna');
        }
    });

    it('予定に無いモデルと空の名前は null', () => {
        expect(getRetirementSuccessor('gpt-6-luna', AFTER_4O)).toBeNull();
        expect(getRetirementSuccessor('', AFTER_4O)).toBeNull();
        expect(getRetirementSuccessor(undefined, AFTER_4O)).toBeNull();
    });

    // 告知に載っているのはスナップショットだけで、別名の 'o3' は載っていない
    // 以前は告知表に 'o3' が無かったので入れていなかった。2026-12 の告知表で別名も載り、
    // 後継が GPT-6.2 Sol に改められたのに合わせて更新した
    it('告知に載った別名と後継に従う', () => {
        expect(getRetirementSuccessor('o3', Date.UTC(2026, 11, 10))).toBeNull();
        expect(getRetirementSuccessor('o3', Date.UTC(2026, 11, 11))).toBe('gpt-6.2-sol');
        expect(getRetirementSuccessor('o3-2025-04-16', Date.UTC(2026, 11, 11))).toBe('gpt-6.2-sol');
        expect(getRetirementSuccessor('gpt-5-mini', Date.UTC(2026, 11, 11))).toBe('gpt-6.1-terra');
        expect(getRetirementSuccessor('gpt-5-nano', Date.UTC(2026, 11, 11))).toBe('gpt-6-luna');
        // 告知に無い名前は推測で入れない
        expect(getRetirementSuccessor('gpt-5.6-sol', Date.UTC(2027, 6, 1))).toBeNull();
    });

    it('Gemini 4 Argon は 12/15 から Carbon へ', () => {
        expect(getRetirementSuccessor('gemini-4-argon', Date.UTC(2026, 11, 14, 23, 59))).toBeNull();
        expect(getRetirementSuccessor('gemini-4-argon', Date.UTC(2026, 11, 15))).toBe('gemini-4-carbon');
    });

    it('Meta の Contributor 版は 12/16 8:00（太平洋時間）から通常版へ', () => {
        expect(getRetirementSuccessor('muse-spark-1.3-contributor', Date.UTC(2026, 11, 16, 15, 59))).toBeNull();
        expect(getRetirementSuccessor('muse-spark-1.3-contributor', Date.UTC(2026, 11, 16, 16, 0))).toBe('muse-spark-1.3');
        expect(getRetirementSuccessor('muse-spark-1.2-contributor', Date.UTC(2026, 11, 16, 16, 0))).toBe('muse-spark-1.2');
    });

    it('提供が終わったモデルは今すぐ後継へ', () => {
        const now = Date.UTC(2026, 11, 3);
        expect(getRetirementSuccessor('claude-sonnet-4-5-20250929', now)).toBe('claude-sonnet-5-5');
        expect(getRetirementSuccessor('grok-build-0.1', now)).toBe('grok-4.7');
        expect(getRetirementSuccessor('groq/compound', now)).toBe('openai/gpt-oss-120b');
        expect(getRetirementSuccessor('qwen/qwen3.6-27b', now)).toBe('qwen/qwen3.8-27b');
        expect(getRetirementSuccessor('open-mistral-nemo', now)).toBe('mistral-small-latest');
    });

    it('表を差し替えられる', () => {
        const tables = { retiredMap: {}, scheduled: [{ at: 100, models: { a: 'b' } }] };
        expect(getRetirementSuccessor('a', 99, tables)).toBeNull();
        expect(getRetirementSuccessor('a', 100, tables)).toBe('b');
    });
});

describe('getScheduledRetirementAt', () => {
    it('終了日を返す', () => {
        expect(getScheduledRetirementAt('gpt-4o')).toBe(AFTER_4O);
        expect(getScheduledRetirementAt('o4-mini')).toBe(AFTER_O4);
        expect(getScheduledRetirementAt('gpt-6-luna')).toBeNull();
    });
});

describe('filterLiveModels', () => {
    // o4-mini は終了済みで一覧から外したので、o3（12/11 終了）と GPT-4o（2027/1/14 終了）で確かめる
    it('終了日を過ぎたモデルだけ一覧から消える', () => {
        const before = filterLiveModels(OPENAI_MODELS, Date.UTC(2026, 11, 10)).map((m) => m.value);
        expect(before).toContain('o3');
        expect(before).toContain('gpt-4o');

        const mid = filterLiveModels(OPENAI_MODELS, Date.UTC(2026, 11, 11)).map((m) => m.value);
        expect(mid).not.toContain('o3');
        expect(mid).toContain('gpt-4o');

        const after = filterLiveModels(OPENAI_MODELS, AFTER_4O).map((m) => m.value);
        expect(after).not.toContain('gpt-4o');
        expect(after).toContain('gpt-6-luna');
    });
});

describe('終了予定の表の整合', () => {
    const scheduledKeys = SCHEDULED_RETIREMENTS.flatMap(({ models }) => Object.keys(models));

    it('後継が、それ自体終了予定・終了済みのモデルを指していない', () => {
        const bad = SCHEDULED_RETIREMENTS.flatMap(({ models }) => Object.entries(models))
            .filter(([, s]) => scheduledKeys.includes(s) || RETIRED_MODEL_MAP[s])
            .map(([o, s]) => `${o} → ${s}`);
        expect(bad).toEqual([]);
    });

    it('同じモデルが2つの日付に載っていない', () => {
        expect(new Set(scheduledKeys).size).toBe(scheduledKeys.length);
    });

    // 以前はラベルに終了日を手で書いていた。今は modelDisplayLabel が SCHEDULED_RETIREMENTS から自動で添える
    it('一覧に残している終了予定のモデルは、表示名に終了日が自動で付く', () => {
        const now = Date.UTC(2026, 11, 3);
        const unlabeled = OPENAI_MODELS
            .filter((m) => getScheduledRetirementAt(m.value) !== null && !modelDisplayLabel(m, now).includes('終了'))
            .map((m) => m.value);
        expect(unlabeled).toEqual([]);
        // 手で書いた終了日は残っていない（終了日が変わったときに食い違うため）
        expect(OPENAI_MODELS.filter((m) => m.label.includes('終了')).map((m) => m.value)).toEqual([]);
    });

    // 回帰: 既定が終了予定のモデルだと、終了日を過ぎた初回起動でいきなりエラーになる
    it('OpenAI の既定モデルは終了予定に入っていない', () => {
        expect(getScheduledRetirementAt(DEFAULT_OPENAI_MODEL)).toBeNull();
    });
});

describe('終了判定の配線', () => {
    it('一覧の描画で終了日を過ぎたモデルを除いている', () => {
        expect(read('src/app-logic/lifecycle.js')).toContain('models = filterLiveModels(models, Date.now());');
    });

    it('保存済み設定の移行と、エラー時の後継案内が同じ判定を使う', () => {
        expect(read('src/app-logic/profile.js')).toContain('getRetirementSuccessor(current, Date.now())');
        expect(read('src/app-logic/retired-model.js')).toContain('getRetirementSuccessor(deadModel, now)');
    });
});
