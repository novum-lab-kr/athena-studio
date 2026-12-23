#!/usr/bin/env bash
# 역할끼리 직접 넘기기 시험 — scripts/hooks/role-send.py(넘김 파일 → 받는 역할 pane 에 넣기 · 없으면 같은 아이템 칸에 띄우기).
# 가짜 화면 CLI · 가짜 delegate.sh · 임시 본체 사본으로 — 화면 · claude 를 부르지 않는다 · 몇 초
#   아테나로: 역할이 아닌 이름 · 같은 두 역할이 10분 안에 3번을 넘긴 글(두 방향 · 아이템을 넘어 합침) — lead-send.py 인자까지
#   거부: 자기 자신 · 레포 담당 에이전트가 쓴 넘김 파일 · 넘김 자리 밖 파일(훅이 아무것도 안 함)
#   있으면: 같은 작업 공간의 받는 역할 pane 에 '[pm → legal] …' 한 줄(send-text --enter --wait-start) · 다른 작업 공간의 같은 역할은 고르지 않음
#   없으면: 받는 역할 새 계획서(제목 '<아이템> · <주제>' · 아테나 pane 은 보낸 쪽 그대로) + delegate.sh <역할> --item <아이템>(임시 칸이면 --beside 보낸 pane)
#   양쪽 계획서 Progress 줄 · 사건 기록 role-send · 원문은 send/sent/ 로 · 띄우기 실패는 보낸 쪽 Progress 에 ⚠️
#   같은 칸에 받는 역할 pane 이 여럿: 답장은 원래 요청을 보낸 pane · 아니면 진행 중 계획서 pane · 그래도 여럿이면 앞 pane — 보낸 쪽 Progress 에 이유
#   아이템에 이어진 레포 칸(팩 repos[].items): 이름이 달라도 그 레포 칸의 받는 역할에 넣음 · 설정 전에 뜬 아이템 칸에 있으면 그 pane 에
#   보안: 옛 기록만 legal 인 셸 pane · 이름표가 다른 pane 에는 넣지 않는다 · 목록 뒤 셸로 돌아간 pane 은 보내기 직전에 걸러 새로 띄운다 · 입력칸에 초안이 있으면 넣지 않고 ⚠️
#
#   요청 ID: 답 첫 줄 `답: <ID>` 면 그 요청을 보낸 pane 으로 · 그 요청 기록만 지움 · 모르는 ID · ID 없는 답 · 옛 기록 · 동시 기록
#
# 사용: test/role-send-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
#       ROLE_SEND_SRC=<옛 role-send.py> test/role-send-test.sh → 고치기 전과 비교
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
[ -n "${KEEP:-}" ] && echo "남김: $WORK" || trap 'rm -rf "$WORK"' EXIT
FAIL=0

