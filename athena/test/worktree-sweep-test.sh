#!/usr/bin/env bash
# 워크트리 자리 훑기 시험 — scripts/board/worktree-sweep.mjs · server.mjs sweepWorktrees.
# 2026-12-25 — 계획서 Work ref 에 없거나 첫 시도 때 pane 이 열려 있던 워크트리가 머지된 뒤에도 쌓였다(정리는 계획서 자동 완료 · 보관 때 한 번뿐이었다).
# 진짜 현황판 서버를 임시 코어 사본 · 임시 레포 · 가짜 gh · 가짜 화면 CLI · 가짜 lsof 로 띄워 지움 · 남김을 본다 · 약 1분. 진짜 워크트리는 건드리지 않는다
#
# 사용: test/worktree-sweep-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/athena-worktree-sweep-test.XXXXXX")" && pwd -P)"
SERVER_PID=''
cleanup() {
  [ -n "$SERVER_PID" ] && { kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; }
  [ "${KEEP:-0}" = 1 ] || rm -rf "$TMP"
}
trap cleanup EXIT
athena_test_reap "$TMP"
REAL_LSOF="$(command -v lsof || true)"
mkdir -p "$TMP/bin" "$TMP/home" "$TMP/fixture"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t GIT_CONFIG_NOSYSTEM=1
g() { HOME="$TMP/home" git -C "$@" >/dev/null 2>&1; }

printf '#!/bin/sh\necho "[]"\n' > "$TMP/bin/gh"
for name in claude codex; do printf '#!/bin/sh\nexit 1\n' > "$TMP/bin/$name"; done
# 가짜 lsof — 파일에 적힌 경로를 연 것으로 답한다. 파일이 없으면 실패(못 읽음)
printf '#!/bin/sh\ncat "%s/lsof.txt" 2>/dev/null\n' "$TMP" > "$TMP/bin/lsof"
chmod +x "$TMP/bin/"*
cp "$SRC/scripts/screen-check/fake-bin/athena-studio-cli" "$TMP/bin/"
cp "$SRC/scripts/screen-check/fixtures/studio/"* "$TMP/fixture/"

CORE="$TMP/core"
mkdir -p "$CORE"
rsync -a --exclude .git --exclude node_modules --exclude /repos --exclude /plans --exclude /issues --exclude /archive --exclude /.worktrees \
  --exclude '/.board-*' --exclude '/.requests' --exclude /athena.config.json --exclude /pack --exclude /packs --exclude /.pack-data --exclude '/.pack-data.*' --exclude /test \
  "$SRC/" "$CORE/"
mkdir -p "$CORE/issues" "$CORE/plans/task" "$CORE/testpack" "$CORE/repos" "$CORE/.worktrees/demo" "$CORE/state/full-verify"
printf '{ "pack": "./testpack" }\n' > "$CORE/athena.config.json"
printf '{ "id": "acme", "name": "acme", "github": { "org": "acme" }, "repos": [ { "name": "demo", "branch": "main", "prBase": "main", "kind": "single", "agents": ["demo-fe"] } ] }\n' > "$CORE/testpack/pack.json"

# 원격(bare) · 메인 체크아웃
REPO="$CORE/repos/demo"; WT="$CORE/.worktrees/demo"
HOME="$TMP/home" git init -q --bare -b main "$TMP/origin.git"
HOME="$TMP/home" git clone -q "$TMP/origin.git" "$REPO" 2>/dev/null
printf 'node_modules\n.env\n.shots\nios\n*.local\n' > "$REPO/.gitignore"
seq 1 60 > "$REPO/long.txt"
for block in 1 2; do printf 'a\nb\nc\nvalue\nd\ne\nf\n'; done > "$REPO/twin.txt"
g "$REPO" add . && g "$REPO" commit -qm init && g "$REPO" push -q origin main

