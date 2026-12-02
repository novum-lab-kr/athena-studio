# 디스패치 프로토콜

> 아테나가 에이전트를 띄우기(`scripts/delegate.sh`) **전에** 읽는다. 2026-10-29 늘 실리던 `.claude/rules/dispatch-protocol.md` 에서 옮겼다(뜻은 그대로 · 매번 지킬 요지는 `docs/team-lead.md` 3단계(Claude · Codex 공통)).

## 전제
**모든 디스패치는 계획서 하나에 묶인다.** 사용자가 정할 것이 있거나 여러 레포·담당을 맞춰야 하면 정식 계획서(md + html 결정 콘솔, 결정은 콘솔의 [이대로 진행] 으로 확정)를 승인받은 뒤, 아니면 경량 계획서(`plans/task/…`, `docs/plan-template-light.md`)로 — 경량판은 사용자 지시가 곧 승인이다. **계획서 없이 디스패치하는 예외는 없다.** `scripts/delegate.sh` 는 `--plan <경로>` 또는 `--plan new "<요약>"` 없이는 띄우지 않는다

## 디스패치 전에 — 작업 브랜치부터

`scripts/new-branch.sh <티켓> <대상...>` 으로 작업 브랜치·워크트리를 만들고 시작한다(절차 `docs/knowledge/common/git.md` "작업 브랜치 만들기"). 로컬 트리는 브랜치가 제각각이라 확인 없이 보내면 남의 작업 브랜치나 미커밋 변경 위에 얹힌다. base 는 `athena.config.json` 의 `prBase`(개발 브랜치)이고 문서 기준(`branch`, 운영 반영분)과 다르다.

기본이 **워크트리**(`.worktrees/<레포>/<슬러그>`)라 메인 체크아웃을 건드리지 않는다. 레포가 지저분해도 시작할 수 있고 여러 작업을 동시에 돌릴 수 있다. 만든 경로로 `scripts/delegate.sh <에이전트> --cwd <워크트리> --plan <계획서>` 한다. **건너뛴 레포에는 디스패치하지 않는다.**

## 방식
**배치**: workspace = 레포 / 그 안의 **한 탭에 pane 을 나란히**.

- 담당 레포의 workspace 를 `label` 로 찾아 없으면 만든다. 그 workspace 의 활성 탭에 pane 을 덧붙인다
- **워크트리마다 탭을 가르지 않는다.** 한 화면에서 동시 작업 상황이 다 보이는 쪽이 낫다
- 각 pane 은 `🤖 <에이전트> · <브랜치>` 로 이름이 붙는다. 브랜치는 **에이전트가 만질 레포**에서 읽으므로 나란히 놓여도 어느 작업인지 이름만 보고 안다
- 담당 레포가 없는 에이전트(`reviewer`)나 단발 조사는 `--here` 로 지금 탭에서 쪼갠다. 워크트리 작업을 리뷰할 때는 `scripts/delegate.sh reviewer --cwd <워크트리> --here --plan <리뷰할 계획서>` — 그래야 검증 스크립트가 워크트리를 본다
- **레포를 넘는 작업은 순차로 보낸다.** 공유 패키지를 먼저 끝내고 그 결과를 소비 레포 에이전트에 넘긴다. 두 workspace 를 동시에 띄우지 않는다
- 어느 workspace·탭에 띄웠는지 사용자에게 한 줄 알린다

