#!/usr/bin/env bash
# 현황판 자동 완료 · 자동 보관 판정 시험 — scripts/board/plan-bind.mjs(남은 단계 · 묶인 pane) · pane-close.mjs(끝난 pane 닫기)를 server.mjs 와 같은 입력 모양으로.
# 2026-10-27 사고 재현: 단계 PR 하나가 머지된 틈에 진행 중 계획서가 완료 · 보관됐다(남은 단계를 안 봄 · 같은 계획서로 다시 띄워
# Work ref 가 마지막 pane 으로 바뀌어 일하던 다른 pane 을 못 봄). 임시 폴더 · gh · 화면을 부르지 않는다 · 몇 초
#
# 사용: test/board-auto-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SRC" || exit 1
TMP="$(mktemp -d "${TMPDIR:-/tmp}/athena-board-auto-test.XXXXXX")"
[ "${KEEP:-0}" = 1 ] || trap 'rm -rf "$TMP"' EXIT

# pane 기록(scripts/hooks/pane-session.py 가 쓰는 모양) — 같은 계획서로 두 번 띄운 fe pane 둘 · 다른 계획서 · 집 초기화 뒤 남은 옛 기록 · 깨진 것
PLAN='plans/refactor/20261027-단계-작업.md'
mkdir -p "$TMP/pane-sessions"
rec() { printf '{ "pane": "%s", "session": "00000000-0000-0000-0000-00000000000%s", "cwd": "/x", "agent": "%s", "plan": %s, "at": "2026-10-27T13:00:00+00:00" }\n' "$1" "$2" "$3" "$4" > "$TMP/pane-sessions/$1.json"; }
rec p130 1 fe "\"$PLAN\""
rec p132 2 fe "\"$PLAN\""
rec p140 3 fe '"plans/task/다른-일.md"'
rec p150 4 be "\"$PLAN\""
rec p160 5 athena null
printf '{ broken' > "$TMP/pane-sessions/p170.json"
printf '{ "pane": "p180", "agent": "fe", "plan": "%s" }' "$PLAN" > "$TMP/pane-sessions/.p180.123.tmp"

node --input-type=module - "$SRC/scripts/board/plan-bind.mjs" "$TMP/pane-sessions" "$PLAN" <<'EOF'
const [modPath, sessionsDir, planId] = process.argv.slice(2)
import { readFileSync } from 'node:fs'
const { boardPaneOf, TEMPLATE_PLACEHOLDER_LINES, autoDoneDone, autoDoneMark, autoReopenedFor, clearReopened, needsAutoReopen, reopenLines, boundPaneIds, checkpointOf, followUpDue, followUpIssue, hasOpenSteps, nextPaneWatch, PANE_CLOSED_ISSUE_MS, progressOf, readPaneSessions } = await import(modPath)
const PROTECTED = /^(prd|main|master|dev|dev-ecs|prd-.+|release\/.+)$/
let fail = 0
const check = (name, ok, detail = '') => { console.log(`  ${ok ? '✔' : '✖'} ${name}`); if (!ok) { fail = 1; if (detail) console.log(`      ${detail}`) } }
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

check('현황판 pane은 입력 대기 waiting을 그대로 전달한다', boardPaneOf({ id: 'pw', agent: 'codex', agent_status: 'waiting', label: '🤖 fe · feat/x' }, '/body', '/home').status === 'waiting')
const sessions = readPaneSessions(sessionsDir)
check('pane 기록 — 계획서가 적힌 것만 · 깨진 파일 · 쓰는 중(.tmp) 건너뜀', same(sessions.map((record) => record.pane).sort(), ['p130', 'p132', 'p140', 'p150']), JSON.stringify(sessions))
check('pane 기록 폴더가 없으면 빈 목록', same(readPaneSessions(`${sessionsDir}/없음`), []))

