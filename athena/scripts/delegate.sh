#!/usr/bin/env bash
# 에이전트를 **보이는 화면 pane**(Athena Studio — scripts/screen)에서 연다. 아테나가 Agent 도구(백그라운드) 대신 쓴다.
#
# **계획서 없이는 띄우지 않는다** — 모든 작업은 계획서 하나에 묶인다 (AGENTS.md 5절)
#   --plan <plans/…md>          이미 있는 계획서(정식·경량)에 묶는다
#   --plan new "<한 줄 요약>"     경량 계획서를 새로 만들어 묶는다 (scripts/new-plan.mjs → plans/task/…)
#   --said "<사용자 말 그대로>"   --plan new 와 함께 — 새 계획서 맨 위 '## 요청 원문' 에 넣는다(아테나 pane 에서 띄울 때는 없으면 안 띄운다 · 아래)
# 아테나 pane 에서 작업자를 띄울 때 계획서 '## 요청 원문'(사용자 말 그대로 · 옮긴 범위 — 결정 D4)이 비었으면 이유 한 줄과 함께 띄우지 않는다.
#   있으면 지시문 첫 문장 바로 뒤에 원문을 그대로 싣는다. 끄기: ATHENA_SKIP_ORIGINAL_CHECK=1(경고만 · 현황판 · 자동 리뷰 · 역할끼리 넘기기 · --resume · 지시 없는 /call(--plan new) 은 검사하지 않는다)
# 아테나 pane 에서 레포 담당에게 맡길 때 작업 크기(--size)를 고르지 않아도 띄우지 않는다 — 검사하지 않는 길은 위와 같다 · 끄기: ATHENA_SKIP_SIZE_CHECK=1
# 띄운 뒤 계획서 Checkpoint 의 Work ref 에 워크트리·브랜치·pane 을 적고, 에이전트 지시 맨 앞에 계획서 경로를 넣는다.
#
# 사용:
#   scripts/delegate.sh <에이전트명> --plan <경로>         # 담당 레포 workspace 의 새 탭에 연다 (기본)
#   scripts/delegate.sh <에이전트명> --cwd <워크트리>       # 그 워크트리에서 연다
#   scripts/delegate.sh <에이전트명> --here                # 레포 workspace 로 보내지 않고 지금 탭에 쪼갠다 (단발 조사용)
#   scripts/delegate.sh <에이전트명> --beside <pane>        # 그 pane 옆에 쪼갠다 — 화면 pane 밖(현황판의 pr-auto 등)에서도 데몬이 떠 있고 그 pane 이 있으면 띄운다
#   scripts/delegate.sh <에이전트명> --plan <경로> --reuse-pane <pane> --size <small|normal> [--new-branch <이름>]  # 쉬는 같은 레포 pane 에 새 pane 대신 이어 보낸다(docs/dispatch.md "이어 보내기" · 고르기 node scripts/reuse-pane.mjs --agent <이름>)
#   scripts/delegate.sh <에이전트명> --plan <경로> --resume <세션 id> [--cwd <워크트리>]  # 닫힌 pane 을 그 대화 그대로 다시 연다(지시문은 다시 보내지 않는다)
#   scripts/delegate.sh <에이전트명> --plan <경로> --size small|normal  # 작업 크기 — small(진짜 단순한 수정)은 Sonnet · normal 은 지금 모델 그대로(기준 docs/dispatch.md "모델" · --model 을 같이 주면 그 모델)
#   scripts/delegate.sh <에이전트명> --plan <경로> --model <이름>  # 이번 한 번만 이 모델로 띄운다(팩 models · 프로필 model: 보다 먼저 · --reuse-pane 과 같이 못 쓴다)
#
#   --engine claude              # 옛 인자 — 에이전트는 Claude Code 로만 띄운다(Codex 는 PR 자동 리뷰만 · codex 를 주면 멈춘다)
#   --role agent|reviewer        # 작업자·읽기 전용 리뷰 역할(기본: reviewer · security-reviewer 프로필은 reviewer, 그 밖은 agent)
#   --item <아이템>              # 역할 에이전트(pm 등)를 띄울 아이템 작업 공간(영문 소문자 · -) — 없으면 아이템 폴더가 하나일 때 그 이름 · 아니면 임시 이름 new-item-<무작위 6자>(띄울 때마다 따로)
# 배치 규칙 — workspace = 레포 / 그 안의 한 탭에 pane 을 나란히
#   워크트리마다 탭을 가르지 않는다. 한 화면에서 동시 작업 상황이 다 보이는 쪽이 낫다.
#   각 pane 은 "🤖 <에이전트> · <워크트리>" 로 이름이 붙고, 하단 상태바가
#   레포·브랜치·변경 개수를 보여준다 (scripts/statusline.sh).
#   scripts/delegate.sh <에이전트명> "<프롬프트>"           # 프롬프트까지 넣어 바로 시작
#   scripts/delegate.sh <에이전트명> --cwd <경로>          # 워크트리 등 다른 디렉터리에서 연다
#   scripts/delegate.sh <에이전트명> "<프롬프트>" --down    # 아래로 분할(주면 아래 "나눌 자리" 기준을 쓰지 않는다)
#
# 에이전트명은 .claude/agents/<이름>.md 의 name 이다 (reviewer 등).
# 결과는 pane 에서 보고, 아테나는 `scripts/screen pane read <id>` 로 읽는다.
set -uo pipefail
ATHENA_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"   # 실제 경로 — 옛 폴더 이름(hermes 링크)으로 불려도 같은 값
SCREEN="$ATHENA_DIR/scripts/screen"   # 화면 계층 — workspace·탭·pane 은 이걸로만 다룬다
. "$ATHENA_DIR/scripts/lib/shell-line.sh"   # shell_line — pane run 에 넘길 셸 한 줄(띄어쓰기·한글 안전)

NOTIFY_BOOTSTRAP=0
AGENT=""; PROMPT=""; DIR="right"; DIR_GIVEN=0; WORKDIR=""; HERE=0; BESIDE=""; PLAN=""; PLAN_NEW=""; SAID=""; REUSE_PANE=""; NEW_BRANCH=""; MODEL_OVERRIDE=""; MODEL_GIVEN=0; SIZE=""; ENGINE=""; ROLE=""; ITEM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --plan)
      if [ "${2:-}" = new ]; then [ $# -ge 3 ] || { echo "--plan new 에 요약이 없다" >&2; exit 2; }; PLAN_NEW="$3"; shift 3; else [ $# -ge 2 ] || { echo "--plan 에 경로가 없다" >&2; exit 2; }; PLAN="$2"; shift 2; fi ;;
    --said) [ $# -ge 2 ] || { echo "--said 에 사용자 말이 없다" >&2; exit 2; }; SAID="$2"; shift 2 ;;   # --plan new 의 요청 원문(사용자 말 그대로)
    --engine) [ $# -ge 2 ] || { echo "--engine 값이 없다" >&2; exit 2; }; ENGINE="$2"; shift 2 ;;
    --role) [ $# -ge 2 ] || { echo "--role 값이 없다" >&2; exit 2; }; ROLE="$2"; shift 2 ;;
    --item) [ $# -ge 2 ] || { echo "--item 값이 없다" >&2; exit 2; }; ITEM="$2"; shift 2 ;;
    --down) DIR="down"; DIR_GIVEN=1; shift ;;
    --here) HERE=1; shift ;;
    --beside) [ $# -ge 2 ] || { echo "--beside 에 pane id 가 없다" >&2; exit 2; }; BESIDE="$2"; HERE=1; shift 2 ;;   # 그 pane 옆에 쪼갠다(pane 밖에서 부를 때)
    --reuse-pane) [ $# -ge 2 ] || { echo "--reuse-pane 에 pane id 가 없다" >&2; exit 2; }; REUSE_PANE="$2"; shift 2 ;;   # 쉬는 같은 레포 pane 에 새 pane 대신 이어 보낸다
    --new-branch) [ $# -ge 2 ] || { echo "--new-branch 에 브랜치 이름이 없다" >&2; exit 2; }; NEW_BRANCH="$2"; shift 2 ;;   # --reuse-pane 과 함께 — 그 pane 의 워크트리에서 prBase 로 새 브랜치를 딴다
    --cwd)  [ $# -ge 2 ] || { echo "--cwd 에 경로가 없다" >&2; exit 2; }; WORKDIR="$2"; shift 2 ;;
    --resume) [ $# -ge 2 ] || { echo "--resume 에 세션 id 가 없다" >&2; exit 2; }; RESUME="$2"; shift 2 ;;   # 닫힌 에이전트 pane 을 그 대화 그대로 다시 연다(claude --resume <세션 id>) — 지시문은 다시 보내지 않는다
    --model) [ $# -ge 2 ] || { echo "--model 에 모델 이름이 없다" >&2; exit 2; }; MODEL_OVERRIDE="$2"; MODEL_GIVEN=1; shift 2 ;;   # 이번 한 번만 이 모델로 띄운다
    --size) [ $# -ge 2 ] || { echo "--size 에 값이 없다(small · normal)" >&2; exit 2; }; SIZE="$2"; shift 2 ;;   # 작업 크기 — small(진짜 단순한 수정 → Sonnet) · normal(지금 모델 그대로)
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) if [ -z "$AGENT" ]; then AGENT="$1"; else PROMPT="$1"; fi; shift ;;
  esac
done

# 에이전트는 Claude Code 로만 띄운다 — Codex 는 PR 자동 리뷰의 리뷰어만(처리기가 codex exec 를 직접 부른다 · 2026-12-10 결정)
case "$ENGINE" in ''|claude) ENGINE=claude ;; codex) echo "Codex 로는 에이전트를 띄우지 않는다 — 아테나 · 에이전트는 Claude Code 로만(Codex 는 PR 자동 리뷰만)" >&2; exit 2 ;; *) echo "--engine 은 claude 만 쓴다" >&2; exit 2 ;; esac
# 아이템 이름은 폴더 이름(docs/knowledge/items/<아이템>/)이자 작업 공간 이름 — 맥락 문서 규칙대로 영문 소문자 · 숫자 · - 만
[ -z "$ITEM" ] || [[ "$ITEM" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "--item 은 영문 소문자 · 숫자 · - 만 쓴다: $ITEM" >&2; exit 2; }
[ -n "$ROLE" ] || { case "$AGENT" in reviewer|security-reviewer) ROLE=reviewer ;; *) ROLE=agent ;; esac; }
case "$ROLE" in agent|reviewer) ;; *) echo "--role 은 agent · reviewer 만 쓴다(리드 실행은 아테나 시작 경로)" >&2; exit 2 ;; esac
[ "$AGENT" != reviewer ] || [ "$ROLE" = reviewer ] || { echo "reviewer 프로필은 reviewer 역할로만 띄운다" >&2; exit 2; }
[ "$AGENT" != security-reviewer ] || [ "$ROLE" = reviewer ] || { echo "security-reviewer 프로필은 reviewer 역할로만 띄운다" >&2; exit 2; }
[ -z "$BESIDE" ] || [[ "$BESIDE" =~ ^[A-Za-z0-9_-]{1,32}$ ]] || { echo "--beside 의 pane id 가 이상하다: $BESIDE" >&2; exit 2; }
[ -z "$SAID" ] || [ -n "$PLAN_NEW" ] || { echo "--said 는 --plan new 와 같이 쓴다 — 있는 계획서는 '## 요청 원문' 절에 직접 적는다" >&2; exit 2; }
[ -z "$NEW_BRANCH" ] || [ -n "$REUSE_PANE" ] || { echo "--new-branch 는 --reuse-pane 과 같이 쓴다(새 pane 은 이미 --cwd 워크트리에서 뜬다)" >&2; exit 2; }
[ "$MODEL_GIVEN" = 0 ] || [ -z "$REUSE_PANE" ] || { echo "--model 은 --reuse-pane 과 같이 쓰지 않는다 — 떠 있는 pane 의 모델은 바뀌지 않는다. 그 모델로 띄우려면 새 pane 으로 띄운다" >&2; exit 2; }
case "$SIZE" in ''|small|normal) ;; *) echo "--size 는 small(진짜 단순한 수정 — Sonnet) · normal(그 밖 — 지금 모델) 만 쓴다: $SIZE" >&2; exit 2 ;; esac
# 작은 수정은 Sonnet 으로 — --model 을 같이 주면 그 값이 먼저. 이어 보내기는 떠 있는 pane 의 모델을 못 바꾸니 아래에서 알리기만 한다
if [ "$SIZE" = small ] && [ "$MODEL_GIVEN" = 0 ] && [ -z "$REUSE_PANE" ]; then MODEL_OVERRIDE=sonnet; MODEL_GIVEN=1; fi
[ -n "$AGENT" ] || { echo "사용: $0 <에이전트명> --plan <plans/…md | new \"<요약>\"> [\"<프롬프트>\"] [--cwd <경로>] [--here | --beside <pane>] [--down] [--size <small|normal>] [--model <이름>]"; exit 2; }
# 이름 검사는 팩 models 와 같은 규칙 — 계획서를 만들기 전에 거른다
if [ "$MODEL_GIVEN" = 1 ]; then
  python3 - "$ATHENA_DIR" "$MODEL_OVERRIDE" <<'PYEOF' || { echo "--model 이름이 이상해서 띄우지 않는다: $MODEL_OVERRIDE" >&2; exit 2; }
import sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import valid_model_name
sys.exit(0 if valid_model_name(sys.argv[2]) else 1)
PYEOF
fi

