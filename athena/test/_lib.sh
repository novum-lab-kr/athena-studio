# 코어 시험 공통 — 시험 파일 맨 위에서 source 한다. 통과 줄(들여 쓴 ✔)을 숨겨 도구 출력을 줄인다(계획서 D5 ④).
#   실패 줄 · 기대/실제 · 절 제목 · 시험 끝의 "✅ 통과" 는 그대로 나오고, 끝에 요약 "통과 N · 실패 M · Ns" 를 더한다. 종료 코드는 시험 그대로
#   ATHENA_TEST_VERBOSE=1 이면 예전처럼 전부 찍는다
# 통과하면 "트리 지문 · 시험 이름" 을 남긴다(scripts/verify/core-test-pass.sh) — 검증 스크립트가 같은 트리에서 이 시험을 또 돌리지 않는다.
#   시험 도중 트리가 바뀌었거나 실패했거나 ATHENA_TEST_NO_RECORD=1 이면 남기지 않는다
# 시험 본문을 다시 실행해 그 출력을 거르므로 시험 안의 변수 · 출력 캡처 · 표준 오류는 그대로다
# 바깥 pane 환경이 시험에 새지 않게 걷어 낸다 — 시험을 돌리는 세션이 headless(CLAUDE_CODE_ENTRYPOINT=sdk…)면 입력 훅 pane-session.py 가 아무것도 안 하고,
#   에이전트가 띄운 reviewer pane(ATHENA_REVIEW_FROM_AGENT=1)이면 reviewer 끝 알림이 걸러진다(2026-11-26 전체 검증에서 F1 사례 3건 실패). 필요한 사례는 그 줄에서 직접 준다
unset CLAUDE_CODE_ENTRYPOINT ATHENA_REVIEW_FROM_AGENT CLAUDE_CODE_SESSION_ID   # 대화 번호 — lead-send.py caller_lead 가 pane 기록과 견준다
if [ "${ATHENA_TEST_VERBOSE:-0}" != 1 ] && [ -z "${ATHENA_TEST_FILTERED:-}" ]; then
  export ATHENA_TEST_FILTERED=1
  athena_test_start=$SECONDS
  athena_test_helper="$(cd "$(dirname "$0")/.." && pwd -P)/scripts/verify/core-test-pass.sh"
  athena_test_tree="$(git -C "$(dirname "$0")" rev-parse --show-toplevel 2>/dev/null)"
  athena_test_name="test/$(basename "$0")"
  athena_test_key=""
  if [ "${ATHENA_TEST_NO_RECORD:-0}" != 1 ] && [ -x "$athena_test_helper" ] && [ -n "$athena_test_tree" ]; then
    athena_test_key="$("$athena_test_helper" key "$athena_test_tree" "$athena_test_name" 2>/dev/null)"
  fi
  athena_test_counts="$(mktemp)"
  bash "$0" "$@" | awk -v counts="$athena_test_counts" '
    /^[ \t]+✔/ { pass++; next }
    /^[ \t]+✖/ { fail++ }
    { print; fflush() }
    END { printf "%d %d\n", pass, fail > counts }'
  athena_test_code=${PIPESTATUS[0]}
  read -r athena_test_pass athena_test_fail < "$athena_test_counts"
  rm -f "$athena_test_counts"
  # ✖ 줄 없이 실패한 시험(맨 assert · 예외 · set -e 로 끊김)도 실패로 센다 — "통과 0 · 실패 0" 으로 실패를 감추지 않게
  [ "$athena_test_code" != 0 ] && [ "${athena_test_fail:-0}" = 0 ] && athena_test_fail=1
  echo "통과 ${athena_test_pass:-0} · 실패 ${athena_test_fail:-0} · $((SECONDS - athena_test_start))s"
  [ "$athena_test_code" = 0 ] && [ -n "$athena_test_key" ] && "$athena_test_helper" record "$athena_test_tree" "$athena_test_name" "$athena_test_key" "$((SECONDS - athena_test_start))" 2>/dev/null
  exit "$athena_test_code"
fi

# 시험이 띄운 서버(현황판 등) 지키기 — 시험 셸이 SIGKILL · 시간 초과로 끝나면 EXIT trap 이 돌지 않아 서버가 ppid 1 고아로 남는다
#   (2026-11-03 재현: board-plan-followup-test 를 SIGKILL 하면 server.mjs 가 남음 · 그런 고아 69개가 열린 파일 한도를 채워 ENFILE).
#   시험 셸이 사라지면 그 pid 를 끈다 · 서버가 먼저 끝나면(정상 cleanup) 지킴이도 끝난다. 출력은 막는다 — 필터 파이프(awk)를 붙잡지 않게
#   사용: 서버를 & 로 띄운 직후 athena_test_guard "$SERVER_PID"
athena_test_guard() {
  local owner=$$ target=$1
  (
    while kill -0 "$owner" 2>/dev/null && kill -0 "$target" 2>/dev/null; do sleep 1; done
    kill "$target" 2>/dev/null
  ) </dev/null >/dev/null 2>&1 &
}

# 전에 끊긴 같은 시험이 남긴 고아 서버 끄기 — ppid 1 · 이름 node · 작업 폴더가 같은 이름의 임시 폴더(mktemp 의 .XXXXXX 만 다른 것) 아래인 것만,
#   확인한 pid 만 kill. 돌고 있는 같은 시험의 서버는 부모가 그 시험 셸이라(ppid 1 아님) 건드리지 않는다
#   사용: 임시 폴더를 만든 직후 athena_test_reap "$TMP"   (TMP = mktemp -d ".../<시험 이름>.XXXXXX")
athena_test_reap() {
  local prefix base name suffix pid ppid comm cwd
  prefix="$(cd "$1" && pwd -P)" || return 0
  # 마지막 경로 요소가 '<시험 이름>.<6자 이상>' 모양일 때만 — 아니면(넓은 폴더를 넘겼거나 모양이 다르면) 아무것도 끄지 않는다
  base="${prefix##*/}"
  name="${base%.*}"
  suffix="${base##*.}"
  [ "$name" != "$base" ] && [ ${#suffix} -ge 6 ] || return 0
  case "$name" in '' | tmp | *[!A-Za-z0-9-]*) return 0 ;; esac
  case "$suffix" in *[!A-Za-z0-9]*) return 0 ;; esac
  prefix="${prefix%/*}/$name."
  while read -r pid ppid comm; do
    [ "$ppid" = 1 ] || continue
    case "$comm" in node | */node) ;; *) continue ;; esac
    if [ -e "/proc/$pid/cwd" ]; then
      cwd="$(readlink "/proc/$pid/cwd" 2>/dev/null)"
    else
      cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
    fi
    case "$cwd" in "$prefix"*) kill "$pid" 2>/dev/null ;; esac
  done < <(ps -axo pid=,ppid=,comm= 2>/dev/null)
}

# 지금 비어 있는 TCP 포트 하나 — 고정 포트를 쓰면 같은 시험을 두 트리에서 동시에 돌릴 때 서로의 현황판에 붙는다
#   (2026-11-04 재현: packs-test 를 동시에 두 번 돌리면 한쪽이 47710 을 못 써 8건 실패). 운영체제가 고른 포트를 받아 바로 닫는다
#   사용: PORT="$(athena_test_free_port)"
athena_test_free_port() {
  node -e 'const s = require("net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })'
}
