#!/usr/bin/env bash
# 요청(request) 시험 — 작업 트리를 임시 폴더에 복사한 본체 + 임시 데이터 폴더에서 bin/athena request 명령을 끝까지 돌린다.
# 진짜 스튜디오 집(~/.athena-studio) · 이 체크아웃은 건드리지 않는다(임시 폴더만 · 끝나면 지운다).
#
# 사용: test/requests-test.sh            → 항목마다 ✔/✖, 하나라도 ✖ 면 1
#       KEEP=1 test/requests-test.sh     → 임시 폴더를 남긴다
#
# 보는 것(docs/requests.md): 열기 · 자리(팩 데이터 state/requests) · 같은 키는 고치기 · rev 충돌 · 두 번 답하기 거절 · ack(두 번 불러도 됨) ·
# 대화로 답하면 바로 delivered(다른 pane 이 대신 답하면 묻던 pane 에 넣고 answered — 가짜 화면 CLI) · 묻던 pane 이 닫히면 expired · 사람 글이면 훅이 by chat 으로 닫기 · 취소 · 다른 세대 답 거절 · 계획서 done/없어지면 expired · 결정 콘솔(plan-html.mjs)이 요청을 열고 닫기 ·
# 결정 콘솔 [이대로 진행](현황판 /api/action + plan)이 답을 적기(by mobile 은 앱 모바일 브리지) · 사용법 오류
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/requests-test.XXXXXX")" && pwd -P)"
BOARD_PID=''
stop_board() {
  if [ -n "$BOARD_PID" ]; then kill "$BOARD_PID" 2>/dev/null || true; wait "$BOARD_PID" 2>/dev/null || true; BOARD_PID=''; fi
}
cleanup() { stop_board; [ "${KEEP:-}" = 1 ] || rm -rf "$WORK"; }
trap cleanup EXIT
athena_test_reap "$WORK"   # 전에 SIGKILL 로 끊긴 이 시험의 고아 서버
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  ✔ %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  ✖ %s\n' "$1"; [ -n "${2:-}" ] && printf '      %s\n' "$2" | head -c 600 && echo; }
check() { if eval "$2"; then ok "$1"; else bad "$1" "${3:-}"; fi; }
section() { printf '\n%s\n' "$1"; }
unset ATHENA_AGENT ATHENA_STUDIO ATHENA_BOARD_PORT ATHENA_PACK_FAIL_AT
export ATHENA_SCREEN=none ATHENA_BOARD_NO_BROWSER=1 ATHENA_DATA_DIR="$WORK/test-data" ATHENA_HEAVY_LOCK="$WORK/heavy.lock"

B="$WORK/body"
git clone -q "$SRC" "$B" 2>/dev/null || { mkdir -p "$B"; git -C "$B" init -q; }
rsync -a --delete --exclude .git --exclude /plans --exclude /issues --exclude /repos --exclude /.worktrees --exclude /pack --exclude /packs \
  --exclude /archive --exclude /.sync --exclude /.pack-data --exclude /athena.config.json --exclude __pycache__ --exclude '/.board-*' --exclude '/.qa-*' \
  --exclude /.requests --exclude /.jev-log.jsonl --exclude /.events.jsonl --exclude /.migrate-* --exclude node_modules "$SRC/" "$B/"
