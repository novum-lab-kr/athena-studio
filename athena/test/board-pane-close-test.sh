#!/usr/bin/env bash
# 끝난 에이전트 pane 자동 닫기 — 진짜 현황판 서버(scripts/board/server.mjs closeFinishedPanes · scripts/board/pane-close.mjs) 한 주기.
# 판정 함수는 board-auto-test.sh 가 보고 여기서는 서버가 화면에 넣는 것(pane close · 아테나 알림)을 본다. 임시 코어 사본 · 가짜 gh · 가짜 화면 CLI · 1~2분
#   닫음: 계획서가 안 끝났어도 24시간 쉼(차례 기록) · PR 머지 + 쉼 · 뒤 셸만 돌고 앞은 쉼 · 계획서는 안 끝났어도 자기 브랜치 PR 이 모두 머지(pane 여럿 한 계획서) / 안 닫음: 사용자가 봄 · 미커밋 · 앞이 일함 · PR 열림 · 남은 단계 칸 · 열린 요청 · 입력칸 초안 · 화면 못 읽음 · 닫기 직전에 초안이 생김 · 아테나 pane ·
#     백그라운드 명령이 남음(차례 기록 background — 계획서 전체 · 자기 브랜치 몫 · 닫기 직전 재확인 모두 · 명령이 끝나면 닫음) ·
#     자기 브랜치 PR 열림 · 자기 브랜치를 가리키는 빈 칸 · 자기 브랜치 PR 없음 · 브랜치를 못 읽음(떨어진 HEAD)
#
# 사용: test/board-pane-close-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/athena-board-pane-close-test.XXXXXX")" && pwd -P)"
SERVER_PID=''
BACKGROUND_PID=''
UNLINKED_PID=''
cleanup() {
  [ -n "$BACKGROUND_PID" ] && kill "$BACKGROUND_PID" 2>/dev/null
  [ -n "$UNLINKED_PID" ] && kill "$UNLINKED_PID" 2>/dev/null
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  local learn_pid
  learn_pid="$(cat "$TMP/learn-queue/.watcher.lock/pid" 2>/dev/null)"
  if [ -n "$learn_pid" ] && kill "$learn_pid" 2>/dev/null; then
    for _ in $(seq 1 20); do kill -0 "$learn_pid" 2>/dev/null || break; sleep 0.1; done
  fi
  # 끈 서버가 막 띄운 화면 CLI(p16 읽기 횟수 파일을 쓴다)가 늦게 끝날 수 있어 한 번 더
  [ "${KEEP:-0}" = 1 ] || rm -rf "$TMP" 2>/dev/null || { sleep 1; rm -rf "$TMP"; }
}
trap cleanup EXIT
athena_test_reap "$TMP"
mkdir -p "$TMP/bin" "$TMP/home"

# 가짜 gh — PR 9 는 열림, 그 밖에는 머지됨
cat > "$TMP/bin/gh" <<'SH'
#!/bin/sh
case "$*" in
  'pr view 9 '*) echo '{"state":"OPEN","baseRefName":"main","mergedAt":"","headRefOid":"abc1234"}' ;;
  'pr view '*) echo '{"state":"MERGED","baseRefName":"main","mergedAt":"2026-11-01T00:00:00Z","headRefOid":"abc1234"}' ;;
  *) echo '[]' ;;
