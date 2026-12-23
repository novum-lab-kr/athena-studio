#!/usr/bin/env bash
# 백그라운드 대화가 물려받은 pane 번호 시험 — scripts/hooks/pane-session.py · scripts/lead-send.py caller_lead · scripts/lead-fresh.py · scripts/hooks/compact-checkpoint.py · scripts/lib/pane_request.py · scripts/lib/pane_owner.py.
# Claude Code 백그라운드 호스트는 처음 띄운 pane 의 환경(ATHENA_STUDIO_PANE_ID)을 물려준다 — 나루 대화(p2mj)가 p2mk 번호로
# p2mk 기록 · 위임 Lead pane 을 덮은 일(2026-12-20 · issues/20261220-athena-studio-백그라운드-대화가-다른-아테나-pane-번호로-기록됨.md)을
# pane 기록 흉내 · 가짜 화면 CLI · 가짜 ps(프로세스 조상)로 재현한다. 화면 · claude 를 부르지 않는다 · 몇 초
#
# 사용: test/pane-owner-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
#       HOOK_SRC=<옛 pane-session.py> SEND_SRC=<옛 lead-send.py> FRESH_SRC=<옛 lead-fresh.py> COMPACT_SRC=<옛 compact-checkpoint.py> REQUEST_SRC=<옛 pane_request.py> ASK_SRC=<옛 ask-to-request.py> test/pane-owner-test.sh → 고치기 전과 비교(옛 코드는 ✖ 가 나야 한다)
. "$(dirname "$0")/_lib.sh"
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAIL=0