cd "$B" || exit 1
A() { node scripts/athena.mjs "$@" --json 2>/dev/null | tail -1; }
field() { python3 -c 'import json,sys
d=json.loads(sys.stdin.read() or "{}")
for k in sys.argv[1].split("."):
    if isinstance(d, list): d = d[int(k)] if k.isdigit() and int(k) < len(d) else None
    else: d = d.get(k) if isinstance(d, dict) else None
print("" if d is None else (json.dumps(d) if isinstance(d,(dict,list)) else d))' "$1"; }
printf '{ "boardPort": 47730 }\n' > athena.config.json
A pack test-setup > /dev/null
DIR="$(cd .pack-data/state && pwd -P)/requests"

section "열기 · 자리"
R="$(A request open --kind decision --title '결정 하나' --option 'A :: 첫째' --option B --recommend A --key k1 --pane p1)"
ID="$(echo "$R" | field request.id)"
check "열림 · rev 1 · 팩 acme · pane p1" '[ "$(echo "$R" | field request.state)" = open ] && [ "$(echo "$R" | field request.rev)" = 1 ] && [ "$(echo "$R" | field request.pack)" = acme ] && [ "$(echo "$R" | field request.pane)" = p1 ]' "$R"
check "--html 없는 decision 도 --html 있는 decision 도 decision 그대로" '[ "$(echo "$R" | field request.kind)" = decision ] && HK="$(A request open --kind decision --title 콘솔 --html plans/x.html --key kh)"; [ "$(echo "$HK" | field request.kind)" = decision ] && A request cancel "$(echo "$HK" | field request.id)" >/dev/null' "$R"
check "선택지 · 추천 · 설명" '[ "$(echo "$R" | field request.options.0.recommended)" = True ] && [ "$(echo "$R" | field request.options.0.desc)" = 첫째 ] && [ "$(echo "$R" | field request.options.1.label)" = B ]' "$R"
check "팩 데이터 state/requests/<id>.json · 잠금은 남지 않음" '[ -f "$DIR/$ID.json" ] && [ ! -e "$DIR/.lock" ]'
R="$(A request open --kind decision --title '결정 하나(고침)' --key k1)"
check "같은 키 → 같은 요청을 고친다(rev 2)" '[ "$(echo "$R" | field request.id)" = "$ID" ] && [ "$(echo "$R" | field reused)" = True ] && [ "$(echo "$R" | field request.rev)" = 2 ]' "$R"
check "목록에 하나" '[ "$(A request list | field requests | python3 -c "import json,sys; print(len(json.load(sys.stdin)))")" = 1 ]'
KR="$(A request open --kind question --title '옵션 그대로?' --option 'A :: 첫째' --option B --recommend A --key k-options)"
KID="$(echo "$KR" | field request.id)"
KR="$(A request open --kind question --title '옵션 그대로?(고침)' --key k-options)"
check "옵션 있는 요청을 옵션 없이 다시 열기 → 옵션 유지 · 제목은 고침(rev +1 · reused)" '[ "$(echo "$KR" | field request.id)" = "$KID" ] && [ "$(echo "$KR" | field reused)" = True ] && [ "$(echo "$KR" | field request.rev)" = 2 ] && [ "$(echo "$KR" | field request.title)" = "옵션 그대로?(고침)" ] && [ "$(echo "$KR" | field request.options.0.label)" = A ] && [ "$(echo "$KR" | field request.options.0.recommended)" = True ] && [ "$(echo "$KR" | field request.options.1.label)" = B ]' "$KR"
check "다시 연 뒤 파일에도 옵션이 남는다" '[ "$(A request show "$KID" | field request.options.1.label)" = B ]'
KR="$(A request open --kind question --title '옵션 바꿈' --option C --key k-options)"
check "옵션을 새로 주면 바뀐다(rev +1)" '[ "$(echo "$KR" | field request.rev)" = 3 ] && [ "$(echo "$KR" | field request.options.0.label)" = C ] && [ -z "$(echo "$KR" | field request.options.1.label)" ]' "$KR"
A request answer "$KID" --by app --choice C > /dev/null
KR="$(A request open --kind question --title '답 뒤 다시' --key k-options)"
check "답을 받은 뒤 옵션 없이 다시 열어도 → open · 답 지움 · 옵션 유지" '[ "$(echo "$KR" | field request.state)" = open ] && [ -z "$(echo "$KR" | field request.answer)" ] && [ "$(echo "$KR" | field request.options.0.label)" = C ]' "$KR"
A request cancel "$KID" > /dev/null

section "답하기 · 받기"
check "옛 rev 로 답하면 conflict" '[ "$(A request answer "$ID" --by board --choice A --rev 1 | field error)" = conflict ]'
R="$(A request answer "$ID" --by board --choice A --rev 2)"
check "답함 → answered · 답 기록" '[ "$(echo "$R" | field request.state)" = answered ] && [ "$(echo "$R" | field request.answer.choice)" = A ] && [ "$(echo "$R" | field request.answer.by)" = board ]' "$R"
check "두 번 답하면 conflict" '[ "$(A request answer "$ID" --by app --choice B | field error)" = conflict ]'
check "answered 는 아직 목록에(전달 전)" '[ "$(A request list | field requests.0.id)" = "$ID" ]'
check "ack → delivered" '[ "$(A request ack "$ID" | field request.state)" = delivered ]'
check "ack 두 번 → already" '[ "$(A request ack "$ID" | field already)" = True ]'
check "delivered 는 목록에서 빠지고 --all 에는 있다" '[ -z "$(A request list | field requests.0.id)" ] && [ "$(A request list --all | field requests.0.id)" = "$ID" ]'
check "같은 키로 다시 열면 새 요청" '[ "$(A request open --kind decision --title 다시 --key k1 | field request.id)" != "$ID" ]'

section "질문 · 대화로 답 · 취소"
Q="$(A request open --kind question --title '이 필드가 있나요?' --body '근거 …' | field request.id)"
R="$(A request answer "$Q" --by chat --text '있다')"
check "대화로 답 → 바로 delivered" '[ "$(echo "$R" | field request.state)" = delivered ] && [ -n "$(echo "$R" | field request.deliveredAt)" ]' "$R"
# 다른 pane(아테나)이 대화로 대신 답하면 묻던 pane 은 답을 못 봤다 — 그 pane 에 한 줄을 넣고 answered(에이전트가 ack). 가짜 화면 CLI 로 본다
mkdir -p "$WORK/bin"
cat > "$WORK/bin/athena-studio-cli" <<'CLIEOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
if [ "$1 $2" = "pane get" ]; then
  [ "$3" = pgone ] && exit 1
  printf '{"pane":{"id":"%s"}}\n' "$3"
fi
[ "$1 $2 $3" = "pane run pgone" ] && { echo '{"error":"not_found","message":"없는 pane"}' >&2; exit 1; }
if [ "$1 $2" = "pane list" ]; then
  [ "${FAKE_PANES:-}" = fail ] && exit 3   # 데몬에 못 붙음
  printf '{"panes":[{"id":"p5"},{"id":"pg1"}]}\n'
fi
exit 0
CLIEOF
chmod +x "$WORK/bin/athena-studio-cli"
export FAKE_LOG="$WORK/screen.log"; : > "$FAKE_LOG"
AS() { local caller="$1"; shift; env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$caller" ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/athena.mjs "$@" --json 2>/dev/null | tail -1; }
QR="$(A request open --kind question --title '어떻게 할까요?' --pane p5 | field request.id)"
R="$(AS pg1 request answer "$QR" --by chat --choice '워크트리로' --text '새 워크트리에서 다시')"
check "다른 pane 이 대화로 답 → answered · 묻던 pane 에 보냄" '[ "$(echo "$R" | field request.state)" = answered ] && [ "$(echo "$R" | field sent)" = True ] && grep -q "^pane run p5 \[요청 $QR\] 어떻게 할까요? — 답: 워크트리로 · 새 워크트리에서 다시" "$FAKE_LOG"' "$R | $(cat "$FAKE_LOG")"
check "보낸 뒤 ack → delivered" '[ "$(A request ack "$QR" | field request.state)" = delivered ]'
: > "$FAKE_LOG"
QS="$(A request open --kind question --title 같은pane --pane p5 | field request.id)"
R="$(AS p5 request answer "$QS" --by chat --text 있다)"
check "묻던 pane 에서 대화로 답 → 바로 delivered · 보내지 않음" '[ "$(echo "$R" | field request.state)" = delivered ] && [ ! -s "$FAKE_LOG" ]' "$R | $(cat "$FAKE_LOG")"
QG="$(A request open --kind question --title 닫힌pane --pane pgone | field request.id)"
R="$(AS pg1 request answer "$QG" --by chat --text 있다)"
check "묻던 pane 에 못 보내면 answered 로 남고 sent false(앱에서 다시 보내기)" '[ "$(echo "$R" | field request.state)" = answered ] && [ "$(echo "$R" | field sent)" = False ]' "$R"
A request cancel "$QG" > /dev/null
# 아테나(리드)가 서버 명령 확인 요청을 승인(--by lead · 2026-11-21) — 답한 사람이 lead 로 남고, 묻던 에이전트 pane 에 한 줄.
# 서버 확인 요청은 2026-11-25 부터 바로 delivered(ack 를 기다리지 않는다 — ssh-run.sh 승인 확인은 delivered 도 받는다)
: > "$FAKE_LOG"
QL="$(A request open --kind decision --title '서버 명령 확인' --option 실행 --option 취소 --key server-cmd:abc --pane p5 | field request.id)"
R="$(AS pg1 request answer "$QL" --by lead --choice 실행)"
check "리드가 답 → by lead · delivered · 묻던 pane 에 보냄" '[ "$(echo "$R" | field request.answer.by)" = lead ] && [ "$(echo "$R" | field request.state)" = delivered ] && [ "$(echo "$R" | field sent)" = True ] && grep -q "^pane run p5 \[요청 $QL\] 서버 명령 확인 — 답: 실행" "$FAKE_LOG"' "$R | $(cat "$FAKE_LOG")"
: > "$FAKE_LOG"
QM="$(A request open --kind decision --title '리드 자기 확인' --option 실행 --key server-cmd:def --pane pg1 | field request.id)"
R="$(AS pg1 request answer "$QM" --by lead --choice 실행)"
check "리드가 자기 pane 요청에 답 → delivered · 보내지 않음" '[ "$(echo "$R" | field request.state)" = delivered ] && [ ! -s "$FAKE_LOG" ]' "$R | $(cat "$FAKE_LOG")"
node scripts/athena.mjs request answer "$QM" --by leader --choice 실행 --json > /dev/null 2>&1; check "모르는 --by 는 사용법 오류(2)" '[ $? -eq 2 ]'
A request cancel "$QM" > /dev/null

section "묻던 pane 이 닫힌 요청"
# 가짜 화면: 살아 있는 pane 은 p5 · pg1. 요청에는 연 곳의 데몬(소켓 /x)이 적힌다 — 다른 데몬(/y)의 pane 번호로는 판정하지 않는다
ASK() { env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=pg1 ATHENA_STUDIO_SOCKET="$1" ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/athena.mjs "${@:2}" --json 2>/dev/null | tail -1; }
DQ="$(ASK /x request open --kind question --title 닫힌질문 --pane pdead | field request.id)"
DD="$(ASK /x request open --kind decision --title 닫힌결정 --option A --pane pdead | field request.id)"
A request answer "$DD" --by app --choice A > /dev/null
LQ5="$(ASK /x request open --kind question --title 산질문 --pane p5 | field request.id)"
OTHER="$(ASK /y request open --kind question --title 다른데몬 --pane pdead | field request.id)"
OLDQ="$(ASK /x request open --kind question --title 옛요청 --pane pdead | field request.id)"
python3 -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d.pop("screen",None); json.dump(d,open(p,"w"))' "$DIR/$OLDQ.json"
NOPANE="$(env ATHENA_SCREEN=none ATHENA_STUDIO_SOCKET=/x node scripts/athena.mjs request open --kind question --title pane없음 --json 2>/dev/null | tail -1 | field request.id)"
check "열 때 데몬(소켓)을 적는다 · pane 이 없으면 적지 않는다" '[ "$(A request show "$DQ" | field request.screen)" = /x ] && [ -z "$(A request show "$NOPANE" | field request.screen)" ]'
: > "$FAKE_LOG"
FAKE_PANES=fail ASK /x request list > /dev/null
check "화면을 못 읽으면(데몬 꺼짐) 아무것도 닫지 않는다" '[ "$(A request show "$DQ" | field request.state)" = open ] && [ "$(A request show "$DD" | field request.state)" = answered ]'
A request list > /dev/null
check "소켓 · 화면이 없는 목록(ATHENA_SCREEN=none)은 닫지 않는다" '[ "$(A request show "$DQ" | field request.state)" = open ]'
: > "$FAKE_LOG"
R="$(ASK /x request list)"
check "닫힌 pane 의 질문(open) → expired · 묻던 pane 이 닫혔다" '[ "$(A request show "$DQ" | field request.state)" = expired ] && [ "$(A request show "$DQ" | field request.closedReason)" = "묻던 pane 이 닫혔다" ]'
check "닫힌 pane 의 결정(answered)도 expired · 목록에서 빠진다" '[ "$(A request show "$DD" | field request.state)" = expired ] && ! echo "$R" | grep -q "$DD"'
check "살아 있는 pane 의 질문은 열린 채" '[ "$(A request show "$LQ5" | field request.state)" = open ] && echo "$R" | grep -q "$LQ5"'
check "다른 데몬 · 데몬을 모르는 옛 요청 · pane 없는 요청은 그대로" '[ "$(A request show "$OTHER" | field request.state)" = open ] && [ "$(A request show "$OLDQ" | field request.state)" = open ] && [ "$(A request show "$NOPANE" | field request.state)" = open ]'
check "pane 목록은 목록 한 번에 한 번만 읽는다" '[ "$(grep -c "^pane list" "$FAKE_LOG")" = 1 ]' "$(cat "$FAKE_LOG")"
for LEFT in "$LQ5" "$OTHER" "$OLDQ" "$NOPANE"; do A request cancel "$LEFT" > /dev/null; done

section "대화로 답한 질문 — pane-session 훅(UserPromptSubmit)"
# 묻던 pane(pc1)에 사람이 직접 글을 쓰면 그 pane 의 열린 질문만 by chat 으로 닫는다. session_id 를 주지 않아 pane 기록은 쓰지 않는다
SAY() { printf '%s' "$(python3 -c 'import json,sys; print(json.dumps({"hook_event_name":"UserPromptSubmit","prompt":sys.argv[1]}))' "$2")" \
  | env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="$1" ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" python3 scripts/hooks/pane-session.py; }
CQ="$(ASK /x request open --kind question --title 대화질문 --pane pc1 | field request.id)"
CO="$(ASK /x request open --kind question --title 남의질문 --pane pc2 | field request.id)"
CA="$(ASK /x request open --kind question --title 앱에서답함 --pane pc1 | field request.id)"
A request answer "$CA" --by app --choice 가 > /dev/null
CD="$(ASK /x request open --kind decision --title 대화결정 --option A --pane pc1 | field request.id)"
OUT="$(SAY pc1 "[요청 $CQ] 대화질문 — 답: 가")"
check "앱 답 줄([요청 <id>] … 답:)은 대화 답으로 치지 않는다" '[ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$OUT"
OUT="$(SAY pc1 '[athena-studio-fe → 아테나] 끝났습니다')"
check "pane 사이 글([누구 → 누구])도 치지 않는다" '[ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$OUT"
OUT="$(SAY pc1 '<system-reminder>자동</system-reminder>')"
check "시스템 글(<…>)도 치지 않는다" '[ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$OUT"
# 괄호 없이 들어오는 도구 글 — lead-fresh.py 가 아테나에 넣는 📦 한 줄(lead-send --note) · 현황판 🚪 · /clear 뒤 재개 지시(2026-11-12 p4o 가 아테나 질문 둘을 닫음)
OUT="$(SAY pc1 '📦 p4o 새로 시작 — plans/task/20261112-x.md')"
check "📦 새로 시작 알림은 치지 않는다" '[ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$OUT"
OUT="$(SAY pc1 '📦 p4o 새로 시작 못 함(새 입력) — 대화는 그대로 · plans/task/20261112-x.md')"
check "📦 새로 시작 못 함 알림도 치지 않는다" '[ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$OUT"
OUT="$(SAY pc1 '🚪 p4o 닫음 — 맡은 일이 끝남(x)')"
check "🚪 pane 닫음 알림도 치지 않는다" '[ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$OUT"
for ROLE in lead agent; do
  RESUME="$(python3 -c 'import importlib.util,sys; s=importlib.util.spec_from_file_location("lf","scripts/lead-fresh.py"); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(m.resume_text("plans/task/20261112-x.md", sys.argv[1]))' "$ROLE")"
  OUT="$(SAY pc1 "$RESUME")"
  check "새로 시작 뒤 재개 지시($ROLE)도 치지 않는다" '[ -n "$RESUME" ] && [ "$(A request show "$CQ" | field request.state)" = open ] && [ -z "$OUT" ]' "$RESUME / $OUT"
done
OUT="$(SAY pc1 'plans/task/20261112-x.md 이어서 해 줘')"
check "사람이 쓴 '<계획서> 이어서' 는 사람 글이다(재개 지시 꼬리표가 없다)" '[ "$(A request show "$CQ" | field request.state)" = delivered ]' "$OUT"
CQ="$(ASK /x request open --kind question --title 대화질문2 --pane pc1 | field request.id)"
OUT="$(SAY pc1 '  워크트리로 해 주세요  ')"
check "사람 글 → 그 pane 의 열린 질문은 by chat 으로 delivered · 답 글 적기" '[ "$(A request show "$CQ" | field request.state)" = delivered ] && [ "$(A request show "$CQ" | field request.answer.by)" = chat ] && [ "$(A request show "$CQ" | field request.answer.text)" = "워크트리로 해 주세요" ]' "$(A request show "$CQ")"
check "훅 추가 문맥으로 닫은 질문을 알린다(답이 아니었으면 다시 물어라)" 'echo "$OUT" | python3 -c "import json,sys; o=json.load(sys.stdin)[\"hookSpecificOutput\"]; sys.exit(0 if o[\"hookEventName\"]==\"UserPromptSubmit\" and \"$CQ\" in o[\"additionalContext\"] and \"다시 물어라\" in o[\"additionalContext\"] else 1)"' "$OUT"
check "다른 pane 의 질문은 그대로" '[ "$(A request show "$CO" | field request.state)" = open ]'
check "answered(앱에서 이미 답함) · decision 은 건드리지 않는다" '[ "$(A request show "$CA" | field request.state)" = answered ] && [ "$(A request show "$CD" | field request.state)" = open ]'
OUT="$(SAY pc1 '또 한마디')"
check "닫을 질문이 없으면 아무것도 내지 않는다" '[ -z "$OUT" ]' "$OUT"
for LEFT in "$CO" "$CA" "$CD"; do A request cancel "$LEFT" > /dev/null; done
C="$(A request open --kind question --title 취소할것 | field request.id)"
check "취소 → cancelled · 이유" '[ "$(A request cancel "$C" --reason 필요없음 | field request.closedReason)" = 필요없음 ]'
check "취소한 것 다시 취소 → conflict" '[ "$(A request cancel "$C" | field error)" = conflict ]'

section "세대 · 계획서"
S="$(A request open --kind question --title 옛세대 | field request.id)"
python3 -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d["generation"]=d["generation"]-1; json.dump(d,open(p,"w"))' "$DIR/$S.json"
check "다른 세대 요청에 답 → stale" '[ "$(A request answer "$S" --by board --choice x | field error)" = stale ]'
mkdir -p plans/task
printf '# 일\n\n## Checkpoint\n- Status: in_progress\n' > plans/task/20261021-x.md
P="$(A request open --kind question --title 계획서질문 --plan plans/task/20261021-x.md | field request.id)"
check "계획서 진행 중이면 열린 채" 'A request list | grep -q "$P"'
sed -i.bak 's/in_progress/done/' plans/task/20261021-x.md
A request list > /dev/null
check "계획서 done 이어도 답 기다리는 질문(open)은 그대로 열린 채" '[ "$(A request show "$P" | field request.state)" = open ] && A request list | grep -q "$P"'
A request answer "$P" --by app --choice x > /dev/null
A request list > /dev/null
check "답이 온 질문(answered)도 계획서 done 이어도 ack 까지 유지" '[ "$(A request show "$P" | field request.state)" = answered ] && A request list | grep -q "$P"'
DEC="$(A request open --kind decision --title 결정콘솔 --html plans/x.html --key kd --plan plans/task/20261021-x.md | field request.id)"
A request answer "$DEC" --by board --choice x > /dev/null
A request list > /dev/null
check "결정 콘솔(answered)은 계획서 done → expired" '[ "$(A request show "$DEC" | field request.state)" = expired ] && [ "$(A request show "$DEC" | field request.closedReason)" = "계획서가 done" ]'
NOHTML="$(A request open --kind decision --title 콘솔없음 --option A --plan plans/task/20261021-x.md | field request.id)"
A request list > /dev/null
check "콘솔 없는 decision 은 계획서 done 이어도 답을 기다린다" '[ "$(A request show "$NOHTML" | field request.state)" = open ]'
A request cancel "$NOHTML" --reason 시험 > /dev/null
PLANKEY="$(A request open --kind decision --title 콘솔등록실패 --key plan:plans/task/20261021-x.md --plan plans/task/20261021-x.md | field request.id)"
A request list > /dev/null
check "plan:<계획서> 키 decision(자동 리뷰 대체 요청)은 html 이 없어도 계획서 done → expired" '[ "$(A request show "$PLANKEY" | field request.state)" = expired ]'
check "유지된 answered 질문은 사람이 cancel 로 거둘 수 있다" '[ "$(A request cancel "$P" --reason 받을-pane-없음 | field request.state)" = cancelled ]'
MISSING="$(A request open --kind question --title 없는계획서 --plan plans/task/없음.md | field request.id)"
A request list > /dev/null
check "계획서가 없어도 답 기다리는 질문은 열린 채" '[ "$(A request show "$MISSING" | field request.state)" = open ]'
printf '# 일\n\n## Checkpoint\n- Status: in_progress\n' > plans/task/20261021-abs.md
ABS="$(A request open --kind question --title 절대경로 --plan "$B/plans/task/20261021-abs.md" | field request.id)"
check "절대 경로 --plan 은 본체 기준 논리 경로로 저장된다" '[ "$(A request show "$ABS" | field request.links.plan)" = plans/task/20261021-abs.md ]'
A request answer "$ABS" --by app --choice x > /dev/null
A request list > /dev/null
check "논리 경로라 계획서를 찾는다(진행 중이면 answered 그대로)" '[ "$(A request show "$ABS" | field request.state)" = answered ]'
BIG="$WORK/big"; mkdir -p "$BIG"
for n in $(seq 1 60); do A request open --kind question --title "채우기 $n $(printf 'x%.0s' $(seq 1 2000))" > /dev/null; done
node scripts/athena.mjs request list --all --json 2>/dev/null | wc -c | tr -d ' ' > "$BIG/pipe"
node scripts/athena.mjs request list --all --json > "$BIG/file" 2>/dev/null
check "--json 출력이 파이프로도 끝까지 나온다(64KB 넘는 목록)" '[ "$(wc -c < "$BIG/file" | tr -d " ")" -gt 70000 ] && [ "$(cat "$BIG/pipe")" = "$(wc -c < "$BIG/file" | tr -d " ")" ]' "파이프 $(cat "$BIG/pipe") · 파일 $(wc -c < "$BIG/file")"

section "결정 콘솔(plan-html.mjs)"
mkdir -p plans/feature
printf '# 기능\n\n## Checkpoint\n- Status: planned\n' > plans/feature/20261021-y.md
printf '{"title":"기능 Y","type":"feature","scope":"-","summary":"-","decisions":[{"id":"D1","title":"하나","type":"single","required":true,"options":[{"label":"가"},{"label":"나"}]},{"id":"D2","title":"둘","type":"single","required":true,"options":[{"label":"다"}]}]}' > "$WORK/plan.json"
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-y.md --data "$WORK/plan.json" --pane p9 > /dev/null 2>&1
R="$(A request list)"
check "안 정한 결정 → decision 요청(키 plan:<경로> · html · pane)" 'echo "$R" | python3 -c "import json,sys; r=[x for x in json.load(sys.stdin)[\"requests\"] if x[\"dedupeKey\"]==\"plan:plans/feature/20261021-y.md\"]; sys.exit(0 if len(r)==1 and r[0][\"kind\"]==\"decision\" and r[0][\"links\"][\"html\"]==\"plans/feature/20261021-y.html\" and r[0][\"pane\"]==\"p9\" else 1)"' "$R"
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-y.md --decide D1='가' > /dev/null 2>&1
check "하나만 정하면 열린 채" 'A request list | grep -q "plan:plans/feature/20261021-y.md"'
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-y.md --decide D2='다' > /dev/null 2>&1
check "다 정하면 delivered(답 기록)" 'A request list --all | python3 -c "import json,sys; r=[x for x in json.load(sys.stdin)[\"requests\"] if x[\"dedupeKey\"]==\"plan:plans/feature/20261021-y.md\"]; sys.exit(0 if r and r[-1][\"state\"]==\"delivered\" and \"D1=가\" in r[-1][\"answer\"][\"choice\"] else 1)"'

node scripts/plan-html.mjs plans/feature/20261021-y.md --reason D1='겹치면 탁해서' > /dev/null 2>&1
check "--reason 은 그 결정에 고른 이유를 남긴다(확정값 그대로)" 'python3 -c "import json,re,sys; plan=json.loads(re.search(r\"const PLAN = (.*?)\\n</script>\", open(\"plans/feature/20261021-y.html\").read(), re.S).group(1)); d1=[d for d in plan[\"decisions\"] if d[\"id\"]==\"D1\"][0]; sys.exit(0 if d1.get(\"reason\")==\"겹치면 탁해서\" and d1.get(\"decided\") else 1)"'
check "--reason 에 없는 결정 id 면 실패" '! node scripts/plan-html.mjs plans/feature/20261021-y.md --reason D9="없음" > /dev/null 2>&1'

section "결정 콘솔 [이대로 진행] → 현황판이 답을 적는다"
printf '# 기능 Z\n\n## Checkpoint\n- Status: planned\n' > plans/feature/20261021-z.md
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-z.md --data "$WORK/plan.json" --pane p9 > /dev/null 2>&1
# 서버는 임시 HOME 으로 — 진짜 ~/.claude/projects · ~/.codex/sessions 대화 기록을 읽지 않게
mkdir -p "$WORK/home"
HOME="$WORK/home" ATHENA_BOARD_PORT=47730 node scripts/board/server.mjs >"$WORK/board.log" 2>&1 &
BOARD_PID=$!
athena_test_guard "$BOARD_PID"
for attempt in $(seq 1 40); do curl -sf http://127.0.0.1:47730/api/state >/dev/null && break; sleep 0.1; done
TOKEN="$(A pack board-token | field token)"
HDR=(-H "Origin: http://localhost:47730" -H "x-board-token: $TOKEN" -H "content-type: application/json")
CODE="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${HDR[@]}" -d '{"pane":"p-없음","plan":"plans/feature/20261021-z.md","text":"[작업계획서 결정사항 확정] 기능 Z"}' http://127.0.0.1:47730/api/action)"
R="$(A request list)"
check "pane 이 없어 보내지는 못해도(400) 답은 적힘(answered · by board)" '[ "$CODE" = 400 ] && echo "$R" | python3 -c "import json,sys; r=[x for x in json.load(sys.stdin)[\"requests\"] if x[\"dedupeKey\"]==\"plan:plans/feature/20261021-z.md\"]; sys.exit(0 if r and r[0][\"state\"]==\"answered\" and r[0][\"answer\"][\"by\"]==\"board\" else 1)"' "$CODE $R"
CODE="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${HDR[@]}" -d '{"pane":"p-없음","plan":"../etc/x.md","text":"x"}' http://127.0.0.1:47730/api/action)"
check "plans/ 밖 경로는 요청을 건드리지 않는다" '[ "$CODE" = 400 ]'
# 낡은 콘솔 — 콘솔을 연 뒤 결정이 더해졌으면(콘솔 판 D1 · 지금 D1 · D2) 받지 않고 요청도 닫지 않는다
printf '# 기능 W\n\n## Checkpoint\n- Status: planned\n' > plans/feature/20261021-w.md
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-w.md --data "$WORK/plan.json" --pane p9 > /dev/null 2>&1
wstate() { A request list --all | python3 -c "import json,sys; r=[x for x in json.load(sys.stdin)[\"requests\"] if x[\"dedupeKey\"]==\"plan:plans/feature/20261021-w.md\"]; print(r[-1][\"state\"] if r else \"\")"; }
OUT="$(curl -s -w '\n%{http_code}' -X POST "${HDR[@]}" -d '{"pane":"p-없음","plan":"plans/feature/20261021-w.md","decisions":["D1"],"text":"[작업계획서 결정사항 확정] 기능 W"}' http://127.0.0.1:47730/api/action)"
check "낡은 콘솔(결정 판이 다름) → 409 · stale · 계획서가 바뀌었어요" '[ "$(echo "$OUT" | tail -1)" = 409 ] && echo "$OUT" | head -1 | grep -q "\"stale\":true" && echo "$OUT" | head -1 | grep -q "계획서가 바뀌었어요"' "$OUT"
check "낡은 콘솔의 답으로는 요청을 닫지 않는다(open 그대로)" '[ "$(wstate)" = open ]' "$(wstate)"
OUT="$(curl -s -w '\n%{http_code}' -X POST "${HDR[@]}" -d '{"pane":"p-없음","plan":"plans/feature/20261021-w.md","decisions":["D2","D1"],"text":"[작업계획서 결정사항 확정] 기능 W"}' http://127.0.0.1:47730/api/action)"
check "판이 같으면(순서 무관) 받아 답을 적는다(pane 이 없어 400 · answered)" '[ "$(echo "$OUT" | tail -1)" = 400 ] && [ "$(wstate)" = answered ]' "$OUT $(wstate)"
# 앱 모바일 브리지가 폰 답을 보낼 때 — by mobile 만 받고 그 밖의 값은 board
printf '# 기능 M\n\n## Checkpoint\n- Status: planned\n' > plans/feature/20261021-m.md
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-m.md --data "$WORK/plan.json" --pane p9 > /dev/null 2>&1
mby() { A request list --all | python3 -c "import json,sys; r=[x for x in json.load(sys.stdin)[\"requests\"] if x[\"dedupeKey\"]==\"plan:plans/feature/20261021-$1.md\"]; print(r[-1][\"answer\"][\"by\"] if r and r[-1].get(\"answer\") else \"\")"; }
CODE="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${HDR[@]}" -d '{"pane":"p-없음","plan":"plans/feature/20261021-m.md","by":"mobile","text":"[작업계획서 결정사항 확정] 기능 M"}' http://127.0.0.1:47730/api/action)"
check "by mobile 로 보내면 답이 by mobile 로 적힌다" '[ "$CODE" = 400 ] && [ "$(mby m)" = mobile ]' "$CODE $(mby m)"
printf '# 기능 N\n\n## Checkpoint\n- Status: planned\n' > plans/feature/20261021-n.md
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-n.md --data "$WORK/plan.json" --pane p9 > /dev/null 2>&1
curl -s -o /dev/null -X POST "${HDR[@]}" -d '{"pane":"p-없음","plan":"plans/feature/20261021-n.md","by":"chat","text":"[작업계획서 결정사항 확정] 기능 N"}' http://127.0.0.1:47730/api/action
check "mobile 이 아닌 by 는 board 로 적는다" '[ "$(mby n)" = board ]' "$(mby n)"
env ATHENA_SCREEN=studio ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p9 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/bin/athena-studio-cli" node scripts/plan-html.mjs plans/feature/20261021-z.md --decide D1='가' D2='다' > /dev/null 2>&1
check "확정하면 delivered(콘솔 답은 그대로)" 'A request list --all | python3 -c "import json,sys; r=[x for x in json.load(sys.stdin)[\"requests\"] if x[\"dedupeKey\"]==\"plan:plans/feature/20261021-z.md\"]; sys.exit(0 if r and r[-1][\"state\"]==\"delivered\" and r[-1][\"answer\"][\"by\"]==\"board\" else 1)"'

section "현황판 /items/ — 결정 콘솔 화면 참조 그림(아이템 폴더 그림만 읽기 전용)"
ITEMS_DIR="$(mkdir -p docs/knowledge/items/demo && cd docs/knowledge/items && pwd -P)"
printf 'PNG' > "$ITEMS_DIR/demo/s1.png"; printf '<svg xmlns="http://www.w3.org/2000/svg"/>' > "$ITEMS_DIR/demo/s2.svg"; printf 'x' > "$ITEMS_DIR/demo/note.md"
printf 'SECRET' > "$WORK/outside.png"; ln -sf "$WORK/outside.png" "$ITEMS_DIR/demo/link.png"
icode() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
check "아이템 폴더 png 는 200 · image/png · 쓰기 토큰 없이" '[ "$(icode http://127.0.0.1:47730/items/demo/s1.png)" = 200 ] && curl -sI http://127.0.0.1:47730/items/demo/s1.png | grep -qi "^content-type: image/png"'
check "svg 는 CSP sandbox · nosniff · CORP same-origin 으로 가둔다" 'H="$(curl -sI http://127.0.0.1:47730/items/demo/s2.svg)"; echo "$H" | grep -qi "^content-type: image/svg+xml" && echo "$H" | grep -qi "^content-security-policy:.*sandbox" && echo "$H" | grep -qi "^x-content-type-options: nosniff" && echo "$H" | grep -qi "^cross-origin-resource-policy: same-origin"' "$(curl -sI http://127.0.0.1:47730/items/demo/s2.svg)"
check "그림이 아닌 확장자(md) 는 404" '[ "$(icode http://127.0.0.1:47730/items/demo/note.md)" = 404 ]'
check "경로 탈출(%2e%2e · 인코딩한 /) 은 404" '[ "$(icode --path-as-is "http://127.0.0.1:47730/items/%2e%2e/%2e%2e/%2e%2e/athena.config.png")" = 404 ] && [ "$(icode "http://127.0.0.1:47730/items/demo%2f..%2f..%2f..%2fx.png")" = 404 ]'
check "아이템 폴더 밖을 가리키는 링크는 404(내용을 내보내지 않는다)" '[ "$(icode http://127.0.0.1:47730/items/demo/link.png)" = 404 ] && ! curl -s http://127.0.0.1:47730/items/demo/link.png | grep -q SECRET'
check "쓰기(POST)는 받지 않는다" '[ "$(icode -X POST http://127.0.0.1:47730/items/demo/s1.png)" = 404 ]'

section "사건 기록(docs/events.md)"
EV="$(cd .pack-data/state && pwd -P)/events.jsonl"
states() { python3 -c 'import json,sys
print(" ".join(e["state"] for e in map(json.loads, open(sys.argv[1])) if e["type"]=="request" and e["id"]==sys.argv[2]))' "$EV" "$1"; }
check "팩 데이터 state/events.jsonl 에 남는다" '[ -s "$EV" ]'
check "요청 흐름이 그대로(열기 · 고쳐 열기 · 답 · 받음 — ack 두 번째는 안 남음)" '[ "$(states "$ID")" = "open open answered delivered" ]' "$(states "$ID")"
check "대화로 답 → delivered 한 줄(by chat)" '[ "$(states "$Q")" = "open delivered" ] && grep "\"id\":\"$Q\"" "$EV" | tail -1 | grep -q "\"by\":\"chat\""'
check "취소(답 온 질문 취소 포함)도 남는다" '[ "$(states "$C")" = "open cancelled" ] && [ "$(states "$P")" = "open answered cancelled" ]'
check "줄마다 형식 · 시각 · 팩" 'python3 -c "import json,sys; es=[json.loads(l) for l in open(sys.argv[1])]; sys.exit(0 if all(e[\"v\"]==1 and e[\"at\"] and e[\"pack\"]==\"acme\" for e in es) else 1)" "$EV"'
node scripts/lib/events.mjs verify repo=r1 ok=false strict=true failed='lint|test'
check "셸에서 남기기 — 참거짓은 참거짓으로" 'tail -1 "$EV" | python3 -c "import json,sys; e=json.load(sys.stdin); sys.exit(0 if e[\"type\"]==\"verify\" and e[\"ok\"] is False and e[\"strict\"] is True and e[\"failed\"]==\"lint|test\" else 1)"' "$(tail -1 "$EV")"
M="$(curl -s 'http://127.0.0.1:47730/api/metrics?days=7')"
check "현황판 /api/metrics — 요청 사건을 세고 계획서에 제목을 붙인다" 'echo "$M" | python3 -c "import json,sys; m=json.load(sys.stdin); p=[x for x in m[\"plans\"] if x[\"plan\"]==\"plans/task/20261021-x.md\"]; sys.exit(0 if m[\"events\"]>0 and m[\"current\"][\"asks\"]>=5 and p and p[0][\"title\"]==\"일\" and p[0][\"exists\"] else 1)"' "$M"
W="$(curl -s 'http://127.0.0.1:47730/api/metrics/work?since=2026-10-01&review=with')"
check "현황판 /api/metrics/work — 시작 날짜 · 리뷰 나눠 작업 안쪽 합계를 준다" 'echo "$W" | python3 -c "import json,sys; w=json.load(sys.stdin); sys.exit(0 if set(w[\"totals\"])=={\"think\",\"wait\",\"check\",\"other\",\"read\"} and \"linked\" in w[\"sessions\"] else 1)"' "$W"
check "현황판 /api/state — 주 본체라 [정비] 탭을 보인다(maintenance)" '[ "$(curl -s http://127.0.0.1:47730/api/state | field maintenance)" = True ]'
check "scripts/metrics.mjs — 요약을 찍는다" 'node scripts/metrics.mjs | grep -q "작업당 질문" && [ "$(node scripts/metrics.mjs --all --json | field days)" = "" ]'
# 위에서 띄운 현황판도 훑을 때마다 같은 일을 한다 — 끄고 본 기록을 지운 뒤 처음부터
stop_board
rm -f .pack-data/state/plan-status.json
BEFORE="$(wc -l < "$EV")"
observe() { node --input-type=module -e "import { observePlanStatus } from './scripts/lib/events.mjs'; observePlanStatus(process.cwd(), JSON.parse(process.argv[1]))" "$1"; }
observe '[{"id":"plans/task/a.md","grade":"light","status":"planned"}]'
check "계획서 상태 — 처음 볼 때는 적어 두기만" '[ "$(wc -l < "$EV")" = "$BEFORE" ] && [ -f .pack-data/state/plan-status.json ]'
observe '[{"id":"plans/task/a.md","grade":"light","status":"in_progress"},{"id":"plans/task/b.md","grade":"light","status":"planned"}]'
observe '[{"id":"plans/task/a.md","grade":"light","status":"in_progress"},{"id":"plans/task/b.md","grade":"light","status":"planned"}]'
check "바뀐 것 · 새로 생긴 것만 한 번씩(같으면 안 남김)" 'python3 -c "import json,sys; es=[json.loads(l) for l in open(sys.argv[1])][int(sys.argv[2]):]; sys.exit(0 if [(e[\"plan\"],e[\"from\"],e[\"to\"]) for e in es]==[(\"plans/task/a.md\",\"planned\",\"in_progress\"),(\"plans/task/b.md\",None,\"planned\")] else 1)" "$EV" "$BEFORE"' "$(tail -2 "$EV")"

section "에이전트 고르기 질문(scripts/hooks/ask-to-request.py)"
ASK_EVENT='{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"어느 방식으로 할까요?","header":"방식","multiSelect":true,"options":[{"label":"A 안 (Recommended)","description":"작게 고친다","preview":"diff A"},{"label":"B 안","description":"크게 고친다"}]},{"question":"브랜치는?","header":"브랜치","multiSelect":false,"options":[{"label":"main","description":"기준"},{"label":"dev","description":"개발"}]}]}}'
# 질문 하나짜리 — 지금처럼 요청 하나(선택지 · 추천 · 미리보기 그대로)
ASK_ONE='{"tool_name":"AskUserQuestion","tool_input":{"questions":[{"question":"어느 방식으로 할까요?","header":"방식","multiSelect":true,"options":[{"label":"A 안 (Recommended)","description":"작게 고친다","preview":"diff A"},{"label":"B 안","description":"크게 고친다"}]}]}}'
BEFORE_ASK="$(ls "$DIR" | wc -l)"
ATHENA_AGENT= python3 scripts/hooks/ask-to-request.py <<< "$ASK_EVENT" > "$WORK/ask-athena.out"
check "아테나 세션(ATHENA_AGENT 없음)은 그대로 — 요청도 안 열고 막지도 않는다" '[ ! -s "$WORK/ask-athena.out" ] && [ "$(ls "$DIR" | wc -l)" = "$BEFORE_ASK" ]'
ATHENA_AGENT=athena-studio-fe ATHENA_PLAN=plans/task/20261021-x.md python3 scripts/hooks/ask-to-request.py <<< "$ASK_ONE" > "$WORK/ask-agent.out"
check "에이전트 세션 — 질문 하나는 요청 하나(지금 그대로)" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_ASK ))" = 1 ]'
check "도구는 막고 요청 번호를 안내한다(deny)" 'python3 -c "import json,sys; o=json.load(open(sys.argv[1]))[\"hookSpecificOutput\"]; sys.exit(0 if o[\"permissionDecision\"]==\"deny\" and o[\"permissionDecisionReason\"].count(\"r-20\")==1 and \"ack\" in o[\"permissionDecisionReason\"] else 1)" "$WORK/ask-agent.out"' "$(cat "$WORK/ask-agent.out")"
AQ="$(python3 -c 'import json,sys,re; print(re.findall(r"r-\d{8}-\d{6}-\w{4}", json.load(open(sys.argv[1]))["hookSpecificOutput"]["permissionDecisionReason"])[0])' "$WORK/ask-agent.out")"
check "질문 · 선택지(설명 · 추천 표시 · 미리보기) · 계획서가 요청에 담긴다" 'A request show "$AQ" | python3 -c "import json,sys; r=json.load(sys.stdin)[\"request\"]; o=r[\"options\"]; sys.exit(0 if r[\"kind\"]==\"question\" and r[\"state\"]==\"open\" and r[\"title\"]==\"어느 방식으로 할까요?\" and [x[\"label\"] for x in o]==[\"A 안\",\"B 안\"] and o[0].get(\"recommended\") and o[0][\"desc\"]==\"작게 고친다\" and \"diff A\" in r[\"body\"] and \"여러 개\" in r[\"body\"] and r[\"links\"][\"plan\"]==\"plans/task/20261021-x.md\" else 1)"'
check "[작업] 팝업 답 경로 그대로 — 고르면 answered, 받으면 ack → delivered" '[ "$(A request answer "$AQ" --by app --choice "A 안" --text "B 도 같이" | field request.state)" = answered ] && [ "$(A request ack "$AQ" | field request.state)" = delivered ]'
# 계획서 없는 에이전트가 질문 둘 — 콘솔을 만들 자리가 없어도 카드는 하나(질문 전부를 본문에 · 답은 글로)
BEFORE_ASK="$(ls "$DIR" | wc -l)"
ATHENA_AGENT=athena-studio-fe ATHENA_PLAN= python3 scripts/hooks/ask-to-request.py <<< "$ASK_EVENT" > "$WORK/ask-many.out"
MQ="$(python3 -c 'import json,sys,re; print(re.findall(r"r-\d{8}-\d{6}-\w{4}", json.load(open(sys.argv[1]))["hookSpecificOutput"]["permissionDecisionReason"])[0])' "$WORK/ask-many.out")"
check "계획서 없는 에이전트의 질문 2개 → 요청 하나(제목에 질문 수 · 본문에 질문마다 선택지 · 추천 · 미리보기)" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_ASK ))" = 1 ] && grep -q "질문 2개를 요청 하나로" "$WORK/ask-many.out" && A request show "$MQ" | python3 -c "import json,sys; r=json.load(sys.stdin)[\"request\"]; b=r[\"body\"]; sys.exit(0 if r[\"title\"]==\"질문 2개 — 어느 방식으로 할까요?\" and not r[\"options\"] and \"1. [방식] 어느 방식으로 할까요? (여러 개 고를 수 있음)\" in b and \"나머지는 메모에\" not in b and \"- A 안 (추천) — 작게 고친다\" in b and \"diff A\" in b and \"2. [브랜치] 브랜치는?\" in b and \"- dev — 개발\" in b else 1)"' "$(cat "$WORK/ask-many.out"; A request show "$MQ")"
check "묶은 요청도 [작업] 답 경로 그대로 — 글로 답하면 answered → ack → delivered" '[ "$(A request answer "$MQ" --by app --text "1. A 안 / 2. main" | field request.state)" = answered ] && [ "$(A request ack "$MQ" | field request.state)" = delivered ]'
# 이어 보낸 pane — pane 기록의 계획서가 환경 ATHENA_PLAN(옛 계획서)보다 먼저
printf '# 새\n\n## Checkpoint\n- Status: in_progress\n' > plans/task/20261021-new.md
mkdir -p .pack-data/state/pane-sessions
printf '{"plan":"plans/task/20261021-new.md"}\n' > .pack-data/state/pane-sessions/pt1.json
ATHENA_AGENT=athena-studio-fe ATHENA_PLAN=plans/task/20261021-x.md python3 -c "
import sys; sys.path.insert(0,'scripts/hooks'); import importlib.util
spec=importlib.util.spec_from_file_location('hook','scripts/hooks/ask-to-request.py'); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
print(m.plan_of('pt1'), m.plan_of('pnone'))" > "$WORK/plan-of.out"
check "계획서는 pane 기록이 먼저, 기록이 없으면 환경 ATHENA_PLAN" '[ "$(cat "$WORK/plan-of.out")" = "plans/task/20261021-new.md plans/task/20261021-x.md" ]' "$(cat "$WORK/plan-of.out")"
check "deny 안내 — 닫힌 요청은 다시 열라고 알린다(영원히 기다리지 않게)" 'grep -q "expired" "$WORK/ask-agent.out"'
# 요청을 못 열면(여기서는 bin/athena 를 가짜로 바꿔) 흔적이 남고 에이전트에게 알린다
mv bin/athena bin/athena.real; printf '#!/bin/sh\necho nope >&2; exit 1\n' > bin/athena; chmod +x bin/athena
ATHENA_AGENT=athena-studio-fe ATHENA_PLAN= python3 scripts/hooks/ask-to-request.py <<< "$ASK_EVENT" > "$WORK/ask-fail.out"
mv bin/athena.real bin/athena
check "요청을 못 열면 막지 않고 알린다 + events.jsonl 에 request-hook-failed" 'grep -q additionalContext "$WORK/ask-fail.out" && ! grep -q permissionDecision "$WORK/ask-fail.out" && grep request-hook-failed "$EV" | tail -1 | grep -q "pack.:.acme"' "$(cat "$WORK/ask-fail.out")"
# 아테나 pane(인자 lead · ATHENA_AGENT 없음) — 안 보고 있을 때만 요청. 화면 계층은 시험에서 가짜로 바꿔 끼운다
lead_ask() { # $1=pane 포커스(true|false|error|nopane)
  python3 - "$1" <<'PYLEAD'
import sys, io, json, os, importlib.util
os.environ.pop('ATHENA_PLAN', None)  # 아테나 세션에는 계획서 환경이 없다
mode = sys.argv[1]
sys.argv = ['ask-to-request.py', 'lead']
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.caller_pane = lambda session='': '' if mode == 'nopane' else 'pt1'
class Backend:
    def get_pane(self, pane):
        if mode == 'error': raise RuntimeError('x')
        return {'focused': mode == 'true'}
m.screen.get_backend = lambda: Backend()
m.pane_request.spawn = lambda args: open(os.environ['SPAWN_LOG'], 'a').write(' '.join(map(str, args)) + '\n')  # 지킴이는 띄우지 않고 인자만 적는다
sys.stdin = io.StringIO(os.environ['ASK_EVENT'])
m.main()
PYLEAD
}
export ASK_EVENT SPAWN_LOG="$WORK/spawn.log"
rm -f .pack-data/state/pane-sessions/pt1.json
BEFORE_LEAD="$(ls "$DIR" | wc -l)"
lead_ask nopane > "$WORK/ask-lead-nopane.out"
check "아테나 pane — pane 을 모르면 고르기 창 그대로(요청 0 · 출력 없음 · 지킴이 없음)" '[ "$(ls "$DIR" | wc -l)" = "$BEFORE_LEAD" ] && [ ! -s "$WORK/ask-lead-nopane.out" ] && [ ! -e "$WORK/spawn.log" ]'
for mode in true error; do lead_ask $mode > "$WORK/ask-lead-$mode.out"; done
check "아테나 pane — 보고 있어도 · 포커스를 몰라도 질문 2개를 요청 하나로(두 번 · 2개) 열고 pane 창은 안 막는다(출력 없음)" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_LEAD ))" = 2 ] && [ ! -s "$WORK/ask-lead-true.out" ] && [ ! -s "$WORK/ask-lead-error.out" ]'
WQ="$(A request list | python3 -c "import json,sys; rs=[r for r in json.load(sys.stdin)['requests'] if r['title']=='질문 2개 — 어느 방식으로 할까요?']; print(rs[0]['id'])")"
check "보고 있을 때 요청 — pane(pt1)에 묶이고 글에 pane 에도 떠 있다는 안내" 'A request show "$WQ" | python3 -c "import json,sys; r=json.load(sys.stdin)[\"request\"]; sys.exit(0 if r[\"pane\"]==\"pt1\" and \"pane 에도 같은 선택 프롬프트\" in r[\"body\"] and \"- B 안 — 크게 고친다\" in r[\"body\"] and \"메모에 질문 번호\" not in r[\"body\"] and \"메모에\" not in r[\"body\"] and \"(여러 개 고를 수 있음)\" in r[\"body\"] else 1)"'
check "pane 창이 닫히면 요청을 거두는 지킴이를 띄운다(close pt1 + 묶은 요청 번호 하나 · 두 번)" '[ "$(($(wc -l < "$WORK/spawn.log")))" = 2 ] && [ "$(grep -cE "^close pt1 r-[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$" "$WORK/spawn.log")" = 2 ]' "$(cat "$WORK/spawn.log" 2>/dev/null)"
for WID in $(A request list | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)['requests'] if r['pane']=='pt1' and r['links'].get('plan') is None and r['state']=='open'))"); do A request cancel "$WID" > /dev/null; done
rm -f "$WORK/spawn.log"
BEFORE_LEAD="$(ls "$DIR" | wc -l)"
lead_ask false > "$WORK/ask-lead-false.out"
check "아테나 pane — 안 보고 있고 맡은 계획서(Lead pane)가 없으면 질문 2개를 요청 하나로 + 도구 막기" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_LEAD ))" = 1 ] && grep -q "\"permissionDecision\": \"deny\"" "$WORK/ask-lead-false.out"' "$(cat "$WORK/ask-lead-false.out")"
LQ="$(python3 -c 'import json,sys,re; print(re.findall(r"r-\d{8}-\d{6}-\w{4}", json.load(open(sys.argv[1]))["hookSpecificOutput"]["permissionDecisionReason"])[0])' "$WORK/ask-lead-false.out")"
check "계획서 없는 요청이 pane(pt1)에 묶여 열린다" 'A request show "$LQ" | python3 -c "import json,sys; r=json.load(sys.stdin)[\"request\"]; sys.exit(0 if r[\"state\"]==\"open\" and not r[\"links\"].get(\"plan\") and r.get(\"pane\")==\"pt1\" else 1)"' "$(A request show "$LQ")"
check "답은 [작업] 경로 그대로 — answered → ack → delivered" '[ "$(A request answer "$LQ" --by app --text "1. A 안 / 2. dev" | field request.state)" = answered ] && [ "$(A request ack "$LQ" | field request.state)" = delivered ]'
BEFORE_DUP="$(ls "$DIR" | wc -l)"
ATHENA_AGENT=athena-studio-fe python3 scripts/hooks/ask-to-request.py lead <<< "$ASK_EVENT" > "$WORK/ask-dup.out"
check "에이전트 세션에서는 lead 설정이 건너뛴다(두 설정이 겹쳐도 한 번만 열림)" '[ ! -s "$WORK/ask-dup.out" ] && [ "$(ls "$DIR" | wc -l)" = "$BEFORE_DUP" ]'
ATHENA_AGENT=athena-studio-fe python3 scripts/hooks/ask-to-request.py <<< '{"tool_input":{"questions":[]}}' > "$WORK/ask-empty.out"
check "질문이 없으면 건드리지 않는다" '[ ! -s "$WORK/ask-empty.out" ]'

