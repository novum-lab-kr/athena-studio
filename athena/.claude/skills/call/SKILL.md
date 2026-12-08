---
name: call
description: 담당 에이전트를 그 레포 workspace 에 pane 으로 바로 띄웁니다. 브랜치를 먼저 물어 워크트리를 만들고 그 폴더에서 띄우며, 요청은 그 pane 에서 직접 합니다. 대화하며 범위를 좁혀 가는 작업에 씁니다.
argument-hint: "<에이전트> — 예: web-fe · api-be (목록은 pack/ROUTING.md)"
---

# 에이전트 띄우기 (브랜치·요청은 pane 에서)

대상: $ARGUMENTS

Claude는 `/call`, Codex는 `$call`으로 같은 정본을 읽는다. 인자는 사용자가 스킬 이름 뒤에 쓴 텍스트를 읽고 `$ARGUMENTS`가 치환되지 않았으면 그 문자열을 명령에 넘기지 않는다. 질문은 Claude AskUserQuestion · Codex request_user_input 으로 같은 질문 · 선택지를 쓰고, 쓸 수 없는 모드면 같은 선택지로 공통 요청(`bin/athena request open --kind question` · `docs/requests.md`)을 연다.

권장 방식(docs/team-lead.md 3단계 "프롬프트 없이 pane 을 열고 그 안에서 작업을 지시한다")을 한 번에 한다. **아테나는 브랜치를 묻고 워크트리를 만들어 그 폴더에서 띄우기만 한다.** 요청을 받아 진행하는 것은 pane 안의 에이전트가 한다.

> 브랜치를 pane 안에서 정하면 claude 가 athena 루트에서 켜진 채로 남아, pane 의 작업 폴더가 워크트리 대신 athena 루트로 보인다. 그래서 워크트리를 **먼저** 만들고 `--cwd` 로 띄운다.

## 동작
1. 인자 = 에이전트 이름(`.claude/agents/<이름>.md`). 없거나 틀리면 에이전트 목록을 보여 주고 묻는다. `reviewer` 는 이 스킬로 띄우지 않는다(리뷰는 아테나에게 "리뷰해줘" — 계획서·워크트리를 붙여 `delegate.sh reviewer` 로 띄운다)
   - **역할 에이전트**(팩 `pack.json` `roles` — pm · strategy · growth · legal · tech · design)는 레포가 없다 — 2~4 를 건너뛰고 브랜치를 묻지 않는다. 5 를 `--cwd <본체 루트>` 로 띄운다 — 작업 공간은 역할 이름이 아니라 **아이템 이름**(같은 아이템의 역할들이 한 칸에). 사용자가 어느 아이템인지 말했으면 `--item <아이템>`(영문 소문자 · 숫자 · `-` — `docs/knowledge/items/<아이템>/` 폴더 이름)을 붙이고, 아니면 묻지 않고 그냥 띄운다(맥락 문서 있는 아이템이 하나면 그 칸 · 아니면 띄울 때마다 따로인 임시 칸 `new-item-<무작위 6자>` — 맥락 문서를 쓰면 아이템 이름으로 바뀐다 · 아이템 이름이 레포 이름과 같으면 그 레포 칸). 사용자가 그 pane 에서 직접 논의한다
2. 브랜치 정보를 뽑는다 — 다른 도구를 먼저 부르지 않는다:
   ```bash
   scripts/call-branch-info.sh <에이전트>
   ```
   `target`(new-branch.sh 대상) · `repo` · `main`(메인 체크아웃 상태·미커밋 개수) · `candidate`(최근 작업 브랜치 0~3개 — 브랜치·로컬/원격·최근 활동·체크아웃 위치)
   - **`direct` 줄이 있으면(main 직접 레포 — 팩 `direct: true`) 3·4 를 건너뛴다**: 브랜치를 묻지도 만들지도 않고 `direct` 의 메인 체크아웃 경로를 `<워크트리>` 자리에 쓴다. 띄우기 전 한 줄 — `📋 경량으로 진행합니다 — /call · main 직접(브랜치·워크트리·PR 없음) · <메인 체크아웃 상태>`. 메인 체크아웃이 그 브랜치가 아니거나 뒤처졌으면 알린다