# 계획서 필수 — 없으면 띄우지 않는다
if [ -z "$PLAN" ] && [ -z "$PLAN_NEW" ]; then
  echo "계획서 없이는 에이전트를 띄우지 않는다. --plan <plans/…md> 또는 --plan new \"<한 줄 요약>\" 을 준다 (docs/plan-template-light.md)" >&2
  exit 2
fi

# 에이전트 이름 검증 — 오타로 엉뚱한 세션이 뜨는 것을 막는다
if [ ! -f "$ATHENA_DIR/.claude/agents/$AGENT.md" ]; then
  echo "그런 에이전트가 없다: $AGENT"
  echo "가능한 이름: $(ls "$ATHENA_DIR/.claude/agents" | sed 's/\.md$//' | tr '\n' ' ')"
  exit 2
fi

# 이 본체의 팩을 열거나 업데이트하는 중이면 새 작업을 받지 않는다(<데이터>/locks/<팩 id>.lock — bin/athena pack open·update). 팩 ID·세대는 실행기에 넘긴다
PACK_STATE="$(python3 - "$ATHENA_DIR" <<'PYEOF'
import sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import paths, switching
where = paths(sys.argv[1])
print('switching' if switching(sys.argv[1]) else 'ok', where.get('packId') or '', where.get('generation') if where.get('generation') is not None else '', sep='\t')
PYEOF
)"
IFS=$'\t' read -r PACK_SWITCH PACK_ID PACK_GEN <<< "$PACK_STATE"
if [ "$PACK_SWITCH" = switching ]; then
  echo "이 팩을 열거나 업데이트하는 중이라 에이전트를 띄우지 않는다 — 끝난 뒤 다시(bin/athena pack status)" >&2
  exit 1
fi

