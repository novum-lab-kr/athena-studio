// @ts-check
// 계획서 Checkpoint 의 Status 낱말 읽기 — ship.sh · PR 자동 리뷰(pr-auto.mjs) · 현황판(plan-bind.mjs · server.mjs)이 같이 쓴다.
// 정식 표기는 밑줄(in_progress · ready_for_review)이지만 손으로 쓴 하이픈 · 공백 표기(in-progress · in progress · ready-for-review)도 같은 상태로 읽는다
// (2026-12-02 — in-progress 계획서의 PR 이 경고 없이 자동 리뷰 대기열에 안 들어갔다 · syung #254~#257).

// 상태 낱말 하나 — 밑줄 자리에 하이픈 · 공백도 맞는다
export const STATUS_WORD = /planned|in[_\- ]progress|blocked|ready[_\- ]for[_\- ]review|done/

/**
 * Status 값(줄의 "- Status:" 뒤) → 정식 상태 낱말(planned · in_progress · blocked · ready_for_review · done) · 없으면 ''.
 * ** · ` 는 걷고 첫 상태 낱말을 본다
 * @param {string} value
 */
export const statusWordOf = (value) => {
  const word = String(value ?? '').replace(/[*`]/g, '').match(STATUS_WORD)?.[0] ?? ''
  return word.replace(/[- ]/g, '_')
}