// ── 이슈 frontmatter 값 — 따옴표로 감싼 값은 `#` 를 지키고 감싸지 않은 값은 공백 뒤 `#…` 를 주석으로 자름 ──
const { frontValue } = await import(modPath.replace('board/plan-bind.mjs', 'lib/front-value.mjs'))
check('frontValue — 감싸지 않은 값은 공백 뒤 # 부터 주석(지금처럼)', frontValue('열림 # 메모') === '열림' && frontValue('로그인 #12 안 됨') === '로그인', frontValue('로그인 #12 안 됨'))
check('frontValue — 따옴표로 감싸면 # 가 제목에 남음', frontValue('"#12 로그인 안 됨"') === '#12 로그인 안 됨' && frontValue("'로그인 #12 안 됨'") === '로그인 #12 안 됨' && frontValue('"로그인 #12" # 메모') === '로그인 #12')
check('frontValue — 따옴표가 짝이 아니면 감싼 값이 아님 · 빈 값', frontValue('"로그인 #12') === '"로그인' && frontValue('') === '')
// ── 자동 완료가 같은 PR 묶음으로 다시 덮지 않음(7b8d4f) ──
const doneText = '## Checkpoint\n- Status: in_progress\n- Work ref: x\n- Auto done: merged-12\n'
check('autoDoneDone — 같은 PR 묶음 표시가 있으면 이미 끝낸 것(되돌린 in_progress 를 덮지 않음)', autoDoneDone(doneText, 'merged-12') === true)
check('autoDoneDone — 새 PR 이 들어와 표시가 다르면 다시 끝낼 수 있음 · 표시 없는 계획서는 그대로 대상', autoDoneDone(doneText, 'merged-12-15') === false && autoDoneDone('- Status: in_progress\n', 'merged-12') === false)
check('autoDoneDone — Learn review 줄의 같은 표시도 인정', autoDoneDone('- Learn review: 2026-10-30 merged-7 · 1건\n', 'merged-7') === true)
check('autoDoneDone — 번호가 접두사로 겹쳐도 정확히 같은 묶음만(merged-123 ≠ merged-12 · merged-12-15 ≠ merged-12)', autoDoneDone('- Auto done: merged-123\n', 'merged-12') === false && autoDoneDone('- Auto done: merged-12-15\n', 'merged-12') === false && autoDoneDone('- Learn review: x merged-12-15 · 1건\n', 'merged-12-15') === true)
// ── Checkpoint 절 끝 ──
const fence = '`'.repeat(3)
const plainPlan = '# t\n\n## Checkpoint\n- Status: in_progress\n\n### Validation\n- ok\n\n## 지시\n본문\n'
check('Checkpoint — 다음 `## ` 제목에서 끝남', checkpointOf(plainPlan).includes('- ok') && !checkpointOf(plainPlan).includes('본문'), JSON.stringify(checkpointOf(plainPlan)))
const fencedPlan = `# t\n\n## Checkpoint\n- Status: in_progress\n\n### Validation\n${fence}\n## 검증 결과\n통과\n${fence}\n- 뒤쪽 줄\n\n## 지시\n본문\n`
check('Checkpoint — 울타리 안의 `## ` 줄은 절을 끊지 않음(Validation 에 붙인 출력)', checkpointOf(fencedPlan).includes('통과') && checkpointOf(fencedPlan).includes('- 뒤쪽 줄') && !checkpointOf(fencedPlan).includes('본문'), JSON.stringify(checkpointOf(fencedPlan)))
const long = '`'.repeat(4)
const longPlan = `# t\n\n## Checkpoint\n- Status: in_progress\n${long}md\n${fence}\n## 안쪽 제목\n${fence}\n${long}\n- 뒤쪽 줄\n\n## 지시\n본문\n`
check('Checkpoint — 백틱 4개 펜스 안의 백틱 3개는 닫힘이 아님', checkpointOf(longPlan).includes('## 안쪽 제목') && checkpointOf(longPlan).includes('- 뒤쪽 줄') && !checkpointOf(longPlan).includes('본문'), JSON.stringify(checkpointOf(longPlan)))
const tildePlan = '# t\n\n## Checkpoint\n- Status: in_progress\n~~~\n## 틸드 안\n```\n~~~\n- 뒤쪽 줄\n\n## 지시\n본문\n'
check('Checkpoint — 틸드 펜스 안의 `## ` 도 절을 끊지 않음(다른 문자 펜스는 닫힘이 아님)', checkpointOf(tildePlan).includes('## 틸드 안') && checkpointOf(tildePlan).includes('- 뒤쪽 줄') && !checkpointOf(tildePlan).includes('본문'), JSON.stringify(checkpointOf(tildePlan)))
check('Checkpoint — 절이 없으면 빈 글', checkpointOf('# t\n\n## 지시\n') === '')

// ── 남은 단계 — 단계 칸만 자동 완료를 막는다(2026-11-01) ──
const stageTop = progressOf('- [x] 1단계 규칙\n- [ ] 2단계 전환\n  - [x] PR1\n  - [ ] PR-R1\n- [ ] 3단계')
check('맨 앞 단계 칸이 비어 있음 → 자동 완료 보류 · 단계 칸만 셈(하위 칸은 일반)', hasOpenSteps(stageTop) && stageTop?.checked === 1 && stageTop?.total === 3 && stageTop?.steps === 2 && stageTop?.open === 3, JSON.stringify(stageTop))
check('들여 쓴 단계 칸 → 자동 완료 보류', hasOpenSteps(progressOf('- [x] 구현\n  - [ ] 2단계 전환')))
check('(단계) 표시 → 맨 앞 칸 · 들여 쓴 칸 모두 보류', hasOpenSteps(progressOf('- [ ] 결제 옮기기 (단계)')) && hasOpenSteps(progressOf('- [x] a\n    - [ ] 결제 옮기기 (단계)')))
check('꾸민 단계 칸(**2단계**)도 단계 칸', hasOpenSteps(progressOf('- [ ] **2단계** 전환')))
const stageDoneSub = progressOf('- [x] 1단계\n- [x] 3단계 서명\n  - [x] 인증서\n  - [ ] 공증\n- [x] 5단계 다운로드\n    - [ ] 페이지 링크')
check('단계 칸은 다 채움 + 그 아래 하위 칸만 빔 → 일반 칸 → 자동 완료 · 빈 칸 수는 알림용으로 남음', !hasOpenSteps(stageDoneSub) && stageDoneSub?.open === 2 && stageDoneSub?.checked === 3 && stageDoneSub?.total === 3, JSON.stringify(stageDoneSub))
const plainLeft = progressOf('- [x] 구현\n- [ ] 머지 뒤 앱 화면 확인')
check('일반 빈 칸만 있음 → 자동 완료 · 남은 칸 1개', !hasOpenSteps(plainLeft) && plainLeft?.open === 1, JSON.stringify(plainLeft))
check('문구 가운데의 단계 · 채운 단계 칸은 막지 않음', !hasOpenSteps(progressOf('- [ ] 다음 2단계 확인\n- [x] 3단계 끝')))
check('칸을 다 채움 → 자동 완료', !hasOpenSteps(progressOf('- [x] 구현\n  - [x] 덤\n\t- [X] 탭 하위\n- [X] 검증')))
const onlySub = progressOf('  - [ ] 남은 작업\n  - [x] 끝난 작업')
check('들여 쓴 일반 빈 칸만 있음 → 자동 완료 · 칸 수는 셈', !hasOpenSteps(onlySub) && onlySub?.total === 0 && onlySub?.open === 1, JSON.stringify(onlySub))
check('들여 쓴 칸만 있고 다 채움 → null', progressOf('  - [x] 끝난 작업') === null)
check('칸이 하나도 없음 → 남은 단계 없음', !hasOpenSteps(progressOf('- 구현 끝\n- 검증 끝')) && progressOf('') === null)