**기본은 보이는 pane**: `scripts/delegate.sh <에이전트명> --plan <계획서>` 으로 화면(Athena Studio) pane 에 주 도구의 세션(Claude `claude --agent <이름>` · Codex 별도 프로필)을 띄운다(사용자가 진행 과정을 볼 수 있다). **프롬프트 없이 열어 그 pane 안에서 작업을 지시하는 것이 기본**이다 — 대화를 이어가며 범위를 좁힐 수 있다. 다만 계획서 `## 지시` 절이 이미 채워져 있으면(`new-plan.mjs --prompt-file` 등 — 빈 틀 `(지시문 없음 …)` · 정식 틀 `YYYY-MM-DD` 는 빈 것으로 본다) 프롬프트가 없어도 기다리지 않고 그 지시대로 곧바로 진행한다. 한 번에 끝나는 조사라면 두 번째 인자로 프롬프트를 실어 보낸다. 워크트리에서 작업하면 `--cwd <경로>`. 여러 에이전트를 병렬로 보낼 때는 pane 을 여러 개 연다. 결과는 `scripts/screen pane read <id> --lines <N>`(끝 N줄 · 기본 200) 으로 필요한 만큼 읽고, 완료 대기는 `scripts/screen pane wait-output <id> --match <글자>` 또는 사용자에게 알린다. **reviewer 결론은 pane 이 아니라 `scripts/review-wait.sh --plan <계획서> --dir <트리>` 로 기다린다** — reviewer 를 띄운 직후 부르면 계획서의 `- Review result:` 줄이 새로 적힐 때 그 줄을 출력하고 끝난다(끝난 reviewer pane 은 1분 뒤 저절로 닫히고, 그 줄은 새로 더해지지 않고 바꿔 써진다 — pane 화면·줄 수를 기다리는 반복을 직접 짜지 않는다)(pane 은 화면 계층 `scripts/screen` 으로만 다룬다 — 데몬 CLI 를 직접 부르지 않는다).

reviewer 닫기 감시는 명령 실행 그룹과 별도 세션으로 띄운다(`review-result.sh` → `scripts/lib/reviewer-autoclose.sh`). Claude·Codex 모두 5초마다 상태를 보고, 60초 연속 `idle`이면 닫는다. `working`·`waiting`이면 시간을 다시 세고, 30분 동안 쉬지 않으면 감시를 끝낸다.

부득이 Agent 도구(백그라운드, `subagent_type`)를 쓸 때는 `scripts/monitor-pane.sh`(사용자는 `/monitor`) 를 부른다. Athena Studio 화면이면 pane 을 띄우지 않는다(앱 아래 AGENT MONITOR 칸이 실시간 로그를 보여 준다 — 알릴 pane 도 없다). 화면 밖이면 직접 실행할 명령을 알려 준다.

레포 → `subagent_type` 표는 팩 `pack/ROUTING.md` "에이전트"(기계 정본 `pack.json` repos[].agents · 모노레포 apps[].agent · packagesAgent). 교차 리뷰(읽기 전용)는 `reviewer`.

모노레포(`kind: monorepo`)는 한 레포지만 앱마다 에이전트가 다르다. 같은 레포의 두 앱을 동시에 디스패치할 때는 **서로 다른 파일만 만지는지**(공통 `packages/**` 는 packagesAgent 단독, 앱 작업용 루트 `package.json`·lockfile 은 그 앱 에이전트 — 앱마다 브랜치·워크트리가 다르면 겹치지 않는다. 한 워크트리에 두 앱이면 루트는 한 에이전트만) 계획서에서 확인한 뒤 병렬로 보낸다. 발행 패키지 레포(`kind: packages`) 변경이 소비 레포 작업과 함께 필요하면 그 담당을 **먼저** 끝내고 버전·스냅샷 태그를 소비 측 에이전트에 넘긴다(회사별 세부 순서는 팩 `ROUTING.md` "순서 규칙"). 백엔드와 프론트가 함께 바뀌면 `*-be` 를 **먼저** 끝내고 그 보고의 "계약 변경"(엔드포인트·필드·하위 호환)을 프론트 에이전트에 넘긴다.

서로 독립적인 서비스 작업은 **한 응답에서 동시에 호출**해 병렬로 돌린다. 무거운 명령(install·build·dev·tsc·test)은 에이전트가 `scripts/heavy.sh` 로 한 대에 3개까지만 돌리므로(AGENTS.md 5절) 병렬로 띄워도 된다 — 아테나가 직접 무거운 명령을 돌릴 때도 같다.

## 모델 — 진짜 단순한 수정만 `--model sonnet`

모델은 팩 `models` · 프로필 `model:` 로 정해진다(`docs/pack.md` "pack.json"). 모델은 선택한 엔진의 값을 따른다. Claude 경량 작업의 기본은 Opus 5.5 다. 아테나는 **Claude 엔진의 진짜 단순한 수정일 때만** `scripts/delegate.sh <에이전트> --cwd <워크트리> --plan <계획서> --model sonnet` 으로 띄운다.

