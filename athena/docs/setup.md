# 새 회사 첫 실행 (정본 — 도구 무관)

아테나 폴더에서 Claude Code 든 Codex 든 처음 켰는데 **팩이 없으면**(`athena.config.json` 이 없거나 `pack` 이 없거나, 팩 `pack.json` 의 `repos` 와 `roles` 가 모두 비었으면) 이 절차를 돈다. 레포 없이 역할 에이전트만 있는 팩(사업 아이템 단계)은 등록된 팩이다.
- **Athena Studio 창의 pane 에서 아테나 본체 폴더로 `claude`·`codex` 를 켜기만 하면 된다** — 세션 시작 훅이 화면을 세팅하고(`scripts/hooks/workspace-up.py` → `athena-up.sh`), 끝나면 그 pane 에 첫 실행 지시를 대신 입력한다(Claude `/setup` · Codex "docs/setup.md 절차를 0단계부터"). 에이전트가 입력을 기다릴 때(화면이 본 `agent_status` idle)만, 새로 켠 세션에서만 보내고, 사용자가 먼저 말을 걸었으면 보내지 않는다(결과는 `$TMPDIR/hermes-up.log`)
- Claude Code: 훅은 `.claude/settings.json`, 안내는 `scripts/hooks/setup-check.py`, `/setup` 스킬이 이 문서를 따른다
- Codex: 훅은 `.codex/hooks.json`(시작 훅은 같은 스크립트를 `--tool codex` 로). `/hooks` 에서 한 번 믿음 표시해야 돈다(훅이 바뀌면 다시 확인). Bash 실행 전 `secret-guard` · `process-guard` 를 걸지만 `write_stdin` 후속 입력은 검사하지 않는다. 훅이 안 돌면 `AGENTS.md` 맨 앞 "첫 실행" 이 이 문서로 보낸다
- 앱은 설치·로그인된 도구가 하나면 바로 쓰고, 둘이면 처음 한 번 주 도구를 물어 본체 `.athena-main-tool.json` 에 기억한다. 나머지는 부 도구다. 아테나 pane 에서 다른 도구를 켜면 시작 훅이 주 도구 기록을 바꾼다. 위임·가이드 실행도 이 주 도구를 따른다
- Studio pane 밖(일반 터미널)이면 화면 세팅·자동 입력 없이 안내만 한다 — 아무 말이나 입력하면 시작한다
- 바깥 도구가 띄운 창(환경 변수 `ATHENA_AGENT` 가 있음 — 예: 서버의 관리 창)에서는 돌지 않는다

레포 폴더: 사용자가 준 폴더(없으면 팩 `local.json` 의 `reposRoot`, 그다음 `athena.config.json` 의 `reposRoot`, 그것도 없으면 `..`)

**도구마다 다른 것**
| | Claude Code | Codex |
|---|---|---|
| 사용자에게 묻기 | AskUserQuestion(한 번에 최대 4문항, 선택지) | request_user_input(사용할 수 없는 모드면 공통 요청 `bin/athena request` — `docs/requests.md`) |
| 5단계 레포별 작업자 | Agent 도구 `general-purpose` 백그라운드, 한 번에 최대 5개 · `/monitor` 로 보이게 | `scripts/delegate.sh <담당자> --cwd <본체> --plan <setup 계획서>`로 pane에 위임. 5단계 지시와 팩 문서만 채울 범위를 명시하고 서비스 코드는 고치지 않는다 |

기계적인 일은 `bin/athena` 가, 코드를 읽고 판단하는 일은 아테나(와 작업자)가 한다. 환경 설정이라 계획서 없이 진행하고, 끝에 보고한다. **레포는 읽기만 한다**(fetch·체크아웃·설치도 사용자에게 묻고 · 예외는 5-1 흐름 문서 — 워크트리에서 쓰고 커밋 · PR 은 사용자 말로). 비밀값은 출력하지 않는다.

## 0. 이미 팩이 있는 회사인가
**여러 팩 구조**(본체에 활성 링크 `.pack-data` 가 있다 — `docs/pack.md` "여러 팩")면 먼저 `bin/athena pack status --json` 을 본다. `current.empty: true` 는 `pack new` 로 만든 **빈 팩 자리**다 — 이 /setup 이 그 자리에 팩을 만든다(3단계 `athena init` 이 `pack/`·`<팩 데이터>/local.json` 에 쓰고 자리 이름을 회사 이름으로 바꾼다).
- **빈 팩 자리면 0단계를 건너뛴다** — `pack new` 는 "새로 만들기" 를 고른 뒤에만 불린다(스튜디오 [새로 만들기] · CLI). 이미 있는 팩은 스튜디오 [가져오기]·`pack inspect`/`pack import` 가 맡는다. 1단계부터
- 취소하려면(사용자가 그만두면) 이 세션을 끝내고 **다른 본체**(보통 주 본체 `~/.athena-studio/core`)에서 `bin/athena pack discard <이 자리 id>` — 빈 자리와 이 본체(`~/.athena-studio/bodies/new-…`)를 지운다(스튜디오는 팩 메뉴에서 같은 일을 한다)(팩마다 본체 · `docs/pack.md` "여러 팩")

