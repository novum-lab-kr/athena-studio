// @ts-check
/**
 * 현황판 — 계획서 진행 칸(2026-12-14 계획서 "진행 상황 보이기" 1단계 · 결정 D1 · D2). 카드마다 아래 넷을 싣고 앱 work-model.mts 가 [작업] · 폰 목록에 옮긴다.
 *   waitingFor   지금 누구를 기다리나 — D1 순서로 처음 맞는 것: 'answer'(열린 요청 · 묶인 pane 이 입력 대기 · 막힘 — 막힌 계획서는 사람이 풀어야 한다) → 'review'(자동 리뷰 대기열에 있음 ·
 *                리뷰 pane 이 일하는 중 · 바로 머지 앞 리뷰 문이 기다리는 중) → 'actions'(Actions 로 넘긴 일이 기다리거나 도는 중)
 *                → 'agent'(리뷰 pane 이 아닌 묶인 pane 이 작업 중) → 'none'(아무도 안 움직임). 끝난 계획서는 'none'
 *                "- Auto review:" 결과 줄은 리뷰가 끝난 뒤에 써서(첫 리뷰 중엔 없고 · 수정 필요 · 머지 확인 대기처럼 다른 쪽 차례도 남는다) 바퀴 수에만 쓴다
 *   lastActivity 마지막 움직임(ms) — 계획서 파일 고친 시각 · 그 계획서의 마지막 사건 · 묶인 pane 의 마지막 차례 중 가장 늦은 것
 *   stage        { steps: Progress 칸 {checked,total}|null · review: 리뷰 바퀴 {round,max}|null · fresh: 아테나 새로 시작(lead.fresh) 횟수 }
 *   stale        진행 중 · 리뷰 대기 계획서가 STALE_MS(3일) 넘게 안 움직임(D2 — 모으고 묻는 화면은 3단계)
 *   actionReason 'answer'(Action required) 묶음에 왜 들었나 — 'question'(열린 요청) → 'blocked'(Status blocked) → 'prompt'(묶인 pane 이 권한 · 고르기 창에서 멈춤) 순 · 그 밖은 null
 *                (계획서 20261215-작업-탭-용어-Action-required · 사용자 정정 2026-12-15 — 폰 [닫기] 는 blocked 만 · server.mjs applyStale)
 * 파일을 읽지 않는 순수 함수 — 계획서 글은 server.mjs readPlan, 사건 수는 events.mjs planActivity, 대기열 · pane 상태는 server.mjs 가 넘긴다.
 * 시험 athena/test/plan-progress-test.sh
 */
import { autoLines, directMergeLines, DIRECT_REVIEW_MAX, FAST_REVIEWS, REVIEW_WAITING } from '../lib/pr-auto.mjs'

export const STALE_MS = 3 * 86_400_000
const STALE_STATUSES = ['in_progress', 'ready_for_review']

/** @typedef {'answer' | 'review' | 'actions' | 'agent' | 'none'} WaitingFor */
/** @typedef {'question' | 'prompt' | 'blocked'} ActionReason */
/** @typedef {{ round: number, max: number }} ReviewRound */
/** @typedef {{ mergeReview: boolean, review: ReviewRound | null, reviewPanes: string[] }} AutoFlow */

// 줄 시각("YYYY-MM-DD HH:MM") 순 — 같은 꼴이라 글자 비교가 시간 순이다
/** @template {{ stamp: string }} T @param {T[]} rows @returns {T | undefined} */
const latest = (rows) => [...rows].sort((left, right) => left.stamp.localeCompare(right.stamp)).at(-1)

/** 계획서 Checkpoint 글에서 — 바로 머지 앞 리뷰 문이 기다리는지 · 리뷰 바퀴 · 리뷰 pane(delegate.sh 가 적는 "- Review:" · "- Security review:" 줄의 "pane <id>")
 * @param {string} planText
 * @returns {AutoFlow} */