- **진짜 단순한 수정** = 문구 · 스타일 국소 수정이나 그와 같은 크기의 일로, 로직 · 데이터 · 권한 · 외부 계약에 닿지 않고 원인 조사가 필요 없는 것. 애매하면 붙이지 않는다
- `--model` 은 이번 한 번 띄울 때만 쓰고 팩 값 · 프로필보다 먼저다. 이름이 이상하면 띄우지 않는다
- `--model` 은 고른 엔진으로만 간다 — 엔진이 Codex 인데 Claude 모델 이름(`sonnet` · `opus` · `haiku` · `fable` · `best` · `opusplan` · `…[1m]` · `claude-…`)이면 띄우지 않는다(Codex 첫 턴이 모델 없음으로 실패한다). Claude 로 띄우려면 `--engine claude`
- `--reuse-pane` 과 같이 쓰면 거부한다 — 떠 있는 pane 의 모델은 바뀌지 않는다. Sonnet 으로 맡기려면 새 pane 으로 띄운다

## 이어 보내기 — 쉬는 같은 레포 pane 이 있으면 새로 띄우지 않는다

작은 수정마다 계획서 · 브랜치 · pane 을 새로 띄우면 토큰이 많이 든다(2026-10-30 홈페이지 수정). 디스패치 전에 한 번 확인한다.

```bash
node scripts/reuse-pane.mjs --agent <에이전트>   # 쓸 수 있으면 {"pane","cwd","branch","mainCheckout"} · 없으면 이유(stderr)와 exit 1
```
고르는 기준은 모두 맞아야 한다 — 이름표가 `🤖 <에이전트>`(에이전트는 레포마다 하나라 같은 레포) · `agent_status` idle · 사용자가 보고 있지 않음(focused 아님) · 화면 끝에 질문·고르기 창이 없음(선택 창은 `waiting`이며 재사용하지 않는다. 화면도 읽어 확인한다) · 화면을 읽을 수 있음. 하나라도 모르면 지금처럼 새로 띄운다. `cwd` 는 pane 이 실제로 일하는 폴더 — 화면 목록의 `foreground_cwd`(앞쪽 프로세스 폴더)이고 없을 때만 `cwd`(처음 연 폴더)다. 레포 workspace 를 새로 만들 때 쓰는 첫 pane 은 처음 연 폴더가 메인 체크아웃이고 실행기가 워크트리로 `cd` 하기 때문이다(2026-11-02 — `cwd` 만 보고 메인 체크아웃에 새 브랜치를 땄다).

- **보내기**: `scripts/delegate.sh <에이전트> --plan <새 계획서> --reuse-pane <pane> ["<요청>"]`. 새 pane · 실행기를 만들지 않고 짧은 지시(새 계획서 경로 · 리뷰 규칙 · 요청)를 그 pane 에 한 줄로 넣는다. 처음 받은 긴 지시(커밋 · PR · 보고 규칙)는 그 pane 에 이미 있다. 보내기 직전에 `reuse-pane.mjs` 를 다시 돌려 같은 pane 이 아니면 보내지 않는다
- **브랜치**: 앞 PR 이 아직 열려 있으면 같은 브랜치에 이어 쓴다(`--new-branch` 없음). 머지됐으면 `--new-branch <이름>` — 같은 워크트리에서 `git switch -c <이름> origin/<prBase>`. 미커밋 변경이 있으면 거부한다(앞 작업을 먼저 끝낸다). 그 작업 폴더가 레포 메인 체크아웃이어도 거부한다(`mainCheckout` — 워크트리를 만들어 새 pane 으로). main 직접 레포는 새 브랜치를 따지 않는다
- **계획서**: 같은 작업의 추가 요청이면 그 계획서에 이어 쌓는다(새로 만들지 않고 pane 에 그냥 보낸다). 다른 작업이면 새 경량 계획서를 만들어 `--reuse-pane` 으로
- **묶음**: 보낼 때 delegate.sh 가 ① 새 계획서 Work ref · Lead pane 을 적고 ② pane 기록(`state/pane-sessions/<pane>.json`)의 `plan` 을 새 계획서로 바꾸고 처음 환경 값을 `envPlan` 에 남기며(훅 `pane-session.py` 가 매 메시지마다 처음 환경 값으로 되돌리지 않는다) ③ 앞 계획서 Work ref 에서 `· pane <id> (<에이전트>)` 를 뗀다. 그래서 끝난 앞 계획서가 이 pane 이 일한다고 다시 진행 중으로 돌아가지 않는다. 자동 완료는 pane 상태를 보지 않고 PR · Progress 로 판정하니, **열린 PR 을 같은 브랜치로 이어 쓰는 두 계획서**는 한쪽이 먼저 끝나지 않게 Progress 를 같이 본다
- reviewer 는 이어 보내지 않는다(리뷰마다 새 pane). 시험 `test/reuse-pane-test.sh`