// 2026-10-29 — 고치지 않은 템플릿 자리 줄이 남은 단계로 세져 PR 이 다 머지돼도 자동 완료가 안 됐다
const templateText = readFileSync(modPath.replace(/scripts\/board\/plan-bind\.mjs$/, 'docs/plan-template-light.md'), 'utf8')
const templateOpenLines = templateText.split('\n').filter((line) => /^- \[ \] /.test(line))
check('템플릿 자리 줄이 docs/plan-template-light.md 에 글자 그대로 있다(템플릿을 바꾸면 TEMPLATE_PLACEHOLDER_LINES 도)', TEMPLATE_PLACEHOLDER_LINES.every((line) => templateOpenLines.includes(line)))
check('템플릿의 빈 칸 줄(`- [ ]`)이 하나도 빠짐없이 TEMPLATE_PLACEHOLDER_LINES 에 있다(2026-11-01 — 첫 줄 누락 재발 방지)', templateOpenLines.length > 0 && templateOpenLines.every((line) => TEMPLATE_PLACEHOLDER_LINES.includes(line)) && TEMPLATE_PLACEHOLDER_LINES.length === templateOpenLines.length, JSON.stringify(templateOpenLines.filter((line) => !TEMPLATE_PLACEHOLDER_LINES.includes(line))))
const [placeholderBranch, placeholderWork, placeholderVerify, placeholderBasis] = TEMPLATE_PLACEHOLDER_LINES
const untouched = progressOf(`- [x] 구현\n${placeholderBranch}\n${placeholderWork}\n${placeholderVerify}\n${placeholderBasis}`)
check('고치지 않은 자리 줄 4개만 남음 → 남은 단계 없음 → 자동 완료 · 알림 칸도 0', !hasOpenSteps(untouched) && untouched?.checked === 1 && untouched?.total === 1 && untouched?.open === 0, JSON.stringify(untouched))
check('자리 줄만 있으면 칸이 없는 것과 같다(null)', progressOf(`${placeholderWork}\n${placeholderVerify}`) === null)
check('자리 줄 말고 일반 빈 칸이 있으면 그것만 알림 칸으로 셈', progressOf(`- [x] 구현\n- [ ] 머지 뒤 앱 화면 확인\n${placeholderWork}`)?.open === 1)
check('자리 줄을 한 글자라도 고쳤으면 보통 칸(빈 칸이면 셈)', progressOf(`- [x] 구현\n${placeholderWork.replace('(작업)', '로그인 고치기')}`)?.open === 1)

// ── 묶인 pane ── 사고 때 Work ref 는 마지막으로 띄운 p132(닫힘)만 · 일하던 p130 은 다른 브랜치
const plan = { id: planId, workRefs: '/w/feat-b · 🌿 feat/b · pane p132 (fe)', review: '' }
const live = [
  { id: 'p130', role: 'agent', agent: 'fe', branch: 'feat/a', status: 'working' },
  { id: 'p140', role: 'agent', agent: 'fe', branch: 'feat/c' },
  { id: 'p150', role: 'agent', agent: 'fe', branch: 'feat/d' },
  { id: 'p91', role: 'hermes', agent: '아테나', branch: '' },
]
check('옛 판정(계획서 줄만) → 일하던 p130 을 못 봄 = 사고 원인', same(boundPaneIds(plan, live, [], PROTECTED), []))
check('pane 기록까지 → p130 이 묶임 → 자동 보관 안 함', same(boundPaneIds(plan, live, sessions, PROTECTED), ['p130']))
check('다른 계획서 기록(p140) · 기록의 에이전트가 지금 pane 과 다름(p150 — 집 초기화 뒤 같은 id) → 안 묶임', !boundPaneIds(plan, live, sessions, PROTECTED).some((id) => id === 'p140' || id === 'p150'))
check('다 끝남 · pane 다 닫힘 → 묶인 pane 없음 → 지금처럼 보관', same(boundPaneIds(plan, [live[3]], sessions, PROTECTED), []))
check('계획서 줄은 그대로 — Work ref pane · 브랜치 · Review pane', same(boundPaneIds(
  { id: 'plans/task/x.md', workRefs: '/w · 🌿 feat/x · pane p1 (fe)\n/w2 · 🌿 feat/y · pane p9 (be)', review: '/w · 🌿 feat/x · pane p3 (reviewer) · 띄움 2026-10-27 10:00' },
  [{ id: 'p1', role: 'agent', agent: 'fe', branch: 'z' }, { id: 'p2', role: 'agent', agent: 'be', branch: 'feat/y' }, { id: 'p3', role: 'agent', agent: 'reviewer', branch: 'feat/x' }, { id: 'p4', role: 'agent', agent: 'fe', branch: 'feat/y-2' }],
  [], PROTECTED), ['p1', 'p2', 'p3']))