export const autoFlowOf = (planText) => {
  const reviews = [...autoLines(planText).values()]
  const merges = [...directMergeLines(planText).values()]
  // 바로 머지 앞의 리뷰 문(ship.sh --direct-merge) — 가장 늦은 Auto merge 줄이 "리뷰 기다리는 중" 일 때만(뒤에 머지됨 · 멈춤이 오면 끝난 것)
  const mergeReview = latest(merges)?.result.startsWith(REVIEW_WAITING) ?? false
  // 리뷰 바퀴 — PR 이면 가장 늦은 Auto review 줄의 라운드(분모는 늘 FAST_REVIEWS — autoLineText), 없으면 바로 머지 줄의 "리뷰 N회"
  const lastReview = latest(reviews)
  let review = lastReview && lastReview.round > 0 ? { round: lastReview.round, max: FAST_REVIEWS } : null
  if (!review) {
    const lastMerge = latest(merges.filter((row) => /리뷰 \d+회/.test(row.result)))
    const rounds = Number(lastMerge?.result.match(/리뷰 (\d+)회/)?.[1] ?? 0)
    if (rounds) review = { round: rounds, max: DIRECT_REVIEW_MAX }
  }
  const reviewPanes = [...planText.matchAll(/^-\s*(?:Security review|Review):.*?\bpane (\S+)/gm)].map((match) => match[1] ?? '').filter(Boolean)
  return { mergeReview, review, reviewPanes }
}

/** D1 순서로 기다리는 것 하나
 * @param {{ status: string, requested: boolean, queued: boolean, reviewing: boolean, mergeReview: boolean, handoff: string, working: boolean }} input
 * @returns {WaitingFor} */
export const waitingForOf = ({ status, requested, queued, reviewing, mergeReview, handoff, working }) => {
  if (status === 'done') return 'none'
  // 막힘(Status blocked)도 사람 몫 — 화면에 「막힘」과 「아무도 안 움직임」 두 낱말이 같이 뜨지 않게 하나로(3단계 design ①)
  if (requested || status === 'blocked') return 'answer'
  if (queued || reviewing || mergeReview) return 'review'
  if (handoff === 'waiting' || handoff === 'running') return 'actions'
  if (working) return 'agent'
  return 'none'
}

/** Action required 줄의 이유 — 열린 요청이 있으면 막힘보다 먼저(질문에 답하는 게 먼저다 · 그래서 닫기도 없다)
 * @param {{ status: string, requested: boolean, prompt: boolean }} input
 * @returns {ActionReason | null} */
export const actionReasonOf = ({ status, requested, prompt }) => {
  if (status === 'done') return null
  if (requested) return 'question'
  if (status === 'blocked') return 'blocked'
  if (prompt) return 'prompt'
  return null
}

/** 카드에 싣는 진행 칸
 * @param {{ status: string, mtime: number, progress: { checked: number, total: number } | null, handoff: string, flow: AutoFlow }} plan
 * @param {{ requested: boolean, prompt?: boolean, queued: boolean, reviewing: boolean, working: boolean, eventAt: number, fresh: number, paneAt: number, now: number }} context
 *   requested 열린 요청 · prompt 묶인 pane 이 입력 대기(요청 없이 권한 · 고르기 창) · queued 자동 리뷰 대기열 · reviewing 리뷰 pane 이 일하는 중 · working 리뷰 pane 이 아닌 묶인 pane 이 일하는 중
 * @returns {{ waitingFor: WaitingFor, actionReason: ActionReason | null, asked: boolean, lastActivity: number, stage: { steps: { checked: number, total: number } | null, review: ReviewRound | null, fresh: number }, stale: boolean }} */
export const planProgress = (plan, { requested, prompt = false, queued, reviewing, working, eventAt, fresh, paneAt, now }) => {
  const lastActivity = Math.max(Number(plan.mtime) || 0, eventAt || 0, paneAt || 0)
  return {
    waitingFor: waitingForOf({ status: plan.status, requested: requested || prompt, queued, reviewing, mergeReview: plan.flow.mergeReview, handoff: plan.handoff, working }),
    actionReason: actionReasonOf({ status: plan.status, requested, prompt }),
    asked: plan.status !== 'done' && (requested || prompt), // 막힘과 겹쳐도 답 기다림을 잃지 않게 따로
    lastActivity,
    stage: { steps: plan.progress?.total ? { checked: plan.progress.checked, total: plan.progress.total } : null, review: plan.flow.review, fresh },
    stale: STALE_STATUSES.includes(plan.status) && now - lastActivity > STALE_MS,
  }
}