## 프롬프트 필수 포함 사항
- 지시문은 정해진 칸(요청 · 할 것 · 보존 · 조건 · 안 할 것 · handoff 전 · 후 — 멈춤 · 받은 뒤)으로 — `docs/plan-template-light.md` "지시 칸". `delegate.sh` 가 띄우기 전에 `scripts/plan-check.mjs` 로 검사해 경고를 보여 준다(막지 않는다)
- 승인된 계획서 경로 (`plans/유형/YYYYMMDD-제목.md`)
- 해당 에이전트가 담당할 작업 범위 (계획서의 작업 배분표 중 자기 행)
- 관련 파일 경로 (파악된 경우)
- 사용하는 API 엔드포인트·응답 타입 (신규/변경이 있으면 spec 그대로)
- 다른 서비스 작업과의 연관성 (공통 UI 패턴 맞추기 등)
- 디스패치 결과 끝에 **현재 올리는 방식 한 줄**(`올리는 방식: …` — Actions 로 넘기기 · 바로 머지 · 저절로 draft PR · main 직접 · 사용자가 말할 때만)이 나온다. 팩 설정을 매번 읽어 만들고 문서에 값을 복사하지 않는다. `--reuse-pane` 전송문에도 같은 최신 규칙이 실린다(처음 지시의 PR 설명과 다르면 지금 설정이 먼저) — PR 끔 레포의 일반 PR 은 `ship.sh` 가 막으니 "PR 올려줘" 일 때만 `--user-pr`
- "커밋은 사용자 요청 시 `scripts/commit.sh` 로만·push/PR 은 요청 시 `scripts/ship.sh` 로만(레포 하나짜리)", "담당 레포 밖 수정 금지" 리마인드

### 지시문은 되풀이하지 않는다 (`delegate.sh` `PLAN_HEADER`)
`delegate.sh` 가 지시 맨 앞에 박는 머리말은 **스크립트 경로 · 절차 · 5절 원칙**만 싣는다 — 계획서 읽기 · Progress/결과 채우기(Validation · 커밋 뒤 Status 는 스크립트 몫) · `commit.sh` · `ship.sh` 명령줄 · 자동 리뷰 예외 · 결정 콘솔은 `docs/workflow.md` 4절 · 보내기 실패는 `docs/requests.md` 를 가리키는 한 줄 · "추측으로 구현하지 않는다" · "범위가 커지면 멈춘다" · "버그는 재현부터". AGENTS.md 5 · 6절(커밋 · push 직접 금지 · 보고 순서 · 시키지 않은 것 안 더함 · 비밀값 · `heavy.sh`)과 `.claude/rules/*.md` 는 `scripts/agent-context.py` 가 모든 위임 에이전트(reviewer 포함)에 싣는다(Claude `--append-system-prompt-file` · Codex `developer_instructions`) — 머리말에 같은 문장을 다시 넣지 않는다(2026-10-31 빠른 길 2 · 3단계에서 뺐다 · 지시문이 길면 에이전트가 앞부분을 놓친다). 경량 · 정식 구분 없이 같은 머리말. 바꾸면 `scripts/screen-check/check.sh --record` 로 golden(`delegate_outside` · `studio_delegate_outside`)을 다시 쓰고 diff 가 그 문장뿐인지 본다

