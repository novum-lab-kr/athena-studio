#!/usr/bin/env bash
# 무거운 명령 줄서기(scripts/heavy.sh) 자리 시험 — 자리 2개가 동시에 잡히는지 · 셋째는 기다리는지 · 여유 부족 · 부하 높음 · 부하 못 읽음이면 둘째를 안 잡는지 ·
# 기본값(3자리 · 둘째 이후 여유 30%) · expo start 개발 서버 판정 · 낡은 잠금 정리 · SLOTS=1 이면 예전처럼 하나 · 임시 잠금 경로(ATHENA_HEAVY_LOCK) · 가짜 memory_pressure · 몇 초
#
# 사용: test/heavy-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/athena-heavy-test.XXXXXX")"

# 인자로 받은 pid 들과 그 자손 — 신호를 보내기 전에 모아 둔다(heavy.sh 가 먼저 죽으면 자손은 launchd 아래로 옮겨 가 못 찾는다)
tree_of() {
  ps -axo pid=,ppid= | awk -v roots=" $* " '{parent[$1]=$2} END{for (pid in parent) {node=pid; while ((node in parent) && node > 1) {if (index(roots, " " node " ")) {print pid; break} node=parent[node]}}}'
}
# 띄운 일을 자손까지 끄고 끝날 때까지 기다린다(2026-11-09 — 고정 sleep 1 대신 wait <pid>). 서브셸은 heavy.sh 를 exec 해 그 pid 가 곧 heavy.sh 다.
# 명령을 돌리는 중인 heavy.sh 는 TERM 을 받아도 앞쪽 감시 sleep 5 가 끝나야 trap 이 돈다 — 그래서 heavy.sh 만 끄고 1초 뒤 KILL 하면
# 자식(가짜 개발 서버 node)이 정리되지 않고 포트를 연 채 남아 쌓였다(2026-12-08 · 600개 넘게). 자손을 먼저 모아 같이 끈다 — 최대 1초 기다려 남으면 KILL 하고 거둔다
stop_bg() {
  local jobs_now pids pid alive _; jobs_now="$(jobs -p)"; [ -n "$jobs_now" ] || return 0
  pids="$(tree_of $jobs_now)"
  kill $pids 2>/dev/null
  for _ in $(seq 1 20); do
    alive=""; for pid in $pids; do kill -0 "$pid" 2>/dev/null && alive=1; done
    [ -n "$alive" ] || break; sleep 0.05
  done
  [ -z "$alive" ] || kill -9 $pids 2>/dev/null
  wait $jobs_now 2>/dev/null; return 0
}
# $TMP 의 파일(로그 · 작업 폴더)을 쥔 프로세스 끄기 — 띄운 것은 모두 출력을 $TMP 로 받으니 이 시험이 띄운 것만 걸린다
sweep_tmp() {
  local left
  command -v lsof >/dev/null 2>&1 || return 0
  left="$(lsof -t +D "$TMP" 2>/dev/null | grep -vx "$$")"
  [ -z "$left" ] || kill -9 $left 2>/dev/null
}
# 끝날 때(성공 · 실패 · 중단) — 남은 일을 자손까지 끄고, 그래도 남은 것을 끈다
finish() { stop_bg; sweep_tmp; rm -rf "$TMP"; }
trap finish EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP   # 신호로 끊겨도 EXIT 정리가 돈다
# 시험 셸이 SIGKILL 로 끝나면 EXIT 정리가 돌지 않는다 — 지킴이가 셸이 사라진 것을 보고 대신 끈다(_lib.sh athena_test_guard 와 같은 방식).
# jobs 에서 빼 둔다(disown) — stop_bg 가 지킴이를 끄지 않게
( while kill -0 $$ 2>/dev/null; do sleep 1; done; sweep_tmp; rm -rf "$TMP" ) </dev/null >/dev/null 2>&1 &
disown $!
FAIL=0
check() { if eval "$2"; then echo "  ✔ $1"; else echo "  ✖ $1"; FAIL=1; fi; }