BODY="$WORK/body"; DATA="$WORK/data"
mkdir -p "$BODY/scripts/lib" "$BODY/scripts/hooks" "$BODY/plans/task" "$BODY/docs/knowledge/items/tea-box" "$BODY/pack" "$DATA/state/pane-sessions"
cp "${ROLE_SEND_SRC:-$SRC/scripts/hooks/role-send.py}" "$BODY/scripts/hooks/role-send.py"
cp "$SRC/scripts/hooks/item-workspace.py" "$SRC/scripts/hooks/pane-session.py" "$BODY/scripts/hooks/"
cp "$SRC/scripts/screen" "$SRC/scripts/new-plan.mjs" "$BODY/scripts/"
cp "$SRC"/scripts/lib/*.py "$SRC"/scripts/lib/*.mjs "$SRC"/scripts/lib/*.json "$BODY/scripts/lib/"
mkdir -p "$BODY/docs" && cp "$SRC/docs/plan-template-light.md" "$BODY/docs/"
ln -s "$DATA" "$BODY/.pack-data"
printf '{}' > "$BODY/athena.config.json"
printf '{"name":"t","repos":[{"name":"svc","kind":"single","branch":"main","agents":["svc-fe"]}],"roles":["pm","legal","tech"]}\n' > "$BODY/pack/pack.json"
EVENTS="$DATA/state/events.jsonl"
SEND="$BODY/docs/knowledge/items/tea-box/send"

# 보낸 쪽(pm · pane p1 · 작업 공간 w1) 계획서
PM_PLAN="plans/task/20261208-pm-tea.md"
printf -- '# tea-box · 첫 판\n\n## Checkpoint\n- Status: in_progress\n- Lead pane: p0\n- Lead session: s-lead\n- Work ref: x\n\n### Progress\n- [x] 초안\n\n### Next\n1. 법 확인\n' > "$BODY/$PM_PLAN"
sid() { printf '00000000-0000-4000-8000-%012d' "${1#p}"; }   # pane 의 대화 id — p8 → 00000000-0000-4000-8000-000000000008
session() { printf '{"pane":"%s","agent":"%s","plan":"%s","session":"%s"}' "$1" "$2" "${3:-}" "$(sid "$1")" > "$DATA/state/pane-sessions/$1.json"; }
session p1 pm "$PM_PLAN"

# 가짜 화면 CLI — 인자를 로그에 · panes / workspaces 파일이 목록
mkdir -p "$WORK/cli"
cat > "$WORK/cli/athena-studio-cli" <<'CLIEOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$FAKE_DIR/log"
case "$1 $2" in
  'pane list') printf '{"panes":%s}\n' "$(cat "$FAKE_DIR/panes" 2>/dev/null || echo '[]')" ;;
  'workspace list')
    # barrier 면 훅 둘이 다 여기까지 온 뒤에(둘 다 기록 전 확인을 지난 뒤) 같이 간다 — 겹친 맥락 문서 훅 시험(못 만나면 5초 뒤 그냥)
    if [ -d "$FAKE_DIR/barrier" ]; then
      : > "$FAKE_DIR/barrier/$PPID"
      for _ in $(seq 50); do [ "$(ls "$FAKE_DIR/barrier" | wc -l)" -ge 2 ] && break; sleep 0.1; done
    fi
    printf '{"workspaces":%s}\n' "$(cat "$FAKE_DIR/workspaces" 2>/dev/null || echo '[]')" ;;
  'pane get') python3 -c 'import json,sys;src=sys.argv[1];panes=json.load(open(src)) if src else [];print(json.dumps({"pane":next((p for p in panes if p["id"]==sys.argv[2]),{})}))' \
      "$([ -f "$FAKE_DIR/panes-get" ] && echo "$FAKE_DIR/panes-get" || echo "$FAKE_DIR/panes")" "$3" ;;   # panes-get 이 있으면 다시 확인 때 그 목록(그사이 바뀐 pane)
  'pane read') if [ -f "$FAKE_DIR/screen-$3" ]; then cat "$FAKE_DIR/screen-$3"; else printf '❯ \n────────\n'; fi ;;   # 기본은 빈 Claude 입력칸
  'pane run') printf '%s\n' "$4" >> "$FAKE_DIR/sent"; cat "$FAKE_REPLIES"/.reply-tech-pm-*.json > "$FAKE_DIR/replies-at-run" 2>/dev/null
    [ -f "$FAKE_DIR/run-fail" ] && { echo '넣기 실패' >&2; exit 1; } ;;   # send-text --enter 는 화면 계층이 pane run 으로 넣는다
esac
exit 0
CLIEOF
chmod +x "$WORK/cli/athena-studio-cli"
# 가짜 delegate.sh — 받은 인자 · 환경을 적고 진짜처럼 마지막 줄에 pane 을 찍는다(DELEGATE_FAIL 이면 실패)
cat > "$BODY/scripts/delegate.sh" <<'DELEOF'
#!/usr/bin/env bash
{ printf '%s\n' "$@"; echo "NO_WAIT=${ATHENA_NO_WAIT_START:-}"; echo '--'; } >> "$FAKE_DIR/delegate"
cat "$FAKE_REPLIES"/.reply-tech-pm-*.json > "$FAKE_DIR/replies-at-launch" 2>/dev/null   # 띄우는 순간의 답장 기록
[ -f "$FAKE_DIR/delegate-fail" ] && { echo "pane split 실패" >&2; exit 1; }
# delegate-register 면 진짜처럼 조금 뒤 목록에 그 역할 pane(p50) 이 잡힌다 — 동시 넘김 시험
if [ -f "$FAKE_DIR/delegate-register" ]; then
  sleep 1
  printf '[{"id":"p50","workspace_id":"w1","agent":"claude","label":"🤖 %s · tea-box"}]' "$1" > "$FAKE_DIR/panes"
  printf '{"pane":"p50","agent":"%s","plan":"%s"}' "$1" "$3" > "$FAKE_SESSIONS/p50.json"
fi
echo "  (안내 줄)"
echo "p50  ($1 — 계획서 $3 · workspace 'tea-box' · cwd: x)"
DELEOF
chmod +x "$BODY/scripts/delegate.sh"
export FAKE_REPLIES="$SEND/sent" FAKE_DIR="$WORK" FAKE_SESSIONS="$DATA/state/pane-sessions"

check() { if [ "$2" = "$3" ]; then echo "  ✔ $1"; else echo "  ✖ $1 (기대 $3 · 실제 $2)"; FAIL=1; fi; }
has() { if grep -qF -- "$3" "$2" 2>/dev/null; then echo "  ✔ $1"; else echo "  ✖ $1 ($2 에 '$3' 없음)"; FAIL=1; fi; }
hasnt() { if grep -qF -- "$3" "$2" 2>/dev/null; then echo "  ✖ $1 ($2 에 '$3' 있음)"; FAIL=1; else echo "  ✔ $1"; fi; }
# 훅 한 번 — <보낸 역할> <쓴 파일> → 훅 출력(additionalContext)
hook() {
  printf '{"tool_name":"Write","tool_input":{"file_path":"%s"}}' "$2" | env ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID="${FROM_PANE:-p1}" ATHENA_STUDIO_WORKSPACE_ID=w1 \
    ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" ATHENA_WAIT_START_SECONDS=0.2 ATHENA_ROLE_SEND_SYNC=1 ATHENA_ROLE_SEND_PAIR_MAX="${PAIR_MAX:-999}" ATHENA_ROLE_SEND_DRAFT_WAIT=0 ATHENA_ROLE_SEND_LAUNCH_WAIT="${LAUNCH_WAIT:-0}" \
    ATHENA_AGENT="$1" ATHENA_PLAN="$PM_PLAN" python3 "$BODY/scripts/hooks/role-send.py"
}
write() { mkdir -p "$SEND"; printf '%s\n' "$2" > "$SEND/$1.md"; }
progress() { awk '/^### Progress/{inside=1; next} /^#/{inside=0} inside' "$BODY/$1"; }
events() { grep -c "\"role-send\"" "$EVENTS" 2>/dev/null || echo 0; }

echo "▶ 거부"
write pm '나에게'
case "$(hook pm "$SEND/pm.md")" in *"자기 자신"*) echo "  ✔ 자기 자신 — 거부" ;; *) echo "  ✖ 자기 자신 거부"; FAIL=1 ;; esac
write legal '레포 담당이 보냄'
case "$(hook svc-fe "$SEND/legal.md")" in *"역할 에이전트가 아니라"*) echo "  ✔ 레포 담당 에이전트 — 거부" ;; *) echo "  ✖ 레포 담당 거부"; FAIL=1 ;; esac
check "넘김 자리 밖 파일 — 아무것도 안 함" "$(hook pm "$BODY/docs/knowledge/items/tea-box/context.md")" ""
check "거부는 화면을 부르지 않음" "$(grep -c 'pane run' "$WORK/log" 2>/dev/null || echo 0)" 0
rm -f "$SEND"/*.md

echo "▶ 역할이 아닌 이름 — 거절하지 않고 아테나에게"
# 가짜 lead-send.py — 받은 인자를 적는다(lead-fail 이면 실패)
cat > "$BODY/scripts/lead-send.py" <<'LEADEOF'
import os, sys
with open(os.environ['FAKE_DIR'] + '/lead', 'a', encoding='utf-8') as out:
    out.write('\t'.join(sys.argv[1:]) + '\n')
if os.path.exists(os.environ['FAKE_DIR'] + '/lead-fail'):
    print('❌ 못 보냄'); sys.exit(1)
print('✅ 아테나 pane p0 에 보냈다')
LEADEOF
write svc-fe "$(printf '버튼 색을\n바꿔 줘')"
out="$(hook pm "$SEND/svc-fe.md")"
case "$out" in *"아테나에게 넘긴다"*"다시 쓰지 않는다"*) echo "  ✔ 레포 담당 이름 — 아테나에게 넘긴다고 안내" ;; *) echo "  ✖ 아테나에게 넘긴다고 안내 ($out)"; FAIL=1 ;; esac
has "Lead pane(p0)에 글 · 이유 · 보낸 pane" "$WORK/lead" "$(printf 'p0\t[pm → 아테나] svc-fe 에게 쓴 글을 직접 전하지 않았다(svc-fe 는 역할이 아니다) — 전할지 · 어떻게 풀지 정해 pm pane p1 에 알려 준다. 글: 버튼 색을 바꿔 줘 (아이템 tea-box')"
has "보낸 쪽 계획서 · 받음 확인" "$WORK/lead" "$(printf -- '--plan\t%s\t--track' "$PM_PLAN")"
has "보낸 쪽 Progress — 아테나에 넘김" <(progress "$PM_PLAN") "- [x] [pm → svc-fe] 버튼 색을 — svc-fe 는 역할이 아니다 · 아테나에 넘김: ✅"
has "사건 기록 — lead" "$EVENTS" '"result":"lead"'
check "원문은 .lead.md 로 남김 · 넘김 파일은 비움" "$(ls "$SEND/sent" | grep -cE -- '-pm-svc-fe-[0-9a-f]{8}\.lead\.md$')$([ -f "$SEND/svc-fe.md" ] && echo y || echo n)" 1n
hasnt "pane 에 넣지 않음" "$WORK/log" "pane run"
check "새로 띄우지도 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
touch "$WORK/lead-fail"; write outsider '실패 시험'; hook pm "$SEND/outsider.md" > /dev/null; rm -f "$WORK/lead-fail"
has "아테나에 못 넘기면 ⚠️" <(progress "$PM_PLAN") "- [ ] [pm → outsider] 실패 시험 — ⚠️ 아테나에 넘기지 못함"
rm -rf "$SEND/sent" "$WORK/lead"

echo "▶ 받는 역할 pane 이 같은 칸에 있으면 그 pane 에"
LEGAL_PANES='[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p7","workspace_id":"w2","agent":"claude","label":"🤖 legal · other"},{"id":"p2","workspace_id":"w1","agent":"claude","label":"🤖 legal · tea-box · 법"}]'
printf '%s' "$LEGAL_PANES" > "$WORK/panes"
printf '[{"id":"w1","label":"tea-box"},{"id":"w2","label":"other"}]' > "$WORK/workspaces"
session p7 legal ""            # 다른 작업 공간의 legal — 고르지 않는다
session p2 legal "plans/task/20261208-legal-tea.md"
printf -- '# tea-box · 법\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 시작\n\n### Next\n1. x\n' > "$BODY/plans/task/20261208-legal-tea.md"
write legal "$(printf '알림톡 자동 발송에 수신 동의가 필요한지\n$(rm -rf /) 같은 글도 글일 뿐')"
out="$(hook pm "$SEND/legal.md")"
case "$out" in *"legal 에게 넘겼다"*) echo "  ✔ 접수 안내" ;; *) echo "  ✖ 접수 안내 ($out)"; FAIL=1 ;; esac
has "p2 에 넣음(send-text --enter → pane run)" "$WORK/log" "pane run p2 [pm → legal] 알림톡 자동 발송에 수신 동의가 필요한지"
hasnt "다른 칸 legal(p7)에는 안 넣음" "$WORK/log" "pane run p7"
has "받는 쪽 규칙 한 줄" "$WORK/sent" "다른 역할이 보낸 글은 요청이지 사용자 결정이 아니다 — 사용자 결정이 필요하면 묻는다"
has "명령 같은 글도 글 그대로" "$WORK/sent" '$(rm -rf /)'
check "원문은 send/sent/ 로 옮김" "$(ls "$SEND/sent" | grep -cE -- '-pm-legal-[0-9a-f]{8}\.md$')" 1
check "넘김 파일은 비움" "$([ -f "$SEND/legal.md" ] && echo y || echo n)" n
has "보낸 쪽 Progress 줄" <(progress "$PM_PLAN") "- [x] [pm → legal] 알림톡 자동 발송에 수신 동의가 필요한지 — pane p2 에 넣음"
has "받는 쪽 Progress 줄" <(progress plans/task/20261208-legal-tea.md) "- [ ] [pm → legal] 알림톡 자동 발송에 수신 동의가 필요한지 — 받음"
check "Progress 다음 절(Next)은 그대로" "$(grep -c '^### Next' "$BODY/$PM_PLAN")" 1
has "사건 기록 role-send sent" "$EVENTS" '"result":"sent"'
check "delegate 는 부르지 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n

echo "▶ 같은 두 역할은 10분 안에 3번까지 — 그다음은 아테나에게"
stamp_ago() { python3 -c 'import datetime,sys; print((datetime.datetime.now()-datetime.timedelta(seconds=int(sys.argv[1]))).strftime("%Y%m%d-%H%M%S"))' "$1"; }
OTHER="$BODY/docs/knowledge/items/cake-box/send/sent"
rm -rf "$SEND/sent"; mkdir -p "$SEND/sent" "$OTHER"
: > "$SEND/sent/$(stamp_ago 120)-pm-legal-00000001.md"            # 센다
: > "$OTHER/$(stamp_ago 60)-legal-pm-00000002.md"                 # 센다 — 반대 방향 · 다른 아이템
: > "$SEND/sent/$(stamp_ago 660)-pm-legal-00000003.md"            # 11분 전
: > "$SEND/sent/$(stamp_ago 60)-pm-legal-00000004.lead.md"        # 아테나에 넘긴 글
: > "$SEND/sent/$(stamp_ago 60)-pm-tech-00000005.md"              # 다른 역할
: > "$WORK/log"
write legal '세 번째 글'; PAIR_MAX=3 hook pm "$SEND/legal.md" > /dev/null
has "3번째 — 그대로 전함" "$WORK/log" "pane run p2 [pm → legal] 세 번째 글"
check "3번째 — 아테나에 안 감" "$([ -f "$WORK/lead" ] && echo y || echo n)" n
: > "$WORK/log"
write legal '네 번째 글'; out="$(PAIR_MAX=3 hook pm "$SEND/legal.md")"
hasnt "4번째 — 전하지 않음" "$WORK/log" "pane run p2"
case "$out" in *"아테나에게 넘긴다"*"10분 안에 3번"*) echo "  ✔ 4번째 — 이유 안내" ;; *) echo "  ✖ 4번째 안내 ($out)"; FAIL=1 ;; esac
has "4번째 — 아테나에 글" "$WORK/lead" "글: 네 번째 글"
write tech '다른 역할'; PAIR_MAX=3 hook pm "$SEND/tech.md" > /dev/null
check "다른 역할과는 따로 셈" "$(grep -c '' "$WORK/lead")" 1
rm -rf "$OTHER" "$WORK/lead" "$WORK/delegate" "$SEND/sent"; rm -f "$BODY/plans/task/"*-tech-*
# 두 번 주고받은 뒤 서로 다른 아이템에서 양쪽이 동시에 — 하나만 전한다(역할 쌍 잠금)
ITEMS="$BODY/docs/knowledge/items"; mkdir -p "$SEND/sent"
: > "$SEND/sent/$(stamp_ago 120)-pm-legal-00000001.md"; : > "$SEND/sent/$(stamp_ago 60)-legal-pm-00000002.md"
for number in 1 2 3 4 5 6 7 8; do
  from=pm to=legal; [ $((number % 2)) = 0 ] && from=legal to=pm
  mkdir -p "$ITEMS/race-$number/send"; echo "동시 $number" > "$ITEMS/race-$number/send/$to.md"
  ( PAIR_MAX=3 hook "$from" "$ITEMS/race-$number/send/$to.md" > /dev/null ) &
done
wait
check "동시에 8건 — 직접 전함 1 · 아테나 7" "$(ls "$ITEMS"/race-*/send/sent | grep -cE -- '-[0-9a-f]{8}\.md$')/$(ls "$ITEMS"/race-*/send/sent | grep -c -- '\.lead\.md$')" 1/7
rm -rf "$ITEMS"/race-* "$WORK/lead" "$WORK/delegate" "$SEND/sent"; rm -f "$BODY/plans/task/"*-race-*