wt() { # wt <이름> [파일] [내용] — 브랜치를 따 파일 하나를 바꿔 커밋
  g "$REPO" worktree add -q -b "feat/$1" "$WT/$1" origin/main
  printf '%s\n' "${3:-$1}" > "$WT/$1/${2:-$1.txt}"
  g "$WT/$1" add . && g "$WT/$1" commit -qm "$1"
}
squash() { # squash <이름> — main 에 합쳐 push(작업 브랜치는 push 하지 않는다)
  g "$REPO" merge -q --squash "feat/$1" && g "$REPO" commit -qm "squash $1" && g "$REPO" push -q origin main
}
old() { # old <워크트리 폴더> — 이틀 전에 만들고 그 뒤 HEAD 가 안 움직인 것으로
  local dir; dir="$(HOME="$TMP/home" git -C "$1" rev-parse --absolute-git-dir)"
  touch -t "$(node -e 'const d=new Date(Date.now()-2*864e5);const p=(n)=>String(n).padStart(2,"0");console.log(`${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`)')" "$dir/HEAD" "$dir/commondir" "$dir/logs/HEAD"
}
# 지울 것
for name in unlisted paneclosed; do wt "$name"; squash "$name"; old "$WT/$name"; done
#   머지 뒤 main 이 같은 파일을 또 바꿈(파일 비교로는 안 잡힌다) — 커밋 둘을 squash
wt changed long.txt "$(seq 1 59; echo sixty)"; printf 'more\n' > "$WT/changed/more.txt"; g "$WT/changed" add . ; g "$WT/changed" commit -qm more; squash changed
sed -i.bak 's/^1$/one/' "$REPO/long.txt" && rm -f "$REPO/long.txt.bak"; g "$REPO" commit -qam later; g "$REPO" push -q origin main; old "$WT/changed"
#   다시 만들 수 있는 무시 파일 · 메인 체크아웃에 같은 내용이 있는 무시 파일
wt rebuildable; squash rebuildable; mkdir -p "$WT/rebuildable/node_modules/pkg"; echo x > "$WT/rebuildable/node_modules/pkg/index.js"
echo same > "$REPO/copy.local"; echo same > "$WT/rebuildable/copy.local"
ln -s "$TMP/shared.env" "$REPO/link.local"; ln -s "$TMP/shared.env" "$WT/rebuildable/link.local"
head -c 100000 /dev/zero > "$REPO/big.local"; cp "$REPO/big.local" "$WT/rebuildable/big.local"; old "$WT/rebuildable"
#   끝난 계획서만 가리킴
wt doneplan; squash doneplan; old "$WT/doneplan"
# 남길 것
wt fresh; squash fresh
g "$REPO" worktree add -q -b feat/nocommit "$WT/nocommit" origin/main
wt unmerged; old "$WT/unmerged"
wt dirty; squash dirty; echo x >> "$WT/dirty/dirty.txt"; old "$WT/dirty"
for name in envfile shots native used planpath planbranch plandot skipped assumed linkonly otherlink bigtail noreflog; do wt "$name"; squash "$name"; old "$WT/$name"; done
for name in skipped assumed; do echo local >> "$WT/$name/long.txt"; done
g "$WT/skipped" update-index --skip-worktree long.txt; g "$WT/assumed" update-index --assume-unchanged long.txt
echo 'KEY=fake' > "$WT/envfile/.env"
ln -s "$TMP/shared.env" "$WT/linkonly/.env"; ln -s "$TMP/other.env" "$WT/otherlink/link.local"
{ head -c 99999 /dev/zero; printf x; } > "$WT/bigtail/big.local"
rm -f "$(HOME="$TMP/home" git -C "$WT/noreflog" rev-parse --absolute-git-dir)/logs/HEAD"
mkdir -p "$WT/shots/.shots" "$WT/native/ios"; echo x > "$WT/shots/.shots/a.png"; echo x > "$WT/native/ios/Podfile"
#   squash 와 공백만 다르면 같은 변경이 아니다(커밋 둘 — 하나면 git cherry 가 공백을 무시하고 먼저 반영됨으로 본다)
wt spaces space.txt 'a  b'; echo two > "$WT/spaces/two.txt"; g "$WT/spaces" add .; g "$WT/spaces" commit -qm two
printf 'a b\n' > "$REPO/space.txt"; echo two > "$REPO/two.txt"; g "$REPO" add .; g "$REPO" commit -qm spaces; g "$REPO" push -q origin main; old "$WT/spaces"
#   같은 블록이 두 번 있는 파일 — 브랜치는 첫 블록, main 은 둘째 블록을 같은 내용으로 고침(patch-id 가 같다)
g "$REPO" worktree add -q -b feat/twin "$WT/twin" origin/main
for value in half done; do awk -v value="$value" 'NR==4{$0=value}1' "$WT/twin/twin.txt" > "$TMP/twin.new"; cp "$TMP/twin.new" "$WT/twin/twin.txt"; g "$WT/twin" commit -qam "$value"; done
awk 'NR==11{$0="done"}1' "$REPO/twin.txt" > "$TMP/twin.new"; cp "$TMP/twin.new" "$REPO/twin.txt"; g "$REPO" commit -qam twin; g "$REPO" push -q origin main; old "$WT/twin"
#   자리 밖 — 매일 검증용
g "$REPO" worktree add -q --detach "$CORE/state/full-verify/demo-daily" origin/main; old "$CORE/state/full-verify/demo-daily"
#   git 워크트리가 아닌 폴더
mkdir -p "$WT/_captures"; echo x > "$WT/_captures/a.png"

