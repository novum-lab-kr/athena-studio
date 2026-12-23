#!/usr/bin/env bash
# 현황판 서버 한 주기 — 자동 완료(단계 칸 · 일반 칸 · 칸 없음 · Lead pane 알림)와 묶인 pane 이 닫힌 계획서의 이어 갈 이슈.
# 판정 함수는 board-auto-test.sh 가 보고 여기서는 진짜 서버가 파일 · pane 에 남기는 결과를 본다. 임시 코어 사본 · 가짜 gh · 가짜 화면 CLI · 몇 초
#
# 사용: test/board-plan-followup-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/athena-board-followup-test.XXXXXX")" && pwd -P)"
SERVER_PID=''
cleanup() {
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  # 서버가 따로 띄운 배우기 검토 프로세스(detached) — 잠금 안의 pid. 끝날 때까지 잠깐 기다린다(임시 폴더를 지우는 중에 대기열을 쓰지 않게)
  local learn_pid
  learn_pid="$(cat "$TMP/learn-queue/.watcher.lock/pid" 2>/dev/null)"
  if [ -n "$learn_pid" ] && kill "$learn_pid" 2>/dev/null; then
    for _ in $(seq 1 20); do kill -0 "$learn_pid" 2>/dev/null || break; sleep 0.1; done
  fi
  [ "${KEEP:-0}" = 1 ] || rm -rf "$TMP"
}
trap cleanup EXIT
athena_test_reap "$TMP"   # 전에 SIGKILL 로 끊긴 이 시험의 고아 서버
mkdir -p "$TMP/bin" "$TMP/home"

# 가짜 gh — PR 조회는 모두 머지됨(8 은 머지 없이 닫힘 · 9 는 열림 — 자동 리뷰 요청 거두기), 그 밖에는 빈 목록
cat > "$TMP/bin/gh" <<'SH'
#!/bin/sh
case "$*" in
  'pr view 8 '*) echo '{"state":"CLOSED","baseRefName":"main","mergedAt":"","headRefOid":"abc1234"}' ;;
  'pr view 9 '*) echo '{"state":"OPEN","baseRefName":"main","mergedAt":"","headRefOid":"abc1234"}' ;;
  'pr view '*) echo '{"state":"MERGED","baseRefName":"main","mergedAt":"2026-11-01T00:00:00Z","headRefOid":"abc1234"}' ;;
  *) echo '[]' ;;
esac
SH
chmod +x "$TMP/bin/gh"
# 가짜 claude · codex(로그인 안 됨) — PR 이 머지됐다고 보면 서버가 배우기 검토(learn-review.mjs)를 띄운다. 진짜 CLI 로 검토하지 않게
# (2026-11-03 실측: 이 시험이 /tmp 에 남긴 검토 로그 73개 중 69개가 진짜 claude 를 불렀다 — 한 번에 $0.005~0.16)
for name in claude codex; do printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/$name"; chmod +x "$TMP/bin/$name"; done
cp "$SRC/scripts/screen-check/fake-bin/athena-studio-cli" "$TMP/bin/"

CORE="$TMP/core"
mkdir -p "$CORE"
rsync -a --exclude .git --exclude node_modules --exclude /repos --exclude /plans --exclude /issues --exclude /archive --exclude /.worktrees \
  --exclude '/.board-*' --exclude '/.requests' --exclude /athena.config.json --exclude /pack --exclude /packs --exclude /.pack-data --exclude '/.pack-data.*' --exclude /test \
  "$SRC/" "$CORE/"
mkdir -p "$CORE/issues" "$CORE/plans/task" "$CORE/testpack"
printf '{ "pack": "./testpack" }\n' > "$CORE/athena.config.json"
printf '{ "id": "acme", "name": "acme", "github": { "org": "acme" }, "repos": [ { "name": "demo", "branch": "main", "prBase": "main", "kind": "single", "agents": ["demo-fe"] } ], "liveCheck": { "agents": ["demo-live"] } }\n' > "$CORE/testpack/pack.json"