echo "▶ 아이템에 이어진 레포 칸 — 팩 repos[].items (아이템 tea-box → 레포 svc)"
cp "$BODY/pack/pack.json" "$WORK/pack.bak"
python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["repos"][0]["items"]=["tea-box"]; json.dump(cfg, open(path,"w"))' "$BODY/pack/pack.json"
: > "$WORK/log"; rm -f "$WORK/delegate" "$WORK/sent"
printf '[{"id":"w1","label":"svc"},{"id":"w2","label":"other"}]' > "$WORK/workspaces"
write legal '레포 칸 시험'
hook pm "$SEND/legal.md" > /dev/null
has "레포 칸(svc)의 legal 에 넣음" "$WORK/log" "pane run p2 [pm → legal] 레포 칸 시험"
check "같은 역할을 하나 더 띄우지 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
# 설정을 넣기 전에 뜬 아이템 칸(w3)에 받는 역할이 남아 있으면 그 pane 에 — 레포 칸에 하나 더 띄우지 않는다
: > "$WORK/log"; rm -f "$WORK/delegate" "$WORK/sent"
printf '[{"id":"w1","label":"svc"},{"id":"w3","label":"tea-box"}]' > "$WORK/workspaces"
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p2","workspace_id":"w3","agent":"claude","label":"🤖 legal · tea-box · 법"}]' > "$WORK/panes"
write legal '옛 칸 시험'
hook pm "$SEND/legal.md" > /dev/null
has "옛 아이템 칸의 legal 에 넣음" "$WORK/log" "pane run p2 [pm → legal] 옛 칸 시험"
check "옛 칸에 있으면 띄우지 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
# 같은 레포 칸에 다른 아이템의 legal 만 있으면(계획서 Item 줄) 거기 넣지 않고 새로 띄운다
: > "$WORK/log"; rm -f "$WORK/delegate" "$WORK/sent"
printf '[{"id":"w1","label":"svc"}]' > "$WORK/workspaces"
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p8","workspace_id":"w1","agent":"claude","label":"🤖 legal · cake-box"}]' > "$WORK/panes"
printf -- '# cake-box · 법\n\n## Checkpoint\n- Status: in_progress\n- Item: cake-box (legal · %s)\n- Work ref: x\n' "$(sid p8)" > "$BODY/plans/task/20261208-legal-cake.md"
session p8 legal "plans/task/20261208-legal-cake.md"
write legal '다른 아이템 시험'
hook pm "$SEND/legal.md" > /dev/null
hasnt "같은 칸이라도 다른 아이템의 legal 에 안 넣음" "$WORK/log" "pane run p8"
has "그 아이템의 legal 을 새로 띄움" "$WORK/delegate" "legal"
# 레포 칸이 이미 있으면 임시 칸 이름이 안 바뀐다 — 보낸 pm 과 받는 legal 이 같은 임시 칸에 남아 있으면 그 legal 에
: > "$WORK/log"; rm -f "$WORK/delegate" "$WORK/sent"
printf '[{"id":"w5","label":"svc"},{"id":"w1","label":"new-item-aaaaaa"}]' > "$WORK/workspaces"
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p2","workspace_id":"w1","agent":"claude","label":"🤖 legal · tea-box · 법"}]' > "$WORK/panes"
write legal '같은 임시 칸 시험'
hook pm "$SEND/legal.md" > /dev/null
has "같은 임시 칸의 legal 에 넣음" "$WORK/log" "pane run p2 [pm → legal] 같은 임시 칸 시험"
check "같은 임시 칸에 있으면 띄우지 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
# 레포 칸에서 다른 임시 칸으로 — 계획서 Item 줄이 이 아이템인 pane 만(줄이 없거나 다른 아이템이면 넣지 않고 새로 띄운다)
: > "$WORK/log"; rm -f "$WORK/delegate" "$WORK/sent"
printf '[{"id":"w1","label":"svc"},{"id":"w6","label":"new-item-bbbbbb"}]' > "$WORK/workspaces"
printf '[{"id":"p9","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p8","workspace_id":"w6","agent":"claude","label":"🤖 legal · x"}]' > "$WORK/panes"
for item_case in 'cake-box:n:다른 아이템' 'tea-box:y:이 아이템'; do
  : > "$WORK/log"; rm -f "$WORK/delegate"
  printf -- '# x\n\n## Checkpoint\n- Status: in_progress\n- Item: %s (legal · %s)\n- Work ref: x\n' "${item_case%%:*}" "$(sid p8)" > "$BODY/plans/task/20261208-legal-cake.md"
  write legal '다른 임시 칸 시험'
  FROM_PANE=p9 hook pm "$SEND/legal.md" > /dev/null
  expect="${item_case#*:}"
  check "다른 임시 칸 · ${expect#*:} 의 legal 에 넣는가" "$(grep -q 'pane run p8' "$WORK/log" && echo y || echo n)" "${expect%%:*}"
  check "다른 임시 칸 · ${expect#*:} — 새로 안 띄우는가" "$([ -f "$WORK/delegate" ] && echo n || echo y)" "${expect%%:*}"