section "역할 에이전트 고르기 질문 → 결정 콘솔 한 장(ask-to-request.py · agent-done-notify.py)"
PACK_JSON="$(python3 -c 'import sys; sys.path.insert(0, "scripts/lib"); from athena_config import load; print(load(".")["packDir"])')/pack.json"
cp "$PACK_JSON" "$WORK/pack.json.bak"
python3 -c 'import json,sys; p=json.load(open(sys.argv[1])); p["roles"]=["pm"]; json.dump(p, open(sys.argv[1], "w"), ensure_ascii=False)' "$PACK_JSON"
printf '# 역할 일\n\n## Checkpoint\n- Status: in_progress\n' > plans/task/20261021-role.md
printf '{"plan":"plans/task/20261021-role.md"}\n' > .pack-data/state/pane-sessions/pr1.json
# 현황판 띄우기는 가짜로 — 인자만 적는다(시험이 서버를 남기지 않게)
mv scripts/board.sh scripts/board.sh.real; printf '#!/bin/sh\necho "$@" >> "%s"\n' "$WORK/board-open.log" > scripts/board.sh; chmod +x scripts/board.sh
role_ask() { # $1=에이전트 — 부른 pane 은 pr1
  python3 - "$1" <<'PYROLE'
import sys, io, os, importlib.util
os.environ['ATHENA_AGENT'] = sys.argv[1]
sys.argv = ['ask-to-request.py']
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.caller_pane = lambda session='': 'pr1'
sys.stdin = io.StringIO(os.environ['ASK_EVENT'])
m.main()
PYROLE
}
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
role_ask pm > "$WORK/ask-role.out"
check "역할 에이전트 — 질문 2개가 요청 하나(결정 콘솔)로 · 도구는 막는다" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_ROLE ))" = 1 ] && grep -q "결정 콘솔 한 장" "$WORK/ask-role.out" && grep -q "\"permissionDecision\": \"deny\"" "$WORK/ask-role.out"' "$(cat "$WORK/ask-role.out")"
RQ="$(python3 -c 'import json,sys,re; print(re.findall(r"r-\d{8}-\d{6}-\w{4}", json.load(open(sys.argv[1]))["hookSpecificOutput"]["permissionDecisionReason"])[0])' "$WORK/ask-role.out")"
check "요청은 그 계획서의 결정 요청(plan:<계획서> · pane pr1 · decision · open)" 'A request show "$RQ" | python3 -c "import json,sys; r=json.load(sys.stdin)[\"request\"]; sys.exit(0 if r[\"kind\"]==\"decision\" and r[\"state\"]==\"open\" and r[\"dedupeKey\"]==\"plan:plans/task/20261021-role.md\" and r[\"pane\"]==\"pr1\" else 1)"' "$(A request show "$RQ")"
role_plan() { python3 -c 'import json,sys,re; h=open("plans/task/20261021-role.html").read(); print(json.dumps(json.loads(re.search(r"<script id=\"plan-data\">\nconst PLAN = ([\s\S]*?)\n</script>", h[h.find("-->")+3:]).group(1)), ensure_ascii=False))'; }
check "콘솔 html — 결정 2개(질문 · 머리말 · 여러 개 고르기 · 추천 · 미리보기 · 직접 입력) · 요약 · 보낼 pane pr1" 'role_plan | python3 -c "import json,sys; p=json.load(sys.stdin); d=p[\"decisions\"]; o=d[0][\"options\"]; sys.exit(0 if [x[\"id\"] for x in d]==[\"r1\",\"r2\"] and d[0][\"title\"]==\"어느 방식으로 할까요?\" and d[0][\"desc\"]==\"방식\" and d[0][\"type\"]==\"multi\" and d[1][\"type\"]==\"single\" and o[0][\"label\"]==\"A 안\" and o[0].get(\"recommended\") and \"diff A\" in o[0][\"desc\"] and o[-1].get(\"custom\") and \"[이대로 진행]\" in p[\"summary\"] and p[\"leadPane\"]==\"pr1\" else 1)"' "$(role_plan)"
check "현황판으로 그 콘솔을 연다(board.sh open <계획서>)" 'for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$WORK/board-open.log" ] && break; sleep 0.2; done; grep -q "^open plans/task/20261021-role.md$" "$WORK/board-open.log"' "$(cat "$WORK/board-open.log" 2>/dev/null)"
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
role_ask pm > "$WORK/ask-role2.out"
check "또 물으면 같은 콘솔에 덧붙는다(요청 그대로 하나 · 결정 r3 · r4)" '[ "$(ls "$DIR" | wc -l)" = "$BEFORE_ROLE" ] && grep -q "$RQ" "$WORK/ask-role2.out" && [ "$(role_plan | python3 -c "import json,sys; print(\",\".join(x[\"id\"] for x in json.load(sys.stdin)[\"decisions\"]))")" = r1,r2,r3,r4 ]' "$(cat "$WORK/ask-role2.out")"
# 콘솔 [이대로 진행] 의 지시(docs/plan-template.html buildPrompt 모양) — 현황판 consoleAnswer 처럼 답을 적고 요청 번호를 앞에 붙여 pane 에 넣는다
CONSOLE_TEXT="$(printf '[작업계획서 결정사항 확정] 역할 일\n\n아래 결정사항으로 plans/task/20261021-role.md 계획서를 확정하고 진행해주세요.\n\n1. 어느 방식으로 할까요?: A 안, B 안\n2. 브랜치는?: dev\n3. 어느 방식으로 할까요?: 내가 적은 길\n4. 브랜치는?: (미결정)\n\n추가 메모: (없음)')"
A request answer "$RQ" --by board --choice '결정 콘솔' --text "$CONSOLE_TEXT" > /dev/null
role_prompt() { # $1=에이전트 $2=pane — 입력 훅의 받음 처리만 부른다 · 현황판 sendToPane 처럼 줄바꿈을 공백으로 합친 한 줄로 넣는다(server.mjs)
  CONSOLE_PROMPT="[요청 $RQ] $CONSOLE_TEXT" python3 - "$1" "$2" <<'PYPROMPT'
import sys, os, re, pathlib, importlib.util
os.environ['ATHENA_AGENT'] = sys.argv[1]
spec = importlib.util.spec_from_file_location('notify', 'scripts/hooks/agent-done-notify.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.ack_answers(re.sub(r'\s*\n\s*', ' ', os.environ['CONSOLE_PROMPT']).strip(), sys.argv[2], pathlib.Path('.pack-data/state'))
PYPROMPT
}
role_prompt athena-studio-fe pr1
check "레포 담당 에이전트의 결정 답은 그대로 둔다(확정 · 받음 안 함 — pr-auto 머지 문)" '[ "$(A request show "$RQ" | field request.state)" = answered ] && [ -z "$(role_plan | python3 -c "import json,sys; print(json.load(sys.stdin)[\"decisions\"][0].get(\"decided\") or \"\")")" ]'
role_prompt pm pother
check "다른 pane 의 답이면 건드리지 않는다" '[ "$(A request show "$RQ" | field request.state)" = answered ]'
role_prompt pm pr1
check "역할 에이전트 — 답이 들어오면 콘솔에 확정 기록(여러 개 · 직접 입력 그대로 · 미결정은 빈 칸)" 'role_plan | python3 -c "import json,sys; d=json.load(sys.stdin)[\"decisions\"]; sys.exit(0 if [x.get(\"decided\") for x in d]==[\"A 안, B 안\",\"dev\",\"내가 적은 길\",None] else 1)"' "$(role_plan)"
check "안 정한 결정이 남으면 같은 요청이 그 결정만 담아 다시 열린다(open)" '[ "$(A request show "$RQ" | field request.state)" = open ] && [ "$(A request show "$RQ" | field request.body)" = "- 브랜치는? — 브랜치" ]' "$(A request show "$RQ")"
CONSOLE_TEXT="$(printf '[작업계획서 결정사항 확정] 역할 일\n\n1. 어느 방식으로 할까요?: B 안\n2. 브랜치는?: main\n3. 어느 방식으로 할까요?: 다른 길\n4. 브랜치는?: main')"
A request answer "$RQ" --by board --choice '결정 콘솔' --text "$CONSOLE_TEXT" > /dev/null
role_prompt pm pr1
check "다 정해지면 요청이 delivered 로 닫힌다 · 이미 확정한 결정은 바꾸지 않는다" '[ "$(A request show "$RQ" | field request.state)" = delivered ] && role_plan | python3 -c "import json,sys; d=json.load(sys.stdin)[\"decisions\"]; sys.exit(0 if [x.get(\"decided\") for x in d]==[\"A 안, B 안\",\"dev\",\"내가 적은 길\",\"main\"] else 1)"' "$(A request show "$RQ"; role_plan)"
SCREEN_OUT="$(python3 - <<'PYSCREEN'
import json, importlib.util, sys
sys.argv = ['ask-to-request.py']
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
opts = [{'label': '가'}]
good = m.decision_of(1, {'question': '버튼을 위로 올릴까요?\n화면: 이름=홈 · ID=S-01 · 요소=3 · 링크=https://example.com/spec#S-01 · 그림=docs/knowledge/items/demo/s1.png', 'options': opts})
bad = m.decision_of(2, {'question': '그림 경로가 틀린 질문\n화면: 이름=목록 · 그림=../../etc/x.png', 'options': opts})
plain = m.decision_of(3, {'question': '화면 줄 없는 질문', 'options': opts})
print(json.dumps([good.get('title'), good.get('screen'), bad.get('screen'), 'screen' in plain], ensure_ascii=False))
PYSCREEN
)"
check "질문 끝 '화면:' 줄 → 결정 screen 칸(이름 · ID · 요소 · 링크 · 아이템 기준 그림) · 제목에서 뺀다 · 틀린 그림 경로는 버린다" '[ "$SCREEN_OUT" = "[\"버튼을 위로 올릴까요?\", {\"name\": \"홈\", \"id\": \"S-01\", \"element\": \"3\", \"link\": \"https://example.com/spec#S-01\", \"image\": \"demo/s1.png\"}, {\"name\": \"목록\"}, false]" ]' "$SCREEN_OUT"
# 다른 작업(아테나 pr9)의 안 정한 결정이 있는 계획서면 합치지 않는다 — 합치면 그 결정까지 훅이 대신 확정한다(보안 검토 2026-12-08)
printf '{"decisions":[{"id":"r1","title":"머지할까요?","type":"single","options":[{"label":"예"}]}]}' > "$WORK/other-dec.json"
node scripts/plan-html.mjs plans/task/20261021-role.md --add "$WORK/other-dec.json" --pane pr9 > /dev/null
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
role_ask pm > "$WORK/ask-role3.out"
check "다른 pane 의 안 정한 결정이 있으면 콘솔에 합치지 않고 질문 전부를 요청 하나로" '! grep -q "결정 콘솔 한 장" "$WORK/ask-role3.out" && [ "$(( $(ls "$DIR" | wc -l) - BEFORE_ROLE ))" = 1 ] && [ "$(role_plan | python3 -c "import json,sys; print(sum(1 for x in json.load(sys.stdin)[\"decisions\"] if x.get(\"decided\") is None))")" = 1 ]' "$(cat "$WORK/ask-role3.out"; role_plan)"
for WID in $(A request list | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)['requests'] if r['pane'] in ('pr1','pr9') and r['state'] in ('open','answered')))"); do A request cancel "$WID" > /dev/null; done
# 레포 담당 에이전트(역할 아님)가 질문 둘 — 계획서 결정 콘솔 한 장 · 확정은 에이전트가 직접(--decide 안내 · 이번에 더한 결정 id)
printf '# 레포 일\n\n## Checkpoint\n- Status: in_progress\n' > plans/task/20261021-fe.md
printf '{"plan":"plans/task/20261021-fe.md"}\n' > .pack-data/state/pane-sessions/pf1.json
printf '{"decisions":[{"id":"r1","title":"이미 정한 것","type":"single","options":[{"label":"예"}],"decided":"예"}]}' > "$WORK/fe-dec.json"
node scripts/plan-html.mjs plans/task/20261021-fe.md --add "$WORK/fe-dec.json" --pane pf1 > /dev/null
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
python3 - <<'PYFE' > "$WORK/ask-fe.out"
import sys, io, os, importlib.util
os.environ['ATHENA_AGENT'] = 'athena-studio-fe'; os.environ.pop('ATHENA_PLAN', None)
sys.argv = ['ask-to-request.py']
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.caller_pane = lambda session='': 'pf1'
sys.stdin = io.StringIO(os.environ['ASK_EVENT'])
m.main()
PYFE
check "레포 담당 에이전트 질문 2개 → 결정 콘솔 한 장(카드 하나 · deny) · 직접 --decide 안내(이번에 더한 r2 · r3)" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_ROLE ))" = 1 ] && grep -q "결정 콘솔 한 장" "$WORK/ask-fe.out" && grep -q "\"permissionDecision\": \"deny\"" "$WORK/ask-fe.out" && grep -q " /[^ ]*/plans/task/20261021-fe.md --decide r2=.<고른 값>. r3=.<고른 값>." "$WORK/ask-fe.out" && ! grep -q "저절로 된다. " "$WORK/ask-fe.out"' "$(cat "$WORK/ask-fe.out")"
# 훅은 html 끝을 다시 읽지 않고 plan-html.mjs 가 찍은 '더한 결정:' 줄로 안내한다 — 그 줄이 이번 호출 id(겹친 r1 → 바뀐 번호)만 담는지
printf '{"decisions":[{"id":"r1","title":"덧붙임","options":[{"label":"가"}]}]}' > "$WORK/add-one.json"
node scripts/plan-html.mjs plans/task/20261021-fe.md --add "$WORK/add-one.json" --pane pf1 > "$WORK/add-one.out" 2>&1 || true
check "plan-html.mjs --add — 이번에 배정한 id 만 '더한 결정:' 줄로(겹친 r1 → r4)" 'grep -qx "   더한 결정: r4" "$WORK/add-one.out"' "$(cat "$WORK/add-one.out")"
for WID in $(A request list | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)['requests'] if r['pane']=='pf1' and r['state'] in ('open','answered')))"); do A request cancel "$WID" > /dev/null; done
# 아테나 pane(안 볼 때) — 맡은 계획서(Lead pane 이 이 pane · done 아님) 중 가장 최근 것의 결정 콘솔로
printf '# 리드 옛 일\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl1\n' > plans/task/20261021-lead-old.md
printf '# 리드 끝난 일\n\n## Checkpoint\n- Status: done\n- Lead pane: pl1\n' > plans/task/20261021-lead-done.md
printf '# 리드 취소한 일\n\n## Checkpoint\n- Status: cancelled\n- Lead pane: pl1\n' > plans/task/20261021-lead-cancel.md
printf '# 리드 새 일\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl1\n' > plans/task/20261021-lead-new.md
printf '# 다른 리드\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl2\n' > plans/task/20261021-lead-other.md
# 원문에 pl1 · in_progress 가 인용됐지만 실제 Checkpoint 는 pl2 — pl1 의 질문이 여기로 오면 안 된다
printf '# 인용한 리드\n\n## 요청 원문\n- Lead pane: pl1\n- Status: in_progress\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl2\n' > plans/task/20261021-lead-quote.md
# 원문 코드 블록에 다른 계획서 Checkpoint 전체(pl1 · in_progress)를 인용 · 실제 Checkpoint 는 pl2 — 가장 최근이어도 pl1 것이 아니다
printf '# 코드 인용\n\n## 요청 원문\n```md\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl1\n```\n\n~~~\n## Checkpoint\n- Lead pane: pl1\n~~~\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl2\n' > plans/task/20261021-lead-code.md
# 원문에 done 이 인용됐지만 실제 Checkpoint 는 in_progress · pl3 — 맡은 계획서로 고른다
printf '# 끝 인용\n\n## 요청 원문\n- Status: done\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl3\n\n## 결과\n- Lead pane: pl9\n' > plans/task/20261021-lead-quote-done.md
touch -t 202610210900 plans/task/20261021-lead-old.md; touch -t 202610211000 plans/task/20261021-lead-new.md; touch -t 202610211100 plans/task/20261021-lead-done.md plans/task/20261021-lead-cancel.md plans/task/20261021-lead-other.md plans/task/20261021-lead-quote.md plans/task/20261021-lead-quote-done.md
touch -t 202610211200 plans/task/20261021-lead-code.md
lead_console() { # $1=pane
  python3 - "$1" <<'PYLC'
import sys, io, os, importlib.util
os.environ.pop('ATHENA_AGENT', None); os.environ.pop('ATHENA_PLAN', None)
pane = sys.argv[1]
sys.argv = ['ask-to-request.py', 'lead']
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.caller_pane = lambda session='': pane
m.pane_unwatched = lambda value: True
sys.stdin = io.StringIO(os.environ['ASK_EVENT'])
m.main()
PYLC
}
check "아테나 맡은 계획서 — Checkpoint 절의 Lead pane 이 이 pane · done · cancelled 아님 · 가장 최근 것(원문에 인용된 Lead pane · Status · 코드 블록 안 Checkpoint 는 안 읽음)" '[ "$(python3 -c "import sys, importlib.util; sys.argv=[\"x\"]; spec=importlib.util.spec_from_file_location(\"hook\", \"scripts/hooks/ask-to-request.py\"); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); print(m.lead_plan(\"pl1\"), m.lead_plan(\"pl9\") or \"-\", m.lead_plan(\"pl3\"), m.lead_plan(\"pl2\"))")" = "plans/task/20261021-lead-new.md - plans/task/20261021-lead-quote-done.md plans/task/20261021-lead-code.md" ]'
# 목록 항목에서 시작한 코드 울타리 — 같은 항목의 닫는 울타리와 짝짓고(뒤의 실제 Checkpoint 를 놓치지 않게) 그 안의 인용은 읽지 않는다
FENCED='## Checkpoint\n- Status: in_progress\n- Lead pane: pl4\n'
printf -- "# 옛 일\n\n$FENCED" > plans/task/20261021-lead-list-old.md
touch -t 202610210800 plans/task/20261021-lead-list-old.md
lead_of() { python3 -c 'import sys, importlib.util; pane = sys.argv[1]; sys.argv = ["x"]; spec = importlib.util.spec_from_file_location("hook", "scripts/hooks/ask-to-request.py"); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); print(m.lead_plan(pane))' "$1"; }
LIST_BAD=""
list_case() { # $1=이름 $2=Checkpoint 앞 글(printf) — 뒤의 실제 Checkpoint(pl4)를 골라야 한다
  printf -- "# 목록\n\n## 요청 원문\n$2\n$FENCED" > plans/task/20261021-lead-list.md
  [ "$(lead_of pl4)" = plans/task/20261021-lead-list.md ] || LIST_BAD="$LIST_BAD $1"
}
list_case 글머리 '- ```sh\n  ls\n  ```\n'
list_case 번호 '1. ~~~\n   ls\n   ~~~\n'
list_case 겹목록 '- 가\n  - ```\n    ls\n    ```\n'
list_case 안닫힘 '- ```sh\n  ls\n\n다음 문단\n'
list_case 두자리번호 '10. 설명\n\n    ```sh\n    ls\n    ```\n'
list_case 두자리안겹목록 '10. 설명\n    - ```sh\n      ls\n'
list_case 번호네칸 '1. 확인 절차\n    ```sh\n    ls\n   ```\n'
list_case 주석뒤번호 '<!-- 메모 -->\n2. 예시\n   ```sh\n   ls\n'
list_case 주석속예시 '<!--\n```md\n## Checkpoint\n- Lead pane: pl9\n```\n## Checkpoint\n- Lead pane: pl9\n-->\n'
list_case 한줄코드 '- ```ls``` 를 돌린다\n'
check "아테나 맡은 계획서 — 목록 항목 안 코드 블록 뒤의 실제 Checkpoint 를 읽음" '[ -z "$LIST_BAD" ]' "실패:$LIST_BAD"
printf -- '# 목록 인용\n\n- ```md\n  글\n  ```\n\n```md\n## Checkpoint\n- Lead pane: pl4\n```\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: pl2\n' > plans/task/20261021-lead-list.md
check "목록 코드 블록 뒤 진짜 코드 블록 안의 Checkpoint 는 여전히 안 읽음" '[ "$(lead_of pl4)" = plans/task/20261021-lead-list-old.md ]' "$(lead_of pl4)"
rm -f plans/task/20261021-lead-list.md plans/task/20261021-lead-list-old.md
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
lead_console pl1 > "$WORK/ask-lead-console.out"
LCQ="$(python3 -c 'import json,sys,re; print(re.findall(r"r-\d{8}-\d{6}-\w{4}", json.load(open(sys.argv[1]))["hookSpecificOutput"]["permissionDecisionReason"])[0])' "$WORK/ask-lead-console.out")"
check "아테나 pane 질문 2개(안 볼 때) → 그 계획서 결정 콘솔 한 장 · 직접 --decide 안내" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_ROLE ))" = 1 ] && grep -q "결정 콘솔 한 장" "$WORK/ask-lead-console.out" && grep -q "20261021-lead-new.md --decide r1=.<고른 값>. r2=.<고른 값>." "$WORK/ask-lead-console.out" && A request show "$LCQ" | python3 -c "import json,sys; r=json.load(sys.stdin)[\"request\"]; sys.exit(0 if r[\"kind\"]==\"decision\" and r[\"dedupeKey\"]==\"plan:plans/task/20261021-lead-new.md\" and r[\"pane\"]==\"pl1\" else 1)"' "$(cat "$WORK/ask-lead-console.out")"
for WID in $(A request list | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)['requests'] if r['pane']=='pl1' and r['state'] in ('open','answered')))"); do A request cancel "$WID" > /dev/null; done
# 콘솔에 안 정한 결정이 없는데 plan:<계획서> 요청이 살아 있으면(PR 자동 리뷰가 직접 연 머지 대기 등) 합치지 않는다 — 덮어써 그 대기가 풀리지 않게(보안 검토 2026-12-15)
printf '# 머지 대기\n\n## Checkpoint\n- Status: in_progress\n' > plans/task/20261021-wait.md
printf '{"plan":"plans/task/20261021-wait.md"}\n' > .pack-data/state/pane-sessions/pw1.json
WAITQ="$(A request open --kind decision --title 머지확인 --option 머지 --key plan:plans/task/20261021-wait.md --plan plans/task/20261021-wait.md | field request.id)"
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
python3 - <<'PYWAIT' > "$WORK/ask-wait.out"
import sys, io, os, importlib.util
os.environ['ATHENA_AGENT'] = 'athena-studio-fe'; os.environ.pop('ATHENA_PLAN', None)
sys.argv = ['ask-to-request.py']
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.caller_pane = lambda session='': 'pw1'
sys.stdin = io.StringIO(os.environ['ASK_EVENT'])
m.main()
PYWAIT
check "콘솔 없는 plan: 요청이 살아 있으면 합치지 않고 질문 요청 하나 · 그 요청은 그대로" '! grep -q "결정 콘솔 한 장" "$WORK/ask-wait.out" && [ "$(( $(ls "$DIR" | wc -l) - BEFORE_ROLE ))" = 1 ] && [ "$(A request show "$WAITQ" | field request.title)" = 머지확인 ] && [ ! -e plans/task/20261021-wait.html ]' "$(cat "$WORK/ask-wait.out"; A request show "$WAITQ")"
for WID in $(A request list | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)['requests'] if r['pane']=='pw1' and r['state'] in ('open','answered')))") "$WAITQ"; do A request cancel "$WID" > /dev/null; done
rm -f .pack-data/state/pane-sessions/pr2.json
BEFORE_ROLE="$(ls "$DIR" | wc -l)"
python3 - <<'PYNOPLAN' > "$WORK/ask-role-noplan.out"
import sys, io, os, importlib.util
os.environ['ATHENA_AGENT'] = 'pm'; os.environ.pop('ATHENA_PLAN', None)
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/ask-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.caller_pane = lambda session='': 'pr2'
sys.stdin = io.StringIO(os.environ['ASK_EVENT'])
m.main()
PYNOPLAN
check "계획서가 묶이지 않은 역할 pane 은 질문 전부를 요청 하나로" '[ "$(( $(ls "$DIR" | wc -l) - BEFORE_ROLE ))" = 1 ] && ! grep -q "결정 콘솔" "$WORK/ask-role-noplan.out"' "$(cat "$WORK/ask-role-noplan.out")"
for WID in $(A request list | python3 -c "import json,sys; print(' '.join(r['id'] for r in json.load(sys.stdin)['requests'] if r['pane']=='pr2'))"); do A request cancel "$WID" > /dev/null; done
mv scripts/board.sh.real scripts/board.sh
cp "$WORK/pack.json.bak" "$PACK_JSON"