# 가짜 memory_pressure — $TMP/free 에 적힌 %를 돌려준다
mkdir -p "$TMP/bin"
cat > "$TMP/bin/memory_pressure" <<'FAKE'
#!/bin/sh
echo "System-wide memory free percentage: $(cat "$FREE_FILE")%"
FAKE
chmod +x "$TMP/bin/memory_pressure"
# 가짜 sysctl — $LOAD_FILE 의 값을 1분 부하로, 코어는 4 로 돌려준다(파일이 없으면 읽지 못한 것처럼 실패)
cat > "$TMP/bin/sysctl" <<'FAKE'
#!/bin/sh
case "$*" in
  "-n hw.ncpu") echo 4 ;;
  "-n vm.loadavg") [ -s "$LOAD_FILE" ] || exit 1; echo "{ $(cat "$LOAD_FILE") 0.00 0.00 }" ;;
  *) exit 1 ;;
esac
FAKE
chmod +x "$TMP/bin/sysctl"
export ATHENA_HEAVY_LOADAVG_FILE="$TMP/no-loadavg"   # 리눅스 /proc/loadavg 대체 경로도 없는 것으로 — 호스트 부하와 무관하게
export LOAD_FILE="$TMP/load"; echo 0.5 > "$LOAD_FILE"
export PATH="$TMP/bin:$PATH" FREE_FILE="$TMP/free" ATHENA_HEAVY_LOAD=1000 ATHENA_HEAVY_MIN_FREE=1
echo 80 > "$TMP/free"

new_lock() { export ATHENA_HEAVY_LOCK="$TMP/lock.$1"; }
run_bg() { ( "$SRC/scripts/heavy.sh" sleep "$1" > "$2" 2>&1 ) & }   # <초> <로그>
waitfor() { local i; for i in $(seq 1 40); do eval "$1" && return 0; sleep 0.25; done; return 1; }

echo "자리 2개 (여유 80%)"
new_lock a; export ATHENA_HEAVY_SLOTS=2
run_bg 30 "$TMP/a1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
run_bg 30 "$TMP/a2.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK.2/what" ]'
check "첫째 자리를 잡음(pid · what · root)" '[ -s "$ATHENA_HEAVY_LOCK/pid" ] && grep -q sleep "$ATHENA_HEAVY_LOCK/what" && [ -s "$ATHENA_HEAVY_LOCK/root" ]'
check "둘째 자리도 동시에 잡음" '[ -s "$ATHENA_HEAVY_LOCK.2/pid" ] && grep -q sleep "$ATHENA_HEAVY_LOCK.2/what" && [ -s "$ATHENA_HEAVY_LOCK.2/root" ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/a3.log" 2>&1; code=$?
check "셋째는 기다리다 포기(75)" '[ "$code" = 75 ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true 2>/dev/null | tail -1 > "$TMP/a3.tail"
check "포기하면 stdout 마지막 줄에도 실패(75)가 남음 — stderr 를 버리고 | tail 로 받아도 성공처럼 안 보임" 'grep -q "종료 코드 75" "$TMP/a3.tail"'
check "대기 메시지에 두 자리 모두 보임" 'grep -q "자리1: .*sleep" "$TMP/a3.log" && grep -q "자리2: .*sleep" "$TMP/a3.log"'
stop_bg

echo "여유 부족이면 둘째를 안 잡음 (여유 20% < 기본 30%)"
new_lock b; echo 20 > "$TMP/free"
run_bg 30 "$TMP/b1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/b2.log" 2>&1; code=$?
check "둘째를 안 잡고 기다리다 포기(75)" '[ "$code" = 75 ] && [ ! -e "$ATHENA_HEAVY_LOCK.2" ]'
check "보류 이유가 메시지에 나옴" 'grep -q "둘째 자리는 메모리 여유 20% < 30%" "$TMP/b2.log"'
echo 80 > "$TMP/free"
ATHENA_HEAVY_WAIT=20 "$SRC/scripts/heavy.sh" true > "$TMP/b3.log" 2>&1; code=$?
check "여유가 돌아오면 둘째 자리로 바로 돎" '[ "$code" = 0 ]'
stop_bg