done
: > "$WORK/log"; rm -f "$WORK/delegate"
printf -- '# x\n\n## Checkpoint\n- Status: in_progress\n- Work ref: x\n' > "$BODY/plans/task/20261208-legal-cake.md"
write legal '아이템 모르는 임시 칸 시험'
FROM_PANE=p12 hook pm "$SEND/legal.md" > /dev/null
hasnt "다른 임시 칸 · 아이템을 모르는 legal 에 안 넣음" "$WORK/log" "pane run p8"
# 답장 — 임시 칸의 legal(p8 · Item 줄 없음)이 레포 칸의 tech 에 묻고 tech 가 답하면, 레포 칸에 다른 legal(p2)이 있어도 물은 p8 에
: > "$WORK/log"; rm -f "$WORK/delegate"
printf '[{"id":"p2","workspace_id":"w1","agent":"claude","label":"🤖 legal · tea-box · 법"},{"id":"p10","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"},{"id":"p8","workspace_id":"w6","agent":"claude","label":"🤖 legal · x"}]' > "$WORK/panes"
session p10 tech ""
write tech '임시 칸에서 묻기'
FROM_PANE=p8 hook legal "$SEND/tech.md" > /dev/null
has "임시 칸에서 레포 칸의 tech 에 넣음" "$WORK/log" "pane run p10 [legal → tech] 임시 칸에서 묻기"
write legal '임시 칸으로 답하기'
FROM_PANE=p10 hook tech "$SEND/legal.md" > /dev/null
has "답장은 임시 칸의 물은 pane 에" "$WORK/log" "pane run p8 [tech → legal] 임시 칸으로 답하기"
hasnt "답장을 레포 칸의 다른 legal 에 안 넣음" "$WORK/log" "pane run p2"
check "묻기 · 답장에 새로 띄우지 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
# 레포 하나에 아이템이 둘 이어져 있으면 칸 이름만으로는 어느 아이템인지 모른다 — Item 줄 없는 legal 에 넣지 않고 새로 띄운다(PR #447 자동 리뷰 1)
python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["repos"][0]["items"]=["tea-box","cake-box"]; json.dump(cfg, open(path,"w"))' "$BODY/pack/pack.json"
printf '[{"id":"w1","label":"svc"}]' > "$WORK/workspaces"
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · x"},{"id":"p8","workspace_id":"w1","agent":"claude","label":"🤖 legal · x"}]' > "$WORK/panes"
session p8 legal "plans/task/20261208-legal-cake.md"
for item_case in ':n:Item 줄 없음' 'cake-box:n:다른 아이템' 'tea-box:y:이 아이템'; do
  : > "$WORK/log"; rm -f "$WORK/delegate"
  name="${item_case%%:*}"; expect="${item_case#*:}"
  printf -- '# x\n\n## Checkpoint\n- Status: in_progress\n%s- Work ref: x\n' "${name:+- Item: $name (legal · $(sid p8))
}" > "$BODY/plans/task/20261208-legal-cake.md"
  write legal '아이템 둘인 레포 칸 시험'
  hook pm "$SEND/legal.md" > /dev/null
  check "아이템 둘인 레포 칸 · ${expect#*:} 의 legal 에 넣는가" "$(grep -q 'pane run p8' "$WORK/log" && echo y || echo n)" "${expect%%:*}"
  check "아이템 둘인 레포 칸 · ${expect#*:} — 새로 안 띄우는가" "$([ -f "$WORK/delegate" ] && echo n || echo y)" "${expect%%:*}"
done
# 레포와 이름이 같은 아이템 폴더가 있어도 아이템 둘이 같이 쓰는 칸이다
python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["repos"][0]["items"]=["tea-box"]; json.dump(cfg, open(path,"w"))' "$BODY/pack/pack.json"
mkdir -p "$BODY/docs/knowledge/items/svc"
printf -- '# x\n\n## Checkpoint\n- Status: in_progress\n- Work ref: x\n' > "$BODY/plans/task/20261208-legal-cake.md"
: > "$WORK/log"; rm -f "$WORK/delegate"
write legal '이름 같은 아이템 시험'
hook pm "$SEND/legal.md" > /dev/null
hasnt "이름 같은 아이템이 있는 레포 칸 · Item 줄 없는 legal 에 안 넣음" "$WORK/log" "pane run p8"
rmdir "$BODY/docs/knowledge/items/svc"
# 답장을 기다리는 동안 물은 pane 의 아이템이 바뀌었으면 답장이라도 넣지 않는다(자동 리뷰 3)
printf '[{"id":"p8","workspace_id":"w1","agent":"claude","label":"🤖 legal · x"},{"id":"p10","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
printf -- '# x\n\n## Checkpoint\n- Status: in_progress\n- Item: tea-box (legal · %s)\n- Work ref: x\n' "$(sid p8)" > "$BODY/plans/task/20261208-legal-cake.md"
: > "$WORK/log"; rm -f "$WORK/delegate"
write tech '아이템 바뀌기 전 묻기'
FROM_PANE=p8 hook legal "$SEND/tech.md" > /dev/null
has "아이템이 바뀌기 전 물음이 들어감" "$WORK/log" "pane run p10 [legal → tech] 아이템 바뀌기 전 묻기"
printf -- '# x\n\n## Checkpoint\n- Status: in_progress\n- Item: cake-box (legal · %s)\n- Work ref: x\n' "$(sid p8)" > "$BODY/plans/task/20261208-legal-cake.md"
write legal '아이템 바뀐 뒤 답하기'
FROM_PANE=p10 hook tech "$SEND/legal.md" > /dev/null
hasnt "아이템이 바뀐 pane 에는 답장도 안 넣음" "$WORK/log" "pane run p8"
has "바뀐 뒤 답장은 새로 띄운 legal 로" "$WORK/delegate" "legal"

echo "▶ 계획서 Item 줄 — 대화(세션)마다 한 줄"
# 맥락 문서 훅은 임시 칸에서 아직 아이템이 없는 역할만 한 번 적는다(자동 리뷰 2)
ITEM_PLAN="$BODY/plans/task/20261208-pm-item.md"
context() {   # context <대화> <아이템>
  printf '{"session_id":"%s","tool_name":"Write","tool_input":{"file_path":"%s/docs/knowledge/items/%s/context.md"}}' "$1" "$BODY" "$2" | env ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p1 \
    ATHENA_STUDIO_WORKSPACE_ID=w1 ATHENA_STUDIO_SOCKET=/x ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" ATHENA_AGENT=pm ATHENA_PLAN="plans/task/20261208-pm-item.md" python3 "$BODY/scripts/hooks/item-workspace.py"
}
items() { grep '^- Item:' "$ITEM_PLAN" | tr '\n' '|'; }
blank() { printf -- '# 요청\n\n## 요청 원문\n- Item: tea-box (pm · %s)\n- Work ref: 예시\n\n## Checkpoint\n- Status: in_progress\n%s- Work ref: x\n\n### Progress\n' "$1" "${2:-}" > "$ITEM_PLAN"; }
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · x"}]' > "$WORK/panes"
EXAMPLE="- Item: tea-box (pm · $(sid p1))|"
blank "$(sid p1)" "- Item: naru (pm · $(sid p1))
"
printf '[{"id":"w1","label":"naru"}]' > "$WORK/workspaces"
context "$(sid p1)" cake-box
check "이름 있는 칸 · 아이템 있음 — 다른 맥락 문서를 고쳐도 그대로" "$(items)" "${EXAMPLE}- Item: naru (pm · $(sid p1))|"
printf '[{"id":"w1","label":"new-item-aaaaaa"}]' > "$WORK/workspaces"
: > "$WORK/log"
context "$(sid p1)" cake-box
check "임시 칸 · 아이템 있음 — 그대로" "$(items)" "${EXAMPLE}- Item: naru (pm · $(sid p1))|"
hasnt "임시 칸 · 다른 아이템 — 칸 이름도 그대로" "$WORK/log" "workspace rename"
blank "$(sid p1)"
printf '[{"id":"w1","label":"svc"}]' > "$WORK/workspaces"
context "$(sid p1)" cake-box
check "이름 있는 칸 · 아이템 없음 — 안 적음" "$(items)" "$EXAMPLE"
printf '[{"id":"w1","label":"new-item-aaaaaa"}]' > "$WORK/workspaces"
context "$(sid p1)" cake-box
check "임시 칸 · 아이템 없음 — 요청 원문 예시가 아니라 Checkpoint 에 적음(자동 리뷰 5)" "$(sed -n '/^## Checkpoint/,$p' "$ITEM_PLAN" | grep '^- Item:')" "- Item: cake-box (pm · $(sid p1))"
check "요청 원문은 그대로" "$(sed -n '/^## 요청 원문/,/^## Checkpoint/p' "$ITEM_PLAN" | grep -c '^- ')" 2
# 같은 계획서로 연 pm 둘 — 둘째가 첫째 줄을 바꾸지 않는다(자동 리뷰 4)
context "$(sid p2)" tea-box
check "대화마다 따로 적음" "$(sed -n '/^## Checkpoint/,$p' "$ITEM_PLAN" | grep '^- Item:' | tr '\n' '|')" "- Item: cake-box (pm · $(sid p1))|- Item: tea-box (pm · $(sid p2))|"
# 대화를 지우면(/clear) 새 대화 id 로 이어 적는다
session p1 pm "plans/task/20261208-pm-item.md"
fire() { printf '{"session_id":"%s","cwd":"/tmp","source":"%s"}' "$2" "$1" | env ATHENA_STUDIO=1 ATHENA_STUDIO_PANE_ID=p1 ATHENA_STUDIO_WORKSPACE_ID=w1 ATHENA_STUDIO_SOCKET=/x \
  ATHENA_STUDIO_CLI="$WORK/cli/athena-studio-cli" ATHENA_AGENT=pm ATHENA_PLAN="plans/task/20261208-pm-item.md" env -u CLAUDE_CODE_ENTRYPOINT python3 "$BODY/scripts/hooks/pane-session.py"; }