plan() { # plan <이름> <Status> <Checkpoint 줄>
  printf '# %s\n\n## Checkpoint\n- Status: %s\n- Agent: demo-fe\n- Issue: 없음\n%b\n\n### Progress\n- [ ] 1단계\n' "$1" "$2" "$3" > "$CORE/plans/task/$1.md"
}
plan 20261225-path ready_for_review "- Work ref: $WT/planpath · 🌿 feat/other"
plan 20261225-branch in_progress "- Work ref: 메인 체크아웃 · 🌿 feat/planbranch"
plan 20261225-dot in_progress "- 메모: 이어서 쓸 곳은 $WT/plandot."
plan 20261225-prefix in_progress "- Work ref: $WT/unlisted-2 · $WT/unlisted.2 · 🌿 feat/unlisted-2"
printf '# done\n\n## Checkpoint\n- Status: done\n- Agent: demo-fe\n- Issue: 없음\n\n## 메모\n%s\n' "$WT/doneplan" > "$CORE/plans/task/20261225-done.md"
# 첫 시도(계획서 자동 완료 때) — 사람이 연 셸 pane 이 폴더를 쓰는 중이라 남는다
HEAD7="$(HOME="$TMP/home" git -C "$WT/paneclosed" rev-parse --short=7 HEAD)"
printf '# pane\n\n## Checkpoint\n- Status: in_progress\n- Agent: demo-fe\n- Issue: 없음\n- Work ref: %s · 🌿 feat/paneclosed\n- Auto merge: demo feat/paneclosed @%s · 머지됨 — squash → main @def5678(PR 없음) · 2026-12-20 10:05\n\n### Progress\n- [x] 구현\n\n## Commits\n- 2026-12-20 10:00 · demo · 🌿 feat/paneclosed · `%s` — fix: 시험 · 검증 통과\n' \
  "$WT/paneclosed" "$HEAD7" "$HEAD7" > "$CORE/plans/task/20261225-pane.md"

panes() { # panes [쓰는 폴더] — 그 폴더를 쓰는 셸 pane p9 를 더하거나 뺀다
  node - "$TMP/fixture/pane_list.json" "${1:-}" <<'FIXTURE'
const fs = require('node:fs')
const [file, cwd] = process.argv.slice(2)
const fixture = JSON.parse(fs.readFileSync(file, 'utf8'))
fixture.panes = fixture.panes.filter((pane) => pane.id !== 'p9')
if (cwd) fixture.panes.push({ ...fixture.panes[0], id: 'p9', label: 'zsh', agent: null, agent_status: null, cwd, foreground_cwd: cwd })
fs.writeFileSync(`${file}.tmp`, JSON.stringify(fixture))
fs.renameSync(`${file}.tmp`, file)
FIXTURE
}
panes "$WT/paneclosed"
# lsof 는 아직 못 읽는 상태(파일 없음) — 이때는 하나도 지우면 안 된다
: > "$TMP/screen.log"
PORT="$(athena_test_free_port)"
(cd "$CORE" && PATH="$TMP/bin:$PATH" HOME="$TMP/home" ATHENA_LEARN_QUEUE="$TMP/learn-queue" PYTHONDONTWRITEBYTECODE=1 \
  ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p1 ATHENA_STUDIO_TAB_ID=t1 ATHENA_STUDIO_WORKSPACE_ID=w1 ATHENA_STUDIO_SOCKET=/tmp/athena-studio.sock \
  ATHENA_STUDIO_CLI="$TMP/bin/athena-studio-cli" ATHENA_STUDIO_ENDPOINT="$TMP/no-studio/daemon.json" \
  FAKE_SCREEN_FIXTURE="$TMP/fixture" FAKE_SCREEN_LOG="$TMP/screen.log" FAKE_ATHENA="$CORE" ATHENA_WORKTREE_SWEEP_MS=500 \
  ATHENA_BOARD_PORT=$PORT exec node scripts/board/server.mjs > "$TMP/server.log" 2>&1) &
SERVER_PID=$!
athena_test_guard "$SERVER_PID"