check('36진수 pane id(p6f · 2026-10-28) — Work ref · Review 줄로 묶이고 p6 · p6fa 같은 앞뒤 id 는 안 묶임', same(boundPaneIds(
  { id: 'plans/task/b36.md', workRefs: '/w · 🌿 feat/q · pane p6f (fe)', review: '/w · 🌿 feat/q · pane p7a (reviewer) · 띄움 2026-10-28 10:00' },
  [{ id: 'p6f', role: 'agent', agent: 'fe', branch: 'z' }, { id: 'p7a', role: 'agent', agent: 'reviewer', branch: 'z' }, { id: 'p6', role: 'agent', agent: 'fe', branch: 'z' }, { id: 'p6fa', role: 'agent', agent: 'fe', branch: 'z' }],
  [], PROTECTED), ['p6f', 'p7a']))
check('보호 브랜치(main)는 브랜치로 묶지 않음', same(boundPaneIds({ id: 'a', workRefs: 'athena 메인 체크아웃 · 🌿 main', review: '' }, [{ id: 'p5', role: 'agent', agent: 'fe', branch: 'main' }], [], PROTECTED), []))

// ── 묶인 pane 이 닫힌 계획서 → 이어 갈 이슈(2026-11-01) ──
const HOUR = PANE_CLOSED_ISSUE_MS
const watchPlan = (agents, status = 'in_progress') => ({ id: 'plans/task/x.md', status, agents })
const opened = nextPaneWatch({}, [watchPlan(['p1'])], 1000)
check('pane 열림 → 닫힌 시각 없음 · 기록 바뀜', same(opened.watch['plans/task/x.md'], { closedAt: null }) && opened.changed)
check('pane 을 본 적 없는 계획서 → 기록 없음(옛 계획서가 한꺼번에 이슈가 되지 않음)', same(nextPaneWatch({}, [watchPlan([])], 1000).watch, {}))
const closed = nextPaneWatch(opened.watch, [watchPlan([])], 5000)
check('pane 닫힘 → 처음 본 시각을 적고 다음 수집은 그대로 · 파일 안 씀', closed.watch['plans/task/x.md'].closedAt === 5000 && closed.changed && !nextPaneWatch(closed.watch, [watchPlan([])], 9000).changed && nextPaneWatch(closed.watch, [watchPlan([])], 9000).watch['plans/task/x.md'].closedAt === 5000)
check('다시 열림 → 닫힌 시각 지움', nextPaneWatch(closed.watch, [watchPlan(['p2'])], 9000).watch['plans/task/x.md'].closedAt === null)
check('done · 없어진 계획서 → 기록에서 뺌', same(nextPaneWatch(closed.watch, [watchPlan([], 'done')], 9000).watch, {}) && same(nextPaneWatch(closed.watch, [], 9000).watch, {}))
const entry = { closedAt: 1000 }
const clear = { hasRequest: false, hasIssue: false }
check('닫힌 지 1시간 전 → 이슈 안 만듦', !followUpDue(entry, 1000 + HOUR - 1, clear))
check('닫힌 지 1시간 → 이슈 만듦', followUpDue(entry, 1000 + HOUR, clear))
check('pane 열림(closedAt 없음) · 기록 없음 → 안 만듦', !followUpDue({ closedAt: null }, 1000 + HOUR, clear) && !followUpDue(undefined, 1000 + HOUR, clear))
check('열린 요청 있음 → 안 만듦', !followUpDue(entry, 1000 + HOUR, { hasRequest: true, hasIssue: false }))
check('이미 연결 이슈 있음 → 안 만듦', !followUpDue(entry, 1000 + HOUR, { hasRequest: false, hasIssue: true }))
const made = followUpIssue({ id: 'plans/task/20261101-fe-결제-learn-고치기.md', title: '결제 #12 고치기' }, 'my-web', '2026-11-01')
check('이슈 파일 — 이름 · open · plan · 레포 · 제목(공백 뒤 # 없음) · 학습 후보로 읽히지 않음', made.name === '20261101-my-web-fe-결제-learn_고치기.md' && /^status: open$/m.test(made.text) && /^plan: plans\/task\/20261101-fe-결제-learn-고치기\.md$/m.test(made.text) && /^repo: my-web$/m.test(made.text) && /^title: 결제 12 고치기$/m.test(made.text), made.name + made.text)