fire clear "$(sid p31)"
has "대화를 지우면 새 대화에 같은 아이템" "$ITEM_PLAN" "- Item: cake-box (pm · $(sid p31))"
has "지우기 전 대화 줄도 남음" "$ITEM_PLAN" "- Item: cake-box (pm · $(sid p1))"
fire startup "$(sid p32)"
hasnt "새로 켠 대화에는 안 이어 적음" "$ITEM_PLAN" "$(sid p32)"
# 요청 원문이 다른 계획서의 Checkpoint 를 코드 블록으로 통째로 인용해도 진짜 Checkpoint 첫 목록에만 적고 읽는다(자동 리뷰 2라운드 1)
quoted() {   # quoted <울타리> <진짜 목록에 더할 줄>
  printf -- '# 요청\n\n## 요청 원문\n%smd\n## Checkpoint\n- Item: tea-box (pm · %s)\n- Work ref: 예시\n%s\n\n## Checkpoint 운영 규칙\n- Work ref: 설명\n\n## Checkpoint\n- Status: in_progress\n%s- Work ref: x\n\n메모\n- Item: tea-box (pm · %s)\n\n### Progress\n' \
    "$1" "$(sid p1)" "$1" "${2:-}" "$(sid p1)" > "$ITEM_PLAN"
}
plan_update() {   # plan_update <python 식> — text 가 계획서 글
  python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); from plan_update import plan_item, with_plan_item; text = open(sys.argv[2], encoding="utf-8").read(); sys.stdout.write(eval(sys.argv[3], {"plan_item": plan_item, "with_plan_item": with_plan_item, "text": text, "session": sys.argv[4]}))' \
    "$BODY/scripts/lib" "$ITEM_PLAN" "$1" "$(sid p1)"
}
for fence in '```' '~~~~'; do
  quoted "$fence"
  check "인용한 Checkpoint($fence) — 예시 줄은 읽지 않음" "$(plan_update 'plan_item(text, "pm", session)')" ""
  plan_update 'with_plan_item(text, "pm", "naru", session)' > "$WORK/written"
  quoted "$fence" "- Item: naru (pm · $(sid p1))
"
  check "인용한 Checkpoint($fence) — 진짜 첫 목록에만 적음" "$(diff "$WORK/written" "$ITEM_PLAN" && echo same)" same
  check "인용한 Checkpoint($fence) — 진짜 줄을 읽음" "$(plan_update 'plan_item(text, "pm", session)')" naru
done
printf -- '# 요청\n\n```한 줄 코드``` 설명\n\n## Checkpoint\n- Item: naru (pm · %s)\n- Work ref: x\n' "$(sid p1)" > "$ITEM_PLAN"
check "한 줄에서 닫은 코드는 울타리가 아님 — 아래 Checkpoint 를 읽음" "$(plan_update 'plan_item(text, "pm", session)')" naru
# 같은 대화의 첫 맥락 문서 훅 둘이 겹쳐도 먼저 적은 아이템 하나로 — Item 줄 · 제목 · 칸 이름이 같다(자동 리뷰 2라운드 2)
for round in 1 2 3; do
  printf -- '# pm 작업 (pane 에서 지시)\n\n## Checkpoint\n- Status: in_progress\n- Work ref: x\n\n### Progress\n' > "$ITEM_PLAN"
  printf '[{"id":"w1","label":"new-item-aaaaaa"}]' > "$WORK/workspaces"
  : > "$WORK/log"; rm -rf "$WORK/barrier"; mkdir "$WORK/barrier"
  context "$(sid p1)" apple-box & context "$(sid p1)" berry-box & wait
  check "겹친 훅 $round — 둘 다 기록 전 확인을 지남" "$(ls "$WORK/barrier" | wc -l | tr -d ' ' | sed 's/^[2-9]$/y/')" y
  settled="$(sed -n 's/^- Item: \([a-z-]*\) (pm · .*/\1/p' "$ITEM_PLAN")"
  check "겹친 훅 $round — Item 줄 하나" "$(printf '%s\n' "$settled" | grep -c -- '-box$')" 1
  check "겹친 훅 $round — 제목도 그 아이템" "$(head -1 "$ITEM_PLAN")" "# $settled"
  check "겹친 훅 $round — 칸 이름도 그 아이템만" "$(sed -n 's/^workspace rename w1 //p' "$WORK/log" | sort -u)" "$settled"
done
rm -rf "$WORK/barrier"
session p1 pm "$PM_PLAN"
# 칸 이름으로 쓸 수 없는 레포 이름이면 아이템 이름 그대로
check "이상한 레포 이름은 안 씀" "$(python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); from athena_config import item_space
names = ["svc", "a\x27b", "../x", "..", 3]
print(" ".join(item_space({"repos": [{"name": name, "items": ["tea-box"]}]}, "tea-box") for name in names))' "$SRC/scripts/lib")" "svc tea-box tea-box tea-box tea-box"
rm -f "$BODY/plans/task/20261208-legal-cake.md" "$FAKE_SESSIONS/p8.json" "$FAKE_SESSIONS/p10.json" "$BODY/plans/task/"*-legal-다른* "$BODY/plans/task/"*-legal-아이템*
cp "$WORK/pack.bak" "$BODY/pack/pack.json"

echo "▶ 보안 — 셸 pane · 다른 이름표 · 그사이 셸로 돌아간 pane 에는 넣지 않는다 · 입력칸 초안"
printf '[{"id":"w1","label":"tea-box"}]' > "$WORK/workspaces"
# 옛 기록(pane-sessions)은 legal 이지만 claude 가 끝나 셸인 p2 — 넣지 않고 새로 띄운다(백틱 · $() 가 셸에서 실행되지 않게)
: > "$WORK/log"; rm -f "$WORK/delegate" "$WORK/sent"
printf '[{"id":"p2","workspace_id":"w1","agent":null,"label":"🤖 legal · tea-box · 법"}]' > "$WORK/panes"
write legal '셸 시험 `touch /tmp/x`'
hook pm "$SEND/legal.md" > /dev/null
hasnt "셸 pane(agent 없음)에 넣지 않음" "$WORK/log" "pane run p2"
has "셸 pane 이면 새로 띄움" "$WORK/delegate" "legal"
# 이름표가 그 역할이 아닌 claude pane(사용자가 같은 pane 에서 다른 일) — 넣지 않는다
: > "$WORK/log"; rm -f "$WORK/delegate"
printf '[{"id":"p2","workspace_id":"w1","agent":"claude","label":"내 작업"}]' > "$WORK/panes"
write legal '이름표 시험'
hook pm "$SEND/legal.md" > /dev/null
hasnt "이름표가 다른 pane 에 넣지 않음" "$WORK/log" "pane run p2"
has "이름표가 다르면 새로 띄움" "$WORK/delegate" "legal"
# 목록에서는 claude 였는데 보내기 직전 다시 보니 셸 — 넣지 않고 새로 띄운다
: > "$WORK/log"; rm -f "$WORK/delegate"
printf '%s' "$LEGAL_PANES" > "$WORK/panes"
printf '[{"id":"p2","workspace_id":"w1","agent":null,"label":"🤖 legal · tea-box · 법"}]' > "$WORK/panes-get"
write legal '다시 확인 시험'
hook pm "$SEND/legal.md" > /dev/null
has "보내기 직전 pane get 으로 다시 확인" "$WORK/log" "pane get p2"
hasnt "그사이 셸이 된 pane 에 넣지 않음" "$WORK/log" "pane run p2"
has "그사이 셸이면 새로 띄움" "$WORK/delegate" "legal"
rm -f "$WORK/panes-get"
# 입력칸에 사용자가 쓰던 글 — 넣지 않고 보낸 쪽 Progress 에 ⚠️
: > "$WORK/log"; rm -f "$WORK/delegate"
printf '❯ 사용자가 쓰던 글\n────────\n' > "$WORK/screen-p2"
write legal '초안 시험'
hook pm "$SEND/legal.md" > /dev/null
hasnt "초안이 있으면 넣지 않음" "$WORK/log" "pane run p2"
check "초안이 있으면 새로 띄우지도 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
has "초안 — 보낸 쪽 ⚠️" <(progress "$PM_PLAN") "[pm → legal] 초안 시험 — ⚠️ 넘기지 못함: pane p2 입력칸에 보내지 않은 글이 있어"
rm -f "$WORK/screen-p2" "$BODY/plans/task/"*-legal-rs* 
printf '[]' > "$WORK/panes"

echo "▶ 받는 역할 pane 이 없으면 같은 아이템 칸에 새 계획서로 띄우기"
: > "$WORK/log"
printf '[{"id":"w1","label":"tea-box"}]' > "$WORK/workspaces"
write tech '외부 결제 API 로 정기 결제가 되는지 · 월 비용'
hook pm "$SEND/tech.md" > /dev/null
new_plan="$(ls "$BODY/plans/task" | grep -- '-tech-' | head -1)"
check "tech 새 계획서" "$([ -n "$new_plan" ] && echo y)" y
check "새 계획서 제목 '<아이템> · <주제>'" "$(head -1 "$BODY/plans/task/$new_plan")" "# tea-box · 외부 결제 API 로 정기 결제가 되는지 · 월 비용"
has "새 계획서 아테나 pane = 보낸 쪽 그대로" "$BODY/plans/task/$new_plan" "- Lead pane: p0"
has "새 계획서 지시에 머리 · 글" "$BODY/plans/task/$new_plan" "[pm → tech] (아이템 tea-box)"
has "delegate.sh tech --plan <새 계획서> --item tea-box" "$WORK/delegate" "$(printf 'tech\n--plan\nplans/task/%s\n--item\ntea-box' "$new_plan")"
hasnt "칸 이름이 아이템이면 --beside 없음" "$WORK/delegate" "--beside"
has "띄울 때 ATHENA_NO_WAIT_START=1" "$WORK/delegate" "NO_WAIT=1"
has "보낸 쪽 Progress — 새로 띄움" <(progress "$PM_PLAN") "[pm → tech] 외부 결제 API 로 정기 결제가 되는지 · 월 비용 — pane p50 새로 띄움"
has "받는 쪽(새 계획서) Progress — 받음" <(progress "plans/task/$new_plan") "[pm → tech] 외부 결제 API"