사용자에게 묻는다 — "팩 레포가 이미 있나요?" · 선택지 `있다 — 주소 입력`(clone 주소를 받는다) / `없다 — 새로 만든다`.
- 있다(옛 구조): `git clone <주소> packs/<회사>` → `athena.config.json` 에 `{ "pack": "packs/<회사>", "reposRoot": ".." }` → `bin/athena pack link` → `scripts/setup.sh`(repos/ 링크) → 6단계(검증) → 7-2단계(Jev 키) → 보고하고 끝
- 있다(여러 팩 구조): `bin/athena pack inspect <주소> --json` → `bin/athena pack import <token> --new` → `bin/athena pack open <id>`(그 팩 본체 `~/.athena-studio/bodies/<id>` 를 만든다) → 6단계(그 본체에서 `scripts/verify/…`) → 7-2단계 → "그 본체 폴더에서 아테나를 켜세요" 로 보고하고 끝. 빈 자리에서 시작했으면 그 자리는 위 "취소" 처럼 지운다

## 1. 레포 찾기
`bin/athena init --scan [--root <폴더>] [--depth <n>]` — 표를 그대로 보여 준다. 레포 폴더 아래 3단계(팀·회사 폴더로 묶여 있어도)까지 찾고, 같은 레포의 워크트리는 하나로 친다. 이름이 겹치면 위 폴더 이름을 붙인다(`teamA-web`). 추정(종류 single·monorepo·packages · 층 fe·be · 기준 브랜치 · 작업 base · 앱별 브랜치 · GitHub 조직)이다. 바로 아래가 아닌 레포의 위치는 3단계가 이 컴퓨터 설정(`athena.config.json` `repoPaths`)에 적는다.

## 2. 사용자 확인
- **레포가 없어도 된다** — 찾은 레포가 없거나 사용자가 하나도 고르지 않으면(아직 사업 아이템 단계) 3단계를 `--repos none` 으로 돌고 4단계 뒤 5~7단계는 건너뛴다. 역할 에이전트(pm · strategy · growth · legal · tech · design)는 레포와 상관없이 늘 만든다 — 레포는 나중에 "레포 하나 더하기"
- **넣을 레포** — 찾은 레포를 **전부, 찾은 순서 그대로** 보여 주고 사용자가 고른다. 아테나가 미리 빼거나(아테나 복사본·연구용 등) 추천하지 않는다 — 맨 위 "전체" 로 모두 고를 수 있다(사용자 결정 2026-10-17: 질문 창 4칸에 맞춰 아테나가 갈라 보여 주던 것을 없앴다)
  - `node scripts/setup-pick.mjs [--root <폴더>] [--depth <n>]` — 고르기 콘솔(`plans/setup/<날짜>-첫-실행-레포-고르기.md` + html, 체크박스 · 맨 위 "전체 (N개)")을 만든다 → `scripts/board.sh open <md>` 로 연다. 대화에는 "레포 N개를 콘솔에 띄웠다" 한 줄만
  - 사용자가 고르고 [이대로 진행] 을 누르면 이 pane 에 `1. 넣을 레포: a, b, …` 가 들어온다("전체 (N개)" 가 있으면 전부). 현황판이 안 떠 있으면 콘솔이 [프롬프트로 복사] 로 바뀐다 — 사용자가 붙여 넣는다
  - 고르기 콘솔을 쓸 수 없는 경우에는 같은 목록을 번호로 **전부** 보여 주고 "번호들 또는 전체" 로 받는다
- 나머지는 한 번에 최대 4문항으로 묻는다
- **회사 이름**(팩 폴더 이름, 영문 소문자) · **회사를 가리키는 말**(names — 서비스·브랜드 이름, `pack check` 가 코어에서 찾는다)
- **추정이 틀린 레포** — 기준 브랜치(운영 반영분)·작업 base(PR 대상)·종류·층. 고칠 게 있으면 그 레포만 다시 묻는다
- **에이전트 이름** — 기본은 `<레포>-fe|be`, 모노레포는 `<앱>-fe` + `<레포>-packages-fe`. 바꾸려면 `--agent <레포>=<이름>` · `--agent <레포>/<앱>=<이름>`
- **PR 자동 리뷰 · 머지를 켤 레포**(`docs/pr-auto.md`) — 고른 레포 중에서 여러 개 고르기 · **기본은 아무것도 안 켠다**(고르지 않으면 지금처럼 PR 뒤는 사람이 · 나중에 Athena Studio 앱 ⚙ 설정에서도 바꿀 수 있다). 켜면 그 레포의 레포 하나짜리 PR 을 Claude · Codex 가 리뷰하고 고치고(Claude 를 못 쓰면 Codex 두 모델), 구성된 리뷰어 모두 승인 + 같은 HEAD 검증 + 충돌 없음이면 사람이 [머지] 를 한 번 눌러 squash 머지한다. 물을 때 레포마다 한 줄로 알린다: 작업 base(`prBase`)가 기준 브랜치(`branch`)와 같으면 **머지가 곧 운영 반영** · main 직접 레포(`direct`)는 PR 이 없어 고를 수 없다 · Claude 또는 Codex 가 이 컴퓨터에 설치·로그인돼 있어야 돈다. Codex 만 쓸 때 모델 목록을 못 읽거나 다른 모델을 고를 수 없으면 한 자리의 실제 결과로 판정하고 이유를 남긴다(`claude auth status` · `codex login status` 로 있는지만 본다 — 로그인 창을 띄우는 실행은 하지 않는다)

