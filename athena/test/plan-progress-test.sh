#!/usr/bin/env bash
# 현황판 진행 칸 시험 — scripts/board/plan-progress.mjs(기다리는 것 · 마지막 움직임 · 단계 한 줄 · 멈춤) · scripts/lib/events.mjs planActivity.
# 2026-12-14 계획서 "진행 상황 보이기" 1단계(결정 D1 순서 · D2 3일). 임시 폴더 · 몇 초 · 화면 · gh 를 부르지 않는다
#
# 사용: test/plan-progress-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/athena-plan-progress-test.XXXXXX")" || exit 1
[ "${KEEP:-0}" = 1 ] || trap 'rm -rf "$TMP"' EXIT

node --input-type=module - "$SRC" "$TMP" <<'NODE'
import { writeFileSync } from 'node:fs'
const [src, tmp] = process.argv.slice(2)
const { actionReasonOf, autoFlowOf, planProgress, waitingForOf, STALE_MS } = await import(`${src}/scripts/board/plan-progress.mjs`)
const { planActivity, planKeyOf } = await import(`${src}/scripts/lib/events.mjs`)
let fail = 0
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`  ${ok ? '✔' : '✖'} ${name}`)
  if (!ok) { fail = 1; console.log(`      기대 ${JSON.stringify(expected)}\n      실제 ${JSON.stringify(actual)}`) }
}
const review = (result, round = 1, stamp = '2026-12-14 10:00') => `- Auto review: athena-studio#12 @abc1234 · ${result} · 라운드 ${round}/3 · ${stamp}`
const merge = (result, stamp = '2026-12-14 10:00') => `- Auto merge: app feat/x @abc1234 · ${result} · ${stamp}`
const idle = { mergeReview: false, review: null, reviewPanes: [] }

// ── 자동 흐름 줄 읽기 — Auto review 결과 줄은 바퀴 수에만(리뷰가 끝난 뒤에 써서 도는 중인지는 대기열 · 리뷰 pane 으로 본다) ──
check('줄 없음 → 아무것도 안 돔', autoFlowOf('## Checkpoint\n- Status: in_progress'), idle)
check('수정 필요 → 리뷰 도는 중 아님 · 바퀴 2/3', autoFlowOf(review('수정 필요', 2)), { ...idle, review: { round: 2, max: 3 } })
check('머지됨 → 바퀴는 남음', autoFlowOf(review('머지됨 — squash → main', 1)).review, { round: 1, max: 3 })
check('PR 둘 — 늦은 줄의 바퀴', autoFlowOf(`${review('머지됨 — squash → main', 3, '2026-12-13 09:00')}\n${review('수정 필요', 1, '2026-12-14 09:00').replace('#12', '#13')}`).review, { round: 1, max: 3 })
check('바로 머지 리뷰 문 → mergeReview · 리뷰 1회 → 1/2', autoFlowOf(merge('리뷰 기다리는 중 — 리뷰 1회')), { ...idle, mergeReview: true, review: { round: 1, max: 2 } })
check('리뷰 문 뒤에 머지됨 → mergeReview 아님', autoFlowOf(`${merge('리뷰 기다리는 중 — 리뷰 1회', '2026-12-14 09:00')}\n${merge('머지됨 — squash → main', '2026-12-14 10:00').replace('feat/x', 'feat/y')}`).mergeReview, false)
check('검증 대기 · 머지 확인 대기 → actions 로 안 봄(mergeReview 도 아님)', autoFlowOf(merge('검증 대기 — 전체 검증')), idle)
check('리뷰 pane 줄 → reviewPanes', autoFlowOf('- Review: /w · 🌿 feat/x · pane p2ih (reviewer) · 띄움\n- Security review: /w · pane p2ii (security-reviewer)\n- Review result: 수정 필요 @abc\n- Work ref: /w · pane p2ig (fe)').reviewPanes, ['p2ih', 'p2ii'])

// ── D1 순서 ──
const base = { status: 'in_progress', requested: false, queued: false, reviewing: false, mergeReview: false, handoff: '', working: false }
check('요청이 먼저', waitingForOf({ ...base, requested: true, queued: true, working: true }), 'answer')
check('대기열에 있음 → review(첫 리뷰 중에도)', waitingForOf({ ...base, queued: true, handoff: 'running', working: true }), 'review')
check('리뷰 pane 이 일함 → review', waitingForOf({ ...base, reviewing: true, working: true }), 'review')
check('바로 머지 리뷰 문 → review', waitingForOf({ ...base, mergeReview: true }), 'review')
check('Actions(넘김 도는 중)', waitingForOf({ ...base, handoff: 'running', working: true }), 'actions')
check('Actions(넘김 기다림)', waitingForOf({ ...base, handoff: 'waiting' }), 'actions')
check('넘김 실패는 Actions 아님 → 에이전트', waitingForOf({ ...base, handoff: 'failed', working: true }), 'agent')
check('그 밖 → none', waitingForOf(base), 'none')
check('막힘 → answer(요청이 없어도)', waitingForOf({ ...base, status: 'blocked', working: true }), 'answer')
check('끝난 계획서 → none', waitingForOf({ ...base, status: 'done', requested: true }), 'none')