## 결과 수신
- **끝 알림 — 기다리는 루프를 걸지 않는다.** 위임 에이전트(reviewer 포함 — 2026-11-08 결정 D2)가 한 차례(턴)를 끝내면 Stop 훅(`scripts/hooks/agent-done-notify.py`)이 계획서 Checkpoint 의 `- Lead pane:`(아테나 pane)에 `[<에이전트> → 아테나] 끝 · <pane> · 계획서 <경로> · Status <값> · PR #<번호> <상태>`(PR 은 있을 때만 · 상태는 알림을 만들 때 `gh pr view` 로 3초 안에 물은 실제 값 — 못 물으면 계획서 `- PR:` 줄 값에 "(기록 기준)") 한 줄을 입력한다. 머리는 `⏸ 멈춤`(마지막 답에 `⏸ 멈춤:` 줄) > `질문으로 멈춤`(마지막 답 끝이 물음표 · 그 차례에 고르기 질문을 [작업] 요청으로 올림 — 결정 D3) > `끝`. 백그라운드 명령이 아직 돌면 미루지 않고 줄 끝에 `(백그라운드 명령 N개 도는 중)` 을 붙여 보낸다(Codex 는 대화 기록에 그 표식이 없어 0개로 센다). 줄 끝에 마지막 답(보고)에서 뽑은 `— 요약: a / b / …`(절마다 첫 줄 · 5줄 · 480자 상한 · 중복 막기는 요약을 뺀 줄로)이 붙는다. `pane get` 의 `agent_status` 를 `until` 로 기다리는 루프는 일하는 중에 일찍 풀리거나 끝을 놓쳐 사용자가 물어야 알게 됐다 — 이 알림을 받으면 요약으로 다음 일을 하고, 요약이 없거나 모자라면 pane 화면보다 계획서 Checkpoint · 결과를 먼저 읽는다. 계획서에 Lead pane 이 없으면 알림은 조용히 건너뛰고, 담당 아테나 pane 이 닫혔으면 `lead-send.py` 가 떠 있는 아테나에게 넘기거나 모아 둔다(`docs/requests.md` "아테나에게 보내지 못했을 때")
- **조용한 끝 — 할 일이 없는 끝은 아테나를 깨우지 않는다**(2026-11-26 토큰 절감) — **레포 하나짜리 계획서**(계획서에 묶인 에이전트가 하나 — `- Agent:` 줄 · `## 작업 배분` 표 · `ship.sh` 와 같은 기준)의 **형식 맞는 끝**(머리가 `끝` · 요약 있음 · Status 가 blocked 아님)은 아테나 pane 에 넣지 않는다. 대신 차례 상태 파일에 `done_notice`(끝 줄 · 요약)를 남겨 ① 앱이 맥 알림 한 줄(요약 포함) ② 현황판 카드에 `🤖 <에이전트> 끝` 알약(요약은 툴팁 · 맥 알림이 꺼져 있어도 남는다) ③ 맡은 아테나의 **다음 사용자 메시지**에 "맡은 작업 중 끝난 것" 한 줄씩(입력 훅 `pane-session.py` · 계획서 `Lead pane` 이 그 아테나인 것만 · 아테나가 보기 전에 에이전트가 다음 일을 받아도 `done_missed` 로 남아 사라지지 않는다 · 그 에이전트 pane 이 닫혀도 아테나가 집기 전에는 차례 상태 파일을 지우지 않는다 · 담당 아테나 pane 이 닫혔으면 떠 있는 이 본체의 아테나 입력에 `[원래 담당 <pane> 닫힘]` 을 붙여 넣는다). `⏸ 멈춤` · `질문으로 멈춤` · 요약을 못 뽑은 끝 · Status blocked · reviewer 의 끝 · **여러 에이전트 계획서**의 끝 · 형식 없이 답을 기다리는 말(답이 필요 · 알려 주 · 확인 필요 · 진행할지 · 정해 주)이 든 끝 · 담당 아테나 pane 이 닫힌 끝(lead-send 가 떠 있는 아테나에게 넘긴다) · 현황판이 꺼져 있을 때의 끝(맥 알림 · 카드가 안 뜬다 — 현황판 포트에 붙어 본다) · 판정을 못 한 경우는 지금처럼 아테나 pane 으로 간다. 에이전트 pane 이 스스로 띄운 reviewer(`ATHENA_REVIEW_FROM_AGENT`)의 끝은 그 에이전트가 `review-wait.sh` 로 받으니 아테나에 넣지 않는다(멈춤 · 질문 · 높음 1 이상인 보안 검토의 끝은 넣는다). 할 일 없는 알림(머지됨 · 자동 완료 · pane 닫음)도 pane 에 넣지 않고 계획서에만 적는다(`- Auto merge:` · 자동 완료는 Status 설명 끝 `· 남은 빈 칸 N개` · `- Pane closed:`) — 일반 빈 칸을 남긴 자동 완료만 맡은 아테나의 다음 사용자 메시지에 `[현황판 → 아테나] 자동 완료 · 계획서 …` 한 줄이 붙는다
- **"끝났다" 는 차례 상태 파일 하나로** — 에이전트 훅이 `<팩 데이터>/state/agent-turn/<pane>.json` 에 working(입력 받음) · done(끝) · asking(고르기 질문을 요청으로 올림) · waiting-permission(권한 창) · 백그라운드 명령 수 · 질문 여부를 적는다(`scripts/lib/agent_turn.py` · Claude · Codex 모두). 데몬 `agent_status` 판정은 그대로 두고 이 파일을 읽는다. 선택 창 판정 글은 `scripts/lib/prompt-menu.json` 하나(+ 데몬 `waiting` 합집합)
- **아테나가 받았는지는 현황판이 지킨다(결정 D1 · D4)** — 넣은 끝 알림 · 전송을 확인하지 못한 글은 `state/lead-notices/<id>.json` 에 남고, 아테나 pane 의 입력 훅(`pane-session.py`)이 받은 입력에 그 글이 들어 있으면 받음으로 표시한다. 현황판(`scripts/board/turn-watch.mjs` · 15초마다)은 2분 동안 안 받은 알림을 그 계획서 Lead pane 에 한 번 더 넣고(Lead pane 이 닫혔으면 다른 pane 으로 바꾸지 않는다), 10분이 지나도 안 받으면 [작업] 요청을 연다(그 에이전트 pane 에 이미 열린 요청이 있거나 계획서가 done · cancelled 면 열지 않는다 · 받으면 거둔다). 일하는 중인 에이전트 pane 에 선택 창이 뜨면 `[<에이전트> → 아테나] 선택 창 · <pane> · 계획서 … · Status …` 한 줄도 창 하나에 한 번 넣는다. 지시 없이 띄운 pane 이 시작 안내 차례를 끝내고 5분 동안 입력이 없으면 `[<에이전트> → 아테나] 지시 없이 5분 대기 · <pane> · 계획서 … · Status …` 한 줄을 그 차례에 한 번 넣는다(다시 넣기 · 요청 없음 — 끝 알림이 간 첫 차례는 알리지 않는다). 현황판이 꺼져 있으면 첫 알림만 간다(다시 넣기 · 요청 없음 — pr-auto 와 같은 조건)
- **경계** — 에이전트 pane 의 끝 · 멈춤 · 질문은 현황판이 맡는다. 아테나는 pane 을 손으로 감시하지 않는다(`pane read` 반복 · `until` 루프 · 몇 분마다 들여다보기 금지). 현황판이 안 보는 바깥 일(Actions 릴리스 · 배포 · 외부 서비스 회복)은 아테나가 기다려도 된다
- 같은 줄은 사용자 입력이 새로 오기 전에는 다시 가지 않는다. **알림에 답해 에이전트에 글을 보낼 때는 `[아테나 → <에이전트>] [ack] 끝 알림 확인 — …` 로 시작한다** — 첫 줄의 `[ack]` 표식은 언어 설정과 무관하게 이 글자 그대로 쓴다. 그 입력으로 시작한 차례는 다시 알리지 않는다(알림만 오가는 왕복 방지). 새 일을 맡기는 글에는 `[ack]` · "끝 알림" 을 쓰지 않는다
- 에이전트가 그 차례 안에서 `lead-send.py` 로 직접 보고했으면 그 차례의 "끝" 줄은 따로 오지 않는다(한 차례에 두 번 깨우지 않기 — 그 보고가 받음 확인 대상이다). 보고 뒤 Status · PR · 머지 줄이 바뀌었거나 멈춤 · 질문으로 끝난 차례는 그대로 온다
- **에이전트 pane 은 대화가 커지면 묻지 않고 스스로 새로 시작한다**(2026-11-11 사용자 결정 — 묻는 것은 아테나만 · 리뷰어 빼고) — 곧 압축 알림을 받으면 단계 끝에 Checkpoint(Progress · Next · 미커밋 상태 · Blocked)를 갱신하고 `scripts/lead-fresh.py --plan <계획서>` 를 부른다. 쉬고 · 입력칸이 비고 · 선택 창이 없고 · 사용자가 그 pane 을 보고 있지 않을 때 대화를 비우고 아테나에 `📦 <pane> 새로 시작 — <계획서>` 한 줄(`lead-send.py --note` — 끝 알림 · 직접 보고로 치지 않아 다시 넣기 · 요청이 없다 · 답할 것 없음) 뒤 `<계획서> 이어서 — Checkpoint 부터 읽고 진행` 을 넣는다. 차례 상태 · pane 기록 · 묶음은 pane 기준이라 그대로 이어진다
- 에이전트 pane 은 `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` 로 뜬다(다음 말 추천 — 입력 칸의 흐린 글 — 끔). 끝난 pane 입력 칸에 남은 글을 사용자가 쓰다 만 글로 오인하지 않게. 사람이 쓰는 아테나 세션은 그대로