section "Codex 질문(request_user_input) — Claude와 같은 요청·답 경로"
CODEX_ASK_EVENT='{"hook_event_name":"PreToolUse","tool_name":"request_user_input","tool_input":{"questions":[{"id":"choice","header":"선택","question":"Codex 질문 시험","options":[{"label":"Alpha (Recommended)","description":"첫 번째"},{"label":"Beta","description":"두 번째"}]}]}}'
ATHENA_AGENT=athena-studio-fe ATHENA_PLAN=plans/task/20261021-x.md python3 scripts/hooks/ask-to-request.py <<< "$CODEX_ASK_EVENT" > "$WORK/ask-codex.out"
CQ="$(python3 -c 'import json,sys,re; print(re.findall(r"r-\d{8}-\d{6}-\w{4}", json.load(open(sys.argv[1]))["hookSpecificOutput"]["permissionDecisionReason"])[0])' "$WORK/ask-codex.out")"
check "Codex 질문도 도구를 막고 선택지·추천·계획서를 요청에 담는다" 'A request show "$CQ" | python3 -c "import json,sys; request=json.load(sys.stdin)[\"request\"]; sys.exit(0 if request[\"title\"]==\"Codex 질문 시험\" and [option[\"label\"] for option in request[\"options\"]]==[\"Alpha\",\"Beta\"] and request[\"options\"][0][\"recommended\"] and request[\"links\"][\"plan\"]==\"plans/task/20261021-x.md\" else 1)"'
check "Codex 팝업 답 → answered → ack → delivered" '[ "$(A request answer "$CQ" --by app --choice Beta | field request.state)" = answered ] && [ "$(A request ack "$CQ" | field request.state)" = delivered ]'
python3 - <<'PYCODEX'
import sys
sys.path.insert(0, 'scripts/lib')
import pane_request
assert pane_request.menu_open('› 1. Alpha\ntab to add notes | enter to submit answer | esc to interrupt')
assert pane_request.menu_open('› 1. Yes, proceed (y)\nPress enter to confirm or esc to cancel')
assert not pane_request.menu_open('Working (2s • esc to interrupt)')
PYCODEX
check "지킴이가 Codex 질문·허락 창을 알아보고 작업 중은 제외한다" '[ $? -eq 0 ]'