3. 곧바로 질문(Claude AskUserQuestion · Codex request_user_input — 위 규칙) — 질문 '어느 브랜치로 작업할까요?'(header '브랜치'). 선택지는 후보마다 '<브랜치> 이어 쓰기'(description 에 로컬/원격·최근 활동) + '새 브랜치 만들기'(description 'Other 에 티켓 번호나 fix/설명을 적어 주세요'). 질문 앞에 두 줄로 알린다 — `📋 경량으로 진행합니다 — /call 로 담당자를 지정한 작업 (여러 레포·API 로 커지면 정식)` 와 메인 체크아웃 상태
   - 같은 레포에 이미 다른 pane 이 도는 브랜치(후보의 체크아웃 위치가 워크트리이고 그 브랜치 pane 이 떠 있음)는 description 에 "진행 중 pane 있음" 을 적는다 — 같은 작업을 둘이 만지지 않게
4. 워크트리를 만든다 — 후보를 골랐으면 `scripts/new-branch.sh <브랜치> <target> --reuse`, 새 이름이면 `--reuse` 없이. 새 이름인데 '⚠️ 이미 있다' 가 나오면 그 내용을 전하고 '그대로 이어 쓰기 / 다른 이름' 을 다시 묻는다. 출력의 워크트리 경로를 쓴다
5. 띄운다:
   ```bash
   scripts/delegate.sh <에이전트> --cwd <워크트리> --plan new "<에이전트> 작업 (pane 에서 지시)"
   ```
   - 경량 계획서(`plans/task/…`)를 빈 지시로 만들고, 담당 레포 workspace 에 pane 을 지시 없이 띄운다. Work ref 에 워크트리·브랜치·pane 이 적힌다
   - 에이전트는 브랜치·미커밋 상태를 한 줄 보고하고 요청을 기다린다. 첫 요청을 받으면 계획서 제목·`## 지시` 를 그 요청으로 채운다. 끝나면 Status `ready_for_review`
6. pane id · workspace · 브랜치 · 계획서 경로를 한 줄씩 알리고 "그 pane 에서 요청하면 된다" 한 줄

현황판(`/board`)에 계획서 카드가 **진행 중**으로 뜨고 `🤖 <에이전트>` 배지가 붙는다.

## 커밋
- 사용자가 그 pane 에서 **"커밋해줘"** 라고 하면 에이전트가 `scripts/commit.sh` 로 로컬 커밋한다 — 워크트리·보호 브랜치·기존 스테이징·지정 파일을 확인하고 엄격 검증 뒤 커밋, 계획서 `## Commits` 에 기록. 메인 체크아웃이면 거부되고 사용자가 명시해야 `--allow-main-checkout`
- `/call` 은 경량 계획서지만 **넓은 수정이면 자동 리뷰** — 에이전트가 넓은 수정(새 기능 · 구조 변경 · 여러 파일 로직 · 보안 · 데이터 · 외부 계약)을 끝내 보고하면 묻지 않고 바로 리뷰를 띄운다(작은 수정 · 리뷰 지적 반영 뒤에는 띄우지 않는다 · 끝났을 때 `pr-auto.mjs --wide` 판정으로 가른다(기준 `docs/pr-auto.md` "바로 머지 앞의 리뷰")). 자동 리뷰나 **"리뷰해줘"** → 에이전트가 `scripts/delegate.sh reviewer --cwd <워크트리> --here --plan <계획서>` 로 같은 탭 옆에 reviewer pane 을 띄운다. reviewer 는 결론을 계획서 `- Review result:` 줄로 남긴다
- **"PR 올려줘"** → 한 마디로 끝까지 — 커밋 안 된 작업은 `commit.sh` 로 커밋하고, 작업 내용으로 제목·본문을 정리해 묻지 않고 `prBase` 로 draft PR (레포 하나짜리 작업만. 규칙 `docs/knowledge/common/git.md` "PR 올리기"). PR 끔 레포(`autoPr: false`)는 일반 PR 이 막혀 있다 — 에이전트가 같은 명령에 `--user-pr` 를 붙이고, 끝나면 저절로 가는 길은 PR 이 아니라 `--direct-merge`
- 직접 `git commit`·`git add -A`·`git push`·`gh pr create` 는 FE 세션 보호 훅이 막는다. 여러 레포에 걸친 작업의 push·PR 은 아테나에게

## 주의
- 요청이 여러 레포·API·구조 변경으로 커지면 에이전트가 멈추고 알린다 → 아테나가 정식 계획서(`docs/plan-template.md`)로 옮긴다
- 커밋·PR 은 사용자가 정한다