BODY="$WORK/body"; DATA="$WORK/data"; SESSIONS="$DATA/state/pane-sessions"
mkdir -p "$BODY/scripts/lib" "$BODY/scripts/hooks" "$BODY/plans/task" "$SESSIONS" "$WORK/cli" "$WORK/bin"
cp "$SRC"/scripts/lib/*.py "$SRC"/scripts/lib/*.mjs "$SRC"/scripts/lib/*.json "$BODY/scripts/lib/"
cp "${HOOK_SRC:-$SRC/scripts/hooks/pane-session.py}" "$BODY/scripts/hooks/pane-session.py"
cp "${SEND_SRC:-$SRC/scripts/lead-send.py}" "$BODY/scripts/lead-send.py"
cp "${FRESH_SRC:-$SRC/scripts/lead-fresh.py}" "$BODY/scripts/lead-fresh.py"
cp "${COMPACT_SRC:-$SRC/scripts/hooks/compact-checkpoint.py}" "$BODY/scripts/hooks/compact-checkpoint.py"
cp "${ASK_SRC:-$SRC/scripts/hooks/ask-to-request.py}" "$BODY/scripts/hooks/ask-to-request.py"
[ -n "${REQUEST_SRC:-}" ] && cp "$REQUEST_SRC" "$BODY/scripts/lib/pane_request.py"
ln -s "$DATA" "$BODY/.pack-data"
BODY_REAL="$(cd "$BODY" && pwd -P)"

# 가짜 화면 CLI — panes 파일(JSON 배열)이 pane list · pane get 은 그 안에서 찾는다(없으면 not_found)
cat > "$WORK/cli/athena-studio-cli" <<'CLIEOF'
#!/usr/bin/env bash
case "$1 $2" in
  'pane list') [ -f "$FAKE_DIR/nolist" ] && exit 1   # nolist 파일이 있으면 pane 목록을 못 읽는다(시간 초과 흉내)
    printf '{"panes":%s}\n' "$(cat "$FAKE_DIR/panes")" ;;
  'pane get') python3 -c 'import json,sys; rows=[r for r in json.load(open(sys.argv[1])) if r["id"]==sys.argv[2]]
if not rows: print(json.dumps({"error":"not_found","message":"없는 pane"}), file=sys.stderr); sys.exit(1)
print(json.dumps({"pane":rows[0]}))' "$FAKE_DIR/panes" "$3" ;;
esac
exit 0
CLIEOF
chmod +x "$WORK/cli/athena-studio-cli"
# 가짜 ps — bg 파일이 있으면 부른 파이썬의 조상이 tty 없는 claude 데몬(백그라운드 호스트 · 2026-12-20 실측 모양), 없으면 pane 안 claude
cat > "$WORK/bin/ps" <<'PSEOF'
#!/usr/bin/env bash
if [ -f "$FAKE_DIR/bg" ]; then
  printf '%s 900 ttys024 python3\n900 901 ttys024 /x/claude.app/Contents/MacOS/claude\n901 902 ?? /Users/x/.local/bin/claude\n902 1 ttys009 claude\n' "$PPID"
else
  printf '%s 900 ttys030 python3\n900 1 ttys030 claude\n' "$PPID"
fi
PSEOF
chmod +x "$WORK/bin/ps"
export FAKE_DIR="$WORK"

NARU=2780a77b-f9cc-41c7-a7d7-09fd6810fbb3     # 백그라운드로 옮긴 나루 대화
NARU_OLD=8f825f5f-a9fc-40aa-94b2-f5f1769aaf6b # 그 앞 대화(fork 된 곳) — p2mj 에 적혀 있던 것
SHUNG=432f8244-1111-2222-3333-444444444444    # p2mk 의 슝 대화

check() { if [ "$2" = "$3" ]; then echo "  ✔ $1"; else echo "  ✖ $1 (기대 $3 · 실제 $2)"; FAIL=1; fi; }
record() { printf '{"pane":"%s","session":"%s","agent":"athena","role":"lead","at":"%s"}\n' "$1" "$2" "${3:-2026-12-20T00:00:00+00:00}" > "$SESSIONS/$1.json"; }
session_of() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("session",""))' "$SESSIONS/$1.json" 2>/dev/null || echo none; }
at_of() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("at",""))' "$SESSIONS/$1.json" 2>/dev/null; }
panes() {   # <id>… — 떠 있는 본체 아테나 pane(claude)
  local out='' id
  for id in "$@"; do out="$out${out:+,}{\"id\":\"$id\",\"agent\":\"claude\",\"cwd\":\"$BODY_REAL\",\"label\":\"$id\"}"; done
  printf '[%s]' "$out" > "$WORK/panes"
}
plan() {   # <이름> <Lead pane> <Lead session>
  printf '# %s\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: %s\n- Lead session: %s\n- Work ref: 없음\n' "$1" "$2" "$3" > "$BODY/plans/task/$1.md"
}
plan_session() { sed -n 's/^- Lead session: //p' "$BODY/plans/task/$1.md"; }
transcript() {   # <파일> [앞 대화…] — Claude Code 대화 기록 앞쪽(derived-from 줄은 옛 것부터)
  local file="$1" items='' id; shift
  for id in "$@"; do items="$items${items:+,}{\"type\":\"claude_code_session\",\"id\":\"$id\",\"via\":\"fork\"}"; done
  { echo '{"type":"ai-title","aiTitle":"x"}'; [ -n "$items" ] && echo "{\"type\":\"derived-from\",\"v\":1,\"sessions\":[$items]}"; echo '{"type":"user"}'; } > "$file"
}
reset() { rm -f "$SESSIONS"/*.json "$BODY"/plans/task/*.md "$WORK/bg" "$WORK/nolist"; panes p2mj p2mk; }
hook() {   # <환경 pane> <대화> [대화 기록] — 입력 훅(UserPromptSubmit) 한 번
  printf '{"session_id":"%s","prompt":"계속","cwd":"%s","transcript_path":"%s"}' "$2" "$BODY" "${3:-}" \
    | env -u ATHENA_AGENT -u ATHENA_PLAN -u ATHENA_ROLE -u CLAUDE_CODE_ENTRYPOINT PATH="$WORK/bin:$PATH" ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$1" \
      ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" python3 "$BODY/scripts/hooks/pane-session.py" >/dev/null 2>&1
}
caller() {   # <환경 pane> <대화> — delegate.sh 가 부르는 lead-send.py --caller (출력 "pane 대화" · 실패면 "error")
  env -u ATHENA_AGENT -u ATHENA_PLAN -u CODEX_THREAD_ID PATH="$WORK/bin:$PATH" ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$1" CLAUDE_CODE_SESSION_ID="$2" \
    ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" python3 "$BODY/scripts/lead-send.py" --caller 2>/dev/null || echo error
}

codex_caller() {   # <환경 pane> <Codex 대화> — Codex 아테나가 부른 lead-send.py --caller
  env -u ATHENA_AGENT -u ATHENA_PLAN -u CLAUDE_CODE_SESSION_ID PATH="$WORK/bin:$PATH" ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$1" CODEX_THREAD_ID="$2" \
    ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" python3 "$BODY/scripts/lead-send.py" --caller 2>/dev/null || echo error
}
hookpy() {   # <환경 pane> <파이썬 코드> — 훅을 모듈로 불러(hook) 코드를 돈다 · 출력 그대로
  env -u ATHENA_AGENT -u ATHENA_PLAN -u ATHENA_ROLE -u CLAUDE_CODE_ENTRYPOINT PATH="$WORK/bin:$PATH" ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$1" \
    ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" python3 -c '
import importlib.util, sys
spec = importlib.util.spec_from_file_location("hook", sys.argv[1]); hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
exec(sys.argv[2])' "$BODY/scripts/hooks/pane-session.py" "$2" 2>&1
}

echo "▶ 재현 — 백그라운드 나루 대화가 p2mk 번호로 입력을 받는다(앞 대화 p2mj 에 적힘 · derived-from)"
reset; touch "$WORK/bg"
record p2mj "$NARU_OLD"; record p2mk "$SHUNG"
plan naru p2mj "$NARU_OLD"; plan shung p2mk "$SHUNG"
transcript "$WORK/naru.jsonl" bc5d9f6b-06f1-433c-bd78-f8027ea6054b "$NARU_OLD"
hook p2mk "$NARU" "$WORK/naru.jsonl"
check "p2mk(슝) 기록을 덮지 않는다" "$(session_of p2mk)" "$SHUNG"
check "나루 대화는 앞 대화가 적힌 p2mj 에 적힌다" "$(session_of p2mj)" "$NARU"
check "p2mj 가 맡은 계획서 Lead session 이 이어진 대화로 옮겨진다" "$(plan_session naru)" "$NARU"
check "p2mk 가 맡은 계획서는 그대로" "$(plan_session shung)" "$SHUNG"
check "위임 발신자는 p2mj" "$(caller p2mk "$NARU")" "p2mj $NARU"

echo "▶ 환경 pane(p2mk)이 닫혔어도 백그라운드 대화의 위임 발신자는 p2mj(리뷰 지적)"
panes p2mj
check "닫힌 환경 pane 보다 대화 번호 역조회가 먼저" "$(caller p2mk "$NARU")" "p2mj $NARU"

echo "▶ 이미 꼬인 기록(p2mk · p2mj 둘 다 나루) — 백그라운드 입력은 p2mj 만, 슝 입력이 p2mk 를 되찾는다"
reset; touch "$WORK/bg"
record p2mj "$NARU" 2026-12-20T07:00:00+00:00; record p2mk "$NARU" 2026-12-20T07:00:00+00:00
hook p2mk "$NARU"
check "p2mk 는 건드리지 않는다(at 그대로)" "$(at_of p2mk)" 2026-12-20T07:00:00+00:00
check "p2mj 는 새로 적힌다(at 바뀜)" "$([ "$(at_of p2mj)" != 2026-12-20T07:00:00+00:00 ] && echo yes)" yes
check "위임 발신자는 p2mj(p2mk 에도 같은 대화가 적혀 있어도)" "$(caller p2mk "$NARU")" "p2mj $NARU"
rm -f "$WORK/bg"
hook p2mk "$SHUNG"
check "pane 안 슝 대화 입력은 p2mk 를 슝으로" "$(session_of p2mk)" "$SHUNG"

echo "▶ 백그라운드인데 어느 pane 인지 모른다(앞 대화도 기록에 없음) — 아무 기록도 바꾸지 않고 위임도 막는다"
reset; touch "$WORK/bg"
record p2mk "$SHUNG"
hook p2mk "$NARU" "$WORK/none.jsonl"
check "p2mk 그대로" "$(session_of p2mk)" "$SHUNG"
check "p2mj 기록은 새로 만들지 않는다" "$(session_of p2mj)" none
check "위임 발신자 확인 실패" "$(caller p2mk "$NARU")" error

echo "▶ 처음부터 그 pane 에서 백그라운드로 옮긴 대화 — 환경 pane 에 이미 이 대화가 적혀 있으면 그대로 쓴다"
reset; touch "$WORK/bg"
record p2mj "$NARU" 2026-12-20T07:00:00+00:00
hook p2mj "$NARU"
check "p2mj 새로 적힘" "$([ "$(at_of p2mj)" != 2026-12-20T07:00:00+00:00 ] && echo yes)" yes
check "위임 발신자 p2mj" "$(caller p2mj "$NARU")" "p2mj $NARU"

echo "▶ 백그라운드가 아니어도 — 이 pane 에 다른 대화가 있고 이 대화가 살아 있는 다른 pane 에 적혀 있으면 덮지 않는다"
reset
record p2mj "$NARU"; record p2mk "$SHUNG"
hook p2mk "$NARU"
check "p2mk 그대로" "$(session_of p2mk)" "$SHUNG"
echo "▶ 다른 pane 이 닫혔으면(다른 pane 에서 대화 이어 열기) 옛 동작대로 이 pane 에 적는다"
panes p2mk
hook p2mk "$NARU"
check "p2mk 가 나루로" "$(session_of p2mk)" "$NARU"

echo "▶ 평소 — pane 안 대화 · 기록과 같은 대화 · 기록 없는 Claude 위임은 옛 동작"
reset
record p2mk "$SHUNG"
hook p2mk "$SHUNG"
check "같은 대화는 그대로 적힘" "$(session_of p2mk)" "$SHUNG"
check "위임 발신자 p2mk" "$(caller p2mk "$SHUNG")" "p2mk $SHUNG"
check "대화 번호가 기록과 달라도 백그라운드가 아니면 환경 pane(지운 직후 등)" "$(caller p2mk "$NARU")" "p2mk $SHUNG"

echo "▶ 백그라운드인데 대화 번호가 비었다 — 환경 pane(p2mk)이 아테나여도 위임을 막는다(자동 리뷰 1)"
reset; touch "$WORK/bg"
record p2mk "$SHUNG"
check "위임 발신자 확인 실패" "$(caller p2mk "")" error

echo "▶ Codex 는 환경 pane 기록과 맞아야 한다 — 다른 pane 기록과 같아도 그쪽으로 돌리지 않는다(자동 리뷰 2)"
reset
record p2mj "$NARU"; record p2mk "$SHUNG"
check "기록과 다른 Codex 대화는 거부" "$(codex_caller p2mk "$NARU")" error
check "기록과 같은 Codex 대화는 환경 pane" "$(codex_caller p2mk "$SHUNG")" "p2mk $SHUNG"

echo "▶ 백그라운드인데 pane 목록을 못 읽는다 — 닫혔을 수 있는 p2mj 기록 · 계획서를 바꾸지 않는다(자동 리뷰 3)"
reset; touch "$WORK/bg" "$WORK/nolist"
record p2mj "$NARU_OLD"; record p2mk "$SHUNG"
plan naru p2mj "$NARU_OLD"
transcript "$WORK/naru.jsonl" "$NARU_OLD"
hook p2mk "$NARU" "$WORK/naru.jsonl"
check "p2mj 그대로" "$(session_of p2mj)" "$NARU_OLD"
check "p2mk 그대로" "$(session_of p2mk)" "$SHUNG"
check "계획서 Lead session 그대로" "$(plan_session naru)" "$NARU_OLD"

echo "▶ 백그라운드 이벤트에 대화 번호가 없다 — 환경 pane 의 질문 · 알림을 건드리지 않게 소유자 없음(자동 리뷰 4)"
reset; touch "$WORK/bg"
record p2mk "$SHUNG"
check "owner_pane 이 빈 소유자" "$(hookpy p2mk 'print(hook.owner_pane("p2mk", {"prompt": "네"}))')" "('', [], '')"
rm -f "$WORK/bg"
check "백그라운드가 아니면 옛 동작(환경 pane)" "$(hookpy p2mk 'print(hook.owner_pane("p2mk", {"prompt": "네"}))')" "('p2mk', [], '')"

echo "▶ 환경 pane 에 이미 이 대화가 적혀 있으면 살아 있는 p2mj 의 앞 대화보다 먼저(자동 리뷰 5)"
reset; touch "$WORK/bg"
record p2mj "$NARU_OLD"; record p2mk "$NARU" 2026-12-20T07:00:00+00:00
plan naru p2mj "$NARU_OLD"
transcript "$WORK/naru.jsonl" "$NARU_OLD"
hook p2mk "$NARU" "$WORK/naru.jsonl"
check "p2mk 새로 적힘" "$([ "$(at_of p2mk)" != 2026-12-20T07:00:00+00:00 ] && echo yes)" yes
check "p2mj 의 앞 대화 기록 그대로" "$(session_of p2mj)" "$NARU_OLD"
check "p2mj 계획서 Lead session 그대로" "$(plan_session naru)" "$NARU_OLD"
check "위임 발신자 p2mk" "$(caller p2mk "$NARU")" "p2mk $NARU"

echo "▶ 환경 pane(p2mk)이 닫혔으면 거기 적힌 이 대화보다 살아 있는 p2mj 의 앞 대화로(자동 리뷰 라운드 2)"
reset; touch "$WORK/bg"; panes p2mj
record p2mj "$NARU_OLD"; record p2mk "$NARU" 2026-12-20T07:00:00+00:00
plan naru p2mj "$NARU_OLD"
transcript "$WORK/naru.jsonl" "$NARU_OLD"
hook p2mk "$NARU" "$WORK/naru.jsonl"
check "닫힌 p2mk 기록은 건드리지 않는다(at 그대로)" "$(at_of p2mk)" 2026-12-20T07:00:00+00:00
check "p2mj 가 이어진 대화로" "$(session_of p2mj)" "$NARU"
check "p2mj 계획서 Lead session 도 이어진 대화로" "$(plan_session naru)" "$NARU"
check "위임 발신자 p2mj" "$(caller p2mk "$NARU")" "p2mj $NARU"

echo "▶ 고른 뒤 그 pane 에 새 대화가 먼저 적혔다 — 잠금 안에서 다시 보고 덮지 않는다(자동 리뷰 6)"
reset; touch "$WORK/bg"
NEWER=99999999-aaaa-bbbb-cccc-dddddddddddd
record p2mj "$NEWER" 2026-12-20T07:00:00+00:00; record p2mk "$SHUNG"
plan naru p2mj "$NEWER"
hookpy p2mk "
import io, json
hook.owner_pane = lambda env, event: ('p2mj', ['$NARU_OLD'], '$NARU_OLD')   # 앞 대화로 p2mj 를 고른 때를 흉내
sys.stdin = io.StringIO(json.dumps({'session_id': '$NARU', 'prompt': '계속', 'cwd': '$BODY'}))
hook.main()" >/dev/null
check "p2mj 의 새 대화 기록 그대로" "$(session_of p2mj)" "$NEWER"
check "p2mj at 그대로" "$(at_of p2mj)" 2026-12-20T07:00:00+00:00
check "계획서 Lead session 그대로" "$(plan_session naru)" "$NEWER"
record p2mj "$NARU_OLD" 2026-12-20T07:00:00+00:00
hookpy p2mk "
import io, json
hook.owner_pane = lambda env, event: ('p2mj', ['$NARU_OLD'], '$NARU_OLD')
sys.stdin = io.StringIO(json.dumps({'session_id': '$NARU', 'prompt': '계속', 'cwd': '$BODY'}))
hook.main()" >/dev/null
check "근거가 그대로면 p2mj 를 이어진 대화로" "$(session_of p2mj)" "$NARU"

echo "▶ 새로 시작(lead-fresh.py) — 백그라운드 대화는 환경 pane(p2mk · 남의 창)이 아니라 대화가 적힌 pane 을 비운다 · 모르면 아무것도 안 넣는다"
fresh_target() {   # <환경 pane> <대화> — lead-fresh.py 가 처리기를 붙이는 pane(실제로 띄우지 않고 고른 인자만 본다) · 거절이면 "거절"
  printf '# 새로\n\n## Checkpoint\n- Updated: %s / 아테나\n- Status: in_progress\n' "$(date '+%Y-%m-%d %H:%M')" > "$BODY/plans/task/fresh.md"
  env -u ATHENA_AGENT -u ATHENA_PLAN -u ATHENA_ROLE -u CODEX_THREAD_ID PATH="$WORK/bin:$PATH" ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$1" CLAUDE_CODE_SESSION_ID="$2" \
    ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" python3 -c '
import contextlib, importlib.util, io, sys
sys.path.insert(0, sys.argv[1].rsplit("/", 1)[0] + "/lib")
spec = importlib.util.spec_from_file_location("fresh", sys.argv[1]); fresh = importlib.util.module_from_spec(spec); spec.loader.exec_module(fresh)
started = []
real = fresh.subprocess.Popen
def popen(args, **more):
    if "--worker" not in args: return real(args, **more)   # 가짜 ps · 화면 CLI 는 그대로
    started.append(args[args.index("--worker") + 1])
fresh.subprocess.Popen = popen
with contextlib.redirect_stdout(io.StringIO()): code = fresh.start("plans/task/fresh.md")
print(started[0] if code == 0 and started else "거절")' "$BODY/scripts/lead-fresh.py" 2>/dev/null
}
reset; touch "$WORK/bg"
record p2mj "$NARU"; record p2mk "$SHUNG"
check "p2mk 번호를 물려받은 나루 대화 → p2mj" "$(fresh_target p2mk "$NARU")" p2mj
record p2mk "$NARU" 2026-12-21T00:00:00+00:00
check "환경 pane 에도 같은 대화가 잘못 적혔으면 다른 pane 이 먼저" "$(fresh_target p2mk "$NARU")" p2mj
panes p2mk
check "실제 pane 이 닫혀 환경 pane 만 남으면 거절(그 기록은 물려받은 번호로 잘못 적힌 것일 수 있다)" "$(fresh_target p2mk "$NARU")" 거절
panes p2mj p2mk p2ml; record p2mk "$SHUNG"; record p2ml "$NARU"
check "떠 있는 다른 pane 둘에 적혀 하나로 못 좁히면 거절" "$(fresh_target p2mk "$NARU")" 거절
reset; touch "$WORK/bg"; record p2mk "$SHUNG"
check "대화가 어디에도 안 적혔으면 거절(p2mk 를 비우지 않는다)" "$(fresh_target p2mk "$NARU")" 거절
check "대화 번호가 없으면 거절" "$(fresh_target p2mk "")" 거절
rm -f "$WORK/bg"
check "백그라운드가 아니면 옛 동작(환경 pane)" "$(fresh_target p2mk "$SHUNG")" p2mk

echo "▶ 압축 훅 · 요청 — 백그라운드 대화는 환경 pane(p2mk)의 계획서에 스냅샷 · 안내를 적지 않고 요청도 그 pane 으로 열지 않는다"
pane_env() {   # <환경 pane> <명령…> — 아테나 대화의 훅 환경(대화 번호는 환경이 아니라 훅 입력으로만)
  local pane="$1"; shift
  env -u ATHENA_AGENT -u ATHENA_PLAN -u ATHENA_ROLE -u CLAUDE_CODE_SESSION_ID -u CODEX_THREAD_ID PATH="$WORK/bin:$PATH" ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$pane" \
    ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" "$@" 2>/dev/null
}
compact() {   # <pre|post> <환경 pane> <대화>
  printf '{"session_id":"%s","trigger":"auto","source":"compact","cwd":"%s"}' "$3" "$BODY" | pane_env "$2" python3 "$BODY/scripts/hooks/compact-checkpoint.py" "$1"
}
snapshots() { grep -l '^- Auto snapshot:' "$BODY"/plans/task/*.md 2>/dev/null | xargs -n1 basename 2>/dev/null | tr '\n' ' ' | sed 's/ $//'; }
told() { compact post "$1" "$2" | python3 -c 'import sys; text=sys.stdin.read(); print("못 찾음" if "묶인 계획서를 찾지 못했다" in text else " ".join(name for name in ("naru.md", "shung.md") if name in text))'; }
request_pane() {   # <환경 pane> <대화>
  pane_env "$1" python3 -c '
import inspect, sys
sys.path.insert(0, sys.argv[1])
import pane_request
print(pane_request.caller_pane(*([sys.argv[2]] if inspect.signature(pane_request.caller_pane).parameters else [])) or "모름")' "$BODY/scripts/lib" "$2"
}
# 가짜 bin/athena — 요청 열기 인자를 적는다. ask <환경 pane> <대화> → "<훅 결정 deny|안내|없음> <연 요청의 --pane|안 엶>"
mkdir -p "$BODY/bin"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" >> "$FAKE_DIR/asked"\necho '"'"'{"ok":true,"request":{"id":"r-20261223-000000-abcd"}}'"'"'\n' > "$BODY/bin/athena"; chmod +x "$BODY/bin/athena"
ask() {
  rm -f "$WORK/asked"
  local out; out="$(printf '{"session_id":"%s","tool_input":{"questions":[{"question":"어느 쪽?","options":[{"label":"가"},{"label":"나"}]}]}}' "$2" | pane_env "$1" env ATHENA_AGENT=athena-studio-fe python3 "$BODY/scripts/hooks/ask-to-request.py")"
  case "$out" in *'"deny"'*) printf 'deny ' ;; *additionalContext*) printf '안내 ' ;; *) printf '없음 ' ;; esac
  if [ -f "$WORK/asked" ]; then sed -n 's/.*--pane \([^ ]*\).*/\1/p;t