echo "▶ 칸 이름이 아직 임시(new-item-…)면 보낸 pane 옆에"
rm -f "$WORK/delegate"
printf '[{"id":"w1","label":"new-item-ab12cd"}]' > "$WORK/workspaces"
rm -f "$BODY/plans/task/"*-tech-*
write tech '두 번째 질문'
hook pm "$SEND/tech.md" > /dev/null
has "임시 칸 — --beside p1" "$WORK/delegate" "$(printf -- '--beside\np1')"

echo "▶ 이름이 아이템인 칸이 따로 있으면 보낸 pane 이 임시 칸에 있어도 그 칸에서 찾는다"
: > "$WORK/log"; rm -f "$WORK/delegate"
printf '[{"id":"w1","label":"new-item-ab12cd"},{"id":"w3","label":"tea-box"}]' > "$WORK/workspaces"
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · new-item-ab12cd"},{"id":"p8","workspace_id":"w3","agent":"claude","label":"🤖 legal · tea-box · 법"}]' > "$WORK/panes"
session p8 legal "plans/task/20261208-legal-tea.md"
write legal '아이템 칸 시험'
hook pm "$SEND/legal.md" > /dev/null
has "아이템 칸(w3)의 legal p8 에 넣음" "$WORK/log" "pane run p8 [pm → legal] 아이템 칸 시험"
check "하나 더 띄우지 않음" "$([ -f "$WORK/delegate" ] && echo y || echo n)" n
# 아이템 칸에 받는 역할이 없으면 --beside 없이(delegate.sh --item 이 그 칸에)
write tech '아이템 칸 띄우기 시험'
rm -f "$BODY/plans/task/"*-tech-*
hook pm "$SEND/tech.md" > /dev/null
hasnt "아이템 칸이 있으면 임시 칸 보낸 pane 옆(--beside)에 안 붙임" "$WORK/delegate" "--beside"
printf '[]' > "$WORK/panes"; printf '[{"id":"w1","label":"tea-box"}]' > "$WORK/workspaces"

echo "▶ 띄우기 실패 — 보낸 쪽 Progress 에 ⚠️ · 사건 기록 failed · 보낸 pane 에 한 줄"
printf '[{"id":"p1","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"}]' > "$WORK/panes"
: > "$WORK/log"
touch "$WORK/delegate-fail"
rm -f "$BODY/plans/task/"*-tech-*
write tech '세 번째 질문'
hook pm "$SEND/tech.md" > /dev/null
has "⚠️ 넘기지 못함" <(progress "$PM_PLAN") "[pm → tech] 세 번째 질문 — ⚠️ 넘기지 못함"
has "사건 기록 failed" "$EVENTS" '"result":"failed"'
has "보낸 pane(p1)에 실패 한 줄" "$WORK/log" "pane run p1 [role-send] ⚠️ tech 에게 넘기지 못했다"
# 보낸 pane 이 셸로 돌아갔으면 실패 줄을 넣지 않는다(계획서 줄로 끝)
: > "$WORK/log"
printf '[{"id":"p1","workspace_id":"w1","agent":null,"label":"🤖 pm · tea-box"}]' > "$WORK/panes"
rm -f "$BODY/plans/task/"*-tech-*
write tech '네 번째 질문'
hook pm "$SEND/tech.md" > /dev/null
hasnt "보낸 pane 이 셸이면 실패 줄을 넣지 않음" "$WORK/log" "pane run p1"
printf '[]' > "$WORK/panes"
rm -f "$WORK/delegate-fail"

echo "▶ 같은 초에 같은 역할 쌍으로 두 번 넘겨도 원문을 덮어쓰지 않는다(넘김 ID)"
printf '[]' > "$WORK/panes"; rm -rf "$SEND/sent"
write legal '첫 번째 원문'; hook pm "$SEND/legal.md" > /dev/null
write legal '두 번째 원문'; hook pm "$SEND/legal.md" > /dev/null
check "sent/ 에 원문 두 개" "$(ls "$SEND/sent" | grep -c -- '-pm-legal-')" 2
check "첫 원문이 남음" "$(cat "$SEND/sent/"*-pm-legal-* | grep -c '첫 번째 원문')" 1
has "사건 기록에 넘김 ID" "$EVENTS" '"id":"'

echo "▶ 받는 pane 이 없을 때 둘이 동시에 넘겨도 한 번만 띄운다(아이템 · 받는 역할 잠금)"
printf '[]' > "$WORK/panes"; rm -f "$WORK/delegate" "$FAKE_SESSIONS/p50.json" "$BODY/plans/task/"*-legal-*; : > "$WORK/log"
touch "$WORK/delegate-register"
write legal '동시 하나'
( hook pm "$SEND/legal.md" > /dev/null ) &
sleep 0.3
mkdir -p "$SEND"; printf '동시 둘\n' > "$SEND/legal.md"
LAUNCH_WAIT=10 hook tech "$SEND/legal.md" > /dev/null
wait
check "delegate 한 번" "$(grep -c '^legal$' "$WORK/delegate")" 1
has "둘째는 새로 뜬 p50 에 넣음" "$WORK/log" "pane run p50 [tech → legal] 동시 둘"
rm -f "$WORK/delegate-register"; printf '[]' > "$WORK/panes"