fail=0
check() { if [ "$2" = 0 ]; then echo "  ✔ $1"; else echo "  ✖ $1"; fail=1; fi; }
gone() { [ ! -e "$WT/$1" ]; }
STATE="$CORE/.board-worktree-sweep.json"
why() { # why <폴더> <이유에 든 글>
  node -e 'const {readFileSync}=require("node:fs");const [file,path,word]=process.argv.slice(1);let s;try{s=JSON.parse(readFileSync(file,"utf8"))}catch{process.exit(1)}const row=s.kept.find((kept)=>kept.path===path);if(!row?.reason.includes(word)){console.log("      이유: "+(row?.reason??"기록 없음"));process.exit(1)}' "$STATE" "$1" "$2"
}
# 되면 바로 넘어간다 — 한도는 맥이 바쁠 때(시험 여럿이 함께 돌 때)를 위한 것
until_ok() { local deadline=$((SECONDS + 120)); while [ "$SECONDS" -lt "$deadline" ]; do "$@" >/dev/null 2>&1 && return 0; sleep 0.2; done; return 1; }

echo '── 쓰는 프로그램을 못 읽을 때'
until_ok why "$WT/unlisted" '프로그램'
why "$WT/unlisted" '프로그램'; check '열린 파일 목록을 못 읽으면 남기고 이유를 적음' $?
[ -e "$WT/rebuildable" ]; check '그동안 아무것도 지우지 않음' $?
until_ok grep -rqs 'Worktree cleanup: .*paneclosed 남김 — pane p9' "$CORE/plans" "$CORE/archive"
grep -rqs 'Worktree cleanup: .*paneclosed 남김 — pane p9' "$CORE/plans" "$CORE/archive"; check '첫 시도 — 계획서 자동 완료 때 pane 이 쓰는 중이라 남음' $?

echo '── 훑기'
printf 'p1\nn/somewhere\np2\nfcwd\nn%s\n' "$WT/used/sub" > "$TMP/lsof.new"; mv "$TMP/lsof.new" "$TMP/lsof.txt"
for name in unlisted changed rebuildable doneplan; do until_ok gone "$name" || break; done
gone unlisted; check '계획서 Work ref 에 없는 머지된 워크트리를 지움' $?
gone changed; check '머지 뒤 main 이 같은 파일을 또 바꿔도 지움' $?
gone rebuildable; check '무시 파일이 다시 만들 수 있는 것 · 메인 체크아웃과 같은 것뿐이면 지움' $?
gone doneplan; check '끝난 계획서만 가리키면 지움' $?
g "$REPO" rev-parse --verify feat/unlisted; check '브랜치는 그대로' $?
until_ok why "$WT/paneclosed" 'pane p9'
why "$WT/paneclosed" 'pane p9'; check 'pane 이 쓰는 중이면 남김' $?
[ -e "$WT/paneclosed" ]; check 'pane 이 열려 있는 동안 폴더 그대로' $?
panes
until_ok gone paneclosed
gone paneclosed; check 'pane 을 닫은 뒤 다음 훑기에서 지움' $?

echo '── 남길 조건'
keep() { [ -e "$WT/$1" ] && why "$WT/$1" "$2"; check "$3" $?; }
keep fresh '24시간' '만든 지 24시간이 안 됨'
keep nocommit '24시간' '방금 만들어 커밋이 없음(main 과 같음)'
keep unmerged '반영되지' 'main 에 반영 안 됨'
keep spaces '반영되지' 'main 과 공백만 다름'
keep dirty '커밋하지 않은' '커밋하지 않은 변경'
keep twin '반영되지' 'main 이 같은 모양의 다른 블록을 고침'
keep linkonly '.env' '무시된 링크 — 메인 체크아웃에 없음'
keep otherlink 'link.local' '무시된 링크 — 메인 체크아웃과 가리키는 곳이 다름'
keep bigtail 'big.local' '크기만 같고 끝이 다른 큰 무시 파일'
keep noreflog '확인하지 못해' 'reflog 가 없어 마지막 커밋 때를 모름'
keep envfile '.env' '다시 만들 수 없는 무시 파일 — .env'
keep shots '.shots' '다시 만들 수 없는 무시 파일 — .shots 캡처'
keep native 'ios' '모르는 무시 폴더'
keep used '프로그램' '프로그램이 쓰는 중'
keep planpath '20261225-path' '안 끝난 계획서가 경로로 가리킴'
keep plandot '20261225-dot' '안 끝난 계획서가 가리킴 — 경로 뒤에 마침표'
keep skipped 'long.txt' '변경을 숨긴 파일 — skip-worktree'
keep assumed 'long.txt' '변경을 숨긴 파일 — assume-unchanged'
keep planbranch '20261225-branch' '안 끝난 계획서가 브랜치로 가리킴'
[ -e "$CORE/state/full-verify/demo-daily" ]; check '매일 검증용 워크트리는 훑지 않음' $?
[ -e "$WT/_captures/a.png" ]; check 'git 워크트리가 아닌 폴더는 그대로' $?
! grep -q 'KEY=fake' "$STATE" "$TMP/server.log" 2>/dev/null; check '무시 파일 내용은 기록에 없음' $?
curl -s "http://127.0.0.1:$PORT/api/state" -o /dev/null; check '현황판이 살아 있음' $?