## 결과 수신 후
- Actions 로 넘기는 레포는 "넘겼다" 는 보고가 끝이다 — 머지 · 배포를 기다리거나 감시하지 않고 다음 요청을 받는다. 결과는 현황판 카드(Actions 대기 · 도는 중 · 실패)에, 실패 원문은 맡았던 pane 으로 간다
- 에이전트 보고에서 변경 파일 목록, 검증 결과(돌았으면 표 · 커밋 전이면 `전체 검증 미실행(커밋 때 돈다)` · 고친 부분 확인 결과), 남은 위험을 확인
- 검증 실패나 범위 밖 수정 필요 사항은 사용자에게 그대로 전달 (숨기지 않음)
- 리뷰 수정 필요·다음 레포에 넘길 계약 변경처럼 승인된 범위 안의 후속 지시는 묻지 않고 그 pane 에 직접 보낸다(`scripts/screen pane send-text <pane> '<글>' --enter`) — 사용자를 전달 창구로 쓰지 않는다
- 에이전트가 막혀 넘긴 요청(`[<에이전트> → 아테나]` — 보호 훅이 막은 merge, 여러 레포 작업의 push·PR)은 사용자 지시가 담겨 있으면 아테나가 처리하고 결과를 그 pane 에 돌려준다
- 여러 서비스에 걸친 작업은 `reviewer`로 교차 정합성 확인