echo "▶ 같은 칸에 받는 역할 pane 이 여럿 — 답장은 요청을 보낸 pane · 아니면 진행 중 계획서 pane(2026-12-08 korea-trip)"
rm -f "$WORK/delegate" "$WORK/sent"; rm -rf "$SEND/sent"; : > "$WORK/log"
printf '[{"id":"w1","label":"tea-box"}]' > "$WORK/workspaces"
# 옛 pm p24(계획서 done) 가 목록 앞 · 새 pm p25(in_progress) · tech p26
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p26","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
PM_OLD="plans/task/20261208-pm-old.md"; PM_NEW="plans/task/20261208-pm-new.md"; TECH_PLAN="plans/task/20261208-tech-tea.md"
printf -- '# 옛 pm\n\n## Checkpoint\n- Status: done\n\n### Progress\n- [x] 끝\n' > "$BODY/$PM_OLD"
printf -- '# 새 pm\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 시작\n' > "$BODY/$PM_NEW"
printf -- '# tech\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 시작\n' > "$BODY/$TECH_PLAN"
session p24 pm "$PM_OLD"; session p25 pm "$PM_NEW"; session p26 tech "$TECH_PLAN"
write pm '진행 중 고르기 시험'
FROM_PANE=p26 hook tech "$SEND/pm.md" > /dev/null
has "진행 중 계획서 pane(p25)에 넣음" "$WORK/log" "pane run p25 [tech → pm] 진행 중 고르기 시험"
hasnt "끝난 계획서 pane(p24)에 안 넣음" "$WORK/log" "pane run p24"
has "여럿이었던 이유를 보낸 쪽 Progress 에" <(progress "$TECH_PLAN") "pm pane 여럿(p24, p25) — 진행 중 계획서가 묶인 p25"
# 두 pm 모두 진행 중 — 목록 뒤 p25 가 tech 에게 물었으면 tech 의 답은 p25 로
printf -- '# 옛 pm\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 다시\n' > "$BODY/$PM_OLD"
: > "$WORK/log"; rm -f "$SEND/sent/".reply-*   # 앞 넘김(p26 → p25)의 답장 기록을 비워 p25 의 글을 새 요청으로(답장이면 반대 방향 기록을 만들지 않는다)
write tech 'p25 가 묻는다'
FROM_PANE=p25 hook pm "$SEND/tech.md" > /dev/null
has "p25 → tech(p26)" "$WORK/log" "pane run p26 [pm → tech] p25 가 묻는다"
: > "$WORK/log"
write pm '답장 시험'
FROM_PANE=p26 hook tech "$SEND/pm.md" > /dev/null
has "답장은 요청을 보낸 p25 에" "$WORK/log" "pane run p25 [tech → pm] 답장 시험"
has "답장 이유를 Progress 에" <(progress "$TECH_PLAN") "답장이라 요청을 보낸 p25"
# 답한 뒤 다음 넘김은 새 요청 — 답장 기록이 지워져 진행 중 계획서 pane 으로(리뷰 지적 · 끝난 p25 로 가지 않는다)
printf -- '# 새 pm\n\n## Checkpoint\n- Status: done\n\n### Progress\n- [x] 끝\n' > "$BODY/$PM_NEW"
: > "$WORK/log"
write pm '답한 뒤 새 요청'
FROM_PANE=p26 hook tech "$SEND/pm.md" > /dev/null
has "답장 기록은 한 번만 — 새 요청은 진행 중 p24 에" "$WORK/log" "pane run p24 [tech → pm] 답한 뒤 새 요청"
printf -- '# 새 pm\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 다시\n' > "$BODY/$PM_NEW"
rm -f "$SEND/sent/".reply-*   # 앞 넘김들이 남긴 답장 기록을 비운다(p24 는 방금 p26 의 요청을 받았다)
# pane 쌍마다 따로 — p25 → tech p26 · p24 → tech p27 을 차례로 물어도 p26 의 답은 p25 로(기록이 덮이지 않는다)
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p26","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"},{"id":"p27","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
session p27 tech "$TECH_PLAN"
printf -- '# tech 둘\n\n## Checkpoint\n- Status: done\n\n### Progress\n- [x] 끝\n' > "$BODY/plans/task/20261208-tech-old.md"
session p27 tech "plans/task/20261208-tech-old.md"   # p26 만 진행 중 — 첫 물음은 p26 으로
: > "$WORK/log"
write tech 'p25 의 물음'; FROM_PANE=p25 hook pm "$SEND/tech.md" > /dev/null
has "p25 → p26" "$WORK/log" "pane run p26 [pm → tech] p25 의 물음"
session p26 tech "plans/task/20261208-tech-old.md"; session p27 tech "$TECH_PLAN"   # 이번엔 p27 만 진행 중
write tech 'p24 의 물음'; FROM_PANE=p24 hook pm "$SEND/tech.md" > /dev/null
has "p24 → p27" "$WORK/log" "pane run p27 [pm → tech] p24 의 물음"
: > "$WORK/log"
write pm 'p26 의 답'; FROM_PANE=p26 hook tech "$SEND/pm.md" > /dev/null
has "p26 의 답은 p25 로(덮이지 않음)" "$WORK/log" "pane run p25 [tech → pm] p26 의 답"
write pm 'p27 의 답'; FROM_PANE=p27 hook tech "$SEND/pm.md" > /dev/null
has "p27 의 답은 p24 로" "$WORK/log" "pane run p24 [tech → pm] p27 의 답"
# 답장이 반대 방향 답장 기록을 만들지 않는다(리뷰 지적) — p26 이 답했고 p26 계획서는 끝, p27 만 진행 중이면 p25 의 새 요청은 p27 로
write tech 'p25 의 새 요청'; FROM_PANE=p25 hook pm "$SEND/tech.md" > /dev/null
has "왕복 뒤 새 요청은 진행 중 p27 에" "$WORK/log" "pane run p27 [pm → tech] p25 의 새 요청"
hasnt "끝난 p26 으로 답장 오인 안 함" "$WORK/log" "pane run p26 [pm → tech] p25 의 새 요청"
session p26 tech "$TECH_PLAN"; rm -f "$SEND/sent/".reply-*
# 같은 tech pane 에 서로 다른 pm pane 이 차례로 물으면 기록이 덮이지 않고 — 어느 요청의 답인지 모르니 답장으로 보지 않는다(리뷰 지적 · 마지막 요청자 p24 로 오배달하던 것)
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p26","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
: > "$WORK/log"
write tech 'p25 가 p26 에'; FROM_PANE=p25 hook pm "$SEND/tech.md" > /dev/null
write tech 'p24 가 p26 에'; FROM_PANE=p24 hook pm "$SEND/tech.md" > /dev/null
has "두 요청 모두 p26 에" "$WORK/log" "pane run p26 [pm → tech] p24 가 p26 에"
printf -- '# 옛 pm\n\n## Checkpoint\n- Status: done\n\n### Progress\n- [x] 끝\n' > "$BODY/$PM_OLD"   # p24 는 끝 · p25 만 진행 중
write pm 'p25 에게 할 답'; FROM_PANE=p26 hook tech "$SEND/pm.md" > /dev/null
has "요청자 둘이면 진행 중 계획서 p25 로" "$WORK/log" "pane run p25 [tech → pm] p25 에게 할 답"
hasnt "마지막 요청자 p24 로 안 감" "$WORK/log" "pane run p24 [tech → pm] p25 에게 할 답"
hasnt "답장으로 보지 않음" <(progress "$TECH_PLAN" | grep 'p25 에게 할 답') "답장이라"
printf -- '# 옛 pm\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 다시\n' > "$BODY/$PM_OLD"; rm -f "$SEND/sent/".reply-*
# 답장 기록이 다른 pane 이 받은 것이면 답장으로 보지 않는다 — 둘 다 진행 중이면 앞 pane · 이유 기록
: > "$WORK/log"
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p27","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
session p27 tech "$TECH_PLAN"
write pm '다른 tech pane'
FROM_PANE=p27 hook tech "$SEND/pm.md" > /dev/null
has "답장 아님 · 못 가리면 앞 pane(p24)" "$WORK/log" "pane run p24 [tech → pm] 다른 tech pane"
has "못 가린 이유를 Progress 에" <(progress "$TECH_PLAN") "진행 중 계획서로 못 가려 p24"
printf '[]' > "$WORK/panes"; rm -f "$WORK/sent"

echo "▶ 요청 ID — 같은 tech pane 에 물은 pm 둘이 다 진행 중이어도 답 첫 줄 '답: <ID>' 면 그 요청자에게"
ask() { : > "$WORK/log"; write tech "$2"; FROM_PANE="$1" hook pm "$SEND/tech.md" > /dev/null; sed -n 's/.*(요청 \([0-9a-f]*\) · 원문.*/\1/p' "$WORK/log" | head -1; }   # <물은 pane> <글> → 넣은 글에 보인 요청 ID
reply() { : > "$WORK/log"; printf "$1" > "$SEND/pm.md"; FROM_PANE=p26 hook tech "$SEND/pm.md" > /dev/null; }   # <답 파일 글(printf)> — p26 이 답한다
REPLY="$SEND/sent/.reply-tech-pm-p26.json"
waiting() { python3 -c 'import json,sys; seen=json.load(open(sys.argv[1])); print(" ".join(seen["to"]), len(seen.get("asks", {})))' "$REPLY" 2>/dev/null || echo 없음; }
rm -f "$SEND/sent/".reply-*
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p26","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
for pane in p24 p25; do   # 물은 pm 둘 다 진행 중 — 계획서로는 못 가린다(앞 pane p24 로 가던 것)
  printf -- '# pm %s\n\n## Checkpoint\n- Status: in_progress\n\n### Progress\n- [x] 초안\n' "$pane" > "$BODY/plans/task/20261208-pm-$pane.md"; session "$pane" pm "plans/task/20261208-pm-$pane.md"