s/.*/pane 없이 엶/p' "$WORK/asked"; else echo '안 엶'; fi
}
reset; touch "$WORK/bg"
record p2mj "$NARU"; record p2mk "$SHUNG"
plan naru p2mj "$NARU"; plan shung p2mk "$SHUNG"
check "압축 뒤 안내는 나루 계획서만" "$(told p2mk "$NARU")" naru.md
compact pre p2mk "$NARU" >/dev/null
check "압축 직전 스냅샷은 나루 계획서에만" "$(snapshots)" naru.md
check "요청은 p2mj 로" "$(request_pane p2mk "$NARU")" p2mj
check "질문도 p2mj 요청으로 연다" "$(ask p2mk "$NARU")" "deny p2mj"
reset; touch "$WORK/bg"
record p2mk "$SHUNG"; plan shung p2mk "$SHUNG"
check "대화가 어디에도 안 적혔으면 묶인 계획서를 못 찾았다고 안내(p2mk 계획서로 이어 가라고 하지 않는다)" "$(told p2mk "$NARU")" "못 찾음"
compact pre p2mk "$NARU" >/dev/null
check "스냅샷도 안 적는다" "$(snapshots)" ""
check "요청 pane 도 모름" "$(request_pane p2mk "$NARU")" 모름
check "질문은 요청으로 열지 않고 고르기 창을 둔다(열면 환경 pane 으로 답이 간다)" "$(ask p2mk "$NARU")" "안내 안 엶"
panes p2mk; record p2mk "$NARU"
check "실제 pane 이 닫혀 이 대화가 잘못 적힌 환경 pane 만 남아도 요청 pane 은 모름" "$(request_pane p2mk "$NARU")" 모름
panes p2mj p2mk; record p2mk "$SHUNG"
rm -f "$WORK/bg"
compact pre p2mk "$SHUNG" >/dev/null
check "백그라운드가 아니면 옛 동작(스냅샷)" "$(snapshots)" shung.md
check "백그라운드가 아니면 옛 동작(안내)" "$(told p2mk "$SHUNG")" shung.md
check "백그라운드가 아니면 옛 동작(요청)" "$(request_pane p2mk "$SHUNG")" p2mk