esac
SH
chmod +x "$TMP/bin/gh"
for name in claude codex; do printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/$name"; chmod +x "$TMP/bin/$name"; done
cp "$SRC/scripts/screen-check/fake-bin/athena-studio-cli" "$TMP/bin/fake-studio-cli"
# pane 마다 다른 화면 — p14 는 입력칸에 쓰다 만 글 · p15 는 화면 읽기 실패 · 그 밖은 fixture(빈 입력칸)
cat > "$TMP/bin/athena-studio-cli" <<SH
#!/bin/sh
case "\$*" in
  'pane read p14 '*) printf '일 끝\\n────────\\n❯ 아직 안 보낸 글\\n────────\\n' ; exit 0 ;;
  'pane read p15 '*) exit 1 ;;
  # p33 — 처음 판정한 뒤(화면을 읽는 동안) 백그라운드 명령이 켜진 것으로 기록이 바뀐다
  'pane read p33 '*) printf '{"pane":"p33","state":"done","ts":%s,"background":1}\\n' "\$(date +%s)" > "$TMP/core/agent-turn/p33.json" ;;
  # p16 — 처음 읽을 땐 빈 입력칸, 닫기 직전 다시 읽으면 초안(읽은 뒤 사용자가 쓰기 시작) — 읽을 때마다 번갈아
  'pane read p16 '*)
    n=\$(( \$(cat "$TMP/p16.count" 2>/dev/null || echo 0) + 1 )); echo "\$n" > "$TMP/p16.count"
    if [ \$((n % 2)) = 1 ]; then printf '일 끝\\n────────\\n❯ \\n────────\\n'; else printf '일 끝\\n────────\\n❯ 막 쓰기 시작한 글\\n────────\\n'; fi
    exit 0 ;;
esac
exec "$TMP/bin/fake-studio-cli" "\$@"
SH
chmod +x "$TMP/bin/athena-studio-cli"

CORE="$TMP/core"
mkdir -p "$CORE"
rsync -a --exclude .git --exclude node_modules --exclude /repos --exclude /plans --exclude /issues --exclude /archive --exclude /.worktrees \
  --exclude '/.board-*' --exclude '/.requests' --exclude /athena.config.json --exclude /pack --exclude /packs --exclude /.pack-data --exclude '/.pack-data.*' --exclude /test \
  "$SRC/" "$CORE/"
mkdir -p "$CORE/issues" "$CORE/plans/task" "$CORE/testpack"
printf '{ "pack": "./testpack" }\n' > "$CORE/athena.config.json"
printf '{ "id": "acme", "name": "acme", "github": { "org": "acme" }, "repos": [ { "name": "demo", "branch": "main", "prBase": "main", "kind": "single", "agents": ["demo-fe"] }, { "name": "api", "branch": "main", "prBase": "main", "kind": "single", "agents": ["api-be"] } ] }\n' > "$CORE/testpack/pack.json"

# pane 이 쓰는 폴더 — 깨끗한 git 레포 하나 · 미커밋 레포 하나
for name in clean dirty; do
  git init -q "$TMP/$name" && git -C "$TMP/$name" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
done
echo 고침 > "$TMP/dirty/new.txt"
# 한 계획서에 pane 여럿 — pane 마다 자기 워크트리 브랜치(p17 머지 · p18 열림 · p19 머지됐지만 그 브랜치를 가리키는 빈 칸 · p20 PR 없음 · p21 떨어진 HEAD)
# 여러 레포(PR #390 리뷰) — p22 는 api 레포 워크트리인데 브랜치 이름이 demo 의 머지된 feat/multi-a 와 같다(api PR 없음) · p23 은 팩 레포가 아닌 git 레포의 같은 브랜치
mkdir -p "$CORE/repos"
for repo in demo api; do
  git init -q -b main "$TMP/main-$repo" && git -C "$TMP/main-$repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
  ln -s "$TMP/main-$repo" "$CORE/repos/$repo"
done
for name in a b c d e j; do
  git -C "$TMP/main-demo" worktree add -q -b "feat/multi-$name" "$TMP/wt-$name"
done
git -C "$TMP/main-api" worktree add -q -b feat/multi-a "$TMP/wt-f"
git init -q "$TMP/wt-g" && git -C "$TMP/wt-g" checkout -q -b feat/multi-a && git -C "$TMP/wt-g" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$TMP/wt-e" checkout -q --detach
# 치환 · 정규식 특수문자(PR #390 보안 검토) — p24 는 브랜치 이름에 $& · $1 · p1. 은 pane id 에 정규식 특수문자(. 가 p17 · p18 줄에도 맞으면 p18 의 미커밋 워크트리로 막힌다)
git -C "$TMP/main-demo" worktree add -q -b 'feat/multi-$&$1' "$TMP/wt-h"
git -C "$TMP/main-demo" worktree add -q -b feat/multi-i "$TMP/wt-i"
echo 고침 > "$TMP/wt-b/new.txt"   # 같은 계획서의 다른 pane 워크트리 미커밋 — p17 을 막지 않는다

