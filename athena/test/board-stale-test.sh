#!/usr/bin/env bash
# 현황판 서버 — 멈춘 일 고르기(POST /api/stale · server.mjs applyStale).
#   close  → Status done · keep → "- Stale keep:" 줄 + 다음 주기에 멈춘 일에서 빠짐(3일 다시 셈) · resume → 떠 있는 아테나 pane 에 한 줄
#   지금 멈춘 일이 아닌 계획서(막 움직임 · 내 답 기다림 · 끝남 · 없는 경로)는 거절 — [닫기] 만 Blocked(막힘 · 열린 질문 없음)도 받는다 · 권한 창 알림 요청(perm:)은 Prompt — 폰에서 아무 계획서나 닫지 못하게
#   토큰 없으면 403 · choices 없으면 400
#   수집이 느려도(실제 본체 9~53초) 바로 답하고 닫은 · [그대로] 한 줄이 /api/state 에 바로 보임 · 닫기 전에 시작한 수집이 끝나도 되살아나지 않음
# 임시 코어 사본 · 가짜 gh · 가짜 화면 CLI · 몇 초
#
# 사용: test/board-stale-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/athena-board-stale-test.XXXXXX")" && pwd -P)"
SERVER_PID=''
cleanup() {
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  [ "${KEEP:-0}" = 1 ] || rm -rf "$TMP"
}
trap cleanup EXIT
athena_test_reap "$TMP"   # 전에 SIGKILL 로 끊긴 이 시험의 고아 서버
mkdir -p "$TMP/bin" "$TMP/home"

# 가짜 gh — 빈 목록 · 가짜 claude · codex 는 로그인 안 됨(진짜 CLI 를 부르지 않게)
printf '#!/bin/sh\necho "[]"\n' > "$TMP/bin/gh"
chmod +x "$TMP/bin/gh"
for name in claude codex; do printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/$name"; chmod +x "$TMP/bin/$name"; done
# 가짜 화면 CLI 앞에 감싸개 — $TMP/slow 가 있으면 그 초만큼 늦게 답한다(현황판 수집을 느리게 · 화면 호출 제한 5초 안)
cp "$SRC/scripts/screen-check/fake-bin/athena-studio-cli" "$TMP/bin/athena-studio-cli-real"
printf '#!/bin/sh\n[ -f "%s/slow" ] && sleep "$(cat "%s/slow")"\nexec "%s/bin/athena-studio-cli-real" "$@"\n' "$TMP" "$TMP" "$TMP" > "$TMP/bin/athena-studio-cli"
chmod +x "$TMP/bin/athena-studio-cli"

CORE="$TMP/core"
mkdir -p "$CORE"
rsync -a --exclude .git --exclude node_modules --exclude /repos --exclude /plans --exclude /issues --exclude /archive --exclude /.worktrees \
  --exclude '/.board-*' --exclude '/.requests' --exclude /athena.config.json --exclude /pack --exclude /packs --exclude /.pack-data --exclude '/.pack-data.*' --exclude /test \
  "$SRC/" "$CORE/"
mkdir -p "$CORE/issues" "$CORE/plans/task" "$CORE/testpack"
printf '{ "pack": "./testpack" }\n' > "$CORE/athena.config.json"
printf '{ "id": "acme", "name": "acme", "github": { "org": "acme" }, "repos": [ { "name": "demo", "branch": "main", "prBase": "main", "kind": "single", "agents": ["demo-fe"] } ] }\n' > "$CORE/testpack/pack.json"