section "권한 확인 창 알림(scripts/hooks/permission-to-request.py · scripts/lib/pane_request.py)"
# 훅 — 결정을 돌려주지 않고(출력 없음) 지킴이만 띄운다. 화면 계층 · 지킴이는 시험에서 가짜로 바꿔 끼운다
PERM_EVENT='{"hook_event_name":"PermissionRequest","tool_name":"Write","tool_input":{"file_path":"/tmp/x/plans/task/a.md","content":"SECRET_BODY_TEXT"}}'
export PERM_EVENT
perm_hook() { # $1=lead|agent $2=pane('' 이면 모름)
  python3 - "$1" "$2" <<'PYPERM'
import sys, io, os, importlib.util
mode, pane = sys.argv[1], sys.argv[2]
sys.argv = ['permission-to-request.py'] + (['lead'] if mode == 'lead' else [])
if mode == 'agent': os.environ['ATHENA_AGENT'] = 'athena-studio-fe'
else: os.environ.pop('ATHENA_AGENT', None)
spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/permission-to-request.py'); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
m.pane_request.caller_pane = lambda session='': pane
def record(args):
    open(os.environ['SPAWN_LOG'], 'a').write(' '.join(map(str, args)) + '\n')
    open(os.environ['SPAWN_LOG'] + '.payload', 'w').write(open(args[1]).read())
m.pane_request.spawn = record
sys.stdin = io.StringIO(os.environ['PERM_EVENT'])
m.main()
PYPERM
}
rm -f "$WORK/spawn.log" "$WORK/spawn.log.payload"
perm_hook agent pg1 > "$WORK/perm-agent.out"
check "에이전트 세션 — 출력 없음(허용 · 거부를 정하지 않는다) + 지킴이 한 번" '[ ! -s "$WORK/perm-agent.out" ] && [ "$(($(wc -l < "$WORK/spawn.log")))" = 1 ] && grep -q "^permission " "$WORK/spawn.log"' "$(cat "$WORK/perm-agent.out")"
check "지킴이에 넘긴 글에는 파일 경로만 있고 쓸 내용(content)은 없다" 'grep -q "plans/task/a.md" "$WORK/spawn.log.payload" && ! grep -q SECRET_BODY_TEXT "$WORK/spawn.log.payload"'
perm_hook lead pg0 > "$WORK/perm-lead.out"
check "아테나 pane(lead) — 출력 없음 + 지킴이" '[ ! -s "$WORK/perm-lead.out" ] && [ "$(($(wc -l < "$WORK/spawn.log")))" = 2 ]'
BEFORE_SPAWN="$(($(wc -l < "$WORK/spawn.log")))"
perm_hook agent "" > "$WORK/perm-nopane.out"
check "pane 을 모르면 올리지 않는다" '[ "$(($(wc -l < "$WORK/spawn.log")))" = "$BEFORE_SPAWN" ] && [ ! -s "$WORK/perm-nopane.out" ]'
# 지킴이 — 가짜 화면(읽을 때마다 정해 둔 순서로 창이 떠 있다/없다)
perm_watch() { # $1=창 순서(예 "1 1 0 0") $2=명령 문구 $3=중간에 [작업] 에서 답하나(yes|no)
  python3 - "$1" "$2" "$3" <<'PYWATCH'
import sys, os, json, tempfile
sys.path.insert(0, 'scripts/lib')
import pane_request as pr
seq = [int(x) for x in sys.argv[1].split()]
command, answer_mid = sys.argv[2], sys.argv[3] == 'yes'
pr.GRACE_SECONDS = 0; pr.POLL_SECONDS = 0.05
MENU = 'Do you want to make this edit to a.md?\n 1. Yes\n 2. Yes, allow all edits\n 3. No\n Esc to cancel'
answered = []
class Backend:
    def get_pane(self, pane): return {'focused': True}
    def read(self, pane, options):
        value = seq.pop(0) if len(seq) > 1 else seq[0]
        if answer_mid and len(seq) == 1 and not answered:
            answered.append(1)
            for request in pr.athena(['request', 'list']).get('requests', []):
                if request['title'].startswith('pg1'): pr.athena(['request', 'answer', request['id'], '--by', 'app', '--text', '확인'])
        return MENU if value else '❯ 입력 대기\n'
pr.screen.get_backend = lambda: Backend()
os.environ['ATHENA_AGENT'] = 'athena-studio-fe'
pr.SEEN_WAIT_SECONDS = 0
with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as handle:
    json.dump({'pane': 'pg1', 'event': {'tool_name': 'Bash', 'tool_input': {'command': command}}}, handle)
pr.watch_permission(handle.name)
if answer_mid: pr.GIVE_UP_SECONDS = 0
print('payload-deleted' if not os.path.exists(handle.name) else 'payload-left')
PYWATCH
}
perm_list() { A request list --all | python3 -c "import json,sys; print(json.dumps([r for r in json.load(sys.stdin)['requests'] if r['title'].startswith('pg1')]))"; }
perm_count() { perm_list | python3 -c "import json,sys; print(len(json.load(sys.stdin)))"; }
PBEFORE="$(perm_count)"
perm_watch "0" "ls" no > "$WORK/pw1.out"
check "몇 초 안에 닫힌 창(분류기 자동 허용 등)은 요청을 열지 않는다 + 임시 글 지움" '[ "$(perm_count)" = "$PBEFORE" ] && grep -q payload-deleted "$WORK/pw1.out"'
perm_watch "1 1 1 0 0 0" "export API_TOKEN=abcd1234efgh5678ijkl && npm publish" no > "$WORK/pw2.out"
check "창이 그대로면 요청이 열리고(pane pg1 · 쉬운 말 제목) 창이 닫히면 저절로 거둔다" 'perm_list | python3 -c "import json,sys; rs=json.load(sys.stdin)[$PBEFORE:]; r=rs[0]; sys.exit(0 if len(rs)==1 and r[\"state\"]==\"cancelled\" and r[\"pane\"]==\"pg1\" and \"권한 승인 대기\" in r[\"title\"] and \"명령 실행\" in r[\"title\"] and r[\"dedupeKey\"]==\"perm:pg1\" and not r[\"options\"] else 1)"' "$(perm_list)"
check "요청 글 — 비밀값은 가려지고 허용 · 거부는 여기서 못 한다는 안내" 'perm_list | python3 -c "import json,sys; b=json.load(sys.stdin)[$PBEFORE][\"body\"]; sys.exit(0 if \"abcd1234efgh5678ijkl\" not in b and \"***\" in b and \"허용 · 거부를 할 수 없어요\" in b and \"athena-studio-fe\" in b else 1)"' "$(perm_list)"
PBEFORE2="$(perm_count)"
perm_watch "1 1 1" "ls" yes > "$WORK/pw3.out"
check "[작업] 에서 먼저 답하면 거두지 않는다(answered 로 남아 전달을 기다린다)" 'perm_list | python3 -c "import json,sys; r=json.load(sys.stdin)[$PBEFORE2]; sys.exit(0 if r[\"state\"]==\"answered\" else 1)"' "$(perm_list)"
check "권한 알림은 pane 에 키를 보내거나 허용을 돌려주지 않는다(코드에 send_keys · send_text · permissionDecision · behavior 없음)" '! grep -q "send_keys\|send_text\|permissionDecision\|behavior" scripts/hooks/permission-to-request.py scripts/lib/pane_request.py'