## 3. 팩 만들기
`bin/athena init --pack <회사> --repos <a,b,…|none> [--names <x,y>] [--org <조직>] [--agent …]` → `packs/<회사>/pack.json`·`ROUTING.md`·`athena.config.json`·링크(여러 팩 구조면 지금 팩 자리 `pack/`·`<팩 데이터>/local.json` — pack.json 에 `formatVersion`·`id` · 역할 에이전트 `roles` 도 쓴다). 추정을 고쳤으면 `packs/<회사>/pack.json` 해당 레포를 직접 고친다(형식 `docs/pack.md`). 2단계에서 자동 머지를 켜기로 고른 레포에는 `"autoMerge": true` 를 넣는다(안 고른 레포에는 넣지 않는다 — 없으면 꺼짐 · 리뷰 · 머지를 나눠 고르는 키는 `docs/pr-auto.md` "켜기"). 그다음 `scripts/setup.sh`(repos/ 링크).

## 4. 뼈대
`bin/athena scaffold` — 레포마다 `agents/<에이전트>.md`(층 fe · be · app 마다 "코드 기준" · BE 는 보고 "계약 변경" 줄) · `knowledge/<레포>/{rules,structure,gotchas,judgment}.md`(`rules.md` 에 "언어 · 타입 상태" 칸 · `judgment.md` 는 결정 기록 · 위험 지도 · 중요한 것 · 알려진 빚 네 절) · `verify/<레포>.sh`(코어 `_generic.sh` 호출), 팩 하나에 `docs/services.md`(서비스 소개 · 스택 표 자리), 역할마다 `agents/<역할>.md`(pm · strategy · growth · legal · tech · design — 템플릿 `docs/templates/pack/role-<역할>.md`) · 아이템 맥락 문서 자리 `knowledge/items/README.md`(아이템마다 `knowledge/items/<아이템>/context.md` 는 처음 쓰는 역할이 `docs/templates/pack/item-context.md` 로 만든다). 있는 파일은 건드리지 않는다(판단 재료 전에 만든 팩은 아래 "판단 재료 채우기 — 이미 쓰던 팩").

## 5. 뼈대 채우기 (레포마다 작업자 하나 — 위 표)
작업자 지시(레포마다 같은 틀):
- 대상: `repos/<레포>`(모노레포 앱은 `apps/<앱>`)를 **운영 기준 ref**(`git show origin/<branch>:<경로>` · `git ls-tree`)로 읽는다. 메인 체크아웃은 브랜치가 제각각이라 읽지 않는다. 쓰지 않는다
- 채울 것: 에이전트 `description`(어떤 요청이면 이 에이전트인지 — 화면·도메인 키워드 한 문장, **콜론+공백 금지**) · `rules.md` "필수"(금지·용어·생성물) · `rules.md` "언어 · 타입 상태"(`tsconfig` · `jsconfig` · pyright 설정 · 파일 확장자 · 모듈 방식을 읽고 `JS + JSDoc · checkJs` / `섞어 쓰는 중` / `TS` 중 하나 — 기준 `docs/knowledge/common/coding.md` "언어 · 타입") · `structure.md`(스택·디렉토리·라우트·스크립트). 레포 원문은 요약해 옮기지 않는다 — 세션에 자동으로 실린다(`docs/pack.md` "ruleDocs"). **확인 안 된 것은 "확인 필요"로 남긴다** — 추측을 사실로 쓰지 않는다
- `patterns.md`("이런 걸 만들 땐 이 파일을 따라라" — 화면 · API · 폼 · 상태 · 테스트처럼 **레포에 실제로 있는 종류만**, 줄마다 기준 ref 의 실제 파일 경로) · `workflows.md`(반복 작업 체크리스트 — 새 화면 · 새 API 추가 등, 단계마다 실제 파일 · 레포 스크립트로 확인한 것만) **초안**. 실제 경로가 없는 본보기는 쓰지 않는다 · 본보기가 하나뿐이거나 기존 구현끼리 모양이 달라 고르기 어려우면 그 줄에 "확인 필요" · 쓸 것이 하나도 없으면 파일을 만들지 않는다(에이전트는 없으면 코드에서 같은 종류를 찾아 따른다). 이미 있는 파일은 덮지 않는다
- `judgment.md` **초안** — 줄마다 근거 칸(코드 경로 · 계획서)과 날짜, 근거가 없으면 쓰지 않는다. "위험 지도"(건드리면 크게 깨지는 곳 — 인증 · 결제 · 데이터 이전 · 공유 모듈처럼 기준 ref 코드로 확인한 것)와 "알려진 빚"(TODO · 옛 구현 · 임시 우회 — 코드 경로로 확인한 것)은 코드 근거로 쓴다. "결정 기록"은 `node scripts/judgment-decisions.mjs --repo <레포>`(지난 정식 계획서의 확정 결정을 줄 초안으로 찍는다 · 파일은 안 쓴다)로 긁어 이 레포 줄만 옮긴다 — 이유가 빈 줄은 옮기지 않는다. "중요한 것"은 쓰지 않는다. 이유 없는 결정 · 중요한 것은 **사용자 질문 후보 3~5개**(무엇을 묻는지 · 왜 · 근거 파일)로 보고한다 — 이유 · 중요한 것을 지어 넣지 않는다
- 레포 고유 검증이 필요하면(`_generic.sh` 로 부족) `verify/<레포>.sh` 를 `_lib.sh` 로 다시 쓴다
- 보고: 채운 파일 · "확인 필요" 목록 · `judgment.md` 질문 후보 · **서비스 소개**(서비스(앱)마다 "무엇을 하나" 한 줄 · 주요 화면·API 3~5개와 근거 파일) — services.md 는 작업자가 쓰지 않는다(여럿이 한 파일을 덮지 않게)
그다음 아테나가
- `ROUTING.md` "어느 레포인지 고르기"(요청 말 → 레포)를 채운다. 같은 말이 여러 레포를 가리키면 "되묻는다"로 적는다
- 레포마다 `judgment.md` 질문 후보를 모아 **한 번에** 묻고(AskUserQuestion · 레포별로 묶는다) 답으로 "결정 기록" 이유 · "중요한 것"을 채운다(근거 칸 `사용자 답 · <날짜>`) — 답이 없는 줄은 비워 둔다
- `docs/services.md` "서비스 소개" 표의 "확인 필요" 칸을 작업자 보고로 채운다(근거 없는 칸은 그대로). "스택 (자동)" 구간은 손대지 않는다 — 7단계 `build-derived` 가 채운다