# 계획서 하나 — 이름 · 제목 · Issue 줄 · PR 줄 · Progress 칸
plan() {
  printf '# %s\n\n## Checkpoint\n- Status: in_progress\n- Agent: demo-fe\n- Issue: %s\n- Lead pane: p1\n%s\n\n### Progress\n%b\n' \
    "$2" "$3" "$4" "$5" > "$CORE/plans/task/$1.md"
}
PR='- PR: https://github.com/acme/demo/pull/7'
plan 20261101-stage '단계 칸' 없음 "$PR" '- [x] 1단계\n- [ ] 2단계 전환'
plan 20261101-plain '일반 칸' 없음 "$PR" '- [x] 구현\n- [ ] 문서\n- [ ] 정리'
plan 20261101-empty '칸 없음' 없음 "$PR" '- 구현 끝'
# 운영 확인 줄(- Live check:)이 없는 서버 계획서 — 자동 완료가 거부된다(PR 갈래 · 바로 머지 갈래)
LIVE_REF='- Work ref: /tmp (demo-live)'
plan 20261101-refused-pr '운영 확인 없음 PR' 없음 "$LIVE_REF"$'\n'"$PR" '- [x] 구현'
plan 20261101-refused-direct '운영 확인 없음 바로 머지' 없음 "$LIVE_REF"$'\n- Auto merge: demo feat/x @abc1234 · 머지됨 — squash → main @def5678(PR 없음) · 2026-11-01 10:05\n\n## Commits\n- 2026-11-01 10:00 · demo · 🌿 feat/x · `abc1234def` — fix: 시험 · 검증 통과' '- [x] 구현'
# 살아 있는 작업 pane p2 — working/idle/waiting 모두 닫힐 때까지 자동 완료를 막는다
for state in working idle waiting; do
  pane=p2
  [ "$state" != idle ] || pane=p4
  [ "$state" != waiting ] || pane=p5
  for kind in pr direct; do
    record="$PR"
    if [ "$kind" = direct ]; then
      record=$'- Auto merge: demo feat/x @abc1234 · 머지됨 — squash → main @def5678(PR 없음) · 2026-11-01 10:05\n\n## Commits\n- 2026-11-01 10:00 · demo · 🌿 feat/x · `abc1234def` — fix: 시험 · 검증 통과'
    fi
    record="- Work ref: /tmp · pane $pane (fe)"$'\n'"$record"
    plan "20261101-live-$kind-$state" "살아 있는 pane $kind $state" 없음 "$record" '- [ ] 후속 배포'
  done
done
plan 20261101-old '오래 닫힘' 없음 '' '- [ ] 구현'
plan 20261101-recent '방금 닫힘' 없음 '' '- [ ] 구현'
plan 20261101-linked '연결 이슈 있음' issues/20261101-demo-linked.md '' '- [ ] 구현'
plan 20261101-asked '요청 있음' 없음 '' '- [ ] 구현'
printf -- '---\ntitle: 연결\nrepo: demo\nstatus: open\nplan: plans/task/20261101-linked.md\n---\n' > "$CORE/issues/20261101-demo-linked.md"
# PR 끔(바로 머지) 레포의 코드 이슈 — PR 없이 "- Auto merge:" 줄로 끝난 계획서면 완료 가능 · 머지 확인 대기면 아님
DIRECT_COMMIT=$'\n\n## Commits\n- 2026-11-01 10:00 · demo · 🌿 feat/d · `abc1234def` — fix: 시험 · 검증 통과'
plan 20261101-direct-done '바로 머지 끝' issues/20261101-demo-direct-done.md "- Auto merge: demo feat/d @abc1234 · 머지됨 — squash → main @def5678(PR 없음) · 2026-11-01 10:05$DIRECT_COMMIT" '- [x] 구현'
plan 20261101-direct-wait '바로 머지 대기' issues/20261101-demo-direct-wait.md "- Auto merge: demo feat/d @abc1234 · 머지 확인 대기 · 2026-11-01 10:05$DIRECT_COMMIT" '- [x] 구현'
for name in direct-done direct-wait; do
  printf -- '---\ntitle: %s\nrepo: demo\nkind: code\nstatus: open\nplan: plans/task/20261101-%s.md\n---\n' "$name" "$name" > "$CORE/issues/20261101-demo-$name.md"