// ── 자동 완료 되돌리기 — 자동 완료한 계획서에 단계 칸이 새로 생기면 진행 중으로(2026-11-01) ──
const autoText = '## Checkpoint\n- Status: done — 자동 — PR #7 이 main 에 머지됨\n- Work ref: x\n- Auto done: merged-7\n- Learn review: 2026-11-01 merged-7 · 0건\n\n### Progress\n- [x] a\n'
const openProgress = progressOf('- [x] a\n- [ ] 2단계 추가 요청')
const fullProgress = progressOf('- [x] a\n- [x] 추가 요청')
check('되돌리기 — 자동 완료(Auto done 줄) + 단계 칸이 새로 생김 → 대상', needsAutoReopen(autoText, 'done', false, openProgress) === true)
check('되돌리기 — 들여 쓴 단계 칸도 대상 · 일반 빈 칸은 대상 아님(남기고 완료한 칸에 왕복하지 않게)', needsAutoReopen(autoText, 'done', false, progressOf('- [x] a\n  - [ ] 하위 (단계)')) === true && needsAutoReopen(autoText, 'done', false, progressOf('- [x] a\n- [ ] 일반 칸\n  - [ ] 하위')) === false)
check('되돌리기 — 칸이 다 차 있으면 대상 아님 · 칸이 없어도 아님', needsAutoReopen(autoText, 'done', false, fullProgress) === false && needsAutoReopen(autoText, 'done', false, null) === false)
check('되돌리기 — 사람이 직접 옮긴 done(Auto done 줄 없음)은 건드리지 않음', needsAutoReopen('- Status: done\n- Learn review: x merged-7\n', 'done', false, openProgress) === false)
check('되돌리기 — 보관된 계획서 · done 이 아닌 계획서는 건드리지 않음', needsAutoReopen(autoText, 'done', true, openProgress) === false && needsAutoReopen(autoText, 'in_progress', false, openProgress) === false)
check('autoDoneMark — Auto done 줄의 PR 묶음 표시', autoDoneMark(autoText) === 'merged-7' && autoDoneMark('- Status: done\n') === '')
// 되돌린 뒤: 같은 PR 묶음 표시(Auto done · Learn review)가 남아 있어도 칸을 다 채우면 다시 자동 완료할 수 있어야 한다
const reopened = reopenLines(autoText).replace('done — 자동', 'in_progress — 자동')
check('되돌린 뒤 — Auto done 줄이 Auto reopened 로 바뀜(표시 유지) · 더는 되돌리기 대상 아님', /^- Auto reopened: merged-7$/m.test(reopened) && !/^- Auto done:/m.test(reopened) && needsAutoReopen(reopened, 'done', false, openProgress) === false)
check('되돌린 뒤 — autoDoneDone 은 여전히 막지만(Learn review 표시) Auto reopened 가 있으면 다시 완료 허용', autoDoneDone(reopened, 'merged-7') === true && autoReopenedFor(reopened, 'merged-7') === true)
check('되돌리지 않은(사람이 되돌린) 계획서는 그대로 막음 — Auto reopened 없음', autoReopenedFor(autoText.replace('done — 자동', 'in_progress — 자동'), 'merged-7') === false)
check('Auto reopened 는 다른 PR 묶음 표시와 맞지 않음', autoReopenedFor(reopened, 'merged-7-9') === false)
const redone = clearReopened(reopened)
check('다시 자동 완료하면 Auto reopened 줄을 지움(사람이 다시 되돌린 in_progress 를 계속 덮지 않게)', !/Auto reopened/.test(redone) && /Learn review/.test(redone))