echo '── 지우기 직전 · 계획서 폴더 없음'
kill "$SERVER_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null; SERVER_PID=''
g "$REPO" worktree add -q --detach "$WT/late" origin/main; g "$REPO" worktree add -q --detach "$WT/noplans" origin/main; old "$WT/noplans"
HOME="$TMP/home" node --input-type=module -e '
  import { execFileSync } from "node:child_process"
  const { cleanupWorktree } = await import(process.argv[1])
  const path = process.argv[2]
  const guard = async () => { execFileSync("git", ["-C", path, "commit", "-q", "--allow-empty", "-m", "late"]); return "" }
  const result = await cleanupWorktree({ path, repoOf: () => ({ prBase: "main", direct: false }), requireMerged: true, fetchBase: false, guard })
  process.exit(result.state === "kept" && result.reason.includes("HEAD") ? 0 : 1)' "$SRC/scripts/board/worktree-cleanup.mjs" "$WT/late" && [ -e "$WT/late" ]
check '판정하는 사이 떨어진 HEAD 에 커밋이 생기면 남김' $?
PATH="$TMP/bin:$PATH" HOME="$TMP/home" node --input-type=module -e '
  const { createWorktreeSweep } = await import(process.argv[1])
  const [, , roots, repo, plansDir, stateFile] = process.argv
  await createWorktreeSweep({ roots: [roots], repoDirs: () => [repo], repoOf: () => ({ prBase: "main", direct: false }), plansDir, stateFile, readPanes: async () => [], stamp: () => "", canRun: () => true }).tick()' \
  "$SRC/scripts/board/worktree-sweep.mjs" "$WT" "$REPO" "$TMP/no-plans" "$TMP/no-plans.json"
STATE="$TMP/no-plans.json"; keep noplans '계획서 폴더' '계획서 폴더가 없으면 남김'