## 5-1. 흐름 문서 초안
사용자에게 묻는다 — "서비스 흐름 문서 초안을 지금 쓸까요?" · 선택지 `지금 쓴다 (추천)`(description: 레포마다 담당 에이전트가 코드를 읽어 씁니다 · 서비스마다 수 분~수십 분(추측)) / `나중에`(description: "흐름 문서 써줘" 로 언제든).
- 지금: 레포마다 담당 에이전트를 레포 워크트리에 띄워(`scripts/new-branch.sh` → `scripts/delegate.sh`, 한 번에 최대 5개) 층별로 `docs/flows/{fe,be,app}/<흐름>.md` + `README.md` 초안을 쓰게 한다 — 형식 `docs/knowledge/common/qa-flows.md`. 코드에서 확인 못 한 칸은 "확인 필요"로 남긴다. 레포에 넣는 파일이라 **커밋 · PR 은 사용자 말로**
- 나중에: 보고의 "다음" 에 적는다

## 6. 검증 한 번
레포마다 `scripts/verify/<레포>.sh [<앱>]`(무거우니 `heavy.sh` 가 줄 세운다) — 결과 표를 그대로 모아 보여 준다. ❌·⏭ 은 통과로 치지 않고 "확인 필요"(설치 안 됨·스크립트 없음 등)로 남긴다. 설치는 사용자에게 묻고 한다.

## 7. 지문 기준선
`node scripts/sync-fingerprint.mjs`(fetch 한다 — 사용자에게 한 줄 알린다) → 리포트 확인 → `node scripts/sync-fingerprint.mjs --accept` → `node scripts/build-derived.mjs`(`docs/services.md` 스택 표가 채워진다). 리포트에 `⚠️ 기준 ref … 읽을 수 없어 건너뛴다` 가 있으면(원격이 없거나 기준 브랜치를 아직 push 하지 않은 레포) 그 레포는 지문이 없다 — 원격을 연결하고 커밋한 뒤 다시 실행하거나 `--accept` 전에 사용자에게 알린다. 이후는 평소 `/sync`(`.claude/skills/sync/SKILL.md`).