console.log()
console.log(fail ? 'board-auto-test: 실패 있음' : 'board-auto-test: 모두 통과')
// ── 바로 머지(PR 끔) 완료 판정 — 계획서의 "- Auto merge:" 줄 + "## Commits" HEAD 로만(ship.sh 종료 코드가 아니다) ──
const { directMergeStatus } = await import(modPath.replace('board/plan-bind.mjs', 'lib/pr-auto.mjs'))
const commitLine = '- 2026-11-01 10:00 · web · 🌿 feat/x · `abc1234def` — feat: 시험 · 검증 통과'
const mergeLine = (result, sha = 'abc1234') => `- Auto merge: web feat/x @${sha} · ${result} · 2026-11-01 10:05`
const directPlan = (...rows) => `# 시험\n\n## Checkpoint\n${rows.filter((row) => row.startsWith('- Auto')).join('\n')}\n\n## Commits\n${rows.filter((row) => !row.startsWith('- Auto')).join('\n')}\n`
const merged = directMergeStatus(directPlan(commitLine, mergeLine('머지됨 — squash → main @def5678(PR 없음)')))
check('바로 머지 성공(레포 · 브랜치 · HEAD 일치) → 완료 + 표시', merged.state === 'done' && /^merged-direct-abc1234$/.test(merged.mark), JSON.stringify(merged))
check('머지 확인 대기 → 완료 아님', directMergeStatus(directPlan(commitLine, mergeLine('머지 확인 대기'))).state === 'wait')
check('브랜치까지만(사람이 직접 머지) → 완료 아님', directMergeStatus(directPlan(commitLine, mergeLine('브랜치까지만 — 사람이 직접 머지'))).state === 'wait')
check('검증 대기 → 완료 아님', directMergeStatus(directPlan(commitLine, mergeLine('검증 대기 — 같은 HEAD 검증 없음'))).state === 'wait')
check('머지 뒤 새 커밋이 생기면 완료 아님(HEAD 불일치)', directMergeStatus(directPlan(commitLine, '- 2026-11-01 11:00 · web · 🌿 feat/x · `9999999aaa` — fix: 또', mergeLine('머지됨 — squash → main @def5678(PR 없음)'))).state === 'wait')
// PR 과 바로 머지 기록이 섞인 계획서(2026-11-01 Codex 리뷰) — server.mjs autoDonePlans 의 PR 갈래가 부르는 판정. 기존 PR 은 머지됐어도 새 작업이 머지 확인 대기면 완료로 보지 않는다
const { prDoneHeldByDirect } = await import(modPath.replace('board/plan-bind.mjs', 'lib/pr-auto.mjs'))
check('PR + Auto merge(머지 확인 대기) 섞임 → PR 이 머지돼도 완료 보류', prDoneHeldByDirect(directPlan(commitLine, mergeLine('머지 확인 대기'))) === true)
check('PR + Auto merge(머지됨) 섞임 → 보류 아님(둘 다 끝남)', prDoneHeldByDirect(directPlan(commitLine, mergeLine('머지됨 — squash → main @def5678(PR 없음)'))) === false)
check('Auto merge 줄 없는 PR 계획서 → 보류 아님(동작 그대로)', prDoneHeldByDirect(directPlan(commitLine)) === false)
check('Auto merge 줄이 없으면 none(PR 쪽 판정에 맡김)', directMergeStatus(directPlan(commitLine)).state === 'none')
check('다른 브랜치의 머지 줄만 있으면 완료 아님', directMergeStatus(directPlan(commitLine, '- Auto merge: web feat/other @abc1234 · 머지됨 — squash → main @def5678(PR 없음) · 2026-11-01 10:05')).state === 'wait')
check('merged-direct 표시도 자동 완료 표시로 인식(완료 → 재개 판정이 같은 길)', autoDoneMark(`- Auto done: 자동 — 시험 (${merged.mark})`) === merged.mark && autoDoneDone(`- Auto done: 자동 — 시험 (${merged.mark})`, merged.mark))