echo '── 판정하는 사이 바뀜 · 원격을 못 받음 · 메인 쪽 링크'
OTHER="$TMP/other"; mkdir -p "$OTHER/plans/task" "$OTHER/switch" "$OTHER/offline" "$OTHER/alias"
printf '# later\n\n## Checkpoint\n- Status: in_progress\n- Work ref: 메인 체크아웃 · 🌿 feat/later\n' > "$OTHER/plans/task/20261225-later.md"
once() { # once <자리> <레포> [워크트리 새브랜치 old|now] — 한 바퀴. 뒤 셋을 주면 pane 목록을 읽을 때 브랜치를 바꾼다
  STATE="$OTHER/$1.json"; rm -f "$STATE"
  PATH="$TMP/bin:$PATH" HOME="$TMP/home" node --input-type=module -e '
    import { execFileSync } from "node:child_process"
    import { utimesSync } from "node:fs"
    const { createWorktreeSweep } = await import(process.argv[1])
    const [, , root, repo, plansDir, stateFile, path, branch, when] = process.argv
    const git = (...args) => execFileSync("git", ["-C", path, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
    const readPanes = async () => {
      if (path) {
        git("switch", branch)
        const old = new Date(Date.now() - 2 * 864e5)
        if (when === "old") for (const name of ["HEAD", "commondir", "logs/HEAD"]) utimesSync(`${git("rev-parse", "--absolute-git-dir")}/${name}`, old, old)
      }
      return []
    }
    await createWorktreeSweep({ roots: [root], repoDirs: () => [repo], repoOf: () => ({ prBase: "main", direct: false }), plansDir, stateFile, readPanes, stamp: () => "", canRun: () => true }).tick()' \
    "$SRC/scripts/board/worktree-sweep.mjs" "$OTHER/$1" "$2" "$OTHER/plans" "$STATE" "${@:3}"
}
WT="$OTHER/switch"
g "$REPO" branch feat/later origin/main; g "$REPO" branch feat/plain origin/main
g "$REPO" worktree add -q -b feat/before "$WT/planned" origin/main; old "$WT/planned"
once switch "$REPO" "$WT/planned" feat/later old
keep planned '20261225-later' '판정하는 사이 안 끝난 계획서의 브랜치로 바뀜'
g "$REPO" worktree remove --force "$WT/planned"
g "$REPO" worktree add -q "$WT/moved" feat/before; old "$WT/moved"
once switch "$REPO" "$WT/moved" feat/plain now
keep moved '24시간' '판정하는 사이 HEAD 가 움직임'

WT="$OTHER/offline"
HOME="$TMP/home" git clone -q "$TMP/origin.git" "$TMP/offline-main" 2>/dev/null
g "$TMP/offline-main" worktree add -q -b feat/offline "$WT/merged" origin/main; old "$WT/merged"
g "$TMP/offline-main" remote set-url origin "$TMP/none.git"
once offline "$TMP/offline-main"
keep merged '원격 기준 브랜치' '원격 main 을 새로 못 받으면 남김'
g "$TMP/offline-main" remote set-url origin "$TMP/origin.git"
once offline "$TMP/offline-main"
gone merged; check '원격을 다시 받으면 지움' $?

#   추적 범위가 다른 브랜치뿐인 레포 — 합친 뒤 원격 main 을 되돌림. 로컬 origin/main 은 합친 판 그대로다
WT="$OTHER/narrow"; mkdir -p "$WT"
HOME="$TMP/home" git clone -q --bare "$TMP/origin.git" "$TMP/narrow.git"
HOME="$TMP/home" git clone -q "$TMP/narrow.git" "$TMP/narrow-main" 2>/dev/null
BEFORE="$(HOME="$TMP/home" git -C "$TMP/narrow-main" rev-parse origin/main)"
g "$TMP/narrow-main" worktree add -q -b feat/narrow "$WT/reverted" origin/main
echo one > "$WT/reverted/narrow.txt"; g "$WT/reverted" add narrow.txt; g "$WT/reverted" commit -qm narrow
g "$WT/reverted" push -q origin HEAD:main HEAD:refs/heads/feat/narrow; old "$WT/reverted"
g "$TMP/narrow-main" config remote.origin.fetch '+refs/heads/other:refs/remotes/origin/other'
g "$TMP/narrow.git" update-ref refs/heads/main "$BEFORE"
once narrow "$TMP/narrow-main"
keep reverted '반영되지' '추적 범위를 좁힌 레포 — 원격 main 을 되돌렸으면 남김'

WT="$OTHER/alias"
mkdir -p "$REPO/cfg"; echo x > "$REPO/cfg/base.txt"; g "$REPO" add cfg; g "$REPO" commit -qm cfg; g "$REPO" push -q origin main
g "$REPO" worktree add -q -b feat/alias "$WT/only" origin/main; echo mine > "$WT/only/cfg/dev.local"; old "$WT/only"
rm -rf "$REPO/cfg"; ln -s "$WT/only/cfg" "$REPO/cfg"
once alias "$REPO"
keep only 'cfg/dev.local' '메인 체크아웃 쪽이 이 워크트리를 가리키는 링크면 사본이 아님'

if [ -n "$REAL_LSOF" ]; then
  echo '── 진짜 lsof'
  mkdir -p "$TMP/한글 폴더"
  (cd "$TMP/한글 폴더" && exec sleep 30) & SLEEP_PID=$!
  sleep 0.3
  PATH="$(dirname "$REAL_LSOF"):$PATH" node --input-type=module -e '
    const { openPaths, usesDir } = await import(process.argv[1])
    const paths = await openPaths()
    process.exit(paths && usesDir(paths, process.argv[2]) && !usesDir(paths, process.argv[2] + "-2") ? 0 : 1)' "$SRC/scripts/board/worktree-sweep.mjs" "$TMP/한글 폴더" 2>/dev/null
  check '한글 경로를 작업 폴더로 쓰는 프로그램을 찾음' $?
  kill "$SLEEP_PID" 2>/dev/null; wait "$SLEEP_PID" 2>/dev/null
fi
[ "$fail" = 0 ] || { echo '── 서버 로그 끝'; tail -15 "$TMP/server.log"; [ -f "$STATE" ] && head -c 4000 "$STATE"; }
exit "$fail"