### 위임 엔진과 역할
`delegate.sh <프로필> --engine claude|codex --role agent|reviewer --plan <계획서>` 로 엔진과 역할을 별도로 고른다. 엔진 생략 시 설치·로그인된 도구와 본체 `.athena-main-tool.json` 의 주 도구를 따른다. 기록이 없으면 쓸 수 있는 도구가 하나일 때 그것을, 둘 다일 때 기존 동작대로 Claude 를 쓴다. 둘 다 쓸 수 없으면 안내하고 멈춘다. `--engine` 을 명시하면 기록·기본 선택보다 먼저 적용하며, 그 도구를 쓸 수 없을 때 다른 엔진으로 바꾸지 않는다. 역할 기본값은 reviewer 프로필이면 reviewer, 그 밖은 agent 다. 리드는 아테나 시작 경로로 켜며 이 명령으로 만들지 않는다.

Codex 도 담당 레포 workspace 의 같은 탭에 pane 으로 뜬다. 공통 규칙·프로필·레포 규칙 문서는 `developer_instructions`, 계획서·완료 순서·아테나 보고는 Claude 와 같은 첫 지시로 전달한다. Claude 의 자동 `@` 가져오기에 기대지 않고 그 원문도 명시적으로 싣는다. 대상 레포의 `.codex` 설정과 기존 사용자 `config.toml`·`hooks.json` 은 고치지 않는다. 훅은 `$CODEX_HOME/athena-dispatch-<본체·역할 지문>.config.toml` 전용 프로필로 전달한다(Codex 의 프로필 파일 지원 필요 · 0.166에서 확인). 같은 내용·이름을 유지해 신뢰 기록을 재사용한다. 보호 훅·pane 기록·끝 알림은 본체의 절대 경로로 전달한다. 처음 보는 훅은 Codex 자체 창에서 신뢰를 확인해야 실행된다(`/hooks`). 보호 훅은 첫 Bash 명령만 검사하며 `write_stdin` 후속 입력은 검사하지 않는다. 두 도구의 질문·허락 대기는 Studio [작업] 팝업에 뜬다. 질문은 팝업에서 답한다. 새 Codex는 `scripts/codex-session.py`의 개별 app-server stdio↔원격 TUI로 실행하여 지원되는 공식 승인만 [작업]에서 직접 고른다. 중계 서버에는 같은 훅 정의를 공식 `sessionFlags`로 전달하고 신뢰를 우회하지 않는다. CLI0.166에서 `-c hooks`가 발견됨을 `hooks/list`로 확인했으며, 첫 출처의 신뢰는 Codex 자체 창에서 확인한다. 이 출처의 신뢰 키는 `/<session-flags>/config.toml:<이벤트>:<묶음>:<순번>` 이라 본체 · 역할 구분이 없다 — 한 번 `/hooks` 에서 믿음 표시하면 다른 위임 Codex 도 그대로 쓰고, 훅 명령이 바뀌면 Codex 가 해시로 다시 묻는다. 그래서 `codex_dispatch.settings()` 는 공통 훅(secret-guard · process-guard 등)을 앞에, 역할 전용 훅(commit-guard · 끝 알림 · ask-to-request)을 뒤에 두어 에이전트와 reviewer 가 같은 자리에 같은 훅을 갖게 한다(서로의 믿음을 modified 로 덮지 않게 · `test/codex-approvals-test.sh`). 압축 전 Checkpoint 자동 기록과 압축/재개 뒤 필수 규칙·계획서 재확인도 연결한다. 시작 신뢰·훅 신뢰·지원하지 않는 폼은 [pane 으로 가기] 뒤 원래 창에서 고른다(`docs/requests.md`).