// ── 끝난 에이전트 pane 자동 닫기 판정(scripts/board/pane-close.mjs · 2026-11-12) ──
const { closeBlock, createCloseTimer, hasDraft, inputOf, paneIdle, REST_CLOSE_MS, restedLong } = await import(modPath.replace('plan-bind.mjs', 'pane-close.mjs'))
const quiet = { plansDone: true, menu: false, draft: false, request: false, dirty: false }
check('끝났고 쉬고 · 안 보고 · 창 · 요청 · 미커밋 없음 → 닫아도 된다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet }) === '')
check('뒤 셸만 돌면(agent_status working · foreground_status idle) 쉼으로 본다', paneIdle({ agent_status: 'working', foreground_status: 'idle' }) && closeBlock({ raw: { agent_status: 'working', foreground_status: 'idle' }, ...quiet }) === '')
check('백그라운드 명령이 남음 → 맡은 일이 끝났어도 · 24시간 쉼이어도 안 닫는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, background: true }) === 'background' && closeBlock({ raw: { agent_status: 'idle' }, ...quiet, plansDone: false, rested: true, background: true }) === 'background')
check('앞이 일하는 중 → 안 닫는다', closeBlock({ raw: { agent_status: 'working', foreground_status: 'working' }, ...quiet }) === 'working')
check('선택 창(waiting) → 안 닫는다', closeBlock({ raw: { agent_status: 'waiting' }, ...quiet }) === 'working')
check('묶인 계획서가 안 끝남 → 안 닫는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, plansDone: false }) === 'plan-open')
check('계획서가 안 끝나도 24시간 쉼 → 닫아도 된다 · 초안 · 요청 · 미커밋은 그대로 막는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, plansDone: false, rested: true }) === '' && closeBlock({ raw: { agent_status: 'idle' }, ...quiet, plansDone: false, rested: true, draft: true }) === 'draft' && closeBlock({ raw: { agent_status: 'idle' }, ...quiet, plansDone: false, rested: true, request: true }) === 'request' && closeBlock({ raw: { agent_status: 'idle' }, ...quiet, plansDone: false, rested: true, dirty: true }) === 'dirty')
const restNow = Date.now()
const turnAgo = (ms, extra = {}) => ({ state: 'done', background: 0, ts: (restNow - ms) / 1000, ...extra })
check('24시간 쉼 판정 — 넘으면 참 · 모자라거나 · 기록 없음 · 안 끝난 차례 · 백그라운드 명령이면 거짓', restedLong(turnAgo(REST_CLOSE_MS + 1000), restNow, REST_CLOSE_MS) && !restedLong(turnAgo(REST_CLOSE_MS - 1000), restNow, REST_CLOSE_MS) && !restedLong(null, restNow, REST_CLOSE_MS) && !restedLong({ state: 'done' }, restNow, REST_CLOSE_MS) && !restedLong(turnAgo(REST_CLOSE_MS * 2, { state: 'working' }), restNow, REST_CLOSE_MS) && !restedLong(turnAgo(REST_CLOSE_MS * 2, { background: 1 }), restNow, REST_CLOSE_MS))
check('사용자가 보고 있음 → 안 닫는다', closeBlock({ raw: { agent_status: 'idle', focused: true }, ...quiet }) === 'focused')
check('화면에 선택 창 → 안 닫는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, menu: true }) === 'menu')
check('입력칸에 보내지 않은 글 → 안 닫는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, draft: true }) === 'draft')
const box = (inner) => `일 끝\n────────\n${inner}\n────────\n  ? for shortcuts`
check('빈 Claude 입력칸 → 초안 없음', inputOf('claude', box('❯ ')) === '' && !hasDraft('claude', box('❯ ')))
check('Claude 입력칸에 쓰다 만 글 → 초안', inputOf('claude', box('❯ 아직 안 보낸 글')) === '아직 안 보낸 글' && hasDraft('claude', box('❯ 아직 안 보낸 글')))
check('여러 줄 초안도 읽는다', inputOf('claude', box('❯ 첫 줄\n  둘째 줄')) === '첫 줄\n  둘째 줄')
check('큐 안내(Press up…)는 초안이 아니다', !hasDraft('claude', `ctrl+x ctrl+s to send now\n${box('❯ Press up to edit queued messages')}`))
const codexBox = (inner) => `일 끝\n${inner}\n\n  GPT-6.1-Sol medium · /tmp/demo\n  ? for shortcuts`
check('빈 Codex 입력칸 · 자리 글 → 초안 없음', !hasDraft('codex', codexBox('› ')) && !hasDraft('codex', codexBox('› Ask Codex to do anything')) && !hasDraft('codex', '› \n\n  GPT-6.1 Terra low · /tmp\n  ← for agents · ? for shortcuts'))
check('Codex 입력칸에 쓰던 글 → 초안', inputOf('codex', codexBox('› 쓰던 글')) === '쓰던 글')
// PR #293 리뷰 — 빈 줄로 시작하는 여러 줄 초안을 첫 빈 줄에서 끊으면 빈 입력칸으로 읽었다
check('Codex 빈 줄로 시작하는 여러 줄 초안 → 초안', inputOf('codex', codexBox('› \n\n  아직 보내지 않은 글\n\n  둘째 문단')) === '아직 보내지 않은 글\n\n  둘째 문단')
check('Codex 초안 안의 상태줄 같은 문장은 경계가 아니다', hasDraft('codex', codexBox('› \n  gpt-6 작업을 이어줘')))
check('Codex 화면 경계(상태줄 · 단축키 줄)를 못 찾음 → 모르니 초안으로 친다', hasDraft('codex', '› \n\n  ⏎ send') && hasDraft('codex', '› 쓰던 글\n\n'))
check('화면을 못 읽음 → 모르니 초안으로 친다', hasDraft('claude', null))
check('입력칸을 못 찾음 · 모르는 프로그램 → 초안으로 친다', hasDraft('claude', '첫 줄\n둘째 줄') && hasDraft('bash', box('❯ ')))
check('열린 요청 → 안 닫는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, request: true }) === 'request')
check('미커밋 변경 → 안 닫는다', closeBlock({ raw: { agent_status: 'idle' }, ...quiet, dirty: true }) === 'dirty')
check('pane 이 없음 → gone', closeBlock({ raw: undefined, ...quiet }) === 'gone')
const timer = createCloseTimer(1000)
check('처음 닫을 수 있게 된 때는 아직', timer.due('p9', true, 0) === false)
check('그대로 1초 → 닫을 때', timer.due('p9', true, 1000) === true)
timer.due('p9', false, 1100)
check('막히면 처음부터 다시 센다', timer.due('p9', true, 1200) === false && timer.due('p9', true, 2100) === false && timer.due('p9', true, 2200) === true)
timer.keep(new Set())
check('이번 수집에 안 본 pane 은 잊는다', timer.due('p9', true, 5000) === false)
// pane 단위 — 자기 작업 브랜치 PR 이 모두 머지됐으면 계획서 전체가 안 끝나도 그 pane 몫은 끝(2026-11-30)
const { branchFinished, openStepsFor, prBranchesOf } = await import(modPath.replace('plan-bind.mjs', 'pane-close.mjs'))
const prLines = ['https://github.com/acme/demo/pull/7 (feat/a → main, draft · 2026-11-30 00:10)', 'https://github.com/acme/demo/pull/8 (feat/b → main, draft · 2026-11-30 00:11)', 'https://github.com/acme/demo/pull/8 (draft → 자동 리뷰)', 'https://github.com/acme/demo/pull/9'].join('\n')
check('PR 줄 → PR · 브랜치(ship.sh 모양 · 브랜치 없는 줄은 빈 칸)', JSON.stringify(prBranchesOf(prLines, 'acme')) === JSON.stringify([{ link: 'demo#7', repo: 'demo', branch: 'feat/a' }, { link: 'demo#8', repo: 'demo', branch: 'feat/b' }, { link: 'demo#8', repo: 'demo', branch: 'draft' }, { link: 'demo#9', repo: 'demo', branch: '' }]), JSON.stringify(prBranchesOf(prLines, 'acme')))
check('다른 조직 PR 은 읽지 않는다', prBranchesOf('https://github.com/other/demo/pull/7 (feat/a → main)', 'acme').length === 0)
const steps = '- [x] 1단계\n- [ ] 2단계 마무리\n  - [ ] feat/a 후속\n- [ ] /wt/b 정리\n- [ ] 담당 레포 브랜치·미커밋 상태 확인'
check('브랜치 · 워크트리를 가리키는 빈 칸만 센다(들여 쓴 칸 포함 · 템플릿 자리 줄 빼고)', openStepsFor(steps, ['feat/a']) === 1 && openStepsFor(steps, ['feat/b', '/wt/b']) === 1 && openStepsFor(steps, ['feat/c', '']) === 0)
check('자기 브랜치 PR 이 모두 머지 · 가리키는 빈 칸 없음 → 끝', branchFinished({ repo: 'demo', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'MERGED' }, { repo: 'demo', branch: 'feat/b', state: 'OPEN' }], openSteps: 0 }))
check('자기 브랜치 PR 하나라도 열림 → 안 끝남', !branchFinished({ repo: 'demo', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'MERGED' }, { repo: 'demo', branch: 'feat/a', state: 'OPEN' }], openSteps: 0 }))
check('머지 없이 닫힌 PR 은 빼고 본다 · 그것뿐이면 안 끝남', branchFinished({ repo: 'demo', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'MERGED' }, { repo: 'demo', branch: 'feat/a', state: 'CLOSED' }], openSteps: 0 }) && !branchFinished({ repo: 'demo', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'CLOSED' }], openSteps: 0 }))
check('가리키는 빈 칸 · 자기 브랜치 PR 없음 · 브랜치 모름 → 안 끝남', !branchFinished({ repo: 'demo', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'MERGED' }], openSteps: 1 }) && !branchFinished({ repo: 'demo', branch: 'feat/c', prs: [{ repo: 'demo', branch: 'feat/a', state: 'MERGED' }], openSteps: 0 }) && !branchFinished({ repo: 'demo', branch: '', prs: [{ repo: 'demo', branch: '', state: 'MERGED' }], openSteps: 0 }))
check('PR 상태를 못 읽음(UNKNOWN) → 안 끝남', !branchFinished({ repo: 'demo', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'UNKNOWN' }], openSteps: 0 }))
check('여러 레포 — 다른 레포의 같은 이름 브랜치 PR 은 자기 PR 이 아니다 · 레포 모름 → 안 끝남', !branchFinished({ repo: 'api', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'MERGED' }], openSteps: 0 }) && branchFinished({ repo: 'api', branch: 'feat/a', prs: [{ repo: 'demo', branch: 'feat/a', state: 'OPEN' }, { repo: 'api', branch: 'feat/a', state: 'MERGED' }], openSteps: 0 }) && !branchFinished({ repo: '', branch: 'feat/a', prs: [{ repo: '', branch: 'feat/a', state: 'MERGED' }], openSteps: 0 }))