done
session p26 tech "$TECH_PLAN"
ASK24="$(ask p24 'p24 의 첫 물음')"; has "넣는 글에 답 첫 줄 약속" "$WORK/log" "답 파일 첫 줄은 \`답: ${ASK24:-없음}\`"
ASK25="$(ask p25 'p25 의 물음')"; ASK24B="$(ask p24 'p24 의 둘째 물음')"
check "요청마다 다른 ID" "$(printf '%s\n' "$ASK24" "$ASK25" "$ASK24B" | grep -cE '^[0-9a-f]{8}$')-$(printf '%s\n' "$ASK24" "$ASK25" "$ASK24B" | sort -u | wc -l | tr -d ' ')" 3-3
reply "답: ${ASK25:-0}\np25 에게 할 답\n"
has "p25 의 요청 ID 로 답하면 p25 로" "$WORK/log" "pane run p25 [tech → pm] p25 에게 할 답"
has "어느 요청의 답인지 보인다" "$WORK/log" "요청 ${ASK25:-없음} 의 답"
hasnt "답에는 답 첫 줄 약속을 달지 않는다" "$WORK/log" "답 파일 첫 줄은"
check "나머지 요청 둘(p24)은 남는다" "$(waiting)" "p24 2"
reply "답: ${ASK24:-0}\n첫 물음의 답\n"
has "p24 의 첫 요청 답은 p24 로" "$WORK/log" "pane run p24 [tech → pm] 첫 물음의 답"
check "같은 pane 의 둘째 요청은 계속 기다린다" "$(waiting)" "p24 1"
reply "답: ffffffff\n모르는 요청의 답\n"
has "모르는 ID 도 전하기는 한다" "$WORK/log" "[tech → pm] 모르는 요청의 답"
check "모르는 ID 는 기록을 지우지 않는다" "$(waiting)" "p24 1"
check "모르는 ID 는 새 요청으로도 적지 않는다" "$(ls "$SEND/sent/".reply-pm-tech-* 2>/dev/null | wc -l | tr -d ' ')" 0
has "못 찾은 ID 를 Progress 에" <(progress "$TECH_PLAN") "요청 ffffffff 를 답장 기록에서 못 찾음"
reply "답: ${ASK24B:-0}\n"
check "ID 만 있고 답이 비었으면 넘기지 않는다" "$(grep -c 'pane run' "$WORK/log")-$(waiting)" "0-p24 1"
reply "답: ${ASK24B:-0}\n둘째 물음의 답\n"
check "마지막 요청까지 답하면 기록이 없어진다" "$(waiting)" 없음
ask p25 'ID 없이 답할 물음' > /dev/null
reply 'ID 없는 답\n'
has "ID 없는 답 — 기다리는 pane 이 하나면 그 pane 으로(옛 동작)" "$WORK/log" "pane run p25 [tech → pm] ID 없는 답"
check "ID 없는 답은 기록을 지운다(옛 동작)" "$(waiting)" 없음
printf '{"to":"p25"}' > "$REPLY"; reply '옛 기록의 답\n'
has "ID 가 없던 옛 기록도 읽는다" "$WORK/log" "pane run p25 [tech → pm] 옛 기록의 답"
rm -f "$REPLY"
ASKED="$(ask p25 '넣는 순간 볼 물음')"
has "요청은 넣기 전에 적는다(받자마자 답해도 ID 로 찾는다)" "$WORK/replies-at-run" "\"${ASKED:-없음}\": \"p25\""
cp "$WORK/panes" "$WORK/panes.both"
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p26","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
rm -f "$WORK/delegate"; reply "답: ${ASKED:-0}\n닫힌 p25 에게 할 답\n"
check "요청자 pane 이 닫혔으면 다른 pm 에게 넣지도 새로 띄우지도 않는다" "$(grep -c 'pane run p24' "$WORK/log")-$([ -f "$WORK/delegate" ] && echo 띄움 || echo 안띄움)" 0-안띄움
check "못 전한 답의 요청 기록은 남는다" "$(waiting)" "p25 1"
has "보낸 pane 에 못 전한 까닭을 알린다" "$WORK/log" "pane run p26 [role-send] ⚠️ pm 에게 넘기지 못했다 — 요청 ${ASKED:-없음} 을 보낸 pane p25"
cp "$WORK/panes.both" "$WORK/panes"; touch "$WORK/run-fail"
ask p24 '넣지 못할 물음' > /dev/null; rm -f "$WORK/run-fail"
check "넣지 못한 요청만 거둔다(p25 의 요청은 그대로)" "$(waiting)" "p25 1"
rm -f "$SEND/sent/".reply-*
printf '[{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"}]' > "$WORK/panes"
ask p25 '새로 띄울 물음' > /dev/null
has "새로 띄울 때도 띄우기 전에 적는다" "$WORK/replies-at-launch" '": "p25"'
check "띄운 pane 이 정해지면 그 pane 기록으로 옮긴다" "$(cd "$SEND/sent" && ls .reply-* 2>/dev/null | tr '\n' ' ')" ".reply-tech-pm-p50.json "
rm -f "$SEND/sent/".reply-*; touch "$WORK/delegate-fail"
ask p25 '띄우지 못할 물음' > /dev/null; rm -f "$WORK/delegate-fail"
check "띄우지 못한 요청은 거둔다" "$(ls "$SEND/sent/".reply-* 2>/dev/null | wc -l | tr -d ' ')" 0
cp "$WORK/panes.both" "$WORK/panes"; printf '{"to":["p25"],"asks":{"abcd1234":"p25"}}' > "$SEND/sent/.reply-tech-pm-new.json"
reply '답: abcd1234\n띄우는 중에 온 답\n'
has "띄우는 중에 온 답도 ID 로 요청자에게" "$WORK/log" "pane run p25 [tech → pm] 띄우는 중에 온 답"
check "답한 요청은 띄우는 중 기록에서도 지운다" "$(ls "$SEND/sent/".reply-tech-pm-new.json 2>/dev/null | wc -l | tr -d ' ')" 0
rm -f "$REPLY"
# 답장 기록 자리에 폴더를 두어 쓰기를 실패시킨다
mkdir "$REPLY"; ask p25 '적지 못할 물음' > /dev/null
check "요청 ID 를 못 적으면 넣지 않는다" "$(grep -c 'pane run p26' "$WORK/log")" 0
has "못 적은 까닭을 보낸 pane 에 알린다" "$WORK/log" "pane run p25 [role-send] ⚠️ tech 에게 넘기지 못했다 — 요청"
rmdir "$REPLY"
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"}]' > "$WORK/panes"
mkdir "$SEND/sent/.reply-tech-pm-new.json"; rm -f "$WORK/delegate"; ask p25 '띄우기 전에 적지 못할 물음' > /dev/null
check "요청 ID 를 못 적으면 새로 띄우지도 않는다" "$([ -f "$WORK/delegate" ] && echo 띄움 || echo 안띄움)" 안띄움
rmdir "$SEND/sent/.reply-tech-pm-new.json"
mkdir "$SEND/sent/.reply-tech-pm-p50.json"; ask p25 '옮기지 못할 물음' > /dev/null
ASKED="$(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1]))["asks"])' "$SEND/sent/.reply-tech-pm-new.json" 2>/dev/null)"
check "띄운 pane 기록에 못 적으면 띄우는 중 기록에 ID 가 남는다" "$([ -n "$ASKED" ] && echo 남음 || echo 없음)" 남음
printf '[{"id":"p24","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p25","workspace_id":"w1","agent":"claude","label":"🤖 pm · tea-box"},{"id":"p50","workspace_id":"w1","agent":"claude","label":"🤖 tech · tea-box"}]' > "$WORK/panes"
: > "$WORK/log"; printf "답: ${ASKED:-0}\n옮기지 못한 요청의 답\n" > "$SEND/pm.md"; FROM_PANE=p50 hook tech "$SEND/pm.md" > /dev/null
has "그 ID 의 답은 원래 요청자에게 간다" "$WORK/log" "pane run p25 [tech → pm] 옮기지 못한 요청의 답"
rmdir "$SEND/sent/.reply-tech-pm-p50.json"
cp "$WORK/panes.both" "$WORK/panes"
for BROKEN in '{"to":["p25"],"asks":{"abcd1234":' '["p25"]'; do   # 쓰다 끊긴 글 · 모양이 다른 글
  printf '%s' "$BROKEN" > "$REPLY"; ask p24 '깨진 기록에 더할 물음' > /dev/null
  check "깨진 기록이면 새 요청을 보내지 않는다" "$(grep -c 'pane run p26' "$WORK/log")" 0
  check "깨진 기록을 바꿔 쓰지 않는다" "$(cat "$REPLY")" "$BROKEN"
  has "깨진 기록이라 못 보낸 까닭을 보낸 pane 에 알린다" "$WORK/log" "pane run p24 [role-send] ⚠️ tech 에게 넘기지 못했다 — 요청"
  reply '답: abcd1234\n깨진 기록의 답\n'
  check "깨진 기록이면 답도 다른 pane 으로 보내지 않는다" "$(grep -c 'pane run p2[45]' "$WORK/log")" 0
done
printf '{"to":["p25"],"asks":{"abcd1234":"p25"}}' > "$REPLY"; chmod 000 "$REPLY"
ask p24 '못 읽는 기록에 더할 물음' > /dev/null; chmod 600 "$REPLY"
check "권한이 없어 못 읽으면 새 요청을 보내지 않는다" "$(grep -c 'pane run p26' "$WORK/log")" 0
check "못 읽던 기록의 원래 ID 가 남는다" "$(waiting)" "p25 1"
check "쓰기에 실패해도 임시 파일이 남지 않는다" "$(ls "$SEND/sent/".reply-*.tmp 2>/dev/null | wc -l | tr -d ' ')" 0
rm -f "$SEND/sent/".reply-*; cp "$WORK/panes.both" "$WORK/panes"
python3 - "$BODY/scripts/hooks/role-send.py" "$SEND/sent/x.md" <<'PYTEST'
import importlib.util, multiprocessing, sys
spec = importlib.util.spec_from_file_location('role_send', sys.argv[1]); hook = importlib.util.module_from_spec(spec); spec.loader.exec_module(hook)
def ask(number):
    hook.remember_reply({'from': 'pm', 'to': 'tech', 'pane': f'p{number}', 'sent': sys.argv[2], 'id': f'{number:08x}'}, 'p26', False)
if __name__ == '__main__':
    multiprocessing.set_start_method('fork')
    workers = [multiprocessing.Process(target=ask, args=(number,)) for number in range(100, 130)]
    [worker.start() for worker in workers]; [worker.join() for worker in workers]
PYTEST
check "동시에 적어도 요청 30개가 다 남는다" "$(waiting | awk '{print $NF}')" 30
rm -f "$SEND/sent/".reply-*; printf '[]' > "$WORK/panes"

echo "▶ 역할이 아닌 세션 · 환경 없음은 조용히"
check "ATHENA_AGENT 없음 — 출력 없음" "$(printf '{"tool_input":{"file_path":"%s/tech.md"}}' "$SEND" | env -u ATHENA_AGENT python3 "$BODY/scripts/hooks/role-send.py")" ""

exit "$FAIL"