echo "기본값 — 자리 3개 · 둘째 이후는 여유 30% 이상이면 잡음 (여유 35%)"
new_lock q; unset ATHENA_HEAVY_SLOTS; echo 35 > "$TMP/free"
run_bg 30 "$TMP/q1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
run_bg 30 "$TMP/q2.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK.2/what" ]'
run_bg 30 "$TMP/q3.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK.3/what" ]'
check "세 자리를 동시에 잡음(여유 35% ≥ 30%)" '[ -s "$ATHENA_HEAVY_LOCK/pid" ] && [ -s "$ATHENA_HEAVY_LOCK.2/pid" ] && [ -s "$ATHENA_HEAVY_LOCK.3/pid" ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/q4.log" 2>&1; code=$?
check "넷째는 기다리다 포기(75) · 넷째 자리 안 만듦" '[ "$code" = 75 ] && [ ! -e "$ATHENA_HEAVY_LOCK.4" ] && grep -q "자리3: .*sleep" "$TMP/q4.log"'
stop_bg; export ATHENA_HEAVY_SLOTS=2; echo 80 > "$TMP/free"

echo "부하가 높으면 둘째를 안 잡음 (부하 6.5 ≥ 코어 4)"
new_lock f; echo 6.5 > "$LOAD_FILE"
run_bg 30 "$TMP/f1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/f2.log" 2>&1; code=$?
check "둘째를 안 잡고 기다리다 포기(75)" '[ "$code" = 75 ] && [ ! -e "$ATHENA_HEAVY_LOCK.2" ]'
check "이유가 메시지에 나옴" 'grep -q "부하 6.5 / 코어 4 — 둘째 자리 대기" "$TMP/f2.log"'
echo 1.0 > "$LOAD_FILE"
ATHENA_HEAVY_WAIT=20 "$SRC/scripts/heavy.sh" true > "$TMP/f3.log" 2>&1; code=$?
check "부하가 내려가면 둘째 자리로 바로 돎" '[ "$code" = 0 ]'
stop_bg

echo "기준 변수 ATHENA_HEAVY_MAX_LOAD"
new_lock g; echo 2.0 > "$LOAD_FILE"
run_bg 30 "$TMP/g1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_MAX_LOAD=1.5 ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/g2.log" 2>&1; code=$?
check "부하 2.0 ≥ 기준 1.5 면 안 잡음(75)" '[ "$code" = 75 ]'
stop_bg

echo "부하를 못 읽으면 둘째를 안 잡음"
new_lock h; rm -f "$LOAD_FILE"
run_bg 30 "$TMP/h1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/h2.log" 2>&1; code=$?
check "둘째를 안 잡고 포기(75) · 이유가 나옴" '[ "$code" = 75 ] && [ ! -e "$ATHENA_HEAVY_LOCK.2" ] && grep -q "부하를 읽지 못해" "$TMP/h2.log"'
echo 0.5 > "$LOAD_FILE"
stop_bg

echo "SLOTS=1 은 예전과 같음"
new_lock c; export ATHENA_HEAVY_SLOTS=1
run_bg 30 "$TMP/c1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_WAIT=2 "$SRC/scripts/heavy.sh" true > "$TMP/c2.log" 2>&1; code=$?
check "둘째가 비었어도 기다리다 포기(75) · 둘째 자리 안 만듦" '[ "$code" = 75 ] && [ ! -e "$ATHENA_HEAVY_LOCK.2" ]'
stop_bg; export ATHENA_HEAVY_SLOTS=2

echo "낡은 잠금 정리"
new_lock d
mkdir "$ATHENA_HEAVY_LOCK" "$ATHENA_HEAVY_LOCK.2"; echo 999999 > "$ATHENA_HEAVY_LOCK/pid"; echo 999999 > "$ATHENA_HEAVY_LOCK.2/pid"
ATHENA_HEAVY_WAIT=10 "$SRC/scripts/heavy.sh" true > "$TMP/d.log" 2>&1; code=$?
check "죽은 주인의 잠금은 치우고 돎" '[ "$code" = 0 ] && grep -q "🧹" "$TMP/d.log"'
check "다 끝나면 잠금이 남지 않음" '[ ! -e "$ATHENA_HEAVY_LOCK" ]'
mkdir -p "$ATHENA_HEAVY_LOCK.2"; echo 999999 > "$ATHENA_HEAVY_LOCK.2/pid"
run_bg 30 "$TMP/d1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_WAIT=10 "$SRC/scripts/heavy.sh" true > "$TMP/d2.log" 2>&1; code=$?
check "둘째 자리의 낡은 잠금도 치우고 그 자리로 돎" '[ "$code" = 0 ] && grep -q "🧹" "$TMP/d2.log"'
stop_bg