done

# 닫힌 시각 기록 — 2시간 전 셋 · 10분 전 하나
NOW_MS=$(($(date +%s) * 1000))
OLD=$((NOW_MS - 7200000)); RECENT=$((NOW_MS - 600000))
printf '{"plans/task/20261101-old.md":{"closedAt":%s},"plans/task/20261101-recent.md":{"closedAt":%s},"plans/task/20261101-linked.md":{"closedAt":%s},"plans/task/20261101-asked.md":{"closedAt":%s}}' \
  "$OLD" "$RECENT" "$OLD" "$OLD" > "$CORE/.board-plan-panes.json"
(cd "$CORE" && node --input-type=module -e "
import { answerRequest, openRequest } from './scripts/lib/requests.mjs'
openRequest(process.cwd(), { kind: 'question', title: '물음', links: { plan: 'plans/task/20261101-asked.md' } })
// PR 자동 리뷰가 아테나에 못 보내 남긴 요청(pr-auto.mjs notify → ask · pane 없음) — 머지 · 닫힘이면 거두고 열린 PR · 머지 확인 요청은 그대로
const prAsk = (key) => openRequest(process.cwd(), { kind: 'question', title: key, links: { plan: 'plans/task/20261101-asked.md' }, pane: null, dedupeKey: key }).request
prAsk('pr-auto:demo#7')
answerRequest(process.cwd(), prAsk('pr-auto:demo#8').id, { text: '알아서해줘', by: 'app' })
prAsk('pr-auto:demo#9')
prAsk('pr-auto-merge:demo#7')
") || { echo "  ✖ 요청을 만들지 못했다"; exit 1; }

mkdir -p "$TMP/fixture"
cp "$SRC/scripts/screen-check/fixtures/studio/"* "$TMP/fixture/"
node - "$TMP/fixture/pane_list.json" <<'FIXTURE'
const fs = require('node:fs')
const file = process.argv[2]
const fixture = JSON.parse(fs.readFileSync(file, 'utf8'))
for (const [id, state] of [['p4', 'idle'], ['p5', 'waiting']]) {
  fixture.panes.push({ ...fixture.panes[1], id, agent_status: state, label: `🤖 fe · feat/${id}` })
}
fs.writeFileSync(file, JSON.stringify(fixture))
FIXTURE
SCREEN_LOG="$TMP/screen.log"
: > "$SCREEN_LOG"
PORT=$((47900 + RANDOM % 90))
# 서버는 임시 HOME 으로 — 진짜 ~/.claude/projects · ~/.codex/sessions 대화 기록을 읽지 않게.
# 가짜 화면 CLI(python3)가 그 HOME 에 캐시를 쓰다 cleanup 의 rm 과 겹치지 않게 PYTHONDONTWRITEBYTECODE
start_server() {
(cd "$CORE" && PATH="$TMP/bin:$PATH" HOME="$TMP/home" ATHENA_LEARN_QUEUE="$TMP/learn-queue" PYTHONDONTWRITEBYTECODE=1 \
  ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p1 ATHENA_STUDIO_TAB_ID=t1 ATHENA_STUDIO_WORKSPACE_ID=w1 ATHENA_STUDIO_SOCKET=/tmp/athena-studio.sock \
  ATHENA_STUDIO_CLI="$TMP/bin/athena-studio-cli" ATHENA_STUDIO_ENDPOINT="$TMP/no-studio/daemon.json" \
  FAKE_SCREEN_FIXTURE="$TMP/fixture" FAKE_SCREEN_LOG="$SCREEN_LOG" FAKE_ATHENA="$CORE" \
  ATHENA_BOARD_PORT=$PORT exec node scripts/board/server.mjs > "$TMP/server.log" 2>&1) &
SERVER_PID=$!
athena_test_guard "$SERVER_PID"
}
start_server
for _ in $(seq 1 100); do
  grep -q '남은 빈 칸 2개' "$CORE/plans/task/20261101-plain.md" && ls "$CORE/issues" | grep -q 'demo-old' && break
  sleep 0.2
done
# 이슈 목록은 수집 앞쪽에서 읽으니 새 이슈 카드는 다음 주기에 나온다
for _ in $(seq 1 50); do
  curl -s "http://127.0.0.1:$PORT/api/state" -o "$TMP/state.json" 2>/dev/null && grep -q 'demo-old' "$TMP/state.json" && break
  sleep 0.2
done

node - "$TMP" "$CORE" "$PORT" <<'EOF'
const { readFileSync, readdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const [tmp, core, port] = process.argv.slice(2)
let fail = 0
const check = (name, ok, detail = '') => { console.log(`  ${ok ? '✔' : '✖'} ${name}`); if (!ok) { fail = 1; if (detail) console.log(`      ${detail}`) } }
const read = (path) => { try { return readFileSync(path, 'utf8') } catch { return '' } }
const plan = (name) => read(join(core, 'plans/task', `${name}.md`))
const status = (name) => (plan(name).match(/^- Status: (\w+)/m) ?? [])[1]
const log = read(join(tmp, 'server.log'))

console.log('── 자동 완료')
check('단계 칸 있음 → 그대로', status('20261101-stage') === 'in_progress', log)
check('일반 칸만 있음 → done', status('20261101-plain') === 'done', log)
check('칸 없음 → done', status('20261101-empty') === 'done', log)
for (const kind of ['pr', 'direct']) for (const state of ['working', 'idle', 'waiting']) {
  check(`살아 있는 pane ${kind} ${state} → 완료 보류`, status(`20261101-live-${kind}-${state}`) === 'in_progress', log)
}
const sent = read(join(tmp, 'screen.log')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  // 글 넣기는 공통 전송 경로(scripts/screen pane send-text --enter → 데몬 CLI pane run)
  .filter((args) => args[1] === 'pane' && args[2] === 'run')
const notes = sent.filter((args) => args[4]?.startsWith('[현황판 → 아테나]'))
check('일반 칸을 남긴 자동 완료는 아테나 pane 에 넣지 않는다(할 일 없는 알림)', notes.length === 0, JSON.stringify(sent))
check('남은 칸 수는 그 계획서 Status 설명에만', /^- Status: done — 자동 — .* · 남은 빈 칸 2개$/m.test(plan('20261101-plain')) && !/남은 빈 칸/.test(plan('20261101-empty')), plan('20261101-plain').match(/^- Status:.*$/m)?.[0])
// 남은 칸이 있는 자동 완료만 맡은 아테나의 다음 입력에 붙을 줄을 남긴다(H6 — 차례 상태 폴더의 board-*.json · 입력 훅이 done_missed 를 읽는다)
const leftovers = (() => { try { return readdirSync(join(core, 'agent-turn')).filter((name) => /^board-.*\.json$/.test(name)).map((name) => JSON.parse(read(join(core, 'agent-turn', name))).done_missed?.[0]) } catch { return [] } })()
check('남은 칸이 있는 자동 완료는 아테나 다음 입력 줄로 남는다', leftovers.some((item) => item?.plan === 'plans/task/20261101-plain.md' && /남은 빈 칸 2개/.test(item.summary)), JSON.stringify(leftovers))
check('그 줄에 담당 pane 을 같이 적는다(계획서가 보관돼 경로가 바뀌어도 집게)', leftovers.find((item) => item?.plan === 'plans/task/20261101-plain.md')?.lead === 'p1', JSON.stringify(leftovers))
check('남은 칸이 없으면 남기지 않는다', !leftovers.some((item) => item?.plan === 'plans/task/20261101-empty.md'), JSON.stringify(leftovers))

console.log('── 운영 확인(Live check) 거부 알림')
for (const kind of ['pr', 'direct']) {
  const id = `plans/task/20261101-refused-${kind}.md`
  const mine = leftovers.filter((item) => item?.plan === id)
  check(`${kind} — Status 그대로 · 담당 아테나 다음 입력 줄 하나(운영 확인 줄을 채워 달라)`, status(`20261101-refused-${kind}`) === 'in_progress' && mine.length === 1 && mine[0].lead === 'p1' && /운영 확인 줄을 채워 주세요/.test(mine[0].summary), JSON.stringify(leftovers))
}

console.log('── 이어 갈 이슈')
const files = readdirSync(join(core, 'issues')).sort()
const created = files.filter((name) => !['20261101-demo-linked.md', '20261101-demo-direct-done.md', '20261101-demo-direct-wait.md'].includes(name))
check('닫힌 지 1시간 지난 계획서만 이슈 하나 — 방금 닫힘 · 연결 이슈 있음 · 요청 있음은 안 만듦', created.length === 1 && /^\d{8}-demo-old\.md$/.test(created[0]), `${files.join(' ')}\n${log}`)
const issue = read(join(core, 'issues', created[0] ?? 'x'))
check('이슈 — 제목은 계획서 제목 · 레포는 계획서 기준 · open · 계획서를 가리킴', /^title: 오래 닫힘$/m.test(issue) && /^repo: demo$/m.test(issue) && /^status: open$/m.test(issue) && /^plan: plans\/task\/20261101-old\.md$/m.test(issue), issue)
check('계획서 Issue 줄로 연결 · Status 는 그대로', plan('20261101-old').includes(`- Issue: issues/${created[0]}`) && status('20261101-old') === 'in_progress', plan('20261101-old'))
const watch = JSON.parse(read(join(core, '.board-plan-panes.json')) || '{}')
check('만든 계획서는 기록에서 빠져 또 만들지 않음 · 1시간 전 것은 시각 그대로 남음', !watch['plans/task/20261101-old.md'] && Boolean(watch['plans/task/20261101-recent.md']?.closedAt), JSON.stringify(watch))
const cards = JSON.parse(read(join(tmp, 'state.json')) || '{}').cards ?? []
const card = cards.find((item) => item.kind === 'issue' && item.id === `issues/${created[0]}`)
check('이슈 카드에 계획서가 붙음 — [작업 시작] 이 이 계획서를 이어 간다', card?.linkedPlan?.id === 'plans/task/20261101-old.md', JSON.stringify(cards.map((item) => [item.kind, item.id, item.linkedPlan?.id])))
console.log('── 바로 머지 레포의 코드 이슈 완료 배지')
const doneCheckOf = (state, name) => (state.cards ?? []).find((item) => item.kind === 'issue' && item.id === `issues/20261101-demo-${name}.md`)?.doneCheck
const directReady = async () => {
  const ok = await waitUntil((state) => doneCheckOf(state, 'direct-done')?.ready === true)
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()
  check('PR 없이 바로 머지로 끝난 계획서 → 완료 가능', ok, JSON.stringify(doneCheckOf(state, 'direct-done')))
  const wait = doneCheckOf(state, 'direct-wait')
  check('바로 머지가 머지 확인 대기 → 완료 가능 아님', wait && wait.ready === false, JSON.stringify(wait))
}
// 같은 서버에서 pane 목록 실패 → pane 닫힘 확인까지 이어서 본다.
const waitUntil = async (predicate) => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const response = await fetch(`http://127.0.0.1:${port}/api/state`)
    if (predicate(await response.json())) return true
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return false
}
const verifyClosure = async () => {
  writeFileSync(join(tmp, 'fixture/pane_list.exit'), '1')
  check('pane 목록 실패 주기 확인', await waitUntil((state) => !state.screen))
  for (const kind of ['pr', 'direct']) for (const state of ['working', 'idle', 'waiting']) {
    check(`pane 목록 실패 ${kind} ${state} → 완료 보류`, status(`20261101-live-${kind}-${state}`) === 'in_progress')
  }
  const fixtureFile = join(tmp, 'fixture/pane_list.json')
  const fixture = JSON.parse(read(fixtureFile))
  fixture.panes = fixture.panes.filter((pane) => pane.id === 'p1')
  writeFileSync(fixtureFile, JSON.stringify(fixture))
  writeFileSync(join(tmp, 'fixture/pane_list.exit'), '0')
  check('pane 닫힘 뒤 다시 수집', await waitUntil((state) => state.screen && !state.cards.some((card) => card.id.includes('20261101-live-') && card.status !== 'done')))
  for (const kind of ['pr', 'direct']) for (const state of ['working', 'idle', 'waiting']) {
    const name = `20261101-live-${kind}-${state}`
    const text = plan(name) || read(join(core, 'archive', name, 'plan.md'))
    check(`pane 모두 닫힘 ${kind} ${state} → done`, /^- Status: done/m.test(text), text)
  }
}
// 자동 리뷰 요청 — 서버가 이미 몇 주기 돈 뒤라 머지 · 닫힘 PR 의 요청은 거둬져 있어야 한다
const prRequests = () => {
  const dir = ['.pack-data/state/requests', '.requests'].map((rel) => join(core, rel)).find((path) => { try { return readdirSync(path).length >= 0 } catch { return false } })
  const all = dir ? readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(read(join(dir, name)))) : []
  return Object.fromEntries(all.filter((request) => request.dedupeKey).map((request) => [request.dedupeKey, request]))
}
const verifyPrRequests = async () => {
  console.log('── 머지 · 닫힌 PR 의 자동 리뷰 요청')
  let found = prRequests()
  for (let attempt = 0; attempt < 50 && found['pr-auto:demo#7']?.state !== 'cancelled'; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200))
    found = prRequests()
  }
  const brief = JSON.stringify(Object.values(found).map(({ dedupeKey, state, closedReason }) => ({ dedupeKey, state, closedReason })))
  check('머지된 PR(open) → cancelled · 이유에 머지', found['pr-auto:demo#7']?.state === 'cancelled' && /demo#7 이 머지됐다/.test(found['pr-auto:demo#7']?.closedReason ?? ''), brief)
  check('머지 없이 닫힌 PR(answered) → cancelled · 이유에 닫힘', found['pr-auto:demo#8']?.state === 'cancelled' && /demo#8 이 머지 없이 닫혔다/.test(found['pr-auto:demo#8']?.closedReason ?? ''), brief)
  check('열린 PR → open 그대로', found['pr-auto:demo#9']?.state === 'open', brief)
  check('머지 확인 요청(pr-auto-merge:)은 건드리지 않음', found['pr-auto-merge:demo#7']?.state === 'open', brief)
}

// [리뷰 요청] — delegate.sh 출력 끝은 "결론 기다리기:" 줄이다. 마지막 줄이 아니라 pane 줄을 집고, 시작 확인을 기다리지 않게 부른다
// (issues/20261126-athena-studio-현황판-delegate-마지막-줄-pane-읽기-리뷰어-시간-한도.md). 가짜 delegate.sh 는 이 단계에서만 끼운다
const verifyReviewDispatch = async () => {
  console.log('── 현황판 [리뷰 요청] → delegate.sh pane 줄')
  const envLog = join(tmp, 'delegate-env.log')
  writeFileSync(join(core, 'scripts/delegate.sh'), `#!/bin/sh
printf '%s\\n' "\${ATHENA_NO_WAIT_START:-}" > '${envLog}'
echo '올리는 방식: 시험'
echo 'p9  (reviewer — 계획서 plans/task/20261101-old.md · 탭 · cwd: /tmp)'
echo '   결론 기다리기: scripts/review-wait.sh --plan plans/task/20261101-old.md --dir /tmp'
`, { mode: 0o755 })
  const token = (await (await fetch(`http://127.0.0.1:${port}/`)).text()).match(/const TOKEN\s*=\s*'([0-9a-f]+)'/)?.[1] ?? ''
  const response = await fetch(`http://127.0.0.1:${port}/api/review`, {
    method: 'POST',
    headers: { origin: `http://127.0.0.1:${port}`, 'x-board-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'plans/task/20261101-old.md', text: '리뷰' }),
  })
  const result = await response.json()
  check('리뷰 요청 → 마지막 줄(결론 기다리기)이 아니라 pane 줄', response.status === 200 && /^p9\s+\(reviewer/.test(result.pane ?? ''), JSON.stringify(result))
  let seen = ''
  try { seen = read(envLog).trim() } catch { /* 안 불렸다 */ }
  check('현황판이 부를 때 시작 확인을 기다리지 않음(ATHENA_NO_WAIT_START=1)', seen === '1', seen)
}

directReady().then(verifyPrRequests).then(verifyClosure).then(verifyReviewDispatch).then(() => process.exit(fail)).catch((error) => { console.error(error); process.exit(1) })
EOF
code=$?

# 아테나가 줄을 집어 파일이 지워진 뒤 서버를 다시 켜도 같은 계획서 · 이유는 또 남기지 않는다. 이유가 바뀌면(줄은 있는데 후 칸이 빔) 한 번 더 — 안 읽은 앞 알림은 남는다
echo '── 운영 확인 거부 알림은 서버를 다시 켜도 한 번'
refused_notices() { grep -l "refused-$1" "$CORE"/agent-turn/board-*.json 2>/dev/null | wc -l | tr -d ' '; }
kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null
grep -l 'refused-pr' "$CORE"/agent-turn/board-*.json | while read -r file; do rm -f "$file"; done   # direct 의 첫 알림은 아직 안 읽음
sed -i.bak 's/^- Lead pane: p1$/&\
- Live check: 전 빈 목록 · 후 <본 것>/' "$CORE/plans/task/20261101-refused-direct.md" && rm -f "$CORE/plans/task/20261101-refused-direct.md.bak"
: > "$TMP/server.log"
start_server
for _ in $(seq 1 100); do
  grep -q '자동 완료 실패 .*refused-pr' "$TMP/server.log" && grep -q '자동 완료 실패 .*refused-direct' "$TMP/server.log" && break
  sleep 0.2
done
sleep 4   # 한 주기(3초) 더
if grep -q '자동 완료 실패 .*refused-pr' "$TMP/server.log" && [ "$(refused_notices pr)" = 0 ]; then echo '  ✔ 같은 이유 → 다시 남기지 않음'
else echo '  ✖ 같은 이유 → 다시 남기지 않음'; tail -5 "$TMP/server.log"; code=1; fi
if [ "$(refused_notices direct)" = 2 ]; then echo '  ✔ 이유가 바뀌면 한 번 더 · 안 읽은 첫 알림도 남음'
else echo "  ✖ 이유가 바뀌면 한 번 더 · 안 읽은 첫 알림도 남음 — $(refused_notices direct)개"; tail -5 "$TMP/server.log"; code=1; fi
# 첫 이유로 돌아가면(줄을 지움) 이미 알린 이유라 다시 남기지 않는다
rm -f "$CORE"/agent-turn/board-*.json
sed -i.bak '/^- Live check:/d' "$CORE/plans/task/20261101-refused-direct.md" && rm -f "$CORE/plans/task/20261101-refused-direct.md.bak"
: > "$TMP/server.log"
for _ in $(seq 1 100); do grep -q '자동 완료 실패 .*refused-direct' "$TMP/server.log" && break; [ "$(refused_notices direct)" != 0 ] && break; sleep 0.1; done
sleep 4
if ! grep -q '^- Live check:' "$CORE/plans/task/20261101-refused-direct.md" && [ "$(refused_notices direct)" = 0 ]; then echo '  ✔ 첫 이유로 돌아가도 두 번 알리지 않음'
else echo '  ✖ 첫 이유로 돌아가도 두 번 알리지 않음'; code=1; fi
[ "$code" = 0 ] && echo "✅ 통과"
exit "$code"