## 7-2. (선택) Jev 키 — 사람마다 본인 키
Jev(TypeSafe 의 판정 모델)는 학습 후보 중복 자동 버리기 · 배우기 검토 나란히 판정에 쓴다(`docs/knowledge/common/learning.md` 6절). **없어도 그대로 돈다.** 유료라 키는 사람마다 본인 것(사용량은 키 주인에게 청구 · 나눠 쓰지 않는다).
사용자에게 묻는다 — "TypeSafe Jev 키가 있나요?" · 선택지 `있다 — 지금 등록`(description: 옆에 뜨는 입력 창에 직접 붙여 넣는다 · 대화창에는 넣지 않는다) / `없다 · 나중에`(description: 없어도 그대로 돈다 · 키가 생기면 "Jev 키 등록해줘").
- 있다: **키를 대화로 받지 않는다.** Studio pane 안이면 `scripts/screen pane split --target self --direction down --cwd <athena> --format id` 로 이 pane 아래에 입력 창을 열고(나온 pane id) `scripts/screen pane run <id> node scripts/jev-key.mjs` — 사용자가 그 창에 붙여 넣고 Enter. 맞는 키인지 그 자리에서 확인하고(틀리면 저장 안 함) `~/.config/athena/typesafe.key`(이 컴퓨터에만 · 권한 600)에 저장한다. 끝나면 `node scripts/jev-key.mjs --status` 로 **있는지·길이만** 확인하고 그 창을 닫는다(`scripts/screen pane close <id>`). Studio pane 밖이면 새 터미널에서 `node scripts/jev-key.mjs` 를 직접 돌리라고 안내한다
- 사용자가 키를 대화창에 붙여 넣었으면 노출로 본다 — 그 값은 쓰지 않고, 콘솔에서 폐기·재발급한 뒤 입력 창으로 다시 넣자고 알린다(AGENTS.md 5절)
- 나중에 — **"Jev 키 등록해줘"·"Jev 키 바꿔줘"** 도 이 절 그대로(새 키를 넣으면 덮어쓴다). "Jev 키 지워줘" 는 `node scripts/jev-key.mjs --remove`. 등록·지우기는 현황판·배우기 검토를 다시 켜지 않아도 다음 판정부터 먹는다. 환경 변수 `TYPESAFE_API_KEY` 가 있으면 그게 먼저다

## 8. 마무리 보고
- 만든 것: 팩 경로 · 레포·에이전트 표 · 파일 수 · 서비스 문서(`docs/services.md` — 채운 칸·남은 "확인 필요") · Jev 키(등록함 / 나중에 — "Jev 키 등록해줘")
- 검증 표 · "확인 필요" 목록(레포별) · 흐름 문서 초안(서비스별 흐름 수 · 워크트리 · 남은 "확인 필요", 미뤘으면 미룸)
- 다음: `bin/athena pack check`(코어에 회사 이름이 새지 않았는지) · 팩을 팀과 나누려면 `packs/<회사>` 를 별도 레포로 push(사용자가) · 첫 작업은 평소처럼 말로

## 레포 하나 더하기 — 이미 팩이 있을 때
Athena Studio 의 spaces `+` 로 git 레포 폴더를 고르면 앱이 1단계를 하고 아테나에게 "레포 <이름> 을 팩에 더했어 — 뼈대를 채워 줘" 를 보낸다. 말로 "<폴더> 레포 추가해줘" 라고 해도 같다.
1. (앱이 안 했으면) `bin/athena repo add <레포 폴더> [--name <이름>]` — 훑어 `pack.json` 에 항목(브랜치 · 기준 · 종류 · 층 · git 주소 · 기본 에이전트) · `<팩 데이터>/local.json` 에 자리 · `repos/` 링크 · 그 레포 뼈대(4단계와 같은 파일) · `ROUTING.md` 1절 표 줄(담당 범위 "확인 필요") · "검증 스크립트" 목록 줄 · 팩 링크(빼기 `bin/athena repo remove <이름>` 은 이 두 줄도 지운다 · 그 절이 없는 손으로 고친 ROUTING 은 건너뛴다). 같은 이름이 다른 자리에 있으면 `exists` — 사용자에게 다른 이름을 묻고 `--name`
2. 추정이 맞는지 사용자에게 한 줄로 확인한다(2단계와 같은 표 — 그 레포 한 줄) · 고쳤으면 `pack.json` 그 항목 · 같은 자리에서 **PR 자동 리뷰 · 머지를 켤지** 묻는다(2단계와 같은 안내 · 기본 끔 — 켜면 그 항목에 `"autoMerge": true`)
3. 그 레포만 5단계(작업자 하나 — 뼈대 채우기) · `ROUTING.md` 그 레포 줄의 담당 범위 칸(1단계가 넣은 "확인 필요")과 "어느 레포인지 고르기" · `docs/services.md` 그 서비스 한 줄
4. 그 레포만 6단계(`scripts/verify/<레포>.sh`) · 7단계(`node scripts/sync-fingerprint.mjs --repo <레포>` → `--accept` → `node scripts/build-derived.mjs`) · 흐름 문서는 묻는다(5-1)
5. 보고 — 8단계 형식에서 그 레포 것만