if [ -n "$PLAN_NEW" ]; then
  PROMPT_TMP="$(mktemp -t hermes-plan-prompt)"; printf '%s' "$PROMPT" > "$PROMPT_TMP"
  PLAN="$(node "$ATHENA_DIR/scripts/new-plan.mjs" --agent "$AGENT" --summary "$PLAN_NEW" ${SAID:+--said "$SAID"} --prompt-file "$PROMPT_TMP")" || { rm -f "$PROMPT_TMP"; echo "경량 계획서를 만들지 못했다" >&2; exit 1; }
  rm -f "$PROMPT_TMP"
  # 띄우지 못하고 끝나면(종료 코드 0 이 아니면) 방금 만든 빈 경량 계획서를 지운다 — 앱 [부르기] 가 실패할 때마다 빈 계획서가 쌓였다(2026-11-08)
  case "$PLAN" in /*) NEW_PLAN_FILE="$PLAN" ;; *) NEW_PLAN_FILE="$ATHENA_DIR/$PLAN" ;; esac
  trap 'code=$?; [ "$code" -eq 0 ] || rm -f "$NEW_PLAN_FILE"; exit "$code"' EXIT
fi
# 본체 기준 논리 경로로 — 여러 팩 구조에서 plans/ 는 팩 데이터를 가리키는 링크라 실제 경로로 풀면 본체 밖이 된다(scripts/lib/plan-path.sh)
. "$ATHENA_DIR/scripts/lib/plan-path.sh"
PLAN="$(plan_rel "$ATHENA_DIR" "$PLAN")"
case "$PLAN" in plans/*.md) ;; *) echo "계획서는 plans/ 아래 .md 여야 한다: $PLAN" >&2; exit 2 ;; esac
[ -f "$ATHENA_DIR/$PLAN" ] || { echo "계획서가 없다: $PLAN" >&2; exit 2; }
# char_count [파일] — 글자 수(바이트 아님 · 셸 언어 설정과 무관). 못 세면 0
char_count() { python3 -c 'import sys; print(len(open(sys.argv[1] if len(sys.argv) > 1 else 0, encoding="utf-8", errors="replace").read()))' "$@" 2>/dev/null || echo 0; }
# 자동 리뷰는 넓은 수정이면 경량 · 정식 가리지 않는다 — 끝났을 때 pr-auto.mjs --wide 판정(바로 머지 앞 리뷰 문과 같은 wideChangeVerdict)으로 가른다(작업자 느낌에 맡기지 않는다 · 계획서 쓸 때는 범위를 모를 수 있다 · 2026-11-26 사용자 "굳이 나한테 물어보지 말고 알아서 하게").
# 리뷰 지적 반영 · 문구 · 문서 · 작은 수정 뒤에는 다시 띄우지도 묻지도 않는다(2026-10-25 사용자 "수정 범위가 넓지 않은 이상 리뷰는 하지 말자")
REVIEW_RULE="끝내 보고하기 전에 node $ATHENA_DIR/scripts/pr-auto.mjs --wide --plan $PLAN --dir <워크트리> 로 넓은 수정인지 본다(미커밋 변경까지 센다 — 민감 경로 · 코드 파일 5개 이상 · 코드 150줄 이상 · 계획서 '- Wide change: yes'). '넓은 수정: 예' 면 묻지 않고 바로 리뷰를 띄우고(자동 리뷰) '아니오' 면 띄우지 않는다. 줄 수로 안 보이는 새 기능 · 구조 변경 · 외부 계약은 계획서 Checkpoint 에 '- Wide change: yes (<이유>)' 로 표시한 뒤 본다. 문구 · 번역 · 주석처럼 로직이 안 바뀐 변경이면 '- Wide change: no (<이유>)' 로 파일 수 · 줄 수 기준을 건너뛸 수 있다(민감 경로 · 계획서 1절 표시는 못 끈다 · 이유 없는 no 는 무시) — 로직이 하나라도 바뀌었으면 no 를 적지 않고, no 를 적었으면 끝 요약에 그 이유를 한 줄 적는다. 조사만 했거나 마지막 리뷰 승인 뒤 바뀐 게 없으면 띄우지 않는다. 사용자가 '리뷰해줘' 라고 하면 언제든 띄운다. "
REVIEW_AGAIN="고친 뒤에는 다시 리뷰를 띄우지 않는다(고친 범위가 넓을 때만). "
# 아테나 pane — 에이전트가 넘길 일을 사용자에게 전해 달라고 하지 않고 직접 보내게 지시에 싣는다.
# 아테나 pane 에서 불렀을 때만(에이전트 pane 이 reviewer 를 띄울 때는 그 pane 이 아테나가 아니다)
LEAD_PANE=""; LEAD_SESSION=""
if [ -z "${ATHENA_AGENT:-}" ]; then
  LEAD_IDENTITY="$(python3 "$ATHENA_DIR/scripts/lead-send.py" --caller)" || exit 1
  read -r LEAD_PANE LEAD_SESSION <<< "$LEAD_IDENTITY"
fi
# 요청 원문 칸(결정 D4 · 2026-12-14) — 아테나가 사용자 말을 지시로 옮기다 범위가 틀어지지 않게, 아테나 pane 에서 작업자를 띄울 때는
# 계획서 '## 요청 원문'(옛 경량은 '## 이해한 것')에 사용자 말이 있어야 띄운다. 있으면 그 원문을 지시문 첫 문장 바로 뒤에 싣는다(ORIGINAL_LINE).
# 현황판 · 자동 리뷰(pane 밖) · 역할끼리 넘기기(ATHENA_AGENT) · --resume 은 아테나가 옮긴 지시가 아니라 보지 않는다.
# 지시 없이 새 계획서로 띄우기(/call — --plan new · 지시 · --said 없음)도 보지 않는다: 사용자가 그 pane 에 직접 지시하니 옮긴 말이 없다.
# 거절은 pane 을 만들기 전에 stderr 한 줄 + 종료 2 — pane 줄을 찍지 않는다(현황판이 마지막 줄을 pane 줄로 읽는다)
ORIGINAL_LINE=""
CALL_EMPTY=0
[ -n "$PLAN_NEW" ] && [ -z "$PROMPT" ] && [ -z "$SAID" ] && CALL_EMPTY=1
if [ "$ROLE" = agent ] && [ -n "$LEAD_PANE" ] && [ -z "${RESUME:-}" ] && [ "$CALL_EMPTY" = 0 ]; then
  ORIGINAL_OUT="$(node "$ATHENA_DIR/scripts/plan-check.mjs" --plan "$PLAN" --original 2>&1)"; ORIGINAL_CODE=$?
  if [ "$ORIGINAL_CODE" = 0 ]; then
    ORIGINAL_LINE="$ORIGINAL_OUT"
  elif [ "$ORIGINAL_CODE" = 3 ]; then
    if [ "${ATHENA_SKIP_ORIGINAL_CHECK:-}" = 1 ]; then
      echo "⚠ $ORIGINAL_OUT (ATHENA_SKIP_ORIGINAL_CHECK=1 — 검사 없이 띄운다)" >&2
    else
      HOW="계획서 '## 요청 원문' 에 사용자 말 그대로 · 옮긴 범위를 적은 뒤 다시"
      [ -z "$PLAN_NEW" ] || HOW="--said \"<사용자 말 그대로>\" 를 붙여 다시"
      echo "띄우지 않는다: $ORIGINAL_OUT — $HOW(끄려면 ATHENA_SKIP_ORIGINAL_CHECK=1)" >&2
      exit 2
    fi
  fi
fi
if [ -n "$LEAD_PANE" ]; then
  LEAD_RULE="아테나에게 넘길 일(여러 레포 작업의 push·PR, 보호 훅이 막은 merge·dev 반영, 담당 레포 밖 수정)은 사용자에게 전해 달라고 하지 말고 직접 보낸다: $ATHENA_DIR/scripts/lead-send.py $LEAD_PANE '[$AGENT → 아테나] <무엇을·왜 · 계획서 경로 · 사용자 지시면 그 말>' — 보냈다고 한 줄 알린다. "
else
  LEAD_RULE="아테나에게 넘길 일(여러 레포 작업의 push·PR, 보호 훅이 막은 merge·dev 반영, 담당 레포 밖 수정)은 사용자에게 전해 달라고 하지 말고 계획서에 명시한 담당 아테나 pane 에 직접 보낸다(담당을 확인한 뒤 $ATHENA_DIR/scripts/lead-send.py <pane> '[$AGENT → 아테나] …'). "
fi
# 아테나가 지금 못 받으면(질문 · 고르기 창) lead-send.py 가 모아 뒀다 넣고, 아테나 pane 이 닫혔으면 명시한 담당을 기다리고 · 못 넣으면 계획서에 기록한다(GitHub 이슈 #134) —
# 요청은 열지 않는다(고를 것 없는 질문이 [작업]에 쌓이지 않게 · 2026-11-03). 명령 자체가 실패했을 때만 에이전트가 계획서에 적는다
LEAD_RULE="${LEAD_RULE}아테나가 지금 못 받으면 그 명령이 모아 뒀다 저절로 넣고(⏳), 아테나 pane 이 닫혔으면 떠 있는 아테나에게 넘기거나(계획서 Lead pane 을 바꾼다) 없으면 모아 두고, 넣지 못하면 계획서 맨 끝 전달 기록 절에 기록한다(⚠️) — 따로 요청을 열지 않는다. 명령이 실패(❌)했을 때만 우회하지 말고 보낼 글을 계획서에 적고 알린다($ATHENA_DIR/docs/requests.md '아테나에게 보내지 못했을 때'). "
# 끝나면 저절로 PR(결정 D3 · 2026-10-25) — 담당 레포가 "autoMerge": true(PR 켬 · main 직접 레포 제외)일 때만 지시에 싣는다(리뷰 · 머지 설정과 상관없이).
# 켜지 않은 레포는 지금처럼 사용자가 "PR 올려줘" 할 때만
AUTO_SHIP_RULE=""
# 올리는 방식 판정은 팩 설정(athena_config)을 매번 읽는다 — 값은 어디에도 복사해 두지 않는다. "<레포> <종류> <머지 설정> <리뷰 설정>" (종류: pr-off · auto-pr · direct · manual)
SHIP_INFO="$(python3 - "$ATHENA_DIR" "$AGENT" <<'PYEOF'
import sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import load, merge_mode, actions_handoff
cfg = load(sys.argv[1]); agent = sys.argv[2]
for repo in cfg['repos']:
    mine = agent in (repo.get('agents') or []) or agent == repo.get('packagesAgent') or any(app.get('agent') == agent for app in (repo.get('apps') or {}).values())
    if mine:
        mode = merge_mode(cfg, repo['name'])
        if repo.get('direct'): kind = 'direct'
        elif actions_handoff(cfg, repo['name']): kind = 'handoff'
        elif repo.get('autoMerge') is True: kind = 'pr-off' if repo.get('autoPr') is False else 'auto-pr'
        else: kind = 'manual'
        review = 'off' if repo.get('autoReview') is False else 'on'
        print(f"{repo['name']} {kind} {mode} {review}")
        break
PYEOF
)"
# 작업 크기 고르기(2026-12-17 사용자 승인) — 「단순한 수정은 Sonnet」이 문서에만 있어 지켜지지 않았다. 아테나가 레포 담당에게 일을 맡길 때만 본다:
# 조건은 위 요청 원문 검사와 같고 담당 레포가 있어야 한다(SHIP_INFO — 역할 · 서버 에이전트는 보지 않는다). 현황판은 ATHENA_SKIP_SIZE_CHECK=1 로 부른다
if [ -z "$SIZE" ] && [ "$ROLE" = agent ] && [ -n "$LEAD_PANE" ] && [ -z "${RESUME:-}" ] && [ "$CALL_EMPTY" = 0 ] && [ -n "$SHIP_INFO" ] && [ "${ATHENA_SKIP_SIZE_CHECK:-}" != 1 ]; then
  echo "띄우지 않는다: 작업 크기를 고르지 않았다 — 진짜 단순한 수정(문구 · 스타일 · 원인 조사 없음)이면 --size small(Sonnet), 그 밖이나 애매하면 --size normal 을 붙여 다시(기준 docs/dispatch.md \"모델\" · 끄려면 ATHENA_SKIP_SIZE_CHECK=1)" >&2
  exit 2
fi
SHIP_KIND="$(awk '{print $2}' <<<"$SHIP_INFO")"; SHIP_MODE="$(awk '{print $3}' <<<"$SHIP_INFO")"
case "$SHIP_MODE" in
  auto) MERGE_LABEL="확인 없이 자동 머지" ;;
  manual) MERGE_LABEL="사람이 직접 머지" ;;
  *) MERGE_LABEL="확인 후 머지" ;;
esac
REVIEW_LABEL="자동 리뷰"
[ "$(awk '{print $4}' <<<"$SHIP_INFO")" != off ] || REVIEW_LABEL="리뷰 끔"
AUTO_SHIP_REPO=""
case "$SHIP_KIND" in pr-off|auto-pr|handoff) AUTO_SHIP_REPO="$(awk '{print $1}' <<<"$SHIP_INFO")" ;; esac
case "$SHIP_KIND" in
  pr-off) SHIP_LINE="올리는 방식: 바로 머지(PR 끔 · 머지 설정 $SHIP_MODE) — ship.sh --direct-merge. 일반 PR 은 막힌다" ;;
  handoff) SHIP_LINE="올리는 방식: Actions 로 넘기기 — ship.sh --direct-merge 후 다음 일(검증 · 머지 · 배포는 Actions)" ;;
  auto-pr) SHIP_LINE="올리는 방식: 끝나면 저절로 draft PR($REVIEW_LABEL · $MERGE_LABEL)" ;;
  direct) SHIP_LINE="올리는 방식: main 직접 레포 — ship.sh 가 빨리 감기 push(PR 없음 · 사용자 확인)" ;;
  *) SHIP_LINE="올리는 방식: 사용자가 'PR 올려줘' 라고 할 때만 draft PR" ;;
esac
if [ "$SHIP_KIND" = handoff ]; then
  # Actions 로 넘기기 — 넘기면 끝. 결과는 현황판이 읽고 실패만 pane 으로 온다(docs/pr-auto.md "Actions 로 넘기기")
  AUTO_SHIP_RULE="이 레포($AUTO_SHIP_REPO)는 Actions 로 넘긴다 — 레포 하나짜리 작업을 끝냈으면 넓은 수정의 리뷰와 화면 확인을 먼저 끝내고(넓은 수정 리뷰는 ② 가 띄운다 — 아래), 묻지 않고 ① commit.sh(맥 전체 검증 없음) ② $ATHENA_DIR/scripts/ship.sh --plan $ATHENA_DIR/$PLAN --dir <워크트리> --direct-merge. 넓은 수정이면 ② 가 넘기기 앞에 reviewer 를 옆에 띄우고 승인을 기다린다(스크립트 기준 — 코드 파일 5개 · 150줄 · 민감 경로. 새 기능 · 구조 변경 · 외부 계약처럼 줄 수로 안 보이는 넓은 수정은 ② 전에 계획서 Checkpoint 에 '- Wide change: yes (<이유>)' 한 줄을 적는다). 수정 필요로 멈추면(종료 1) reviewer pane 보고의 지적을 고쳐 commit.sh 하고 같은 ② 를 다시 — 고친 부분만 짧게 다시 본다. 넘긴 뒤 결과를 기다리지 말고 보고하고 다음 지시를 받는다. 실패 원문이 이 pane 으로 오면 하던 일을 마친 뒤 그 워크트리에서 고쳐 같은 명령으로 다시 넘긴다. 'PR 올려줘' 일 때만 PR 명령에 --user-pr. 조사만 했거나 바뀐 게 없으면 넘기지 않는다. "
elif [ "$SHIP_KIND" = pr-off ]; then
  # PR 끔 — 끝나면 PR 없이 prBase 에 바로 머지(ship.sh --direct-merge). "PR 올려줘" 는 그대로 PR
  AUTO_SHIP_RULE="이 레포($AUTO_SHIP_REPO)는 자동 PR 을 껐다 — 레포 하나짜리 작업을 끝냈으면 묻지 않고 ① commit.sh(전체 검증은 여기서 한 번) ② $ATHENA_DIR/scripts/ship.sh --plan $ATHENA_DIR/$PLAN --dir <워크트리> --direct-merge(PR · 제목 · base · 본문 · --yes 없음). 넓은 수정이면 ② 가 머지 앞에 reviewer 를 옆에 띄우고 승인을 기다린다(스크립트 기준 — 코드 파일 5개 · 150줄 · 민감 경로. 새 기능 · 구조 변경 · 외부 계약처럼 줄 수로 안 보이는 넓은 수정은 ② 전에 계획서 Checkpoint 에 '- Wide change: yes (<이유>)' 한 줄을 적는다). 수정 필요로 멈추면(종료 1) reviewer pane 보고의 지적을 고쳐 commit.sh 하고 같은 ② 를 다시 — 고친 부분만 짧게 다시 본다. 'PR 올려줘' 일 때만 평소 PR 명령에 --user-pr. 조사만 했거나 바뀐 게 없거나 검증이 실패하면 올리지 않는다(docs/pr-auto.md). "
elif [ -n "$AUTO_SHIP_REPO" ]; then
  AUTO_SHIP_RULE="이 레포($AUTO_SHIP_REPO)는 끝나면 PR 을 올린다 — 레포 하나짜리 작업을 끝냈으면 말이 없어도 'PR 올려줘' 흐름을 묻지 않고 돈다(열린 PR 이 있으면 push 만). 조사만 했거나 바뀐 게 없거나 검증이 실패하면 올리지 않는다(docs/pr-auto.md). "
fi
# 새 pane 과 재사용 pane 에 같은 현재 설정을 싣는다(예전 대화의 안내보다 먼저).
if [ "$SHIP_KIND" = auto-pr ]; then
  AUTO_SHIP_RULE="${AUTO_SHIP_RULE}${SHIP_LINE}. 실행할 때는 ship.sh · 자동 흐름이 다시 읽는 최신 설정을 따른다. "
fi
# 에이전트 지시 맨 앞에 계획서를 박는다 — 프롬프트 없이 열어도 계획서를 읽고 시작하게
# AGENTS.md 5·6절(커밋·push 금지 · 보고 순서 · 비밀값 · heavy.sh)은 agent-context.py 가 이미 싣는다 — 여기서는 되풀이하지 않고 스크립트 경로·절차·5절 원칙(읽을 것 · 범위 커지면 멈춤 · 버그는 재현부터 · 추측 금지)만 둔다('시키지 않은 문구·기능은 더하지 않는다' 는 AGENTS.md · .claude/rules 에 같은 말이 없어 여기 남긴다 — reporting.md 는 자동으로 실리지 않는다)
PLAN_HEADER="이 작업의 계획서: $ATHENA_DIR/$PLAN — ${ORIGINAL_LINE:+$ORIGINAL_LINE }먼저 읽고 Checkpoint 의 Next 부터 한다. 새 요청마다 시작 전에 Status 를 in_progress 로, Progress 에 한 줄. 끝나면(또는 막히면) Progress · 결과 절을 채운다. 작업 중에는 고친 부분만 확인한다(전체 검증 AGENTS.md 4절). Validation 줄은 검증 스크립트가, 커밋 뒤 Status 는 commit.sh 가 적는다 — 직접 바꾸는 것은 막히면 blocked · 커밋 없이 끝나면 ready_for_review · 레포 변경이 없는 일은 마지막 보고 때 done. 커밋: $ATHENA_DIR/scripts/commit.sh --plan $ATHENA_DIR/$PLAN --dir <워크트리> -m '<레포 관례 메시지>' -- <바꾼 파일>…(사용자가 '커밋해줘' · 'PR 올려줘' 라고 할 때 · 거부되면 이유를 그대로 전하고 묻는다). '[자동 리뷰 → <나>]' 지시만 묻지 않고 커밋하고 그 지시의 ship.sh --auto-push 로 올린다(docs/pr-auto.md). ${REVIEW_RULE}리뷰: $ATHENA_DIR/scripts/delegate.sh reviewer --cwd <워크트리> --here --plan $ATHENA_DIR/$PLAN (직접 리뷰하지 않는다 · '리뷰해줘' 도 같다). 결론은 사용자에게 보여 준다 — 결정 필요는 말로 묻지 말고 결정 콘솔로($ATHENA_DIR/docs/workflow.md 4절 '리뷰 뒤 결정 콘솔'), 수정 필요만 있으면 묻지 않고 고쳐 한 줄씩 알린다. ${REVIEW_AGAIN}'PR 올려줘' 는 묻지 않고 끝까지: commit.sh → $ATHENA_DIR/scripts/ship.sh --plan $ATHENA_DIR/$PLAN --dir <워크트리> 미리보기 → 제목 · 본문 정리(git.md 'PR 올리기') → 같은 명령에 --base <미리보기의 기본 base> --title '…' --yes(리뷰 줄이 ⚠️ 면 --no-review-ok 를 붙이고 본문 '확인 필요' 와 보고에 적는다). main 직접 레포의 push 만 확인받는다 · 여러 레포 작업은 아테나에게 요청한다. ${AUTO_SHIP_RULE}커밋 · push · PR · 머지 · pane 전달은 이 지시문의 흐름대로 한다 — 개인 전역 지침(~/.codex/AGENTS.md · ~/.claude/CLAUDE.md)의 '반영 전 확인' 규칙보다 이것이 먼저다(이 흐름 안의 확인 지점은 그대로 · AGENTS.md 2.1). 추측으로 구현하지 않는다 — 모르는 사실은 확인하고, 그래도 모르면 그 부분만 멈추고 Blocked 에 적어 모아 묻는다(AGENTS.md 5절). ${LEAD_RULE}시키지 않은 문구·기능은 더하지 않는다. 계획서 지시의 '멈춤:' 에서 멈출 때는 마지막 보고 첫 줄을 '⏸ 멈춤: <기다리는 것>' 으로 쓴다(끝 알림이 아테나에 멈춤으로 간다). 답이 필요하면 글로만 묻고 끝내지 말고 '⏸ 멈춤:' 줄이나 질문 창으로 묻는다. 로그인·인증처럼 사람이 해야 하는 단계면 멈추고 무엇을 어디서 할지 알린다. "
if [ "$ROLE" = reviewer ]; then
  # reviewer 는 커밋·PR·Status 를 다루지 않는다 — 에이전트용 머리말 대신 리뷰 머리말만 싣는다
  PLAN_HEADER="리뷰할 계획서: $ATHENA_DIR/$PLAN — 읽기 전용으로 리뷰한다(코드·계획서 본문을 고치지 않는다). 대상 트리는 지금 작업 디렉토리다. 리뷰를 마치면 결론을 $ATHENA_DIR/scripts/review-result.sh --plan $ATHENA_DIR/$PLAN --dir <리뷰한 트리> --verdict 승인|수정필요 --note '<한 줄 요약>' 로 한 줄 남긴다(ship.sh 가 이 줄과 HEAD 를 대조한다). 그다음 수정 필요(고칠 방법이 하나) / 결정 필요(조사한 뒤에도 사용자가 정해야 하는 것만 — 범위·사용자 동작·외부 계약·제품 정책·데이터가 달라지는 선택. 구현 방법이 여러 개일 뿐이면 하나를 골라 수정 필요로 · R1 <제목> — <영향> 다음 줄부터 A <선택지> ★ — <설명> · B … 형식, 없으면 '결정 필요: 없음') / 제안으로 나눠 보고한다(형식 정본 .claude/agents/reviewer.md 의 보고 형식 절). "
  [ "$AGENT" != security-reviewer ] || PLAN_HEADER="보안 검토할 계획서: $ATHENA_DIR/$PLAN — 읽기 전용으로 보안만 본다(코드·계획서 본문을 고치지 않는다). 대상 트리는 지금 작업 디렉토리다. 절차는 .claude/agents/security-reviewer.md(보안 스킬 확인 → 있으면 스킬 · 없으면 내장 절차 · 확신 8 미만 버림). 마치면 $ATHENA_DIR/scripts/review-result.sh --security --plan $ATHENA_DIR/$PLAN --dir <검토한 트리> --high <높음 수> --medium <중간 수> --note '<한 줄 요약>' 로 한 줄 남긴다(높음이 남으면 ship.sh · 자동 머지 · Actions 넘기기가 멈춘다). 보고에 서버 주소 · 비밀값 원문을 넣지 않는다(예시 주소는 203.0.113.10). "
  SKIP_AGENT_HEADER=1
fi
# 지시 없이 띄우면(/call) 사용자가 pane 에서 직접 요청한다 — 첫 요청으로 계획서를 채우게 한다
# (/call 은 아테나가 브랜치를 먼저 묻고 워크트리를 만든 뒤 --cwd 로 띄운다 — Explorer 가 그 워크트리를 따라가게)
if [ -z "${SKIP_AGENT_HEADER:-}" ]; then
# 이슈가 연결된 계획서는 할 일이 이미 정해져 있다 — 지시문이 없어도 기다리지 않고 Next 부터 진행한다
# Issue 줄의 이슈 경로 모두(묶음 — 공백 · , · · 구분 · 현황판 plan-bind.mjs issueLinksOf 와 같은 규칙) · 있는 파일만
PLAN_ISSUE=''
PLAN_ISSUE_PATHS=''
# (· 는 여러 바이트라 대괄호 안에 두지 않고 먼저 빈칸으로 바꾼다 — 한글 파일 이름이 잘리지 않게)
for issue_path in $(sed -n 's/^- Issue:[[:space:]]*//p' "$ATHENA_DIR/$PLAN" | head -1 | sed 's/·/ /g; s/,/ /g' | grep -oE 'issues/[^[:space:])`]+\.md' | awk '!seen[$0]++'); do
  [ -f "$ATHENA_DIR/$issue_path" ] || continue
  PLAN_ISSUE="${PLAN_ISSUE:+$PLAN_ISSUE · }$issue_path"
  PLAN_ISSUE_PATHS="${PLAN_ISSUE_PATHS:+$PLAN_ISSUE_PATHS · }$ATHENA_DIR/$issue_path"
done
# 계획서 '## 지시' 절이 이미 채워졌나(new-plan.mjs --prompt-file 로 만든 계획서 등) — 빈 틀 자리표시자 줄(경량 new-plan.mjs · 정식 docs/plan-template.md — 줄 전체가 같을 때만)이나 빈 줄 · 주석뿐이면 비었다
# (지시 글에 'YYYY-MM-DD' 같은 낱말이 들어 있어도 채워진 것이다 — 줄 일부로 판정하면 실제 지시를 빈 것으로 봤다)
# (2026-11-11 p4a — 지시가 적힌 계획서로 지시문 없이 띄워 "지금은 지시가 없다" 로 27분 기다렸다)
PLAN_ORDER_FILLED=0
if [ -z "$PROMPT" ] && awk '
  /^## / { inside = ($0 ~ /^## 지시[[:space:]]*$/); next }
  !inside || /^[[:space:]]*$/ || /^[[:space:]]*<!--/ { next }
  $0 == "> (지시문 없음 — pane 에서 대화로 지시)" || $0 == "요청(YYYY-MM-DD): 한두 줄 요약 (←1)" { blank = 1; next }
  { filled = 1 }
  END { exit (filled && !blank) ? 0 : 1 }' "$ATHENA_DIR/$PLAN"; then
  PLAN_ORDER_FILLED=1
fi
if [ -z "$PROMPT" ] && [ -n "$PLAN_ISSUE" ]; then
  PLAN_HEADER="${PLAN_HEADER}이 계획서는 이슈 $PLAN_ISSUE_PATHS 에 연결돼 있다 — 지시문이 따로 없어도 이슈(근거·할 일)와 계획서 Progress·Next 가 할 일이다. 요청을 기다리지 말고 브랜치·미커밋 상태를 한 줄로 보고한 뒤 곧바로 Next 부터 진행한다. 시작할 때 계획서 '## 지시' 절을 '이슈 $PLAN_ISSUE 처리 — 계획서 Progress·Next 대로' 로 채우고 Status 를 in_progress 로 바꾼다. 계획서에 '확인을 받은 뒤' 라고 적힌 단계(수정안 확정 등)에서는 멈추고 사용자에게 묻는다. 이슈 파일의 status 는 바꾸지 않는다(아테나가 옮긴다). "
elif [ -z "$PROMPT" ] && [ "$PLAN_ORDER_FILLED" = 1 ]; then
  PLAN_HEADER="${PLAN_HEADER}지시문이 따로 없어도 계획서 '## 지시' 절이 할 일이다 — 요청을 기다리지 말고 브랜치·미커밋 상태를 한 줄로 보고한 뒤 곧바로 그 지시와 Checkpoint 의 Next 대로 진행한다. 지시의 '멈춤:' 이나 '확인을 받은 뒤' 라고 적힌 단계에서만 멈춘다. "
elif [ -z "$PROMPT" ]; then
  NOTIFY_BOOTSTRAP=1
  PLAN_HEADER="${PLAN_HEADER}지금은 지시가 없다. 브랜치·미커밋 상태만 확인해 한 줄로 보고하고 사용자의 요청을 기다린다. 첫 요청을 받으면 계획서의 제목(# 줄)과 '## 지시' 절을 그 요청으로 바꿔 적고 진행한다. "
fi
# git 없는 프로젝트(결정 D4) — commit.sh · ship.sh 를 못 쓰니 뒷일을 맥 실행기로 넘긴다
if [ "$ROLE" != reviewer ] && [ -n "$WORKDIR" ] && [ "$WORKDIR" != "$ATHENA_DIR" ] && [ -d "$WORKDIR" ] && ! git -C "$WORKDIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  PLAN_HEADER="${PLAN_HEADER}이 폴더는 git 이 없다 — 작업을 끝냈으면 전체 검증을 직접 돌리지 말고 node $ATHENA_DIR/scripts/local-finish.mjs --plan $ATHENA_DIR/$PLAN --dir $WORKDIR 로 넘기고 보고한다. 검증과 완료 표시는 뒤에서 돌고 실패 원문만 이 pane 으로 온다. "
fi
# 지시가 있든 없든(현황판 [작업 시작]도) — 범위가 커지면 멈춘다
PLAN_HEADER="${PLAN_HEADER}요청이 여러 레포·API·구조 변경으로 커지면 멈추고 정식 계획서가 필요하다고 알린다. 버그 수정이면 AGENTS.md 5절대로 재현부터 확인하고 수정 전·후를 같은 방법으로 비교한다. "
# 이해한 한 줄(결정 D5) — 화면 · 디자인 작업은 첫 구현 전에 이해한 것을 사용자에게 먼저 보인다(엉뚱한 화면을 끝까지 만든 뒤 고치는 것을 막는다)
# Bash 가 없는 역할(프로필 tools 줄에 Bash 없음 — pm · design 등)은 bin/athena 를 못 부르니 AskUserQuestion 으로 묻는다(훅 ask-to-request 가 요청으로 연다)
if grep -m1 '^tools:' "$ATHENA_DIR/.claude/agents/$AGENT.md" 2>/dev/null | grep -q .; then
  grep -m1 '^tools:' "$ATHENA_DIR/.claude/agents/$AGENT.md" | grep -qw Bash && ASK_HOW='bash' || ASK_HOW='ask'
else
  ASK_HOW='bash'
fi
if [ "$ASK_HOW" = ask ]; then
  UNDERSTAND_ASK="그 한 줄을 AskUserQuestion 으로 '이해한 것이 맞나요' 라고 물어(선택지 맞다 · 다르다) 답을 받은 뒤 구현한다"
else
  UNDERSTAND_ASK="그 한 줄을 $ATHENA_DIR/bin/athena request open --kind question --plan $ATHENA_DIR/$PLAN --title '이해한 것이 맞나요' --body '<이해한 한 줄>' 로 열어 답을 받은 뒤 구현한다"
fi
# 확인 관문 안내(결정 D1 · D5) — 처음 지시문과 이어 보내기(--reuse-pane) 모두에 싣는다
GATE_RULE="화면 · 디자인 작업이면 첫 구현 전에 계획서 맨 위 '## 요청 원문' 의 '- 이해한 한 줄:' 을 채우고(사용자 말 원문 옆 · 줄이 없으면 만든다), ${UNDERSTAND_ASK}. 시안 · 화면 캡처를 보낼 때는 그 그림을 Read 로 직접 열어 보고 계획서 Checkpoint 에 '- Visual check: <그 경로> — <전과 달라진 점>' 을 적는다(없으면 훅이 막는다). 서버 · 데이터 작업이면 끝내기 전에 운영 응답을 고치기 전 · 후로 직접 보고 '- Live check: 전 <본 것> · 후 <본 것>' 을 적는다(없으면 완료로 옮겨지지 않는다). "
PLAN_HEADER="${PLAN_HEADER}${GATE_RULE}"
# 최근 정정(결정 D3) — 리드 기록 [정정] 줄 중 이 에이전트 · 레포 것(30일 · 최대 5개)을 싣고 같은 줄을 학습 후보로 올린다. 실패해도 띄우기는 계속
RECENT_FIX="$(node "$ATHENA_DIR/scripts/recent-corrections.mjs" --agent "$AGENT" 2>/dev/null || true)"
[ -z "$RECENT_FIX" ] || PLAN_HEADER="${PLAN_HEADER}${RECENT_FIX} "
fi
RAW_PROMPT="$PROMPT"   # 이어 보내기(--reuse-pane)는 긴 머리말 없이 이 요청만 싣는다
PROMPT="$PLAN_HEADER${PROMPT}"
[ -n "${RESUME:-}" ] && { PROMPT=""; NOTIFY_BOOTSTRAP=0; }   # 이어 열기 — 계획서 안내는 처음 대화에 이미 있다

GIVEN_PROMPT="$PROMPT"
GIVEN_CWD="$WORKDIR"

# 이 에이전트의 담당 레포 경로를 config 에서 찾아 상태바(scripts/statusline.sh)에 넘긴다.
# 매핑의 정본은 athena.config.json 이므로 여기서 다시 적지 않는다. reviewer 처럼 전담 레포가
# 없으면 빈 값이고, 그러면 상태바가 현재 cwd 로 알아서 찾는다.
REPO_DIR="$(python3 - "$ATHENA_DIR" "$AGENT" <<'PYEOF'
import sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import load
cfg = load(sys.argv[1]); agent = sys.argv[2]
for repo in cfg['repos']:
    if agent in (repo.get('agents') or []) or agent == repo.get('packagesAgent'):
        print(repo['name']); break
    if any(app.get('agent') == agent for app in (repo.get('apps') or {}).values()):
        print(repo['name']); break
PYEOF
)"
[ -n "$REPO_DIR" ] && REPO_DIR="$ATHENA_DIR/repos/$REPO_DIR"
[ -n "$REPO_DIR" ] && [ ! -d "$REPO_DIR" ] && REPO_DIR=""

# 서버 에이전트(pack.json servers[].agents) · 역할 에이전트(pack.json roles — pm · strategy · growth · legal · tech · design)는 담당 레포가 없다 — 폴더는 본체 루트.
# 작업 공간은 서버 에이전트면 에이전트 이름, 역할 에이전트면 **아이템 이름**(같은 아이템의 역할들이 한 칸에 — 왼쪽 칸은 아테나 · 레포 · 서버 · 아이템만):
# --item → 맥락 문서가 있는 아이템 폴더(docs/knowledge/items/<아이템>/context.md)가 하나뿐이면 그것(역할도 그 아이템으로 일한다 — role-common.md 1번) → 임시 이름 new-item-<무작위 6자>(띄울 때마다 따로)
# 임시 칸 new-item-… 은 역할이 아이템 맥락 문서를 처음 쓸 때 훅이 아이템 이름으로 바꾼다(scripts/hooks/item-workspace.py) · 아이템 이름 = 레포 이름이거나
# 팩 레포의 "items" 에 그 아이템이 있으면 그 레포 칸(SPACE_NAME · athena_config.item_space · 아래 배치)
# 다시 열기(--resume · lib/restore.mjs · pr-auto.mjs)는 --item 을 모른다 — 띄울 때 계획서에 적어 둔 그 대화의 "- Item: <아이템> (<역할> · <대화 id>)" 줄을 읽어 같은 칸으로
# (그래서 역할 에이전트는 새 대화 id 를 여기서 정해 claude --session-id 로 넘긴다 — 같은 계획서로 같은 역할을 둘 띄워도 서로의 줄을 바꾸지 않게)
# (서버 에이전트는 본체의 scripts/ssh-run.sh 로 일한다 · 앱 사이드바가 이 이름의 작업 공간을 그 서버 줄 밑에 보인다)
SERVER_AGENT=""; SPACE_NAME=""; ROLE_SESSION=""   # ROLE_SESSION 은 역할 에이전트일 때만 — 그 대화 id
if [ -z "$REPO_DIR" ]; then
  SERVER_SPACE="$(python3 - "$ATHENA_DIR" "$AGENT" "$ITEM" "$ATHENA_DIR/$PLAN" "${RESUME:-}" <<'PYEOF'
import os, re, secrets, sys, uuid
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import item_space, load; from plan_update import plan_item
cfg = load(sys.argv[1]); agent, item, plan, resume = sys.argv[2:6]
for server in cfg.get('servers') or []:
    if isinstance(server, dict) and agent in (server.get('agents') or []):
        print(f'{agent}\t{agent}\t'); break
else:
    if agent in (cfg.get('roles') or []):
        if not item and resume:
            with open(plan, encoding='utf-8') as handle:
                item = plan_item(handle.read(), agent, resume)
        if not item:
            root = os.path.join(sys.argv[1], 'docs', 'knowledge', 'items')
            names = sorted(name for name in (os.listdir(root) if os.path.isdir(root) else [])
                           if re.fullmatch(r'[a-z0-9][a-z0-9-]*', name) and os.path.isfile(os.path.join(root, name, 'context.md')))
            # 임시 칸은 띄울 때마다 따로(new-item-<무작위 6자>) — 같은 계획서라도 다른 아이템을 논의할 역할들이 한 칸에 섞여 한쪽 맥락 문서가 칸 이름을 바꾸지 않게(PR #416 자동 리뷰 1 · 2라운드)
            item = names[0] if len(names) == 1 else 'new-item-' + secrets.token_hex(3)
        print(f'{item}\t{item_space(cfg, item)}\t{resume or uuid.uuid4()}')
PYEOF
)"
  IFS=$'\t' read -r SERVER_AGENT SPACE_NAME ROLE_SESSION <<< "$SERVER_SPACE"
fi

# reviewer 는 담당 레포가 없다 — 계획서를 보고 **어느 에이전트·레포 작업인지** 정해 그 레포 workspace 에 띄운다.
# Agent: 의 에이전트 → config 의 레포, Work ref: 맨 앞이 실제 폴더면(워크트리) 그곳을 cwd 로 (검증 스크립트도 그걸 본다).
# 아테나 자체 작업(Agent: hermes 등)이면 레포가 없으니 지금 탭에 둔다.
if [ "$ROLE" = reviewer ] && [ "$HERE" = 0 ]; then
  REVIEW_TARGET="$(python3 - "$ATHENA_DIR/$PLAN" "$ATHENA_DIR" <<'PYEOF'
import re, sys, pathlib
sys.path.insert(0, sys.argv[2] + '/scripts/lib'); from athena_config import load
text = pathlib.Path(sys.argv[1]).read_text(encoding='utf-8'); cfg = load(sys.argv[2])
agent = (re.search(r'^- Agent:\s*(\S+)', text, re.M) or [None, ''])[1]
ref = (re.search(r'^- Work ref:\s*(\S+)', text, re.M) or [None, ''])[1]
repo = ''
for entry in cfg['repos']:
    if agent in (entry.get('agents') or []) or agent == entry.get('packagesAgent') or any(app.get('agent') == agent for app in (entry.get('apps') or {}).values()):
        repo = entry['name']; break
cwd = ref if ref.startswith('/') and pathlib.Path(ref).is_dir() else ''
if not repo and cwd:
    # 정식 계획서는 Agent 줄이 없다 — Work ref 워크트리의 메인 체크아웃으로 레포를 찾는다
    import subprocess, os
    listing = subprocess.run(['git', '-C', cwd, 'worktree', 'list', '--porcelain'], capture_output=True, text=True).stdout
    main = next((row[len('worktree '):] for row in listing.splitlines() if row.startswith('worktree ')), '')
    links = pathlib.Path(sys.argv[2]) / 'repos'   # 본체 repos/ (여러 팩이면 지금 팩의 레포 링크)
    for link in (links.iterdir() if links.is_dir() else []):
        if main and os.path.realpath(link) == os.path.realpath(main):
            repo = link.name; break
print(f'{repo}\t{cwd}')
PYEOF
)"
  REVIEW_REPO="${REVIEW_TARGET%%$'\t'*}"; REVIEW_CWD="${REVIEW_TARGET#*$'\t'}"
  if [ -n "$REVIEW_REPO" ] && [ -d "$ATHENA_DIR/repos/$REVIEW_REPO" ]; then
    REPO_DIR="$ATHENA_DIR/repos/$REVIEW_REPO"
    [ -z "$WORKDIR" ] && WORKDIR="${REVIEW_CWD:-$REPO_DIR}"
  fi
fi

WORKDIR="${WORKDIR:-$ATHENA_DIR}"
[ -d "$WORKDIR" ] || { echo "디렉터리가 없다: $WORKDIR"; exit 2; }
# 상대 경로면 절대 경로로 — 실행기는 pane 의 시작 폴더(이미 그 폴더)에서 다시 cd 하므로 상대 경로는 어긋난다.
# 실제 경로로 푼다 — 본체의 repos/·.worktrees 는 여러 팩 구조에서 지금 팩을 가리키는 링크라, 링크 경로로 Work ref 에 적으면 팩을 갈아 끼운 뒤 다른 팩을 가리킨다
WORKDIR="$(cd "$WORKDIR" && pwd -P)"

# 계획서 지시 칸 · 사람용 앞부분 빈 칸 검사 — 경고만 보여 주고 띄우기는 그대로(종료 코드를 보지 않는다 · 새 칸이 없는 옛 계획서는 아무것도 안 찍는다 · docs/plan-template-light.md "지시 칸" · docs/plan-template.md "템플릿").
# 결과는 사건 기록 plan.check 로 남아 현황판 [지표] 탭이 센다. 작업 트리가 본체면 레포 파일은 repos/<레포> 에서 찾는다
if [ "$ROLE" != reviewer ]; then
  PLAN_CHECK_DIR=()
  [ "$WORKDIR" = "$(cd "$ATHENA_DIR" && pwd -P)" ] || PLAN_CHECK_DIR=(--dir "$WORKDIR")
  node "$ATHENA_DIR/scripts/plan-check.mjs" --plan "$PLAN" --agent "$AGENT" ${SHIP_KIND:+--ship "$SHIP_KIND"} "${PLAN_CHECK_DIR[@]+"${PLAN_CHECK_DIR[@]}"}" --log 2>/dev/null || true
fi

# 역할마다 모델(팩 pack.json "models" · scripts/lib/models.mjs · athena_config.agent_model) — 프로필 frontmatter model: 이 있으면 그 값(프로필이 이긴다).
# 그 밖의 에이전트는 경량 계획서(plans/task/…)면 agentLight(값 없으면 agent · 그것도 없으면 코어 기본값) · 정식이면 agent. reviewer 는 이 계획서의 같은 레포 · 브랜치
# "- Review result:" 가 수정 필요면 reviewerEscalated(값 없으면 reviewer) · 아니면 reviewer(계획서 2026-10-29 D1 · D2). 레포 · 브랜치는 띄울 작업 트리(WORKDIR)로 고른다.
# 값이 다 없으면 지금처럼 기본 모델 · 형식이 이상하면 띄우지 않는다(기본 모델로 몰래 돌지 않게) · --model 은 이 모두보다 먼저(팩 models 검사는 그대로 돈다)
MODEL="$(python3 - "$ATHENA_DIR" "$AGENT" "$PLAN" "$WORKDIR" "$ENGINE" "$ROLE" <<'PYEOF'
import sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import agent_model
try:
    print(agent_model(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6]))
except ValueError as error:
    print(error, file=sys.stderr); sys.exit(1)
PYEOF
)" || { echo "모델 설정이 이상해서 띄우지 않는다 — 팩 pack.json \"models\" 를 고친다(docs/pack.md \"pack.json\")" >&2; exit 2; }
[ "$MODEL_GIVEN" = 0 ] || MODEL="$MODEL_OVERRIDE"

# pane 밖이어도 --beside 로 준 pane 이 화면에 있으면 띄운다 — 화면 계층은 pane 밖에서도 떠 있는 데몬(접속 파일)에 붙는다(scripts/lib/screen.py backend_name)
if ! "$SCREEN" inside && ! { [ -n "$BESIDE" ] && "$SCREEN" pane get "$BESIDE" >/dev/null 2>&1; }; then
  echo "$("$SCREEN" name) 밖입니다. 직접 실행하세요:"
  MODEL_HINT="${MODEL:+ --model $MODEL}"
  if [ -n "$PROMPT" ]; then echo "  (cd $WORKDIR && claude --agent $AGENT$MODEL_HINT \"$PROMPT\")"
  else echo "  (cd $WORKDIR && claude --agent $AGENT$MODEL_HINT)"; fi
  exit 1
fi

if [ -z "$REUSE_PANE" ]; then   # ── 새 pane 을 띄우는 길 (끝은 아래 else — 쉬는 pane 에 이어 보내는 길)
# 배치: workspace = 레포 / 그 안의 한 탭에 pane 을 나란히.
# 작업(워크트리)마다 탭을 가르지 않는다. 한 화면에서 동시 작업 상황이 다 보이는 쪽이 낫다.
# --here 이거나 담당 레포가 없으면(reviewer 등) 지금 탭에서 쪼갠다.
PLACEMENT=""
PANE=""
if [ "$HERE" = 0 ] && { [ -n "$REPO_DIR" ] || [ -n "$SERVER_AGENT" ]; }; then
  if [ -n "$REPO_DIR" ]; then REPO_NAME="$(basename "$REPO_DIR")"; WS_HOME="$REPO_DIR"; else REPO_NAME="$SPACE_NAME"; WS_HOME="$ATHENA_DIR"; fi
  # 역할 에이전트의 아이템 이름이 팩 레포 이름과 같거나(예: lesson-app) 레포 "items" 에 있으면(예: naru → naru-app) 그 레포 칸 하나로 합친다(사용자 결정 2026-12-08 "합쳐줘") —
  # 레포 칸 이름은 레포 이름이라 위 이름 찾기가 그 칸을 잡고, 아직 없으면 칸 폴더를 레포로 만들어 뒤에 뜨는 레포 에이전트도 같은 칸을 쓴다
  if [ -n "$ROLE_SESSION" ] && [ -d "$ATHENA_DIR/repos/$SPACE_NAME" ]; then WS_HOME="$ATHENA_DIR/repos/$SPACE_NAME"; fi

  WS="$("$SCREEN" workspace list 2>/dev/null | python3 -c "
import sys, json
try: rows = json.load(sys.stdin)['workspaces']
except Exception: sys.exit()
for w in rows:
    if w.get('label') == sys.argv[1]: print(w['id']); break
" "$REPO_NAME")"

  if [ -z "$WS" ]; then
    # 새로 만들면 기본 탭이 하나 딸려 온다. 그 탭을 그대로 쓴다 (빈 탭을 남기지 않는다)
    # workspace 폴더는 레포 메인 체크아웃(실제 경로) — 이 작업의 워크트리로 만들면 작업이 끝나 워크트리를 지운 뒤
    # 그 workspace 의 Explorer 가 없는 폴더를 본다(2026-10-28 w47). pane 은 실행기가 워크트리로 cd 하니 그대로 워크트리에서 돈다
    WS_DIR="$(cd "$WS_HOME" && pwd -P)" || WS_DIR="$WORKDIR"
    CREATED="$("$SCREEN" workspace create --label "$REPO_NAME" --cwd "$WS_DIR" --no-focus 2>/dev/null)"
    WS="$(printf '%s' "$CREATED" | python3 -c "
import sys, json
try: print(json.load(sys.stdin)['workspace']['id'])
except Exception: pass
")"
    TAB="$(printf '%s' "$CREATED" | python3 -c "
import sys, json
try: print(json.load(sys.stdin)['workspace']['active_tab_id'])
except Exception: pass
")"
    if [ -n "$TAB" ]; then
      "$SCREEN" tab rename "$TAB" "$REPO_NAME" >/dev/null 2>&1 || true
      PANE="$("$SCREEN" pane list 2>/dev/null | python3 -c "
import sys, json
for p in json.load(sys.stdin)['panes']:
    if p.get('tab_id') == '$TAB': print(p['id']); break
")"
      PLACEMENT="새 workspace '$REPO_NAME'"
      NEW_WS_PANE=1   # workspace create 는 --env 를 못 받는다 — 업데이트 질문에 걸렸는지 띄운 뒤 본다(아래 "시작 확인")
    fi
  else
    # 이미 있으면 그 workspace 의 활성 탭에 pane 을 덧붙인다
    TAB="$("$SCREEN" workspace get "$WS" 2>/dev/null | python3 -c "
import sys, json
try: print(json.load(sys.stdin)['workspace']['active_tab_id'])
except Exception: pass
")"
    # 나눌 자리 — 그 탭의 큰 pane 부터 긴 쪽으로 반(2개면 좌우 · 3~4개면 바둑판에 가깝다 · --down 을 주면 그 방향만).
    # 나눈 쪽이 폭 40칸 · 높이 10줄보다 작아지는 자르기는 하지 않고, 자리가 없으면 아래 "현재 탭" 길로(규칙 scripts/pane-split-pick.mjs)
    PICK_DIR=(); [ "$DIR_GIVEN" = 1 ] && PICK_DIR=(--direction "$DIR")
    PICK="$("$SCREEN" pane list 2>/dev/null | node "$ATHENA_DIR/scripts/pane-split-pick.mjs" --tab "$TAB" "${PICK_DIR[@]+"${PICK_DIR[@]}"}" 2>/dev/null)"
    [ -n "$TAB" ] && [ -z "$PICK" ] && echo "workspace '$REPO_NAME' 탭에 쓸 만한 폭으로 나눌 자리가 없어 현재 탭에 띄운다" >&2
    BASE="${PICK%% *}"; AUTO_DIR="${PICK#* }"
    [ "$DIR_GIVEN" = 0 ] && [ -n "$AUTO_DIR" ] && DIR="$AUTO_DIR"
    if [ -n "$BASE" ]; then
      # DISABLE_AUTO_UPDATE — oh-my-zsh 가 셸 시작 때 묻는 "Would you like to update? [Y/n]" 가 실행 줄 첫 글자를 먹는다(2026-12-03). 이 pane 에만 끈다
      PANE="$("$SCREEN" pane split --target "$BASE" --direction "$DIR" --ratio 0.5 --cwd "$WORKDIR" --env DISABLE_AUTO_UPDATE=true --no-focus 2>/dev/null | python3 -c "
import sys, json
try: print(json.load(sys.stdin)['pane']['id'])
except Exception: pass
")"
      COUNT="$("$SCREEN" pane list 2>/dev/null | python3 -c "
import sys, json
print(sum(1 for p in json.load(sys.stdin)['panes'] if p.get('tab_id') == '$TAB'))
")"
      PLACEMENT="workspace '$REPO_NAME' (pane ${COUNT}개째)"
    fi
  fi
fi

# 위에서 못 만들었으면(또는 --here) 지금 탭에서 쪼갠다 — 이 스크립트를 부른 pane 옆(--target self).
# 포커스된 pane 을 쓰면 뒤에서 부른 에이전트의 reviewer 가 사용자가 보던 다른 탭(아테나 탭)에 뜬다(2026-10-26 실측).
# 부른 pane 을 모르면(환경 없음) 화면 계층이 포커스된 pane 으로 대신한다 · --beside 면 그 pane 옆
if [ -z "$PANE" ]; then
  OUT="$("$SCREEN" pane split --target "${BESIDE:-self}" --direction "$DIR" --ratio 0.5 --cwd "$WORKDIR" --env DISABLE_AUTO_UPDATE=true --no-focus)" \
    || { echo "pane split 실패: $OUT"; exit 1; }
  PANE="$(printf '%s' "$OUT" | python3 -c 'import sys,json; print(json.load(sys.stdin)["pane"]["id"])')" \
    || { echo "pane id 파싱 실패"; exit 1; }
  PLACEMENT="${PLACEMENT:-현재 탭}"
fi
sleep 1

# `pane run`(화면 계층)은 인자를 따옴표 없이 셸 명령줄로 이어붙인다.
# 프롬프트를 그대로 넘기면 공백에서 단어가 쪼개지고 ( ) ! * 가 셸에 먹혀
# 에이전트가 엉뚱한 프롬프트를 받는다(실제로 겪음). 그래서 러너 스크립트 한 개만 넘긴다.
PROMPT_FILE="$(mktemp -t hermes-prompt)" || { echo "mktemp 실패"; exit 1; }
RUNNER="$(mktemp -t hermes-runner)"      || { rm -f "$PROMPT_FILE"; echo "mktemp 실패"; exit 1; }
printf '%s' "$PROMPT" > "$PROMPT_FILE"   || { rm -f "$PROMPT_FILE" "$RUNNER"; echo "프롬프트 쓰기 실패"; exit 1; }

# 워크트리는 별도 git 레포라 Claude Code 가 hermes 의 .claude/agents·rules·AGENTS.md 를 못 찾는다
# (2026-09-23 실측 — `--agent '<이름>' not found`). hermes 밖 git 레포에서 띄울 때는
# 정의·공통 규칙을 직접 넘기고, 상태바·검증 스크립트가 메인 체크아웃 대신 워크트리를 보게 한다.
WORK_TOP="$(git -C "$WORKDIR" rev-parse --show-toplevel 2>/dev/null)"
ATHENA_REAL="$(cd "$ATHENA_DIR" && pwd -P)"
# 실행기에 넣는 값은 모두 printf %q 로 감싼다 — 작은따옴표로 바로 넣으면 경로에 ' 가 있을 때 실행기가 깨진다
shq() { printf '%q' "$1"; }
CLAUDE_ARGS="--agent $(shq "$AGENT")"
[ -n "$MODEL" ] && CLAUDE_ARGS="$CLAUDE_ARGS --model $(shq "$MODEL")"
EXTRA_FILES=""
# 여러 팩 구조 — 본체의 pack · plans · issues 는 데이터 폴더(<데이터>/packs/<id>/…)로 가는 링크라 실제 경로가 본체 밖이다.
# 그 실제 경로도 허용 폴더로 줘야 계획서 쓰기 · 지식(docs/knowledge/<레포> → pack/…) 읽기에서 권한을 묻고 멈추지 않는다(2026-10-25 시험).
# 본체 밖 링크 폴더(scripts/lib/agent_hooks.py link_dirs)는 --add-dir 이 아니라 --settings 의 permissions.additionalDirectories 로 넘긴다(agent_hooks.add_link_dirs) —
# Claude Code 2.1.326 부터 --add-dir 은 아직 안 믿은 폴더마다 확인 창을 띄워 멈춘다(2026-11-18 실측 3번 → 설정으로 0번).
# git 레포가 아닌 폴더도 본체 밖이면 같은 길로 — 그 폴더에서는 본체의 CLAUDE.md · AGENTS.md 가 자동으로 실리지 않아
# 공통 규칙을 직접 넘기지 않으면 에이전트가 계획서 지시문만 보고 일한다(지시문은 공통 규칙에 있는 것을 다시 싣지 않는다 · 2026-10-29)
CTX_TOP="$WORK_TOP"
if [ -z "$CTX_TOP" ]; then
  case "$WORKDIR/" in "$ATHENA_REAL"/*) ;; *) CTX_TOP="$WORKDIR" ;; esac
fi
if [ -n "$CTX_TOP" ] && [ "$(cd "$CTX_TOP" && pwd -P)" != "$ATHENA_REAL" ]; then
  CTX_TOP="${CTX_TOP:-$WORKDIR}"
  AGENTS_JSON="$(mktemp -t hermes-agents)" && CONTEXT_FILE="$(mktemp -t hermes-context)" && SETTINGS_FILE="$(mktemp -t hermes-settings)" \
    && RULE_DOC_NOTES="$(python3 "$ATHENA_DIR/scripts/agent-context.py" "$AGENT" "$ATHENA_DIR" "$CTX_TOP" "$AGENTS_JSON" "$CONTEXT_FILE" "$SETTINGS_FILE" "$ROLE" "$ENGINE")" \
    || { rm -f "$PROMPT_FILE" "$RUNNER" "${AGENTS_JSON:-}" "${CONTEXT_FILE:-}" "${SETTINGS_FILE:-}"; echo "에이전트 컨텍스트 생성 실패"; exit 1; }
  CONTEXT_CHARS="$(char_count "$CONTEXT_FILE")"
  EXTRA_FILES="$(shq "$AGENTS_JSON") $(shq "$CONTEXT_FILE") $(shq "$SETTINGS_FILE")"
  CLAUDE_ARGS="--agents \"\$(cat $(shq "$AGENTS_JSON"))\" $CLAUDE_ARGS --add-dir $(shq "$ATHENA_DIR") --append-system-prompt-file $(shq "$CONTEXT_FILE") --settings $(shq "$SETTINGS_FILE")"
  [ "$CTX_TOP" = "$ATHENA_REAL" ] || REPO_DIR="$CTX_TOP"
else
  # hermes 안에서 띄워도 보호 훅을 건다 — FE 는 commit-guard(git commit 직접·add -A → commit.sh, push·gh pr 차단) + secret-guard,
  # reviewer 는 secret-guard 만(토큰·키 값은 어떤 세션에서도 출력하지 않는다)
  SETTINGS_FILE="$(mktemp -t hermes-settings)" || { rm -f "$PROMPT_FILE" "$RUNNER"; echo "mktemp 실패"; exit 1; }
  # 훅 목록은 agent-context.py 와 같은 한 곳 — scripts/lib/agent_hooks.py (보호 훅 · 고르기 질문 → 요청 · pane 기록 · 끝 알림 · 자동 압축 시점. reviewer 는 읽기 전용이라 일부 제외)
  HOOK_AGENT="$AGENT"; [ "$ROLE" = reviewer ] && HOOK_AGENT=reviewer
  python3 "$ATHENA_DIR/scripts/lib/agent_hooks.py" inline "$SETTINGS_FILE" "$ATHENA_DIR" "$HOOK_AGENT" \
    || { rm -f "$PROMPT_FILE" "$RUNNER" "$SETTINGS_FILE"; echo "에이전트 훅 설정 생성 실패"; exit 1; }
  EXTRA_FILES="$(shq "$SETTINGS_FILE")"
  CLAUDE_ARGS="$CLAUDE_ARGS --settings $(shq "$SETTINGS_FILE")"
fi
# 에이전트 창은 MCP 서버를 싣지 않는다(--mcp-config 없는 --strict-mcp-config = 사용자 전역 · 플러그인 · claude.ai 커넥터 MCP 모두 제외).
# 창마다 도구 목록 · 서버 안내문이 매 답에 붙는 토큰을 줄인다. 아테나 본체 세션은 이 스크립트를 거치지 않아 그대로.
# reviewer 는 Jira · Confluence(Atlassian 커넥터)를 읽을 수 있어야 해서 제외한다(.claude/agents/reviewer.md tools)
[ "$ROLE" != reviewer ] && CLAUDE_ARGS="$CLAUDE_ARGS --strict-mcp-config"
if [ -n "${RESUME:-}" ]; then CLAUDE_ARGS="$CLAUDE_ARGS --resume $(shq "$RESUME")"
elif [ -n "$ROLE_SESSION" ]; then CLAUDE_ARGS="$CLAUDE_ARGS --session-id $(shq "$ROLE_SESSION")"; fi   # 계획서 Item 줄에 적는 대화 id
# 처음 쓰는 레포의 새 워크트리면 Claude 가 "이 폴더를 믿을까요?" 창으로 멈춘다 — 띄우기 전에 ~/.claude.json 에 그 워크트리 믿음을 적어 둔다.
# 지금 팩 worktrees 자리 안의 워크트리만 · 파일이 없거나 깨졌으면 건드리지 않는다(창이 뜬다) · 실패해도 띄우기는 그대로(scripts/lib/claude_trust.py)
python3 "$ATHENA_DIR/scripts/lib/claude_trust.py" "$ATHENA_DIR" "$WORKDIR" >/dev/null 2>&1 || true

# 팩 훅(설정 hooks.delegateEnv) — 에이전트마다 실행기에 넣을 export 줄을 팩이 정한다(회사 레포 고유 환경값).
# 인자: <에이전트> <아테나 폴더>. 출력 줄을 그대로 실행기에 넣는다
PACK_ENV=""
DELEGATE_HOOK="$(python3 - "$ATHENA_DIR" <<'PYEOF'
import os, sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import load
cfg = load(sys.argv[1]); hook = (cfg.get('hooks') or {}).get('delegateEnv', '')
if hook: print(os.path.join(cfg.get('packDir') or sys.argv[1], hook))
PYEOF
)"
[ -n "$DELEGATE_HOOK" ] && [ -x "$DELEGATE_HOOK" ] && PACK_ENV="$("$DELEGATE_HOOK" "$AGENT" "$ATHENA_DIR")"

# exec 를 쓰지 않는다. exec 는 셸을 교체해 EXIT trap 이 돌지 않아 임시 파일이 남는다.
{
  echo '#!/usr/bin/env bash'
  echo "cleanup() { rm -f $(shq "$PROMPT_FILE") $(shq "$RUNNER") $(shq "$RUNNER.started") $EXTRA_FILES; }"
  echo 'trap cleanup EXIT INT TERM'
  echo ": > $(shq "$RUNNER.started")"   # 실행 줄이 셸 시작 질문에 먹히지 않고 돌았다는 표시(아래 "셸 시작 때의 질문")
  echo "cd $(shq "$WORKDIR") || exit 1"
  # 앱 [Claude Code 설치] 의 공식 설치기는 ~/.local/bin 에 깔고 PATH 를 고치지 않는다 — 셸 설정과 상관없이 claude 를 찾게 뒤에 붙인다
  echo 'export PATH="$PATH:$HOME/.local/bin"'
  [ -n "$REPO_DIR" ] && echo "export ATHENA_REPO_DIR=$(shq "$REPO_DIR")"
  echo "export ATHENA_AGENT=$(shq "$AGENT") ATHENA_ROLE=$(shq "$ROLE") ATHENA_ENGINE=$(shq "$ENGINE")"
  # 지시 없이 띄운 첫 안내는 작업 완료가 아니다 — 실제 요청을 받은 턴부터 끝 알림을 보낸다.
  echo "export ATHENA_NOTIFY_BOOTSTRAP=$NOTIFY_BOOTSTRAP"
  # 에이전트 pane 이 띄운 reviewer — 끝 줄을 아테나에 넣지 않는다(결론은 계획서 줄 · 띄운 작업자가 review-wait.sh 로 받는다 · agent-done-notify.py C2)
  [ -z "${ATHENA_AGENT:-}" ] || { [ "$AGENT" != reviewer ] && [ "$AGENT" != security-reviewer ]; } || echo "export ATHENA_REVIEW_FROM_AGENT=1"
  # 다음 말 추천(입력 칸의 흐린 글)을 끈다 — 끝난 pane 의 추천 글을 아테나가 사용자가 쓰다 만 글로 봐 닫지 못했다(2026-10-30). Claude Code 공식 환경 변수(env-vars 문서). 사람이 쓰는 아테나 세션은 이 스크립트를 거치지 않아 그대로
  echo "export CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false"
  # 계획서 — pane ↔ 대화 기록 훅이 적는다(팩 백업이 되살릴 때 delegate.sh --plan 으로)
  echo "export ATHENA_PLAN=$(shq "$PLAN")"
  # 여러 팩 — 어느 팩·세대에서 띄웠는지(현황판·학습 검토가 이전 팩 작업을 가려낼 때 쓴다)
  [ -n "${PACK_ID:-}" ] && echo "export ATHENA_PACK_ID=$(shq "$PACK_ID") ATHENA_SWITCH_GEN=$(shq "${PACK_GEN:-0}")"
  # git 레포가 아닌 폴더(WORK_TOP 빈 값)는 빈 경로를 넘기지 않는다 — 검증 스크립트는 메인 체크아웃 기본값대로
  [ -n "$EXTRA_FILES" ] && [ -n "$WORK_TOP" ] && echo "export ATHENA_VERIFY_DIR=$(shq "$WORK_TOP")"
  [ -n "$PACK_ENV" ] && printf '%s\n' "$PACK_ENV"
  if [ -n "$PROMPT" ]; then
    echo "claude $CLAUDE_ARGS \"\$(cat $(shq "$PROMPT_FILE"))\""
  else
    echo "claude $CLAUDE_ARGS"
  fi
  echo 'exit $?'
} > "$RUNNER"
chmod +x "$RUNNER" || { rm -f "$PROMPT_FILE" "$RUNNER"; echo "chmod 실패"; exit 1; }

if ! "$SCREEN" pane run "$PANE" "$(shell_line "$RUNNER")" >/dev/null; then   # 셸 한 줄 — TMPDIR 에 띄어쓰기가 있어도
  rm -f "$PROMPT_FILE" "$RUNNER"
  echo "pane 실행 실패 (pane $PANE)"; exit 1
fi
else   # ── 쉬는 같은 레포 pane 에 이어 보내기 (docs/dispatch.md "이어 보내기")
  [ -z "${RESUME:-}" ] || { echo "--reuse-pane 은 --resume 과 같이 쓰지 않는다" >&2; exit 2; }
  [ "$ROLE" != reviewer ] || { echo "reviewer 는 이어 보내지 않는다(리뷰마다 새 pane)" >&2; exit 2; }
  # 보내기 직전에 다시 확인 — 고른 뒤 사용자가 그 pane 을 보기 시작했거나 질문 창이 떴을 수 있다. 같은 pane 이 아니면 보내지 않는다
  PICKED="$(node "$ATHENA_DIR/scripts/reuse-pane.mjs" --agent "$AGENT" --engine "$ENGINE" --role "$ROLE" 2>&1)" || { echo "이어 보낼 수 없다: $PICKED" >&2; exit 1; }
  PICKED_PANE="$(printf '%s' "$PICKED" | python3 -c 'import sys,json; print(json.load(sys.stdin)["pane"])' 2>/dev/null)"
  [ "$PICKED_PANE" = "$REUSE_PANE" ] || { echo "그 pane($REUSE_PANE)은 지금 이어 보낼 수 없다(쉬는 pane: ${PICKED_PANE:-없음}) — 새로 띄우거나 다시 고른다" >&2; exit 1; }
  PANE="$REUSE_PANE"; PLACEMENT="쉬는 pane 에 이어 보냄"
  WORKDIR="$(printf '%s' "$PICKED" | python3 -c 'import sys,json; print(json.load(sys.stdin)["cwd"])')"
  [ -z "$GIVEN_CWD" ] || [ "$(cd "$GIVEN_CWD" 2>/dev/null && pwd -P)" = "$WORKDIR" ] || { echo "--cwd($GIVEN_CWD)가 그 pane 의 작업 폴더($WORKDIR)와 다르다" >&2; exit 2; }
  GIVEN_CWD="$WORKDIR"
  # 앞 작업이 안 끝났을 수 있다 — 미커밋 변경이 있으면 새 브랜치를 따지 않는다(앞 PR 이 열려 있으면 같은 브랜치에 이어 쓴다)
  if [ -n "$NEW_BRANCH" ]; then
    [ -z "$(git -C "$WORKDIR" status --porcelain 2>/dev/null)" ] || { echo "그 워크트리에 미커밋 변경이 있어 새 브랜치를 따지 않는다 — 앞 작업을 먼저 끝낸다" >&2; exit 1; }
    PR_BASE="$(python3 - "$ATHENA_DIR" "$AGENT" <<'PYEOF'
import sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import load
cfg = load(sys.argv[1]); agent = sys.argv[2]
for repo in cfg['repos']:
    if agent in (repo.get('agents') or []) or agent == repo.get('packagesAgent') or any(app.get('agent') == agent for app in (repo.get('apps') or {}).values()):
        if repo.get('direct'): break
        print(repo.get('prBase') or repo.get('branch') or ''); break
PYEOF
)"
    [ -n "$PR_BASE" ] || { echo "이 레포의 prBase 를 모르거나 main 직접 레포라 새 브랜치를 따지 않는다" >&2; exit 1; }
    # 메인 체크아웃이면 따지 않는다 — 메인 체크아웃이 작업 브랜치로 바뀌고 commit.sh 가 커밋을 거부한다(2026-11-02 pm5). main 직접 레포는 위에서 이미 멈춘다
    MAIN_CHECKOUT="$(printf '%s' "$PICKED" | python3 -c 'import sys,json; print(json.load(sys.stdin).get("mainCheckout", True))')"
    [ "$MAIN_CHECKOUT" = False ] || { echo "그 pane 의 작업 폴더($WORKDIR)가 레포 메인 체크아웃이라 새 브랜치를 따지 않는다 — new-branch.sh 로 워크트리를 만들고 새 pane 으로 띄운다" >&2; exit 1; }
    git -C "$WORKDIR" fetch origin "$PR_BASE" >/dev/null 2>&1 || { echo "origin/$PR_BASE 를 가져오지 못했다" >&2; exit 1; }
    git -C "$WORKDIR" switch -c "$NEW_BRANCH" "origin/$PR_BASE" >/dev/null 2>&1 || { echo "새 브랜치($NEW_BRANCH)를 만들지 못했다(이미 있는 이름이거나 워크트리 상태 확인)" >&2; exit 1; }
  fi
  BRANCH_NOW="$(git -C "$WORKDIR" rev-parse --abbrev-ref HEAD 2>/dev/null)"
  # pane 에는 처음 띄울 때의 긴 지시(커밋 · 리뷰 · 보고 규칙)가 이미 있다 — 새 계획서만 짧게 알린다. 줄바꿈 없이 한 줄(Enter 한 번에 한 지시)
  REUSE_MSG="[아테나${LEAD_PANE:+ $LEAD_PANE} → $AGENT] 새 요청 — 새 계획서: $ATHENA_DIR/$PLAN . ${ORIGINAL_LINE:+$ORIGINAL_LINE }앞 계획서와 별개다: 먼저 읽고 Checkpoint 의 Next 부터, Status·Progress·결과는 이 계획서에 쓰고(Validation 은 검증 스크립트가 이 계획서에 적는다) commit.sh · ship.sh 의 --plan 도 이 계획서다(앞 계획서는 더 고치지 않는다). 작업 폴더 $WORKDIR · 브랜치 ${BRANCH_NOW:-?}. 시작 전에 Status 를 in_progress 로. 커밋 · 보고 규칙은 처음 받은 지시 그대로, 올리는 방식은 지금 설정 기준으로 아래가 먼저다(처음 지시의 PR 설명과 다르면 이쪽). ${AUTO_SHIP_RULE:-$SHIP_LINE. }${REVIEW_RULE}${GATE_RULE:-}${RECENT_FIX:+$RECENT_FIX }"
  if [ -n "$RAW_PROMPT" ]; then REUSE_MSG="${REUSE_MSG}요청: $RAW_PROMPT"; else REUSE_MSG="${REUSE_MSG}계획서 '## 지시' 절이 요청이다 — 비어 있으면 사용자 요청을 기다린다."; fi
  # 한 줄로 — 줄바꿈이 있으면 Enter 로 여러 번 나뉘어 들어간다
  REUSE_MSG="$(printf '%s' "$REUSE_MSG" | tr '\n' ' ')"
  # 묶음 갱신을 먼저 — 지시를 보내면 pane-session.py 훅이 곧바로 돌아 기록을 읽는다(같은 잠금 · scripts/lib/reuse_link.py).
  # pane 기록의 계획서를 새 계획서로(훅이 처음 환경 값으로 덮지 않게 envPlan 을 남긴다). 보내기가 실패하면 되돌린다
  OLD_PLAN="$(python3 - "$ATHENA_DIR" "$PANE" <<'PYEOF'
import json, pathlib, sys
pack_data = pathlib.Path(sys.argv[1]) / '.pack-data'
path = pack_data.resolve() / 'state' / 'pane-sessions' / f'{sys.argv[2]}.json' if pack_data.is_symlink() else None
try:
    print(json.loads(path.read_text(encoding='utf-8')).get('plan') or '')
except Exception:
    print('')
PYEOF
)"
  UNDO="$(python3 "$ATHENA_DIR/scripts/lib/reuse_link.py" link "$ATHENA_DIR" "$PANE" "$PLAN")" || { echo "pane 기록을 새 계획서로 잇지 못해 보내지 않는다" >&2; exit 1; }
  # --wait-start — 받은 pane 이 새 차례를 시작했는지까지 이 명령이 확인한다(끝줄 "시작 확인:" · 따로 sleep · pane read 하지 않게)
  # 아테나 pane 이 불렀을 때만 기다린다 — 현황판 · pr-auto 는 이 스크립트에 30~60초 한도를 건다
  if ! START_STATE="$("$SCREEN" pane send-text "$PANE" "$REUSE_MSG" --enter ${LEAD_PANE:+--wait-start})"; then
    python3 "$ATHENA_DIR/scripts/lib/reuse_link.py" rollback "$ATHENA_DIR" "$PANE" "$UNDO" || true
    echo "pane $PANE 에 보내지 못했다(pane 기록은 되돌렸다)" >&2; exit 1
  fi
  # 앞 계획서 Work ref 에서 '· pane <id> (<에이전트>)' 꼬리를 뗀다 — 지운 줄은 pane 이 안 적힌 줄이 돼 다시 묶이지 않는다
  if [ -n "$OLD_PLAN" ] && [ "$OLD_PLAN" != "$PLAN" ] && [ -f "$ATHENA_DIR/$OLD_PLAN" ]; then
    python3 - "$ATHENA_DIR" "$PANE" "$AGENT" "$OLD_PLAN" <<'PYEOF'
import pathlib, re, sys
athena, pane, agent, old_plan = sys.argv[1:5]
sys.path.insert(0, athena + '/scripts/lib'); from plan_update import update_plan
update_plan(str(pathlib.Path(athena) / old_plan), lambda text: re.sub(rf' · pane {re.escape(pane)} \({re.escape(agent)}\)', '', text))
PYEOF
  fi
fi
# pane 이름에 실제 브랜치를 적는다. 나란히 놓였을 때 어느 작업인지 이름만 보고 알아야 한다.
# 워크트리 폴더명이 아니라 git 이 말하는 브랜치를 쓴다 — 메인 체크아웃에서 열면
# 폴더명은 레포 이름이라 아무것도 알려주지 않는다.
# 브랜치는 **에이전트가 만질 레포**에서 읽는다.
# --cwd 를 주지 않으면 cwd 가 hermes 루트라, 거기서 읽으면 hermes 의 브랜치가 나온다(엉뚱하다).
# verify 스크립트가 hermes 루트 기준이라 cwd 자체는 그대로 두고 읽는 곳만 바꾼다.
BRANCH_FROM="${GIVEN_CWD:-${REPO_DIR:-$WORKDIR}}"
BRANCH_NAME="$(git -C "$BRANCH_FROM" rev-parse --abbrev-ref HEAD 2>/dev/null)"
PANE_TITLE="🤖 $AGENT"
[ "$ROLE" = reviewer ] && PANE_TITLE="🤖 reviewer"
[ "$AGENT" = security-reviewer ] && PANE_TITLE="🤖 security-reviewer"
[ -n "$BRANCH_NAME" ] && [ "$BRANCH_NAME" != "HEAD" ] && PANE_TITLE="$PANE_TITLE · $BRANCH_NAME"
# 역할 에이전트(아이템 칸에 뜬다 — 위 SERVER_AGENT 가 아이템 이름)는 브랜치 대신 논의 주제(계획서 제목 · 없으면 아이템 이름) — 사이드바 왼쪽 글 · 오른쪽은 역할
if [ -n "$ROLE_SESSION" ]; then
  PANE_TITLE="$(python3 "$ATHENA_DIR/scripts/hooks/item-workspace.py" --title "$AGENT" "$ATHENA_DIR/$PLAN" "$SERVER_AGENT" 2>/dev/null || echo "$PANE_TITLE")"
fi
"$SCREEN" pane rename "$PANE" "$PANE_TITLE" >/dev/null 2>&1 || true

# 계획서 Work ref 에 어디서 누가 도는지 적는다 — 현황판이 이 pane 을 카드에 붙인다
# 아테나 pane 에서 띄웠으면 그 pane 도 한 번만 적는다(- Lead pane:) — 앱의 아테나 pane [상세] 가 이 pane 이 맡긴 일을 모은다
# 보안 검토 줄의 레포 — review-result.sh 와 같은 방법(메인 체크아웃 폴더 · repos/ 링크 이름이 있으면 그것) · 줄 교체 · pr-auto 의 기다림이 레포 + 브랜치로 가른다
SEC_REPO=""
if [ "$AGENT" = security-reviewer ]; then
  SEC_MAIN="$(git -C "$BRANCH_FROM" worktree list --porcelain 2>/dev/null | awk '/^worktree /{sub(/^worktree /, ""); print; exit}')"
  SEC_MAIN="$(cd "$SEC_MAIN" 2>/dev/null && pwd -P)"
  SEC_REPO="$(basename "${SEC_MAIN:-$BRANCH_FROM}")"
  for link in "$ATHENA_DIR"/repos/*; do [ -n "$SEC_MAIN" ] && [ "$(cd "$link" 2>/dev/null && pwd -P)" = "$SEC_MAIN" ] && SEC_REPO="$(basename "$link")"; done
fi
# 역할 에이전트면 아이템도 적는다(임시 이름은 빼고 — 그건 맥락 문서를 쓸 때 item-workspace.py 가)
ROLE_ITEM=""
if [ -n "$ROLE_SESSION" ] && [[ ! "$SERVER_AGENT" =~ ^new-item(-[0-9a-f]{6})?$ ]]; then ROLE_ITEM="$SERVER_AGENT"; fi
ATHENA_DIR="$ATHENA_DIR" SEC_REPO="$SEC_REPO" ROLE_ITEM="$ROLE_ITEM" ROLE_SESSION="$ROLE_SESSION" python3 - "$ATHENA_DIR/$PLAN" "$WORKDIR" "${BRANCH_NAME:-?}" "$PANE" "$AGENT" "$LEAD_PANE" "$ROLE" "$LEAD_SESSION" <<'PYEOF'
import os, sys, re
sys.path.insert(0, os.environ['ATHENA_DIR'] + '/scripts/lib'); from plan_update import update_plan, with_plan_item
plan, cwd, branch, pane, agent, lead, role, lead_session = sys.argv[1:9]
def record(text):
    text = record_ref(text)
    if os.environ.get('ROLE_ITEM'):
        text = with_plan_item(text, agent, os.environ['ROLE_ITEM'], os.environ['ROLE_SESSION'])
    if lead and role != 'reviewer':
        if not re.search(r'^- Lead pane:', text, re.M):
            text = re.sub(r'^(- Work ref:.*)$', lambda match: f'- Lead pane: {lead}\n' + match.group(1), text, count=1, flags=re.M)
        else:
            # 다시 맡길 때 아테나 pane 이 바뀌었으면 지금 값으로(같으면 그대로)
            text = re.sub(r'^- Lead pane:.*$', lambda match: f'- Lead pane: {lead}', text, count=1, flags=re.M)
        text = re.sub(r'^- Lead session:.*\n?', '', text, flags=re.M)
        if lead_session:
            text = re.sub(r'^(- Lead pane:.*)$', lambda match: match.group(1) + f'\n- Lead session: {lead_session}', text, count=1, flags=re.M)
    return text
def record_ref(text):
    if role == 'reviewer' and agent == 'security-reviewer':
        # 보안 검토는 reviewer 의 Review 줄과 따로 — review-wait.sh · ship.sh 가 읽는 Review 줄을 덮지 않는다(pr-auto.mjs 가 이 줄로 결과를 기다린다)
        stamp = __import__('datetime').datetime.now().strftime('%Y-%m-%d %H:%M')
        repo = os.environ.get('SEC_REPO') or '?'
        line = f"- Security review: {cwd} · 📦 {repo} · 🌿 {branch} · pane {pane} (security-reviewer) · 띄움 {stamp}"
        # 같은 레포 · 브랜치 줄만 바꾼다(다른 레포의 같은 이름 브랜치 줄은 그대로)
        same = re.compile(rf'^- Security review:.*📦 {re.escape(repo)} · 🌿 {re.escape(branch)} .*$', re.M)
        if same.search(text):
            text = same.sub(lambda match: line, text, count=1)
        else:
            anchor = re.search(r'^- (Review|Work ref):.*$', text, re.M)
            text = text[:anchor.end()] + '\n' + line + text[anchor.end():] if anchor else text
    elif role == 'reviewer':
        # 리뷰는 구현한 쪽의 Work ref 를 덮어쓰지 않는다 — 따로 Review 줄에 적는다(현황판이 이 pane 도 카드에 붙인다)
        # 띄운 시각 — review-wait.sh 가 "이 시각 뒤에 적힌 결론" 을 찾는다(기다리기를 늦게 시작해도 이미 끝난 결론을 놓치지 않게)
        stamp = __import__('datetime').datetime.now().strftime('%Y-%m-%d %H:%M')
        line = f"- Review: {cwd} · 🌿 {branch} · pane {pane} (reviewer) · 띄움 {stamp}"
        if re.search(r'^- Review:', text, re.M):
            text = re.sub(r'^- Review:.*$', line, text, count=1, flags=re.M)
        elif re.search(r'^- Work ref:.*$', text, re.M):
            text = re.sub(r'^(- Work ref:.*)$', lambda match: match.group(1) + '\n' + line, text, count=1, flags=re.M)
    else:
        line = f"- Work ref: {cwd} · 🌿 {branch} · pane {pane} ({agent})"
        # 에이전트마다 한 줄 — 여러 레포 계획서에서 두 번째 에이전트가 첫 에이전트의 워크트리·pane 을 덮지 않게.
        # 같은 에이전트 줄이 있으면 바꾸고, 없으면 아직 pane 이 안 적힌 자리(템플릿 줄)를 채우고, 그것도 없으면 마지막 Work ref 아래에 더한다
        refs = list(re.finditer(r'^- Work ref:.*$', text, re.M))
        mine = next((ref for ref in refs if ref.group(0).endswith(f'({agent})')), None)
        blank = next((ref for ref in refs if not re.search(r'\bpane \S+ \([\w-]+\)$', ref.group(0))), None)
        target = mine or blank
        if target:
            text = text[:target.start()] + line + text[target.end():]
        elif refs:
            text = text[:refs[-1].end()] + '\n' + line + text[refs[-1].end():]
    return text
update_plan(plan, record)
PYEOF

# 지시문 크기 — 토큰을 줄인 효과를 숫자로 본다(docs/events.md · 실패해도 띄우기는 그대로). 이어 보내기는 보낸 글, 이어 열기는 0
node "$ATHENA_DIR/scripts/lib/events.mjs" delegate plan="$PLAN" agent="$AGENT" engine="$ENGINE" role="$ROLE" pane="$PANE" \
  promptChars="$(printf '%s' "${REUSE_MSG:-$PROMPT}" | char_count)" contextChars="${CONTEXT_CHARS:-0}" >/dev/null 2>&1 || true

# 레포 규칙 문서 안내는 pane 줄보다 앞에 — pane 줄은 "<pane>  (" 모양으로 찾는다(현황판 · pr-auto)
# 작은 수정을 Sonnet 이 아닌 pane 에 이어 보냈으면 알린다(막지 않는다) — 모델은 그 pane 대화 기록의 마지막 답에서 읽고, 모르면 아무 말도 안 한다
if [ "$SIZE" = small ] && [ -n "$REUSE_PANE" ]; then
  PANE_MODEL="$(python3 "$ATHENA_DIR/scripts/lib/pane_model.py" "$ATHENA_DIR" "$PANE" 2>/dev/null)" || PANE_MODEL=""
  case "$PANE_MODEL" in ''|*sonnet*) ;; *) echo "   ⚠ 작은 수정인데 이 pane 은 $PANE_MODEL 로 돈다 — 다음 작은 수정은 새 pane 에 --size small 로 띄우면 Sonnet 이다" ;; esac
fi
if [ -n "${RULE_DOC_NOTES:-}" ]; then printf '%s\n' "$RULE_DOC_NOTES"; fi
# 시작 확인 — 새 pane 은 첫 지시로 차례가 생길 때까지, 이어 보내기는 위에서 이미 기다렸다(scripts/lib/screen.py wait_start).
# 아테나가 보낸 뒤 sleep · pane read 로 따로 확인하지 않게 한 줄로 알린다. 확인하지 못해도 띄우기는 그대로
# 아테나 pane 이 불렀을 때만(현황판 · pr-auto · 에이전트 pane 의 reviewer 띄우기는 기다리지 않는다). 새 claude 는 뜨는 데 시간이 걸려 30초까지
# 현황판은 아테나 pane 에서 띄웠어도 ATHENA_NO_WAIT_START=1 로 부른다(현황판 30초 한도와 겹치지 않게 · board/server.mjs DELEGATE_OPTIONS)
# pane 줄보다 앞에 찍는다
if [ -z "${START_STATE:-}" ] && [ -n "$LEAD_PANE" ] && [ "${ATHENA_NO_WAIT_START:-}" != 1 ]; then
  START_STATE="$("$SCREEN" pane wait-start "$PANE" --timeout "$(( ${ATHENA_WAIT_START_SECONDS:-30} * 1000 ))" 2>/dev/null)" || START_STATE=""
fi
# 셸 시작 때의 질문이 실행 줄을 먹었으면(닫히지 않은 따옴표 quote> · 아직 답을 기다리는 [Y/n]) 실행기는 돈 적이 없다 — 한 번만 다시 넣는다.
# 새 pane(RUNNER 가 있음)이 시작하지 못했을 때, 그리고 시작을 기다리지 않는 새 workspace 에서만 본다
if [ -f "${RUNNER:-}" ] && { [ "${START_STATE:-}" = idle ] || { [ -z "${START_STATE:-}" ] && [ -n "${NEW_WS_PANE:-}" ]; }; }; then
  # 방금 연 workspace 는 셸이 아직 뜨는 중이라 질문이 늦게 나온다 — 실행기가 돌거나 질문이 보일 때까지 다시 읽는다(현황판 30초 한도보다 짧게).
  # idle 은 위에서 이미 기다렸으니 한 번만
  STUCK=""
  STUCK_UNTIL=$SECONDS
  [ -n "${START_STATE:-}" ] || STUCK_UNTIL=$(( SECONDS + ${ATHENA_SHELL_START_SECONDS:-10} ))
  while [ -f "$RUNNER" ] && [ ! -f "$RUNNER.started" ]; do
    LAST_LINE="$("$SCREEN" pane read "$PANE" --lines 10 2>/dev/null | sed 's/[[:space:]]*$//' | grep -v '^$' | tail -1)"
    case "$LAST_LINE" in
      *'quote>') STUCK=1; "$SCREEN" pane send-keys "$PANE" C-c >/dev/null 2>&1 || true ;;
      *'[Y/n]') STUCK=1; "$SCREEN" pane send-text "$PANE" n >/dev/null 2>&1 || true ;;   # C-c 는 읽던 .zshrc 까지 끊는다
    esac
    if [ -n "$STUCK" ] || [ "$SECONDS" -ge "$STUCK_UNTIL" ]; then break; fi
    sleep 1
  done
  if [ -n "$STUCK" ]; then
    echo "   ⚠ 셸 시작 질문(oh-my-zsh 업데이트 등)이 실행 명령을 먹어 한 번 다시 넣었다"
    sleep 1
    if ! "$SCREEN" pane run "$PANE" "$(shell_line "$RUNNER")" >/dev/null; then
      START_STATE="실패 — 다시 넣지 못했다"
    elif [ -n "${START_STATE:-}" ]; then
      START_STATE="$("$SCREEN" pane wait-start "$PANE" --timeout "$(( ${ATHENA_WAIT_START_SECONDS:-30} * 1000 ))" 2>/dev/null)" || START_STATE=""
    fi
  fi
fi
[ -z "${START_STATE:-}" ] || echo "   시작 확인: $START_STATE"
echo "$SHIP_LINE"
echo "$PANE  ($AGENT — 계획서 $PLAN · $PLACEMENT · cwd: $WORKDIR)"
# reviewer 결론은 pane 이 아니라 계획서 줄로 기다린다 — 끝난 reviewer pane 은 1분 뒤 저절로 닫힌다(review-result.sh)
if [ "$ROLE" = reviewer ] && [ "$AGENT" != security-reviewer ]; then echo "   결론 기다리기: $ATHENA_DIR/scripts/review-wait.sh --plan $PLAN --dir $WORKDIR"; fi

# 위험한 수정이면 security-reviewer 도 옆에(사용자 결정 2026-11-08) — reviewer 를 띄울 때 그 트리의 prBase...HEAD 와 커밋 전 변경을 본다(scripts/security-gate.mjs risk).
# 기준은 명령 실행 · 파일 쓰기 · 로그인/권한 · 비밀값 · 외부 입력 · 서버 접속(lib/pr-auto.mjs securityRiskVerdict). 아니면 "보안 검토해줘" 할 때만(delegate.sh security-reviewer …)
# ATHENA_SECURITY_AUTO=0 이면 끈다(시험 · 사람이 따로 띄울 때). 띄우지 못해도 reviewer 는 그대로
if [ "$AGENT" = reviewer ] && [ "${ATHENA_SECURITY_AUTO:-1}" != 0 ] && [ -f "$ATHENA_DIR/.claude/agents/security-reviewer.md" ] && git -C "$WORKDIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  SECURITY_BASE="$(python3 - "$ATHENA_DIR" "$WORKDIR" <<'PYEOF'
import os, subprocess, sys
sys.path.insert(0, sys.argv[1] + '/scripts/lib'); from athena_config import load
listing = subprocess.run(['git', '-C', sys.argv[2], 'worktree', 'list', '--porcelain'], capture_output=True, text=True).stdout
main = next((row[len('worktree '):] for row in listing.splitlines() if row.startswith('worktree ')), '')
main = os.path.realpath(main) if main else ''
for repo in load(sys.argv[1])['repos']:
    if main and os.path.realpath(os.path.join(sys.argv[1], 'repos', repo['name'])) == main:
        print(repo.get('prBase') or repo.get('branch') or ''); break
PYEOF
)"
  if [ -n "$SECURITY_BASE" ] && SECURITY_WHY="$(node "$ATHENA_DIR/scripts/security-gate.mjs" risk --dir "$WORKDIR" --base "origin/$SECURITY_BASE")"; then
    echo "   🛡 위험한 수정($SECURITY_WHY) — security-reviewer 도 띄운다"
    # 자리는 방금 띄운 reviewer pane 옆 — --here(self)는 부른 쪽 pane 이라 reviewer 가 레포 workspace 에 떴어도 다른 칸(부른 아테나 · 옛 pane)으로 갔다(2026-11-25)
    ATHENA_SECURITY_AUTO=0 "$0" security-reviewer --cwd "$WORKDIR" --beside "$PANE" --plan "$PLAN" "보안 검토 — reviewer 와 함께 자동으로 띄웠다(위험한 수정: $SECURITY_WHY). 기준 origin/$SECURITY_BASE...HEAD 와 커밋 전 변경을 본다." \
      | sed 's/^/   /' || echo "⚠️ security-reviewer 를 띄우지 못했다 — 필요하면 $ATHENA_DIR/scripts/delegate.sh security-reviewer --cwd $WORKDIR --here --plan $PLAN" >&2
  fi
fi