// ── 계획서 훑기 — 깨진 심볼릭 링크 · 숨은 폴더가 있어도 던지지 않음(2026-11-20 · 화면 찍기 도구의 크롬 프로필이 수집 전체를 멈췄다) ──
const { planFiles } = await import(modPath)
const { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, rmSync } = await import('node:fs')
const { join } = await import('node:path')
const { tmpdir } = await import('node:os')
const plansRoot = join(mkdtempSync(join(tmpdir(), 'athena-plan-files-')), 'plans')
mkdirSync(join(plansRoot, 'task/x-screens/cards/.profile/Default'), { recursive: true })
mkdirSync(join(plansRoot, 'archive/old'), { recursive: true })
writeFileSync(join(plansRoot, 'task/a.md'), '# a\n')
writeFileSync(join(plansRoot, 'task/x-screens/cards/.profile/Default/notes.md'), '# 프로필 안\n')
writeFileSync(join(plansRoot, 'archive/old/plan.md'), '# 보관\n')
symlinkSync('157.0.8103.80:1', join(plansRoot, 'task/x-screens/cards/.profile/RunningChromeVersion'))
symlinkSync('없는-파일.md', join(plansRoot, 'task/broken.md'))
let found = null
let thrown = ''
try { found = planFiles(plansRoot) } catch (error) { thrown = String(error) }
check('planFiles — 깨진 링크 · 숨은 폴더 · archive 를 건너뛰고 던지지 않음', !thrown && same(found?.map((path) => path.slice(plansRoot.length)), ['/task/a.md']), thrown || JSON.stringify(found))
rmSync(join(plansRoot, '..'), { recursive: true, force: true })

process.exit(fail)
EOF