section "auto mode 가 막은 명령의 「Run anyway?」 상자 알림(PermissionDenied · pane_request.py blocked)"
# 상자는 차례가 끝난 뒤에 뜨고 안 뜨는 차단도 있다(2026-12-25 실측) — 훅은 막힌 명령만 적고, 지킴이가 상자가 보일 때 요청을 연다
blocked_py() { # $1=시나리오 — 가짜 화면으로 훅 · 지킴이를 돌리고 어긋난 것을 찍는다
  python3 - "$1" <<'PYBLOCKED'
import fcntl, importlib.util, io, json, os, sys
sys.path.insert(0, 'scripts/lib')
import agent_turn, pane_request as pr
case, pane = sys.argv[1], 'pgb' + sys.argv[1]
pr.POLL_SECONDS = 0.05; pr.BLOCKED_IDLE_SECONDS = 0.3
os.environ['ATHENA_AGENT'] = 'athena-studio-fe'
INPUT = '\n────────\n❯ \n────────\n  ⏵⏵ auto mode on (shift+tab to cycle)\n'
BOX = ('✻ done 2:23 PM\n\n╭ Run anyway? Auto mode blocked it: Destructive or Unwanted Actions\n│ git push --force origin main\n'
       '╰ ctrl+x y always · ctrl+x o once · ctrl+x d deny · https://code.claude.com/docs/en/permission-modes\n' + INPUT)
def state(): return agent_turn.read_turn(pane).get('state')
def requests(): return [item for item in pr.athena(['request', 'list', '--all']).get('requests', []) if item.get('pane') == pane]
def deny(command):
    spec = importlib.util.spec_from_file_location('hook', 'scripts/hooks/permission-to-request.py'); hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
    hook.pane_request.caller_pane = lambda session='': pane
    spawned = []
    hook.pane_request.spawn = lambda args: spawned.append(list(args))
    sys.argv = ['permission-to-request.py']
    sys.stdin = io.StringIO(json.dumps({'hook_event_name': 'PermissionDenied', 'tool_name': 'Bash', 'tool_input': {'command': command, 'content': 'SECRET_BODY_TEXT'}, 'reason': 'x'}))
    hook.main()
    return spawned
seen = []
class Backend:
    """steps — 화면을 읽을 때마다 하나씩: (글, 상태) · 마지막 것은 계속"""
    steps = []
    def get_pane(self, _pane):
        if self.steps[0][0] is None:   # 화면 계층 오류 — 상태 칸이 오류 코드
            raise pr.screen.ScreenError(self.steps.pop(0)[1], '가짜 오류')
        return {'foreground_status': self.steps[0][1]}
    def read(self, _pane, _options):
        text = self.steps[0][0]
        if len(self.steps) > 1: self.steps.pop(0)
        seen.append((state(), len([item for item in requests() if item['state'] == 'open'])))
        if case == 'turn' and len(seen) == 3: agent_turn.write_turn(pane, turn='t2', state='working')
        hook = on_read.pop(len(seen), None)
        if hook: hook()
        return text
on_read = {}   # 화면을 n 번째 읽은 직후에 할 일
pr.screen.get_backend = lambda: Backend()
agent_turn.write_turn(pane, turn='t1', state='working')
def expect(name, value):
    if not value: print(name, seen, state(), requests())
if case == 'hook':
    spawned = deny('git push --force origin main')
    path = pr.blocked_file(pane)
    expect('지킴이 인자', spawned == [['blocked', pane]])
    expect('차례 상태를 적지 않는다', state() == 'working')
    expect('본인만 읽는 파일', path.stat().st_mode & 0o777 == 0o600)
    expect('쓸 칸만', 'git push' in path.read_text() and 'SECRET_BODY_TEXT' not in path.read_text())
    deny('export API_TOKEN=abcd1234efgh5678ijkl && git push --force')
    expect('비밀값은 가려서 적는다', 'abcd1234efgh5678ijkl' not in path.read_text() and '***' in path.read_text() and 'git push' in path.read_text())
    deny('echo ' + 'x' * 270 + ' API_TOKEN=abcd1234efgh5678ijkl9012mnop')
    expect('300자 경계에 걸친 비밀값도 앞부분이 안 남는다', 'abcd' not in path.read_text())
elif case == 'nobox':
    deny('ls'); agent_turn.write_turn(pane, state='done')
    Backend.steps = [(INPUT, 'idle')]
    pr.watch_blocked(pane)
    expect('요청 없음', not requests()); expect('done 그대로', state() == 'done'); expect('파일 지움', not pr.blocked_file(pane).exists())
elif case in ('box', 'turn', 'other'):
    deny('export API_TOKEN=abcd1234efgh5678ijkl && git push --force'); agent_turn.write_turn(pane, state='done')
    wait = [(INPUT, 'waiting')] * 12 if case == 'other' else [(INPUT, 'working')]   # other — 쉼 기준(0.3초)보다 오래 다른 확인 창이 떠 있다
    Backend.steps = wait + [(BOX, 'waiting')] * 3 + [(INPUT, 'idle')]
    pr.watch_blocked(pane)
    found = requests()
    expect('요청 하나 · 사라지면 거둠', len(found) == 1 and found[0]['state'] == 'cancelled' and found[0]['dedupeKey'] == f'perm:{pane}' and not found[0]['options'])
    body = found[0]['body'] if found else ''
    expect('글', found and '막힌 명령' in found[0]['title'] and 'Run anyway?' in body and 'abcd1234efgh5678ijkl' not in body and '허용 · 거부를 할 수 없어요' in body)
    if case == 'turn': expect('새 차례의 상태를 덮지 않는다', state() == 'working' and agent_turn.read_turn(pane).get('turn') == 't2')
    else:
        expect('떠 있는 동안 waiting-permission', ('waiting-permission', 1) in seen)
        expect('사라지면 done', state() == 'done')
elif case == 'quote':   # 답에 상자 글을 옮겨 적은 화면 — 상자가 아니다
    quoted = BOX.replace(INPUT, '\n위 상자에서 고르면 됩니다.\n' + INPUT)
    expect('공용 판정', not pr.menu_open(quoted) and pr.menu_open(BOX))
    deny('ls'); agent_turn.write_turn(pane, state='done')
    Backend.steps = [(quoted, 'idle')]
    pr.watch_blocked(pane)
    expect('요청 없음', not requests())
elif case == 'flaky':   # 데몬을 바꿔 끼우는 동안의 실패는 pane 이 없는 것이 아니다
    deny('git push --force'); agent_turn.write_turn(pane, state='done')
    Backend.steps = [(None, 'unavailable'), (None, 'backend'), (INPUT, 'idle'), (BOX, 'waiting'), (None, 'unavailable'), (None, 'unavailable'), (BOX, 'waiting'), (BOX, 'waiting'), (INPUT, 'idle')]
    pr.watch_blocked(pane)
    found = requests()
    expect('요청 하나 · 상자가 떠 있는 동안 그대로', len(found) == 1 and found[0]['state'] == 'cancelled' and seen[3] == ('waiting-permission', 1))
elif case == 'gone':
    deny('ls')
    Backend.steps = [(None, 'not_found'), (BOX, 'waiting')]
    pr.watch_blocked(pane)
    expect('pane 이 없으면 끝', not requests() and not pr.blocked_file(pane).exists())
elif case == 'late':    # 첫 차단이 상자 없이 끝난 직후(지우기 직전) 두 번째 차단이 적힌다
    deny('first-command'); agent_turn.write_turn(pane, state='done')
    Backend.steps = [(INPUT, 'idle')]
    drop = pr.drop_blocked
    def drop_after_new(target, event):
        pr.drop_blocked = drop
        deny('second-command')
        Backend.steps = [(INPUT, 'working'), (BOX, 'waiting'), (BOX, 'waiting'), (INPUT, 'idle')]
        drop(target, event)
    pr.drop_blocked = drop_after_new
    pr.watch_blocked(pane)
    found = requests()
    expect('두 번째 차단의 요청', len(found) == 1 and 'second-command' in found[0]['body']); expect('파일 지움', not pr.blocked_file(pane).exists())
elif case == 'next':    # 첫 상자가 사라진 화면을 못 본 채 두 번째 상자가 떴다
    deny('first-command'); agent_turn.write_turn(pane, state='done')
    on_read[3] = lambda: (deny('second-command'), agent_turn.write_turn(pane, turn='t2', state='done'))
    Backend.steps = [(BOX, 'waiting')] * 6 + [(INPUT, 'idle')]
    pr.watch_blocked(pane)
    found = sorted(requests(), key=lambda item: 'second-command' in item['body'])
    expect('요청이 새 명령으로 바뀐다', len(found) == 2 and 'first-command' in found[0]['body'] and 'second-command' in found[1]['body'] and all(item['state'] == 'cancelled' for item in found))
    expect('늘 하나만 열려 있다', max(count for _, count in seen) == 1 and seen[-3] == ('waiting-permission', 1))
elif case == 'closed':  # [작업] 에서 요청을 먼저 답해도 상자는 그대로 떠 있다
    deny('ls'); agent_turn.write_turn(pane, state='done')
    on_read[3] = lambda: [pr.athena(['request', 'answer', item['id'], '--by', 'app', '--text', '확인']) for item in requests()]
    Backend.steps = [(BOX, 'waiting')] * 7 + [(INPUT, 'idle')]
    pr.watch_blocked(pane)
    expect('상자가 떠 있는 동안 waiting-permission', [name for name, _ in seen[1:8]] == ['waiting-permission'] * 7)
    expect('사라지면 done · 답은 그대로', state() == 'done' and requests()[0]['state'] == 'answered')
elif case == 'swap':    # 첫 상자를 읽은 직후 두 번째 차단이 적혔고, 두 번째는 상자가 없다
    deny('first-command'); agent_turn.write_turn(pane, state='done')
    on_read[1] = lambda: (deny('second-command'), agent_turn.write_turn(pane, turn='t2', state='done'))
    Backend.steps = [(BOX, 'waiting'), (INPUT, 'idle')]
    pr.watch_blocked(pane)
    expect('앞 상자로 새 명령의 요청을 열지 않는다', not requests() and state() == 'done' and not pr.blocked_file(pane).exists())
elif case == 'away':    # 상자를 띄운 채 6시간 넘게 자리를 비웠다
    deny('ls'); agent_turn.write_turn(pane, state='done')
    real_time = pr.time.time
    on_read[3] = lambda: setattr(pr.time, 'time', lambda: real_time() + pr.GIVE_UP_SECONDS + 3600)
    Backend.steps = [(BOX, 'waiting')] * 7 + [(INPUT, 'idle')]
    pr.watch_blocked(pane)
    expect('6시간이 지나도 요청 · waiting-permission 그대로', seen[1:8] == [('waiting-permission', 1)] * 7)
    expect('사라지면 거두고 done', state() == 'done' and [item['state'] for item in requests()] == ['cancelled'])
elif case == 'dead':    # 상자를 보던 중 데몬이 사라져 돌아오지 않는다
    deny('ls'); agent_turn.write_turn(pane, state='done')
    pr.UNREADABLE_READS = 3
    Backend.steps = [(BOX, 'waiting')] * 2 + [(None, 'unavailable')] * 9
    pr.watch_blocked(pane)
    expect('지킴이가 끝없이 남지 않는다', len(Backend.steps) == 6 and state() == 'done' and [item['state'] for item in requests()] == ['cancelled'])
elif case == 'single':
    deny('ls')
    path = pr.blocked_file(pane)
    Backend.steps = [(BOX, 'waiting')]
    with open(path.with_name(f'.{pane}.lock'), 'w') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        pr.watch_blocked(pane)
    expect('이미 도는 지킴이가 있으면 물러난다', not seen and not requests() and path.exists())
print('끝')
PYBLOCKED
}
blocked_check() { local out; out="$(blocked_py "$1" 2>&1)"; check "$2" '[ "$out" = 끝 ]' "$out"; }
blocked_check hook   "훅 — 막힌 명령만 0600 파일에 적고 지킴이(blocked)를 띄운다 · 차례 상태는 안 적는다"
blocked_check nobox  "상자가 안 뜨는 차단은 요청을 열지 않는다"
blocked_check box    "상자가 보이면 요청 하나 + waiting-permission, 사라지면 요청을 거두고 done 으로"
blocked_check turn   "상자가 떠 있는 사이 새 차례가 시작됐으면 그 상태를 덮지 않는다"
blocked_check other  "같은 차례에 다른 확인 창이 오래 떠 있어도 뒤에 뜬 상자를 놓치지 않는다"
blocked_check single "pane 마다 지킴이 하나"
blocked_check quote  "답에 옮겨 적은 상자 글은 상자가 아니다(맺음 줄 바로 아래가 입력칸일 때만)"
blocked_check flaky  "데몬이 잠깐 답하지 않아도 막힌 명령을 버리지 않고 다시 본다"
blocked_check gone   "없는 pane 이라고 답하면 끝낸다"
blocked_check late   "지우기 직전에 온 새 차단은 남겨 이어 본다"
blocked_check next   "상자가 바로 다음 상자로 바뀌면 요청도 새 명령으로 바꾼다"
blocked_check closed "[작업] 에서 요청을 먼저 닫아도 상자가 사라질 때까지 waiting-permission"
blocked_check swap   "상자를 읽은 직후 또 막히면 그 화면을 버리고 새 차단으로 다시 읽는다"
blocked_check away   "상자를 6시간 넘게 두어도 요청 · waiting-permission 을 유지한다"
blocked_check dead   "데몬이 돌아오지 않으면 지킴이가 그만둔다"