## 판단 재료 채우기 — 이미 쓰던 팩
판단 재료(`judgment.md` · 프로필 "먼저 말하기")가 생기기 전에 만든 팩은 코어를 올려도 둘 다 생기지 않는다 — `scaffold` 는 있는 파일을 건드리지 않는다. 새 팩은 4단계가 이미 만든다.
1. 자리 만들기 — `bin/athena judgment backfill`(미리보기 · 아무것도 안 쓴다) → 사용자에게 더할 곳을 한 줄로 보이고 `bin/athena judgment backfill --yes`. 레포 담당 에이전트 프로필에 `## 먼저 말하기` 가 없으면 템플릿 `docs/templates/pack/agent.md` 의 그 절 · 시작 전 `judgment.md` 읽기 줄 · 지식 목록 · 보고 끝 `판단 재료:` 줄을 템플릿과 같은 자리에 더하고, 영역마다 `judgment.md` 가 없으면 뼈대(네 절)를 만든다. 이미 있으면 그대로(두 번 돌려도 같다) · `## 시작 전` 절이 없는 프로필은 `⚠️ 건너뜀` 으로 알리니 손으로. 서버 담당(`<이름>-ops`)도 같다 — 템플릿 `server-agent.md` 의 조각을 더하고 `knowledge/servers/<이름>/judgment.md` 뼈대(`server-judgment.md`)를 만든다
2. 내용 채우기 — 사용자가 **"판단 재료 채워줘"** 라고 하면 아테나가 계획서 하나에 묶어(레포가 여럿이면 정식) 5단계의 `judgment.md` 부분만 돈다
   - 레포마다 담당 작업자(그 레포 에이전트)에게 5단계 `judgment.md` **초안** 지시 그대로 — 위험 지도 · 알려진 빚은 기준 ref 코드 근거로 · 결정 기록은 `node scripts/judgment-decisions.mjs --repo <레포>` 로 긁어 이유 있는 줄만 · "중요한 것"은 비우고 이유 없는 결정 · 중요한 것은 질문 후보 3~5개로 보고. 팩 파일(`knowledge/<레포>/judgment.md`)만 쓰고 이미 있는 줄은 덮지 않는다 · 레포 코드는 안 고친다(커밋 없음)
   - 아테나가 레포마다 질문 후보를 모아 **한 번에** 묻고(AskUserQuestion · 레포별로 묶는다) 답을 각 작업자에게 넘겨 "결정 기록" 이유 · "중요한 것"을 채운다(근거 칸 `사용자 답 · <날짜>`) — 답이 없는 줄은 "확인 필요"로 둔다
   - 보고: 레포마다 채운 줄 수(결정 · 위험 · 중요한 것 · 빚) · 남은 "확인 필요"

## 역할 에이전트 더하기 — 이미 쓰던 팩
역할 에이전트(pm · strategy · growth · legal · tech · design)가 생기기 전에 만든 팩은 코어를 올려도 생기지 않는다. 새 팩은 3 · 4단계가 이미 만든다.
1. `bin/athena roles backfill`(미리보기 · 아무것도 안 쓴다) → 사용자에게 더할 곳을 한 줄로 보이고 `bin/athena roles backfill --yes` — `pack.json` 에 `roles` 가 없으면 넷을 넣고, 역할 프로필 · `knowledge/items/README.md` · `ROUTING.md` "역할 에이전트" 절이 없으면 더한 뒤 링크를 건다. 이미 있으면 그대로(두 번 돌려도 같다) — 단 있는 역할 프로필의 옛 질문 줄("한 번에 하나씩")은 줄 전체가 템플릿 옛 글과 같을 때만 새 줄(모아서 한 번에 · 결정 콘솔)로 바꾼다(`~` 표시 · `scripts/lib/init.mjs` `ROLE_LINE_UPDATES`)
2. 쓰기 — 사용자가 그 역할 pane 을 띄워(`/call pm` 등) 직접 논의한다. 아테나는 띄우고 조율만 한다(`docs/team-lead.md` "역할 에이전트")