echo "▶ derived-from 읽기 — 가까운 앞 대화부터 · 없는 파일 · 깨진 줄"
python3 - "$BODY/scripts/lib" "$WORK" <<'PYTEST'
import json, pathlib, sys
sys.path.insert(0, sys.argv[1])
import pane_owner
work = pathlib.Path(sys.argv[2])
path = work / 'derived.jsonl'
path.write_text('{"type":"ai-title"}\n' + json.dumps({'type': 'derived-from', 'sessions': [
    {'id': 'aaaaaaaa-1111', 'via': 'clear'}, {'id': 'bbbbbbbb-2222', 'via': 'compact'}, {'id': 'bbbbbbbb-2222', 'via': 'fork'}, {'id': 'x;rm'}]}) + '\n')
assert pane_owner.parent_sessions(str(path)) == ['bbbbbbbb-2222', 'aaaaaaaa-1111'], pane_owner.parent_sessions(str(path))
assert pane_owner.parent_sessions(str(work / 'none.jsonl')) == []
assert pane_owner.parent_sessions('') == []
(work / 'broken.jsonl').write_text('{"type":"derived-from", 깨짐\n')
assert pane_owner.parent_sessions(str(work / 'broken.jsonl')) == []
table = {10: (9, 'ttys1', 'python3'), 9: (8, 'ttys1', 'claude bg-spare'), 8: (1, '??', 'claude bg-pty-host')}
assert pane_owner.in_claude_background(10, table)
assert not pane_owner.in_claude_background(10, {10: (9, 'ttys1', 'python3'), 9: (1, 'ttys1', 'claude')})
assert not pane_owner.in_claude_background(10, {10: (10, '??', 'python3')})   # 고리 · claude 아님
assert not pane_owner.in_claude_background(10, {})
assert not pane_owner.in_claude_background(10, {10: (9, 'ttys1', 'python3'), 9: (1, '??', '/Users/x/claude-tools/node')})   # 경로에 claude 만 든 것
assert pane_owner.in_claude_background(10, {10: (9, 'ttys1', 'python3'), 9: (1, '??', '/Users/x/.local/bin/claude')})
print('  ✔ 앞 대화 순서 · 없는 파일 · 깨진 줄 · 조상 판정')
PYTEST
check "pane_owner 단위" "$?" 0

[ "$FAIL" = 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit "$FAIL"