section "답이 ack 없이 남지 않게(2026-11-25)"
# 서버 확인 요청은 받을 에이전트의 ack 가 없다(답을 쓰는 것은 ssh-run.sh 다시 실행) — 누가 답하든 바로 delivered
SC="$(A request open --kind decision --title "서버 web: 명령 실행 확인" --option 실행 --option 취소 --key "server-cmd:web:abc" | field request.id)"
R="$(A request answer "$SC" --by board --choice 취소)"
check "서버 명령 확인(server-cmd:)에 답하면 바로 delivered" '[ "$(echo "$R" | field request.state)" = delivered ] && [ -n "$(echo "$R" | field request.deliveredAt)" ] && [ "$(echo "$R" | field request.answer.choice)" = 취소 ]' "$R"
SP="$(A request open --kind decision --title "서버 web: 파일 고치기 확인" --option 실행 --option 취소 --key "server-put:web:abc" | field request.id)"
R="$(A request answer "$SP" --by app --choice 실행)"
check "서버 파일 확인(server-put:)도 바로 delivered · ack 해도 already" '[ "$(echo "$R" | field request.state)" = delivered ] && [ "$(A request ack "$SP" | field already)" = True ]' "$R"
check "다른 키의 요청은 그대로 answered(에이전트 ack 를 기다린다)" 'OT="$(A request open --kind question --title 그대로 --key "srv-cmd-like" | field request.id)"; [ "$(A request answer "$OT" --by board --text 네 | field request.state)" = answered ] && A request cancel "$OT" >/dev/null'
# 답한 지 24시간이 지나도 ack 가 없는 answered → 목록이 expired 로 닫는다(답은 파일에 남는다)
OLD="$(A request open --kind question --title 오래된 답 --key stale-1 | field request.id)"
A request answer "$OLD" --by app --text 반영됨 >/dev/null
NEW="$(A request open --kind question --title 방금 답 --key stale-2 | field request.id)"
A request answer "$NEW" --by app --text 방금 >/dev/null
python3 - "$DIR/$OLD.json" <<'PY'
import json, sys, datetime
path = sys.argv[1]
data = json.load(open(path))
data['answer']['at'] = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=25)).isoformat().replace('+00:00', 'Z')
json.dump(data, open(path, 'w'))
PY
A request list >/dev/null
R="$(A request show "$OLD")"
check "답한 지 24시간 넘은 answered → expired · 답은 남는다" '[ "$(echo "$R" | field request.state)" = expired ] && [ "$(echo "$R" | field request.answer.text)" = 반영됨 ] && echo "$R" | grep -q "24시간"' "$R"
check "방금 답한 answered 는 그대로 남는다" '[ "$(A request show "$NEW" | field request.state)" = answered ] && A request cancel "$NEW" >/dev/null'

section "사용법 · 약속"
node scripts/athena.mjs request open --title x --json > /dev/null 2>&1; check "종류 없으면 사용법 오류(2)" '[ $? -eq 2 ]'
node scripts/athena.mjs request ack nope --json > /dev/null 2>&1; check "번호 모양이 아니면 사용법 오류(2)" '[ $? -eq 2 ]'
check "없는 요청 → not-found" '[ "$(A request ack r-20200101-000000-abcd | field error)" = not-found ]'
check "답 없이 answer → 사용법 오류" '! node scripts/athena.mjs request answer "$Q" --by board --json > /dev/null 2>&1'
check "--contract 1 → contract-mismatch" '[ "$(A request list --contract 1 | field error)" = contract-mismatch ]'

printf '\n통과 %s · 실패 %s\n' "$PASS" "$FAIL"
[ "${KEEP:-}" = 1 ] && echo "남김: $WORK"
[ "$FAIL" -eq 0 ]