#### reviewer 격리 (Codex)
Codex reviewer 는 대상 트리를 고치지 못하게 띄운다(Claude reviewer 는 이 격리가 없다 — 프로필 `tools` 에 Edit · Write 가 없을 뿐 Bash 쓰기는 막지 않는다). `delegate.sh` 가 본체 `--add-dir` 대신 쓰기 자리만 `--athena-review-root` 로 넘기고, `codex-session.py` 중계가 thread/start · resume · fork 를 `sandbox: workspace-write` · `runtimeWorkspaceRoots` = 그 자리로 고정한다. 쓰기 자리는 **계획서 폴더**(`- Review result:` · Validation 줄 · 잠금) · **팩 데이터 `state/`**(사건 · pane 기록) · **git 객체**(`review-result.sh` 의 임시 인덱스 tree) · Codex 가 넣는 임시 폴더뿐이다. 그 밖(워크트리 · 검증 기록 `~/.cache/athena` 등)에 쓰는 명령은 sandbox 에 막히고 승인 요청([작업] 팝업)으로 온다 — 검증 기록은 일부러 열지 않는다(reviewer 가 통과 기록을 만들 수 없게 · 같은 트리 재사용 hit 는 읽기만이라 그대로 된다). Codex 0.166 실측(가짜 모델 서버로 진짜 턴):
- `config.sandbox_workspace_write.writable_roots` 를 `[]` 로 덮는다 — 사용자 `config.toml` 의 `writable_roots` 는 보고되는 writableRoots 에 안 보여도 실제로 열린다
- `network_access = true` — 안 켜면 unix 소켓 연결도 막혀 `scripts/screen` · 데몬 호출이 실패한다
- TUI 가 보내는 `sandboxPolicy` · `permissions`(turn/start · thread/settings/update)는 걷어 낸다 — `dangerFullAccess` 가 그대로 가면 격리가 풀린다. turn/start 의 `runtimeWorkspaceRoots` 도 쓰기 자리로 바꾼다(워크트리를 넣으면 열린다)
- pane 밖(plain) 경로는 그 자리만 여는 공식 플래그가 없어(`--add-dir` 은 트리도 연다) `codex --sandbox read-only` 로 띄운다 — 결과 줄도 승인을 받아야 적힌다
- 시험 `test/codex-approvals-test.sh`(중계 고정 · 걷어 내기) · `test/dispatch-test.sh`(쓰기 자리 · plain read-only)

`reuse-pane.mjs --agent <프로필> [--engine claude|codex]` 도 같은 엔진을 선택한다. 역할·엔진이 맞고 입력 가능한 같은 레포 pane 만 잇는다. 리뷰는 매번 새 pane 이다. `--resume <세션>` 은 Codex 에서는 `codex resume` 으로 열고 첫 지시를 다시 보내지 않는다. 같은 컴퓨터의 기록으로 재개하며, Codex 대화를 다른 컴퓨터로 옮겨 이어 하기는 아직 안 됨. `--model` 은 선택한 엔진으로만 전달한다(팩·프로필 모델보다 우선).