echo "137 안전장치는 자리마다"
new_lock e; echo 80 > "$TMP/free"
( ATHENA_HEAVY_MIN_FREE=50 "$SRC/scripts/heavy.sh" bash -c 'echo 10 > "$FREE_FILE"; sleep 30' > "$TMP/e.log" 2>&1; echo $? > "$TMP/e.code" ) &
waitfor '[ -s "$TMP/e.code" ]'
check "메모리 여유가 MIN_FREE 아래로 떨어지면 137" '[ "$(cat "$TMP/e.code" 2>/dev/null)" = 137 ]'


echo "개발 서버는 시작하는 동안만 자리를 쓴다 (포트를 열면 놓고, 감시는 계속)"
new_lock i; export ATHENA_HEAVY_SLOTS=1; echo 80 > "$TMP/free"
# 가짜 개발 서버 — next dev / npm run build 라는 이름으로 불리면 TCP 포트를 열고 오래 돈다
for fake in next npm; do
  cat > "$TMP/bin/$fake" <<'FAKE'
#!/bin/sh
exec node -e "require('net').createServer().listen(0); setTimeout(() => {}, 120000)"
FAKE
  chmod +x "$TMP/bin/$fake"
done
( ATHENA_HEAVY_MIN_FREE=50 "$SRC/scripts/heavy.sh" next dev > "$TMP/i.log" 2>&1; echo $? > "$TMP/i.code" ) &
waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
check "개발 서버가 자리를 잡고 시작함" 'grep -q "next dev" "$ATHENA_HEAVY_LOCK/what"'
waitfor '[ ! -e "$ATHENA_HEAVY_LOCK" ]'; for _ in $(seq 1 40); do [ ! -e "$ATHENA_HEAVY_LOCK" ] && break; sleep 0.5; done
check "포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/i.log"'
ATHENA_HEAVY_WAIT=3 "$SRC/scripts/heavy.sh" true > "$TMP/i2.log" 2>&1; code=$?
check "개발 서버가 도는 중에도 다른 명령이 바로 돎" '[ "$code" = 0 ] && [ ! -s "$TMP/i.code" ]'
echo 10 > "$TMP/free"
for _ in $(seq 1 30); do [ -s "$TMP/i.code" ] && break; sleep 0.5; done
check "자리를 놓은 뒤에도 감시가 계속 — 메모리 여유가 떨어지면 137" '[ "$(cat "$TMP/i.code" 2>/dev/null)" = 137 ]'
echo 80 > "$TMP/free"

echo "개발 서버가 아닌 명령(npm run build)은 포트를 열어도 자리를 쥔다"
new_lock j
( "$SRC/scripts/heavy.sh" npm run build > "$TMP/j.log" 2>&1 ) &
waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'; sleep 8
check "빌드는 끝날 때까지 자리를 쥠" '[ -s "$ATHENA_HEAVY_LOCK/what" ] && ! grep -q "개발 서버 시작 끝" "$TMP/j.log"'
stop_bg

echo "npm run start:dev 도 개발 서버로 본다"
new_lock l
( "$SRC/scripts/heavy.sh" npm run start:dev > "$TMP/l.log" 2>&1 ) &
for _ in $(seq 1 40); do grep -q "개발 서버 시작 끝" "$TMP/l.log" 2>/dev/null && break; sleep 0.5; done
check "start:dev 는 포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/l.log"'
stop_bg