# 계획서 — 이름 · pane · PR 번호 · Progress
plan() {
  printf '# %s\n\n## Checkpoint\n- Status: in_progress\n- Agent: demo-fe\n- Lead pane: p1\n- Work ref: /tmp · pane %s (fe)\n- PR: https://github.com/acme/demo/pull/%s\n\n### Progress\n%b\n' \
    "$1" "$2" "$3" "$4" > "$CORE/plans/task/$1.md"
}
plan 20261112-merged p6 7 '- [x] 구현'
plan 20261112-bg p7 7 '- [x] 구현\n- [ ] 후속 배포'
plan 20261112-focused p8 7 '- [x] 구현'
plan 20261112-dirty p9 7 '- [x] 구현'
plan 20261112-working p10 7 '- [x] 구현'
plan 20261112-open p11 9 '- [x] 구현'
plan 20261112-step p12 7 '- [x] 1단계\n- [ ] 2단계 전환'
plan 20261112-asked p13 7 '- [x] 구현'
plan 20261112-draft p14 7 '- [x] 구현'
plan 20261112-unread p15 7 '- [x] 구현'
plan 20261112-race p16 7 '- [x] 구현'
# 백그라운드 명령이 남은 pane(2026-12-25 — 폰 앱 빌드가 도는 pane 을 닫아 빌드가 끊겼다) — PR 은 모두 머지 · p32 는 아래 여러 pane 계획서의 자기 브랜치 몫
plan 20261225-build p31 7 '- [x] 구현'
plan 20261225-build-race p33 7 '- [x] 구현'
plan 20261225-build-killed p34 7 '- [x] 구현'
plan 20261225-build-unlinked p35 7 '- [x] 구현'
# 오래 쉰 pane(2026-12-22) — PR 이 열려 있고 단계가 남아 계획서는 안 끝났다. 차례 기록의 ts 로만 갈린다
for pane in p25 p26 p27 p28 p29 p30; do plan "20261222-rest-$pane" "$pane" 9 '- [ ] 2단계 조사'; done
mkdir -p "$CORE/agent-turn"
turn() { printf '{"pane":"%s","state":"%s","ts":%s,"background":%s}\n' "$1" "$2" "$(($(date +%s) - $3 * 3600))" "$4" > "$CORE/agent-turn/$1.json"; }
turn p25 done 25 0
turn p26 done 23 0
turn p27 asking 25 0
turn p28 done 25 1
turn p29 done 25 0
turn p30 done 25 0
turn p1 done 25 0
turn p31 done 0 1
turn p32 done 0 1
turn p33 done 0 0
# p34 — 출력 파일을 적은 기록 + 그 파일을 쥔 진짜 프로세스. 사용자가 화면에서 명령을 끄면 새 차례가 안 돌아 기록은 1 로 남는다
sleep 300 > "$TMP/p34.output" 2>&1 &
BACKGROUND_PID=$!
printf '{"pane":"p34","state":"done","ts":%s,"background":1,"background_outputs":["%s"]}\n' "$(date +%s)" "$TMP/p34.output" > "$CORE/agent-turn/p34.json"
# p35 — 도는 중에 출력 파일이 지워졌다. 프로세스는 살아 있으니 확인 못 함으로 본다
sleep 300 > "$TMP/p35.output" 2>&1 &
UNLINKED_PID=$!
rm "$TMP/p35.output"
printf '{"pane":"p35","state":"done","ts":%s,"background":1,"background_outputs":["%s"]}\n' "$(date +%s)" "$TMP/p35.output" > "$CORE/agent-turn/p35.json"
# 정식 계획서처럼 — 남은 단계 칸이 있어 계획서 전체는 안 끝났다. PR 줄은 ship.sh 모양 (<브랜치> → <base>, …) · p21 브랜치는 PR 7 줄에 있지만 HEAD 가 떨어졌다
printf '%s\n' '# 여러 pane' '' '## Checkpoint' '- Status: in_progress' '- Agent: demo-fe' '- Lead pane: p1' \
  "- Work ref: $TMP/wt-a · 🌿 feat/multi-a · pane p17 (fe)" "- Work ref: $TMP/wt-b · 🌿 feat/multi-b · pane p18 (fe)" "- Work ref: $TMP/wt-c · 🌿 feat/multi-c · pane p19 (fe)" \
  "- Work ref: $TMP/wt-d · 🌿 feat/multi-d · pane p20 (fe)" "- Work ref: $TMP/wt-e · 🌿 feat/multi-e · pane p21 (fe)" "- Work ref: $TMP/wt-f · 🌿 feat/multi-a · pane p22 (be)" "- Work ref: $TMP/wt-g · 🌿 feat/multi-a · pane p23 (be)" \
  "- Work ref: $TMP/wt-h · 🌿 feat/multi-\$&\$1 · pane p24 (fe)" "- Work ref: $TMP/wt-i · 🌿 feat/multi-i · pane p1. (fe)" "- Work ref: $TMP/wt-j · 🌿 feat/multi-j · pane p32 (fe)" \
  '- PR: https://github.com/acme/demo/pull/7 (feat/multi-a → main, draft · 2026-11-30 00:10)' \
  '- PR: https://github.com/acme/demo/pull/9 (feat/multi-b → main, draft · 2026-11-30 00:11)' \
  '- PR: https://github.com/acme/demo/pull/8 (feat/multi-c → main, draft · 2026-11-30 00:12)' \
  '- PR: https://github.com/acme/demo/pull/10 (feat/multi-e → main, draft · 2026-11-30 00:13)' \
  '- PR: https://github.com/acme/demo/pull/11 (feat/multi-$&$1 → main, draft · 2026-11-30 00:14)' \
  '- PR: https://github.com/acme/demo/pull/12 (feat/multi-i → main, draft · 2026-11-30 00:15)' \
  '- PR: https://github.com/acme/demo/pull/13 (feat/multi-j → main, draft · 2026-12-25 00:16)' \
  '' '### Progress' '- [x] 1단계 a' '- [ ] 2단계 마무리' '- [ ] feat/multi-c 후속 배포' > "$CORE/plans/task/20261130-multi.md"