## 서버 하나 더하기 — SSH 로 들어가는 서버
Athena Studio 의 서버 등록 팝업(우측 상단 서버 버튼 — 서버가 0개면 바로 팝업 · 있으면 서버 페이지 [서버 추가] · 메뉴 막대 편집 ▸ "SSH 서버 추가…")에서 이 컴퓨터 `~/.ssh/config` 의 Host 별칭을 고르거나(`Host *` 같은 패턴은 목록에 없다) 주소 · 사용자 · 포트 · 키 파일 경로 · 별칭(주소로 제안)을 새로 넣고 **[등록] 하나**를 누르면 — 검사(칸 · 팩 쪽 `server add <별칭> --check`) → 접속 확인 한 번(BatchMode) → (새로 넣은 것만) `~/.ssh/config` 끝에 Host 블록 → `server add <별칭> --tested`(앱이 방금 접속을 확인했으니 코어는 접속 시험을 건너뛴다)로 1단계를 끝낸다. 실패하면 그 단계에서 멈추고 그 칸 아래 이유만 보인다(비밀번호 칸 없음 · 키 내용은 읽지 않음 · 검사가 통과하기 전에는 `~/.ssh/config` 를 쓰지 않는다). 처음 보는 호스트 키면 지문을 보이고 사람이 [믿고 계속] 을 누를 때만 known_hosts 에 넣고 이어 간다(키가 바뀌었으면 알리기만) · 서버에 공개 키가 없으면 [앱 터미널에서 키 올리기] 가 앱 pane 에서 `ssh-copy-id` 를 열고(비밀번호는 그 터미널에만) 그 pane 이 끝나면 저절로 다시 확인한다([다시 확인] 도 있다). [등록] 옆 체크 "등록 뒤 분석 · 다이어그램"(기본 꺼짐)을 켜 두면 끝나고 팝업이 저절로 닫히며 아테나 창을 열어 3단계부터 맡긴다 · 꺼 두면 닫히기만 한다 — 앱은 아테나에게 따로 묻지 않는다. 등록한 서버는 사이드바 레포 목록 아래에 한 줄(작업 공간이 없으면 흐리게 [부르기] → `<이름>-ops` · 우클릭 터미널 열기 · 분석하기 · 팩에서 빼기). 말로 "<별칭> 서버 추가해줘" 라고 하면 아래 1단계부터(코어가 접속 시험까지 한다).
**접속 정보(주소 · 사용자 · 키 · 비밀번호)는 이 컴퓨터 `~/.ssh/config` 에만 둔다** — 팩 · 계획서 · 로그 · 보고에는 별칭과 서버 이름만 적는다. 비밀번호 로그인 · 키 만들기 · 서버에 아테나 설치는 하지 않는다.
1. (앱이 안 했으면) `bin/athena server add <ssh 별칭> [--name <이름>]`(앱은 `--check` — 팩 쪽 검사만 · ssh 를 부르지 않음 — 와 `--tested` — 접속 시험만 건너뜀 — 로 나눠 부른다) — `ssh -G` 로 설정이 있는지 → `BatchMode` 로 비밀번호 없이 들어가지는지 시험 → 통과하면 `pack.json` `servers[]` 항목(별칭만) · 에이전트 `<이름>-ops` · 지식 뼈대 `knowledge/servers/<이름>/`(rules · structure · gotchas) · `ROUTING.md` "서버" 절 한 줄 · 팩 링크. 실패하면 팩은 그대로고 이유만 온다 — `server-key-needed`(공개 키를 서버에 — 사용자가 `ssh-copy-id <별칭>`) · `server-host-key`(터미널에서 한 번 들어가 지문 확인) · `server-unreachable` · `server-not-configured`(`~/.ssh/config` 에 그 Host 가 없다). 같은 이름이 있으면 `server-exists` — 다른 이름을 묻고 `--name`
2. **한 번 묻는다**(앱 팝업으로 등록했으면 팝업의 분석 체크가 이미 물었다 — 건너뛴다): "서버 <이름> 을 지금 분석하고 다이어그램까지 만들까요?"(AskUserQuestion — [지금 분석] · [나중에]). 나중이면 여기서 보고하고 끝(뼈대만 있는 상태 — 에이전트가 처음 일할 때 분석부터 한다)
3. 분석 — 경량 계획서 하나에 묶어 서버 에이전트(`<이름>-ops`)에게 넘긴다(`scripts/delegate.sh <이름>-ops --plan … --here`). 작업자 지시:
   ```
   서버 <이름> 을 읽기 명령만으로 분석해 docs/knowledge/servers/<이름>/structure.md · gotchas.md 를 채운다.
   접속은 scripts/ssh-run.sh <이름> -- <명령> 으로만. 서버에 아무것도 쓰지 않는다.
   볼 것: OS · 커널 · CPU · 메모리 · 디스크 / 서비스(systemctl list-units --type=service --state=running · pm2 ls · docker ps)
   / 열린 포트(ss -ltnp) / 프록시(Caddy · nginx 설정 — 도메인 → 넘기는 곳) / 배포 경로(서비스 정의의 WorkingDirectory · 컨테이너 마운트)
   / 로그 자리 · 크론 · 타이머 / 팩 레포 연결(배포 경로의 git remote · package.json name 을 pack.json repos 와 맞춰 본다).
   .env* · 키 · 인증서 파일은 내용을 읽지 않는다(있는지 · 크기만). 주소 · 계정 · 비밀값은 문서에 적지 않는다.
   모르는 칸은 "확인 필요". 팩 레포와 이어진 것은 pack.json servers[] 그 항목의 repos · paths 에 적는다.
   끝나면 pack/agents/<이름>-ops.md 맨 위 description 의 "분석 전 —" 문장을 무엇이 도는 서버인지로 바꾼다
   (서비스 이름 · 도메인 · 연결된 팩 레포 — 아테나가 요청을 이 서버로 고르는 말. 콜론+공백은 쓰지 않는다). 모르면 그 문장은 그대로 둔다.
   ```
4. 다이어그램 — `/diagram` 으로 서버 그림 하나(`docs/diagrams/AUTHORING.md` "서버 그림") · `ROUTING.md` 그 서버 줄의 "무엇이 도나" 칸("분석 전 —") 채우기 — 3단계가 에이전트 description 에 적은 말과 같게
5. 보고 — 등록한 서버 · 분석 요약(서비스 · 포트 · 연결된 팩 레포) · "확인 필요" 칸 · 다이어그램 주소