# 서버형 셋(아테나 결정 2026-11-03) — 맨 storybook dev · node <…>/dev-app.js start 도 시작이 끝나면 자리를 놓는다(코어 update 가 바쁨으로 치지 않게)
echo "storybook dev · dev-app.js start 도 개발 서버로 본다"
cat > "$TMP/bin/storybook" <<'FAKE'
#!/bin/sh
exec node -e "require('net').createServer().listen(0); setTimeout(() => {}, 120000)"
FAKE
chmod +x "$TMP/bin/storybook"
mkdir -p "$TMP/app/scripts"
echo "require('net').createServer().listen(0); setTimeout(() => {}, 120000)" > "$TMP/app/scripts/dev-app.js"
new_lock m
( "$SRC/scripts/heavy.sh" storybook dev -p 6006 > "$TMP/m.log" 2>&1 ) &
for _ in $(seq 1 40); do grep -q "개발 서버 시작 끝" "$TMP/m.log" 2>/dev/null && break; sleep 0.5; done
check "storybook dev 는 포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/m.log"'
stop_bg
new_lock n
( "$SRC/scripts/heavy.sh" node "$TMP/app/scripts/dev-app.js" start > "$TMP/n.log" 2>&1 ) &
for _ in $(seq 1 40); do grep -q "개발 서버 시작 끝" "$TMP/n.log" 2>/dev/null && break; sleep 0.5; done
check "node …/dev-app.js start 는 포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/n.log"'
stop_bg

# Expo 개발 서버(Metro — 2026-11-14 폰 시험 중 자리를 끝까지 쥐었다) — expo start · npx expo start · package.json start 가 expo start 인 npm start
echo "expo start 도 개발 서버로 본다"
for fake in expo npx; do
  cat > "$TMP/bin/$fake" <<'FAKE'
#!/bin/sh
exec node -e "require('net').createServer().listen(0); setTimeout(() => {}, 120000)"
FAKE
  chmod +x "$TMP/bin/$fake"
done
mkdir -p "$TMP/expo-app" "$TMP/node-app"
echo '{"scripts":{"start":"expo start"}}' > "$TMP/expo-app/package.json"
echo '{"scripts":{"start":"node server.js"}}' > "$TMP/node-app/package.json"
new_lock r
( "$SRC/scripts/heavy.sh" expo start > "$TMP/r.log" 2>&1 ) &
for _ in $(seq 1 40); do grep -q "개발 서버 시작 끝" "$TMP/r.log" 2>/dev/null && break; sleep 0.5; done
check "expo start 는 포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/r.log"'
stop_bg
new_lock s
( "$SRC/scripts/heavy.sh" npx expo start --lan --port 8082 > "$TMP/s.log" 2>&1 ) &
for _ in $(seq 1 40); do grep -q "개발 서버 시작 끝" "$TMP/s.log" 2>/dev/null && break; sleep 0.5; done
check "npx expo start --lan 은 포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/s.log"'
stop_bg
new_lock t
( cd "$TMP/expo-app" && exec "$SRC/scripts/heavy.sh" npm run start > "$TMP/t.log" 2>&1 ) &
for _ in $(seq 1 40); do grep -q "개발 서버 시작 끝" "$TMP/t.log" 2>/dev/null && break; sleep 0.5; done
check "start 가 expo start 인 폴더의 npm run start 는 포트를 연 뒤 자리를 놓음" '[ ! -e "$ATHENA_HEAVY_LOCK" ] && grep -q "개발 서버 시작 끝" "$TMP/t.log"'
stop_bg
new_lock u
( cd "$TMP/node-app" && exec "$SRC/scripts/heavy.sh" npm start > "$TMP/u.log" 2>&1 ) &
waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'; sleep 8
check "start 가 expo 가 아닌 npm start 는 포트를 열어도 자리를 쥠" '[ -s "$ATHENA_HEAVY_LOCK/what" ] && ! grep -q "개발 서버 시작 끝" "$TMP/u.log"'
stop_bg
# 지금 폴더 start 가 expo start 여도 --prefix 로 다른 폴더(일반 명령)를 돌리면 개발 서버로 보지 않는다(athena-studio#307)
mkdir -p "$TMP/expo-app/server"; echo '{"scripts":{"start":"node server.js"}}' > "$TMP/expo-app/server/package.json"
new_lock v
( cd "$TMP/expo-app" && exec "$SRC/scripts/heavy.sh" npm start --prefix ./server > "$TMP/v.log" 2>&1 ) &
waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'; sleep 8
check "expo 폴더에서 npm start --prefix ./server 는 포트를 열어도 자리를 쥠" '[ -s "$ATHENA_HEAVY_LOCK/what" ] && ! grep -q "개발 서버 시작 끝" "$TMP/v.log"'
stop_bg