# 계획서 — 이름 · Status · 그 밖의 Checkpoint 줄. 묶인 pane 이 없게(pane 차례가 마지막 움직임이 되지 않게)
plan() {
  printf '# %s\n\n## Checkpoint\n- Status: %s\n- Updated: 2026-12-01 10:00\n- Agent: demo-fe\n%s\n\n### Progress\n- [ ] 구현\n' "$1" "$2" "$3" > "$CORE/plans/task/$1.md"
}
plan 20261201-close in_progress ''
plan 20261201-keep ready_for_review ''
plan 20261201-resume in_progress ''
plan 20261201-fresh in_progress ''
plan 20261201-blocked blocked ''
plan 20261201-done done ''
plan 20261201-asked blocked ''
plan 20261201-perm in_progress ''
plan 20261201-late blocked ''
plan 20261201-race blocked ''
plan 20261201-slow in_progress ''
plan 20261201-slowkeep ready_for_review ''
plan 20261201-slowblocked blocked ''
# 막 움직인 fresh 만 두고 나머지는 5일 전으로(마지막 움직임 = 파일 고친 시각)
OLD="$(node -e 'const d = new Date(Date.now() - 5 * 86400e3); const p = (n) => String(n).padStart(2, "0"); console.log(`${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`)')"
for name in close keep resume blocked done asked perm late race slow slowkeep slowblocked; do touch -t "$OLD" "$CORE/plans/task/20261201-$name.md"; done
# 열린 요청 — asked 는 막힘 + 질문(이유 Question · [닫기] 안 됨) · perm 은 권한 창 알림(키 perm:<pane> — 이유 Prompt · [닫기] 안 됨)
(cd "$CORE" && node --input-type=module -e '
import { openRequest } from "./scripts/lib/requests.mjs"
openRequest(process.cwd(), { kind: "question", title: "질문", links: { plan: "plans/task/20261201-asked.md" } })
openRequest(process.cwd(), { kind: "question", title: "권한", pane: "p9", dedupeKey: "perm:p9", links: { plan: "plans/task/20261201-perm.md" } })
') || { echo "✖ 요청 준비 실패"; exit 1; }

mkdir -p "$TMP/fixture"
cp "$SRC/scripts/screen-check/fixtures/studio/"* "$TMP/fixture/"
PORT=$((47800 + RANDOM % 90))
(cd "$CORE" && PATH="$TMP/bin:$PATH" HOME="$TMP/home" ATHENA_LEARN_QUEUE="$TMP/learn-queue" PYTHONDONTWRITEBYTECODE=1 \
  ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p1 ATHENA_STUDIO_TAB_ID=t1 ATHENA_STUDIO_WORKSPACE_ID=w1 ATHENA_STUDIO_SOCKET=/tmp/athena-studio.sock \
  ATHENA_STUDIO_CLI="$TMP/bin/athena-studio-cli" ATHENA_STUDIO_ENDPOINT="$TMP/no-studio/daemon.json" \
  FAKE_SCREEN_FIXTURE="$TMP/fixture" FAKE_SCREEN_LOG="$TMP/screen.log" FAKE_ATHENA="$CORE" \
  ATHENA_BOARD_PORT=$PORT exec node scripts/board/server.mjs > "$TMP/server.log" 2>&1) &
SERVER_PID=$!
athena_test_guard "$SERVER_PID"

node - "$TMP" "$CORE" "$PORT" <<'EOF'
const { chmodSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const [tmp, core, port] = process.argv.slice(2)
let fail = 0
const check = (name, ok, detail = '') => { console.log(`  ${ok ? '✔' : '✖'} ${name}`); if (!ok) { fail = 1; if (detail) console.log(`      ${detail}`) } }
const read = (path) => { try { return readFileSync(path, 'utf8') } catch { return '' } }
const planPath = (name) => join(core, `plans/task/20261201-${name}.md`)
// 끝난 계획서(PR 없음 · pane 없음)는 현황판 자동 보관이 archive/<이름>/plan.md 로 옮긴다 — 둘 중 있는 쪽
const planText = (name) => read(planPath(name)) || read(join(core, `archive/20261201-${name}/plan.md`))
const id = (name) => `plans/task/20261201-${name}.md`
const state = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/state`)).json() } catch { return null } }
const cardOf = (found, name) => found?.cards?.find((card) => card.id === id(name))
const waitUntil = async (predicate) => {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const current = await state()
    if (current && predicate(current)) return current
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return await state()
}
const post = async (body, token) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/stale`, {
    method: 'POST',
    headers: { origin: `http://127.0.0.1:${port}`, 'x-board-token': token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json().catch(() => null) }
}

const main = async () => {
  const first = await waitUntil((found) => found.screen && cardOf(found, 'close'))
  const brief = JSON.stringify((first?.cards ?? []).map((card) => [card.id, card.status, card.stale, card.waitingFor]))
  console.log('── 멈춘 일 판정')
  check('5일 안 움직인 진행 중 · 리뷰 대기 → stale', ['close', 'keep', 'resume'].every((name) => cardOf(first, name)?.stale === true), brief)
  check('막 움직인 계획서 → stale 아님', cardOf(first, 'fresh')?.stale === false, brief)
  console.log('── Action required 이유')
  const reasons = JSON.stringify(['blocked', 'asked', 'perm'].map((name) => [name, cardOf(first, name)?.waitingFor, cardOf(first, name)?.actionReason]))
  check('막힘만 → Blocked', cardOf(first, 'blocked')?.waitingFor === 'answer' && cardOf(first, 'blocked')?.actionReason === 'blocked', reasons)
  check('막힘 + 열린 질문 → Question', cardOf(first, 'asked')?.waitingFor === 'answer' && cardOf(first, 'asked')?.actionReason === 'question', reasons)
  check('권한 창 알림 요청(perm:) → Prompt(질문 아님)', cardOf(first, 'perm')?.waitingFor === 'answer' && cardOf(first, 'perm')?.actionReason === 'prompt', reasons)

  const token = (await (await fetch(`http://127.0.0.1:${port}/`)).text()).match(/const TOKEN\s*=\s*'([0-9a-f]+)'/)?.[1] ?? ''
  console.log('── 막기')
  check('토큰 없으면 403 · 아무것도 안 바뀜', (await post({ choices: [{ id: id('close'), choice: 'close' }] }, 'x')).status === 403 && /^- Status: in_progress$/m.test(read(planPath('close'))))
  check('choices 가 없으면 400', (await post({ choices: [] }, token)).status === 400)
  check('choices 가 100개를 넘으면 잘라 적용하지 않고 400', (await post({ choices: Array.from({ length: 101 }, () => ({ id: id('keep'), choice: 'keep' })) }, token)).status === 400 && !/Stale keep/.test(planText('keep')))
  const refused = await post({ choices: [
    { id: id('fresh'), choice: 'close' },
    { id: id('blocked'), choice: 'keep' },
    { id: id('blocked'), choice: 'resume' },
    { id: id('done'), choice: 'keep' },
    { id: 'plans/task/없음.md', choice: 'close' },
    { id: '../etc/passwd', choice: 'close' },
    { id: id('close'), choice: 'delete' },
    { id: id('asked'), choice: 'close' },
    { id: id('perm'), choice: 'close' },
  ] }, token)
  check('지금 멈춘 일이 아닌 계획서 · 모르는 고르기 · Question · Prompt [닫기] → 줄마다 거절 · ok false', refused.status === 200 && refused.body?.ok === false && refused.body.results.length === 9 && refused.body.results.every((result) => result.ok === false && result.error), JSON.stringify(refused.body))
  check('거절한 계획서는 그대로', /^- Status: in_progress$/m.test(read(planPath('fresh'))) && /^- Status: blocked$/m.test(read(planPath('blocked'))) && /^- Status: blocked$/m.test(read(planPath('asked'))) && /^- Status: in_progress$/m.test(read(planPath('perm'))) && !/Stale keep/.test(planText('done')) && /^- Status: in_progress$/m.test(read(planPath('close'))))

  console.log('── Blocked [닫기] 는 닫기 직전에 다시 본다')
  const requests = await import(join(core, 'scripts/lib/requests.mjs'))
  check('late — 처음엔 Blocked', cardOf(first, 'late')?.actionReason === 'blocked', JSON.stringify(cardOf(first, 'late')))
  const dir = requests.requestsDir(core)
  chmodSync(dir, 0o000)
  let unreadable
  try { unreadable = await post({ choices: [{ id: id('late'), choice: 'close' }] }, token) } finally { chmodSync(dir, 0o755) }
  check('요청을 못 읽으면 Blocked [닫기] 거절 · 그대로', unreadable.body?.results?.[0]?.ok === false && /^- Status: blocked$/m.test(read(planPath('late'))), JSON.stringify(unreadable.body))
  requests.openRequest(core, { kind: 'question', title: '늦은 질문', links: { plan: id('late') } })
  const late = await post({ choices: [{ id: id('late'), choice: 'close' }] }, token)
  check('스냅샷 뒤 질문이 열렸으면 Blocked [닫기] 거절 · 그대로', late.body?.results?.[0]?.ok === false && /^- Status: blocked$/m.test(read(planPath('late'))), JSON.stringify(late.body))

  // 다른 프로세스가 계획서 잠금을 쥔 동안 [닫기] 를 보내고, 닫기가 기다리는 사이 질문을 연다 —
  // 닫기는 질문 열기와 같은 요청 폴더 잠금을 쥐고 기다리니 질문은 닫기가 끝난 뒤에야 열린다(옛 코드는 질문이 먼저 열리고 그 뒤 done 을 썼다)
  console.log('── Blocked [닫기] 와 질문 열기는 같은 잠금')
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
import { withPlanLock } from ${JSON.stringify(join(core, 'scripts/lib/plan-update.mjs'))}
withPlanLock(${JSON.stringify(planPath('race'))}, () => { console.log('held'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500) })
`], { stdio: ['ignore', 'pipe', 'inherit'] })
  const holderExit = new Promise((done) => holder.on('exit', done))
  await new Promise((done) => holder.stdout.on('data', (chunk) => { if (String(chunk).includes('held')) done() }))
  const racing = post({ choices: [{ id: id('race'), choice: 'close' }] }, token)
  await new Promise((done) => setTimeout(done, 400))
  requests.openRequest(core, { kind: 'question', title: '닫는 중 질문', links: { plan: id('race') } })
  const statusWhenAsked = read(planPath('race')).match(/^- Status: \S+/m)?.[0]
  const raced = await racing
  await holderExit
  check('잠금 대기 중 연 질문은 닫기가 끝난 뒤에 열림(질문이 먼저 열린 채 done 이 되지 않음)', raced.body?.results?.[0]?.ok === true && statusWhenAsked === '- Status: done', JSON.stringify({ result: raced.body?.results?.[0], statusWhenAsked }))

  console.log('── 적용')
  const applied = await post({ by: 'mobile', choices: [
    { id: id('close'), choice: 'close' },
    { id: id('keep'), choice: 'keep' },
    { id: id('resume'), choice: 'resume' },
    { id: id('blocked'), choice: 'close' },
  ] }, token)
  check('넷 다 ok', applied.status === 200 && applied.body?.ok === true && applied.body.results.every((result) => result.ok), JSON.stringify(applied.body))
  check('[닫기] → Status done(자동 보관으로 옮겨졌어도)', /^- Status: done$/m.test(planText('close')), planText('close'))
  check('막힌 계획서(Action required · Blocked) [닫기] → Status done', /^- Status: done$/m.test(planText('blocked')), planText('blocked'))
  const kept = read(planPath('keep'))
  check('[그대로] → Updated 아래 "- Stale keep: <시각> · 폰" 줄 · Status 그대로', /^- Updated: .*\n- Stale keep: \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 폰$/m.test(kept) && /^- Status: ready_for_review$/m.test(kept), kept)
  const sent = read(join(tmp, 'screen.log'))
  check('[이어 하기] → 아테나 pane(p1)에 그 계획서 한 줄', sent.split('\n').some((line) => line.includes('p1') && line.includes(id('resume'))), sent.slice(-800))
  const after = await waitUntil((found) => cardOf(found, 'keep')?.stale === false)
  check('[그대로] 한 계획서 → 다음 주기에 멈춘 일에서 빠짐(3일 다시 셈)', cardOf(after, 'keep')?.stale === false && cardOf(after, 'resume')?.stale === true, JSON.stringify([cardOf(after, 'keep')?.stale, cardOf(after, 'resume')?.stale]))
  const again = await post({ choices: [{ id: id('keep'), choice: 'keep' }] }, token)
  check('다시 [그대로] → 이제 멈춘 일이 아니라 거절', again.body?.results?.[0]?.ok === false, JSON.stringify(again.body))

  // 실제 본체는 수집 한 번이 9~53초 — 옛 코드는 refresh() 를 5초까지 기다려 답했고(매번 5,0xxms), 닫은 줄은 다음 수집이 끝날 때까지 남았다
  console.log('── 수집이 느려도 바로 답하고 바로 보임')
  writeFileSync(join(tmp, 'slow'), '4')
  // 3초 주기 수집 하나가 느린 화면 호출에 걸려 도는 중이게(닫기 전에 시작한 수집)
  await new Promise((done) => setTimeout(done, 3500))
  const started = Date.now()
  const fast = await post({ choices: [{ id: id('slow'), choice: 'close' }, { id: id('slowkeep'), choice: 'keep' }, { id: id('slowblocked'), choice: 'close' }] }, token)
  const tookMs = Date.now() - started
  const shown = await state()
  check(`수집이 도는 중에도 바로 답함(${tookMs}ms < 1500)`, fast.body?.ok === true && tookMs < 1500, JSON.stringify({ tookMs, body: fast.body }))
  const closedNow = (found, name) => { const card = cardOf(found, name); return card?.status === 'done' && card.stale === false && card.actionReason === null && card.waitingFor === 'none' }
  check('답 직후 /api/state — 닫은 멈춘 일 · 닫은 Blocked 는 done · [그대로] 는 멈춘 일 아님', closedNow(shown, 'slow') && closedNow(shown, 'slowblocked') && cardOf(shown, 'slowkeep')?.stale === false && cardOf(shown, 'slowkeep')?.status === 'ready_for_review', JSON.stringify(['slow', 'slowblocked', 'slowkeep'].map((name) => cardOf(shown, name))))
  // 닫기 전에 시작한 수집(옛 파일을 읽음)과 그 뒤 수집이 끝날 때까지 — 한 번이라도 되살아나면 실패
  let revived = ''
  for (let round = 0; round < 50; round += 1) {
    const current = await state()
    for (const name of ['slow', 'slowblocked']) { const card = cardOf(current, name); if (card && card.status !== 'done') revived = `${name} ${card.status} @${round}` }
    const kept = cardOf(current, 'slowkeep')
    if (kept && kept.stale !== false) revived = `slowkeep stale @${round}`
    await new Promise((done) => setTimeout(done, 200))
  }
  rmSync(join(tmp, 'slow'), { force: true })
  check('닫기 전에 시작한 수집이 끝나도 닫은 줄이 되살아나지 않음(10초 지켜봄)', !revived, revived)
  const settled = await waitUntil((found) => ['slow', 'slowblocked'].every((name) => !cardOf(found, name) || cardOf(found, name).status === 'done'))
  check('파일 기준 다음 수집 — 그대로 done(또는 자동 보관)', /^- Status: done$/m.test(planText('slow')) && /^- Status: done$/m.test(planText('slowblocked')) && ['slow', 'slowblocked'].every((name) => !cardOf(settled, name) || cardOf(settled, name).status === 'done'))
}

main().then(() => process.exit(fail)).catch((error) => { console.error(error); process.exit(1) })
EOF
code=$?
[ "$code" = 0 ] && echo "✅ 통과"
exit "$code"