// ── Action required 이유(2026-12-15 — question → blocked → prompt · 폰 닫기는 blocked 만) ──
check('열린 요청 → question(막혀 있어도)', actionReasonOf({ status: 'blocked', requested: true, prompt: true }), 'question')
check('막힘 → blocked(pane 창이 떠 있어도)', actionReasonOf({ status: 'blocked', requested: false, prompt: true }), 'blocked')
check('pane 권한 · 고르기 창 → prompt', actionReasonOf({ status: 'in_progress', requested: false, prompt: true }), 'prompt')
check('기다리는 것 없음 → null', actionReasonOf({ status: 'in_progress', requested: false, prompt: false }), null)
check('끝난 계획서 → null', actionReasonOf({ status: 'done', requested: true, prompt: true }), null)

// ── 카드 칸 ──
const now = Date.parse('2026-12-14T12:00:00Z')
const plan = { status: 'in_progress', mtime: now - 5 * 86_400_000, progress: { checked: 2, total: 5 }, handoff: '', flow: { ...idle, review: { round: 1, max: 3 } } }
check('가장 늦은 시각 · 단계 · 3일 넘으면 멈춤', planProgress(plan, { requested: false, queued: false, reviewing: false, working: false, eventAt: now - 4 * 86_400_000, fresh: 2, paneAt: 0, now }), {
  waitingFor: 'none', actionReason: null, asked: false, lastActivity: now - 4 * 86_400_000, stage: { steps: { checked: 2, total: 5 }, review: { round: 1, max: 3 }, fresh: 2 }, stale: true,
})
check('pane 입력 대기 → answer · prompt', ((result) => [result.waitingFor, result.actionReason])(planProgress(plan, { requested: false, prompt: true, queued: false, reviewing: false, working: true, eventAt: 0, fresh: 0, paneAt: 0, now })), ['answer', 'prompt'])
check('pane 차례가 늦으면 그 시각 · 멈춤 아님', planProgress(plan, { requested: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: now - 3600_000, now }).lastActivity, now - 3600_000)
// Progress 절이 없는 계획서는 progress 가 null(실제 팩에서 나왔다 — 그대로 두면 현황판 수집이 멈춘다)
check('Progress 절 없음 → 단계 칸 null', planProgress({ ...plan, progress: null }, { requested: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: 0, now }).stage.steps, null)
check('딱 3일은 멈춤 아님', planProgress({ ...plan, mtime: now - STALE_MS }, { requested: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: 0, now }).stale, false)
check('Progress 칸 없음 → steps null', planProgress({ ...plan, progress: { checked: 0, total: 0 } }, { requested: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: 0, now }).stage.steps, null)
check('planned 는 오래돼도 멈춤 아님', planProgress({ ...plan, status: 'planned' }, { requested: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: 0, now }).stale, false)
check('ready_for_review 도 멈춤 대상', planProgress({ ...plan, status: 'ready_for_review' }, { requested: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: 0, now }).stale, true)

// ── 사건 기록(옛 구조 — 본체 .events.jsonl) ──
check('절대 경로 계획서 → plans/ 부터', planKeyOf('/Users/x/bodies/b/plans/task/a.md'), 'plans/task/a.md')
check('상대 경로는 그대로', planKeyOf('plans/task/a.md'), 'plans/task/a.md')
const line = (fields) => JSON.stringify({ v: 1, pack: 'p', ...fields })
writeFileSync(`${tmp}/.events.jsonl`, [
  line({ at: '2026-12-10T00:00:00.000Z', type: 'commit', plan: 'plans/task/a.md' }),
  line({ at: '2026-12-12T00:00:00.000Z', type: 'lead.fresh', plan: '/Users/x/bodies/b/plans/task/a.md', result: 'done' }),
  line({ at: '2026-12-11T00:00:00.000Z', type: 'lead.fresh', plan: 'plans/task/a.md', result: 'new-input' }),
  line({ at: '2026-12-11T00:00:00.000Z', type: 'lead.fresh', plan: 'plans/task/a.md', result: 'resume-failed' }),
  line({ at: '2026-12-13T00:00:00.000Z', type: 'verify' }),
  '{ 깨진 줄',
].join('\n'))
const activity = planActivity(tmp)
check('마지막 사건 시각', activity.get('plans/task/a.md')?.at, Date.parse('2026-12-12T00:00:00.000Z'))
check('새로 시작은 실제로 비운 것만(done · resume-*)', activity.get('plans/task/a.md')?.fresh, 2)
check('계획서 없는 사건은 안 셈', activity.size, 1)
process.exit(fail)
NODE
exit $?