echo "대기 중 TERM 을 받으면 바로 끝난다 (자리 · 잠금을 남기지 않음)"
# TERM 을 보내고 3초까지 기다린다 — 남으면 KILL(그러면 코드가 143 이 아니라 실패로 잡힌다). 종료 코드를 돌려준다
term_wait() { local _; kill -TERM "$1"; for _ in $(seq 1 60); do kill -0 "$1" 2>/dev/null || break; sleep 0.05; done; kill -0 "$1" 2>/dev/null && kill -9 "$1"; wait "$1"; }
new_lock o; export ATHENA_HEAVY_SLOTS=2
run_bg 30 "$TMP/o1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
run_bg 30 "$TMP/o2.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK.2/what" ]'
"$SRC/scripts/heavy.sh" bash -c 'echo RAN' > "$TMP/o3.log" 2>&1 & waiter=$!
waitfor 'grep -q "다른 무거운 명령이 도는 중" "$TMP/o3.log"'
term_wait "$waiter"; code=$?
check "자리 대기 중 TERM → 바로 143 · 명령 안 돎 · 두 자리는 그대로" '[ "$code" = 143 ] && ! grep -q RAN "$TMP/o3.log" && [ -s "$ATHENA_HEAVY_LOCK/pid" ] && [ -s "$ATHENA_HEAVY_LOCK.2/pid" ] && [ ! -e "$ATHENA_HEAVY_LOCK.3" ]'
stop_bg
new_lock p
# 부하 0.5 > 한도 4 × 0.1 = 0.4 — 자리는 잡고 부하를 기다린다(예전엔 TERM 에 잠금만 풀고 대기를 이어 갔다)
ATHENA_HEAVY_LOAD=0.1 "$SRC/scripts/heavy.sh" bash -c 'echo RAN' > "$TMP/p.log" 2>&1 & waiter=$!
waitfor 'grep -q "부하 0.5 > 한도 0.4" "$TMP/p.log"'
check "부하 대기 중에는 자리를 쥐고 있음" '[ -s "$ATHENA_HEAVY_LOCK/pid" ]'
term_wait "$waiter"; code=$?
check "부하 대기 중 TERM → 바로 143 · 명령 안 돎 · 잠금 남지 않음" '[ "$code" = 143 ] && ! grep -q RAN "$TMP/p.log" && [ ! -e "$ATHENA_HEAVY_LOCK" ] && [ -z "$(ls -d "$ATHENA_HEAVY_LOCK".* 2>/dev/null)" ]'
export ATHENA_HEAVY_SLOTS=1   # 아래 시험은 한 자리로 기다림을 만든다

echo "기다린 시간·이유를 안쪽 명령에 넘긴다"
new_lock k
run_bg 6 "$TMP/k1.log"; waitfor '[ -s "$ATHENA_HEAVY_LOCK/what" ]'
ATHENA_HEAVY_WAIT=30 "$SRC/scripts/heavy.sh" bash -c 'echo "WAIT_SEC=$ATHENA_HEAVY_WAIT_SEC"; echo "WAIT_WHY=$ATHENA_HEAVY_WAIT_WHY"' > "$TMP/k2.log" 2>&1
check "ATHENA_HEAVY_WAIT_SEC 가 기다린 초" 'grep -Eq "^WAIT_SEC=[1-9][0-9]*$" "$TMP/k2.log"'
check "ATHENA_HEAVY_WAIT_WHY 에 자리를 쥔 쪽이 남음" 'grep -q "^WAIT_WHY=.*자리1: .*sleep" "$TMP/k2.log"'
ATHENA_HEAVY_WAIT=30 "$SRC/scripts/heavy.sh" bash -c 'echo "WAIT_SEC=$ATHENA_HEAVY_WAIT_SEC"' > "$TMP/k3.log" 2>&1
check "안 기다리면 0" 'grep -qx "WAIT_SEC=0" "$TMP/k3.log"'
export ATHENA_HEAVY_SLOTS=2

[ "$FAIL" = 0 ] && echo "전부 통과" || { echo "실패 있음"; exit 1; }
