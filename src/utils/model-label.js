// モデル選択に出す表示名。DOMにもDBにも触らない純粋関数だけを置く。
//
// 「12/31 まで半額」「12/15 終了」のような期間限定の説明は、表示名に直接書くと
// 割引や提供が終わったあとに書き換えが要る。そこで、推定コストの切り替えに使っている終了日時と同じ定数を見て、
// 期間中だけ説明を付ける。表示と推定コストが同じ日時で切り替わる。
//
// 新しい割引を足すときは、pricing.js に単価と終了日時を足したうえで、ここにも1行足す。

import { GEMINI_FLASH_PROMO_END_AT, GEMINI_ARGON_INTRO_END_AT } from './pricing.js';
import { getScheduledRetirementAt } from './retirement.js';

/** 期間限定の割引。endAt は割引が終わる日時（この時刻からは通常単価） */
export const MODEL_PROMOS = [
    { models: ['gemini-4-carbon', 'gemini-4-argon'], endAt: GEMINI_ARGON_INTRO_END_AT, note: '半額' },
    { models: ['gemini-3.8-flash', 'gemini-3.6-flash'], endAt: GEMINI_FLASH_PROMO_END_AT, note: '半額' },
];

/**
 * 割引の最終日を「M/D」で返す。終了日時の直前の日付（料金ページの「Through Nov 30」に合わせて UTC）。
 * @param {number} endAt
 * @returns {string}
 */
export function promoLastDay(endAt) {
    const d = new Date(endAt - 1);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/**
 * そのモデルに今付ける割引の説明。期間外や対象外なら null。
 * @param {string} model
 * @param {number} now
 * @returns {string|null} 例: '12/31 まで半額'
 */
export function promoNote(model, now) {
    const promo = MODEL_PROMOS.find(p => p.models.includes(model));
    if (!promo || now >= promo.endAt) return null;
    return `${promoLastDay(promo.endAt)} まで${promo.note}`;
}

/**
 * 提供終了が決まっているモデルに付ける説明。予定が無い・もう過ぎたなら null。
 * 終了日は SCHEDULED_RETIREMENTS（constants.js）の日付そのもの（公式の「shutdown date」）。
 * 今年なら「12/15 終了」、年が違えば「2027/1/14 終了」。
 * 過ぎたモデルは一覧から消える（filterLiveModels）ので、ここでは付けない。
 * @param {string} model
 * @param {number} now
 * @returns {string|null}
 */
export function retirementNote(model, now) {
    const at = getScheduledRetirementAt(model);
    if (at === null || now >= at) return null;
    const d = new Date(at);
    const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
    const sameYear = d.getUTCFullYear() === new Date(now).getUTCFullYear();
    return `${sameYear ? md : `${d.getUTCFullYear()}/${md}`} 終了`;
}

/**
 * モデル一覧の1項目の表示名。期間中の割引や、決まっている終了日があれば括弧で添える。
 * @param {{value: string, label: string}} entry
 * @param {number} now
 * @returns {string}
 */
export function modelDisplayLabel(entry, now) {
    const notes = [promoNote(entry.value, now), retirementNote(entry.value, now)].filter(Boolean);
    if (!notes.length) return entry.label;
    // 表示名がもともと括弧で終わる（「(軽量・安価)」など）なら、その括弧の中に足して二重にしない
    const m = /^(.*)\(([^()]*)\)$/.exec(entry.label);
    if (m) return `${m[1]}(${m[2]}・${notes.join('・')})`;
    return `${entry.label} (${notes.join('・')})`;
}