서버 작업도 계획서 하나에 묶는다(경량 `plans/task/`) — 서버를 바꾼 작업은 Progress 에 **바꾼 파일 · 백업 위치 · 실행한 명령** 을 한 줄씩 남긴다. 팩 레포에서 배포된 코드는 서버에서 고치지 않고 그 레포에서 고쳐 배포 흐름으로 올린다 — 서버에서 직접 고치는 것은 서버 설정뿐(계획서 결정 D3). 서버 보호는 **정말 위험한 것만 묻는다**(2026-11-27 결정 "앵간한건 다 빼자" — 11-11 "위험한 것만 묻는다" 를 더 좁혔다) — 서버에는 `scripts/ssh-run.sh` 로만 들어가고(바로 가는 ssh · scp · rsync 는 훅 `scripts/hooks/server-guard.py` 가 막는다), 판정(`scripts/lib/server_allow.py` — 정본)대로 재부팅 · 전원 끄기(`systemctl isolate reboot.target` 무리 · `systemd-run` 안 포함) · 디스크(`mkfs` · `fdisk` · `parted` · `dd` · `mount` · `umount` — `fdisk -l` · 인자 없는 `mount` 같은 보기는 바로) · 방화벽 바꾸기(`ufw` · `iptables` · `nft` · `firewall-cmd` — `status` · `-L` · `list` 는 바로) · 사용자 · 권한(`useradd` · `userdel` · `usermod` · `passwd` · `visudo` · sudoers · `/etc/passwd` 무리 · `/etc/ssh` 쓰기 · `.ssh` 읽기 · 쓰기 — `ls` · `stat` 같은 목록 보기는 바로) · 재귀 삭제(`rm -r` · `rm -rf` · `find -delete`) · 비밀 파일 읽기 · 출력(.env · 키 · 인증서 이름 · `env` · `printenv` · 인자 없는 `set` · `export -p` · `declare -p` · `ps e` · `systemctl show -p Environment` · `docker inspect` · 이름에 TOKEN · PASSWORD 가 든 `$변수`) · 클라우드 메타데이터 주소(`169.254.*` · `metadata.*`)만, 그리고 보호 경로(sudoers · `/etc/passwd` 무리 · `/etc/ssh` · `.ssh` · `/dev`) `--put`(diff · 원격 백업 위치를 보여 준다)만 [작업] 확인 요청을 연다. `;` · `&&` · `|` · `$( )` · 백틱 · `sh -c '…'` · `sudo` · `xargs` 안에 넣어도 명령마다 같은 검사를 한다. 그 밖은 모두 바로 돈다 — 읽기 · 파일 쓰기 · 서비스 재시작 · 멈춤 · 켜기/끄기 · 설치/제거 · crontab · 재귀 복사 · `sh -c` · 명령 치환 · 변수 · `*` 펼침 · 판정 못 한 명령 · 실행 자리(`/etc/systemd` · `/usr/local/bin` · cron · 셸 rc) 쓰기 · 보통 경로 `--put`(백업 뒤 덮어쓴다). 확인 요청이 뜨면 답이 `실행` 이면 `ATHENA_SERVER_APPROVED=<요청 id>` 를 붙여 다시 낸다(60분 안 · 한 번만 — 쓴 승인은 `<팩 데이터>/state/server-approvals-used` 에 적혀 다시 쓰지 못한다). 서버 확인 요청(명령 key `server-cmd:*` · 파일 올리기 `--put` key `server-put:*`)에는 위임 에이전트 세션(reviewer 포함)이 `request answer` · `request cancel` 을 부르지 못한다(훅이 요청을 읽어 본다 — 자기 확인 요청에 스스로 답하는 길 · 계획서 결정 R1). 아테나(리드 — `ATHENA_AGENT` 없는 본체 세션)는 `request answer <id> --by lead --choice 실행` 으로 승인하고 `request cancel` 로 닫는다 — 사용자가 [작업] 탭을 일일이 누르지 않게(2026-11-21 사용자 결정 "아테나만 승인 가능하게" · 답한 사람은 `lead` 로 남는다). 다른 질문 · 결정 요청의 대화 답 · 취소는 그대로 된다 · 요청 id 를 변수로 넘기거나 요청을 못 읽으면 막는다. 비밀 파일 이름 검사(`cat` · `--get` · `--put` 이 같은 `server_allow.py secret`)는 **흔한 이름만** 막는다(.env · 키 · 인증서 · `ssh_host_*_key` · `.docker/config.json` · `.kube/config` …) — 모든 비밀 파일을 알지는 못한다. 등록 시험(`true`) · 앱 서버 상태 칸 갱신도 바로 되는 읽기 명령만 쓴다 — 상태 칸은 `scripts/ssh-run.sh <이름> --status`(고정 읽기 명령 · 부하 · 메모리 · 디스크 · systemd · docker · 요청을 열지 않고, 확인이 필요한 판정이 되면 실패로 끝난다)를 몇 분마다 부른다.
빼기: `bin/athena server remove <이름>` — 팩 자동 백업 뒤 `pack.json` 항목 · 에이전트 · 지식 · ROUTING 줄을 지운다(서버 자체는 건드리지 않는다).