(cd "$CORE" && node --input-type=module -e "
import { openRequest } from './scripts/lib/requests.mjs'
openRequest(process.cwd(), { kind: 'question', title: '물음', links: { plan: 'plans/task/20261112-asked.md' }, pane: 'p13' })
") || { echo "  ✖ 요청을 만들지 못했다"; exit 1; }

mkdir -p "$TMP/fixture"
cp "$SRC/scripts/screen-check/fixtures/studio/"* "$TMP/fixture/"
printf '일 끝\n────────\n❯ \n────────\n  ? for shortcuts\n' > "$TMP/fixture/pane_read.txt"   # 빈 Claude 입력칸
node - "$TMP/fixture/pane_list.json" "$TMP" <<'FIXTURE'
const fs = require('node:fs')
const [file, tmp] = process.argv.slice(2)
const fixture = JSON.parse(fs.readFileSync(file, 'utf8'))
const base = { ...fixture.panes[1], cwd: `${tmp}/clean`, foreground_cwd: `${tmp}/clean`, agent_status: 'idle', foreground_status: 'idle', focused: false }
const add = (id, extra) => fixture.panes.push({ ...base, id, label: `🤖 fe · feat/${id}`, ...extra })
add('p6', {})
add('p7', { agent_status: 'working', background_shells: 1 })   // 뒤 셸만 돈다 — 앞은 쉼
add('p8', { focused: true })
add('p9', { cwd: `${tmp}/dirty`, foreground_cwd: `${tmp}/dirty` })
add('p10', { agent_status: 'working', foreground_status: 'working' })
add('p11', {})
add('p12', {})
add('p13', {})
add('p14', {})
add('p15', {})
add('p16', {})
for (const id of ['p25', 'p26', 'p27', 'p28', 'p31', 'p33', 'p34', 'p35']) add(id, {})
add('p29', { cwd: `${tmp}/dirty`, foreground_cwd: `${tmp}/dirty` })
add('p30', { focused: true })
for (const [id, name] of [['p17', 'a'], ['p18', 'b'], ['p19', 'c'], ['p20', 'd'], ['p21', 'e'], ['p22', 'f'], ['p23', 'g'], ['p24', 'h'], ['p1.', 'i'], ['p32', 'j']]) add(id, { cwd: `${tmp}/wt-${name}`, foreground_cwd: `${tmp}/wt-${name}` })
fs.writeFileSync(file, JSON.stringify(fixture))
FIXTURE
SCREEN_LOG="$TMP/screen.log"
: > "$SCREEN_LOG"
PORT=$((47900 + RANDOM % 90))
# 현황판 서버를 띄운다 — $1 은 닫기 전 쉼 시간(ms)
start_server() {
(cd "$CORE" && PATH="$TMP/bin:$PATH" HOME="$TMP/home" ATHENA_LEARN_QUEUE="$TMP/learn-queue" PYTHONDONTWRITEBYTECODE=1 \
  ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p1 ATHENA_STUDIO_TAB_ID=t1 ATHENA_STUDIO_WORKSPACE_ID=w1 ATHENA_STUDIO_SOCKET=/tmp/athena-studio.sock \
  ATHENA_STUDIO_CLI="$TMP/bin/athena-studio-cli" ATHENA_STUDIO_ENDPOINT="$TMP/no-studio/daemon.json" \
  FAKE_SCREEN_FIXTURE="$TMP/fixture" FAKE_SCREEN_LOG="$SCREEN_LOG" FAKE_ATHENA="$CORE" ATHENA_BOARD_PANE_CLOSE_MS="$1" \
  ATHENA_BOARD_PORT=$PORT exec node scripts/board/server.mjs > "$TMP/server.log" 2>&1) &
SERVER_PID=$!
athena_test_guard "$SERVER_PID"
}
start_server 0
# 두 주기 — 가짜 화면은 닫아도 pane 이 목록에 남으니 두 번째 주기에도 같은 판정을 한 번 더 본다
for _ in $(seq 1 100); do
  [ "$(grep -c '끝난 pane 닫음' "$TMP/server.log" 2>/dev/null)" -ge 12 ] && break
  sleep 0.2
done
# 안 닫음을 헛통과시키지 않게 수집이 더 돌 때까지 — p16 은 수집마다 닫으려다 취소된다
cancels() { grep -c 'p16 닫기 취소' "$TMP/server.log" 2>/dev/null; }
BEFORE=$(cancels)
for _ in $(seq 1 100); do [ "$(cancels)" -ge $((BEFORE + 2)) ] && break; sleep 0.2; done

node - "$TMP" "$CORE" <<'EOF'
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const [tmp, core] = process.argv.slice(2)
let fail = 0
const check = (name, ok, detail = '') => { console.log(`  ${ok ? '✔' : '✖'} ${name}`); if (!ok) { fail = 1; if (detail) console.log(`      ${detail}`) } }
const read = (path) => { try { return readFileSync(path, 'utf8') } catch { return '' } }
const log = read(join(tmp, 'server.log'))
const calls = read(join(tmp, 'screen.log')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((args) => args[0] === '@studio')
const closed = new Set(calls.filter((args) => args[1] === 'pane' && args[2] === 'close').map((args) => args[3]))
check('PR 머지 + 쉼 → 닫음(scripts/screen pane close)', closed.has('p6'), log)
check('뒤 셸만 돌고 앞은 쉼(foreground_status idle) → 닫음 · 일반 빈 칸은 막지 않는다', closed.has('p7'), log)
for (const [pane, why] of [['p8', '사용자가 봄'], ['p9', '미커밋 변경'], ['p10', '앞이 일함'], ['p11', 'PR 열림'], ['p12', '남은 단계 칸'], ['p13', '열린 요청'], ['p14', '입력칸에 보내지 않은 글'], ['p15', '화면을 못 읽음'], ['p16', '닫기 직전 다시 보니 입력칸에 글'], ['p1', '아테나 pane'], ['p2', '일하는 pane']]) {
  check(`${why} → 안 닫음(${pane})`, !closed.has(pane), [...closed].join(' '))
}
const notes = calls.filter((args) => args[1] === 'pane' && args[2] === 'run' && String(args[4]).includes('🚪'))
check('닫은 pane 알림을 아테나 pane 에 넣지 않는다(할 일 없는 알림)', notes.length === 0, JSON.stringify(notes))
check('닫은 것은 묶인 계획서 Checkpoint 에 한 줄(- Pane closed:)', /^- Pane closed: p6 — 맡은 일이 끝남\(.+\)$/m.test(read(join(core, 'plans/task/20261112-merged.md'))), read(join(core, 'plans/task/20261112-merged.md')))
check('계획서는 안 끝났어도 자기 브랜치 PR 이 모두 머지 → 그 pane 만 닫음(p17 · 다른 pane 워크트리의 미커밋은 막지 않는다)', closed.has('p17'), log)
for (const [pane, why] of [['p18', '자기 브랜치 PR 열림'], ['p19', '자기 브랜치를 가리키는 빈 칸'], ['p20', '자기 브랜치 PR 없음 — 계획서 전체 기준'], ['p21', '브랜치를 못 읽음(떨어진 HEAD)'], ['p22', '다른 레포의 같은 이름 브랜치만 머지 — 자기 레포 PR 없음'], ['p23', '팩 레포가 아닌 워크트리 — 레포 모름']]) {
  check(`${why} → 안 닫음(${pane})`, !closed.has(pane), [...closed].join(' '))
}
check('자기 브랜치로 닫은 것도 Checkpoint 에 한 줄', /^- Pane closed: p17 — 자기 브랜치 feat\/multi-a PR 머지됨\(.+\)$/m.test(read(join(core, 'plans/task/20261130-multi.md'))), read(join(core, 'plans/task/20261130-multi.md')))
check('브랜치 이름에 $& · $1 이 있어도 Pane closed 줄에 그 이름 그대로(p24)', closed.has('p24') && read(join(core, 'plans/task/20261130-multi.md')).split('\n').some((line) => /^- Pane closed: p24 — 자기 브랜치 /.test(line) && line.includes('자기 브랜치 feat/multi-$&$1 PR 머지됨(')), read(join(core, 'plans/task/20261130-multi.md')))
check('pane id 의 정규식 특수문자가 다른 pane 의 Work ref 줄에 맞지 않는다(p1. — p18 미커밋 워크트리로 막히지 않음)', closed.has('p1.'), [...closed].join(' '))
check('계획서가 안 끝났어도 24시간 쉰 pane 은 닫고 Checkpoint 에 한 줄(p25)', closed.has('p25') && /^- Pane closed: p25 — 24시간 쉼\(.+\)$/m.test(read(join(core, 'plans/task/20261222-rest-p25.md'))), log)
for (const [pane, why] of [['p26', '23시간 쉼'], ['p27', '차례가 물음으로 멈춤'], ['p28', '백그라운드 명령이 남음'], ['p29', '24시간 쉬었지만 미커밋'], ['p30', '24시간 쉬었지만 사용자가 봄'], ['p11', '차례 기록 없음'], ['p1', '24시간 쉰 아테나 pane']]) {
  check(`${why} → 안 닫음(${pane})`, !closed.has(pane), [...closed].join(' '))
}
for (const [pane, why] of [['p31', '맡은 일은 끝났지만 백그라운드 명령이 남음'], ['p32', '자기 브랜치 몫은 끝났지만 백그라운드 명령이 남음'], ['p33', '닫기 직전 다시 보니 백그라운드 명령이 켜짐'], ['p34', '백그라운드 명령의 출력 파일을 쥔 프로세스가 있음'], ['p35', '도는 중에 출력 파일이 지워져 확인 못 함']]) {
  check(`${why} → 안 닫음(${pane})`, !closed.has(pane), [...closed].join(' '))
}
check('닫기 직전 재확인이 백그라운드 명령을 본다(p33 — 취소 기록)', /p33 닫기 취소.*background/.test(log), log)
check('닫기 직전에 다시 본다(p16 — 취소 기록)', /닫기 취소/.test(log) && log.includes('p16'), log)
check('pane 안 프로그램을 끄는 키는 넣지 않는다(C-c 없음)', !calls.some((args) => args[2] === 'send-keys'), JSON.stringify(calls.filter((args) => args[2] === 'send-keys')))
process.exit(fail)
EOF
FAIL=$?

# 명령이 끝나면 쉼을 처음부터 다시 센 뒤 닫는다 — 쉼 시간을 0 보다 크게 주고 새로 띄운다.
# 수집 한 바퀴가 쉼 시간보다 길면 일찍 닫는 회귀를 못 잡는다 — 볼 pane 만 남겨 바퀴를 줄인다(맥이 바쁠 때 전체 pane 으로 11초 · 2026-12-25 실측)
REST_SECS=15
kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null
node -e "
const fs = require('node:fs')
const [file] = process.argv.slice(1)
const fixture = JSON.parse(fs.readFileSync(file, 'utf8'))
fixture.panes = fixture.panes.filter((pane) => ['p1', 'p6', 'p31', 'p32', 'p34'].includes(pane.id))
fs.writeFileSync(file, JSON.stringify(fixture))
" "$TMP/fixture/pane_list.json"
: > "$TMP/server.log"
start_server $((REST_SECS * 1000))
closed_after() { grep -q "🚪 끝난 pane 닫음 $1 " "$TMP/server.log"; }
result() { if [ "$2" = 1 ]; then echo "  ✔ $1"; else echo "  ✖ $1"; FAIL=1; fi; }
# p6(백그라운드 없음)이 닫혔으면 다른 pane 도 쉼 시간을 넘긴 것이다
for _ in $(seq 1 300); do closed_after p6 && break; sleep 0.2; done
closed_after p6 && passed=1 || passed=0
result "쉼 시간을 채운 pane 은 닫음(p6)" "$passed"
for pane in p31 p32 p34; do
  closed_after "$pane" && passed=0 || passed=1
  result "쉼 시간을 넘겨도 백그라운드 명령이 도는 동안 → 안 닫음($pane)" "$passed"
done
# p31 · p32 는 새 차례가 끝나며 background 0 · p34 는 기록은 1 그대로고 프로세스만 끝난다(사용자가 화면에서 끔)
ENDED=$(date +%s)
turn p31 done 0 0
turn p32 done 0 0
kill "$BACKGROUND_PID" 2>/dev/null; wait "$BACKGROUND_PID" 2>/dev/null
BACKGROUND_PID=''
early=''
while [ $(($(date +%s) - ENDED)) -lt $((REST_SECS - 1)) ]; do
  for pane in p31 p32 p34; do closed_after "$pane" && early="$early $pane"; done
  sleep 0.2
done
for _ in $(seq 1 200); do closed_after p31 && closed_after p32 && closed_after p34 && break; sleep 0.2; done
for pane in p31 p32 p34; do
  case "$early " in *" $pane "*) passed=0 ;; *) passed=1 ;; esac
  result "명령이 끝난 뒤 새 쉼 시간이 차기 전 → 안 닫음($pane)" "$passed"
  closed_after "$pane" && passed=1 || passed=0
  result "새 쉼 시간이 찬 뒤 → 닫음($pane)" "$passed"
done
echo
exit "$FAIL"
