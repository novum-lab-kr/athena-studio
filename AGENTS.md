# athena-studio — 개발 안내 (Claude Code · Codex 공통)

이 레포를 **고치는** 에이전트용 정본. Codex 는 이 파일을, Claude Code 는 `CLAUDE.md`(이 파일을 불러온다)를 읽는다. 앱이 무엇인지는 [`README.md`](README.md)(제품 소개 · [한국어](README.ko.md)), 켜기 · 배포판 · 화면 · 데이터 자리 · 구조는 [`docs/development.md`](docs/development.md).

> **`athena/CLAUDE.md` · `athena/AGENTS.md` · `athena/.claude/rules/` 는 따르지 않는다.** 코어 본체에서 아테나(팀 리드)를 켤 때의 페르소나 규칙이다("직접 코드를 작성하지 않는다" · 계획서 · `commit.sh` 등). 이 레포에서 `athena/` 코드를 고칠 때도 이 문서가 기준이다 — 그 파일들은 고칠 대상일 뿐이다.

## 레포 경계
- `src/` · `scripts/` · `bin/` · `test/` — Electron 앱
- `athena/` — 스튜디오 코어의 **정본**. 코어를 고치면 여기서 고치고 여기 커밋한다. 이 폴더를 본체로 직접 쓰지 않는다
- 사용자의 `~/.athena-studio/core` · `bodies/` 는 설치본이다 — 소스로 고치지 않는다(다음 업데이트에 덮이거나 `core-edits` 백업으로 빠진다)

## 명령
```sh
npm install       # postinstall: spawn-helper 권한 · .dev-app/Athena Dev.app 만들기 (새 워크트리는 코어 new-branch.sh 가 scripts/worktree-setup.sh 로 npm ci · Electron 설치까지 해 준다)
npm start         # 코어 번들 · 화면 빌드(dist/renderer) 만들고 개발 앱 켜기(맥)
npm run build:renderer # 화면만 빌드(vite build — 켤 때 저절로 돈다)
npm run check     # 문법(node --check · .mts 는 scripts/check-ts.js — 목록은 package.json 에 손으로) · 끝에 화면 빌드(renderer .ts 문법)
npm run typecheck # 타입 검사(tsc — tsconfig.json · src/renderer/tsconfig.json · athena/jsconfig.json)
npm test          # test/*.test.js (node:test) — 순수 로직 + 데몬 통합(실제 pty)
```
맥 배포판은 `npm run package:mac`(electron-builder · `scripts/package-mac.js` → `dist/release/` · `docs/development.md` "배포판 (맥)"). 앱 코드 빌드는 화면만 — 아래 "TypeScript". 서버 · CI 에서는 Electron 을 띄우지 않는다 — 화면 확인은 맥에서. Node 22.18 이상(`.mts` 를 타입 지우기로 바로 읽는다 — 아래 "TypeScript").

## TypeScript (섞어 쓰는 중)
- **앱 Node 쪽은 빌드 없음** — Electron 44(Node 24)가 `.mts` 를 타입만 지우고 바로 실행한다. 데몬 띄우기는 JS 때와 같다
- **화면(renderer)은 Vite 빌드** — `src/renderer` 의 `index.html` · `tray.html` 을 `vite.config.mts` 가 `dist/renderer/`(git 무시)로 묶고 main 은 그쪽을 연다. `npm start` · ⚙ 업데이트 뒤 다시 켜기(`scripts/dev-app.js start`)가 켤 때마다 빌드한다 — 실패하면 이전 빌드로 켜고 경고(⚙ 업데이트 뒤면 앱이 알림) · 이전 빌드도 없으면 켜지 않는다. 지켜보며 다시 빌드하지 않는다 — 화면을 고쳤으면 앱을 다시 켠다
- Electron 진입점은 `src/main.mts`(ES 모듈 · `package.json` `main`) — Electron 이 이 파일을 끝까지 읽은 뒤 ready 를 낸다(`app.setName` · `setPath` 는 ready 전). 가져온 모듈은 본문보다 먼저 도니 `src/main/*.mts` 맨 위에서 app 자리를 읽지 않는다
- 앱 Node 쪽(main · daemon · `src/lib`) **새 파일은 `.mts`**(ES 모듈). `.ts` 는 안 된다 — 레포가 CommonJS 라 `import`/`export` 를 쓴 `.ts` 를 tsc 가 막는다
- 가져올 때 확장자까지: `require('./lib/requests.mts')` · `import { x } from './y.mts'`. 타입만이면 `import type`
- **지울 수 있는 문법만** — enum · namespace · 생성자 매개변수 속성 · `import x = require()` 금지(`erasableSyntaxOnly` · `scripts/check-ts.js` 가 막는다)
- JS 파일은 맨 위 `// @ts-check` 를 붙인 것만 검사한다(`checkJs` 를 전역으로 켜면 옛 오류 수천 개). 붙인 파일 · `.mts` 는 오류 0 을 지킨다
- renderer 는 모두 `.ts` · `.tsx`(옛 `renderer.js` 는 R3 에서 기능별 파일로 다 옮겨 지웠다). 진입점 `entry.ts` 가 `ui/index.ts` 다음에 시작 `main.ts` 를 싣는다(main.ts 가 나눈 묶음 — `core.ts` · `terminal.ts` · `screen.ts` · `space-actions.ts` · `browser.ts` · `work.ts` · `detail.ts` … — 을 모두 import 하고 맨 끝 `init()` — 다른 묶음을 진입점에서 따로 먼저 싣지 않는다). 묶음끼리는 서로 import 한다(순환 import · 묶음 사이 사용은 함수 안에서만 — 모듈 맨 위에서 다른 묶음 값을 부르지 않는다). 다른 묶음이 바꾸는 변수는 가진 쪽의 `export let` + `setX`. 문법은 `check` 끝 화면 빌드가 본다. 트레이는 `tray.ts`(`tray-entry.ts` 가 싣는다 · `../lib/i18n.mts` 를 직접 import · `trayPanel` 전역 타입은 그 파일 안). renderer 새 파일은 `.ts`(Vite 가 지운다 · 같은 지울 수 있는 문법만) · 타입 검사는 `src/renderer/tsconfig.json`(DOM · strict). 화면이 같이 쓰는 `src/lib` 4개(layout · space-names · pane-keys · i18n)는 `.mts` — main · 데몬 · 화면 모두 import(화면은 이름공간째 옛 이름 `StudioLayout` 등으로)
- 화면 진입점은 **정적 import 만** — main 이 창을 다 읽자마자(`did-finish-load`) 한 번 보내는 것(트레이 `tray:update`)이 있어 동적 `import()` 로 늦게 실으면 놓친다
- **React 화면**(결정 D2 · 첫 화면 ⚙ 설정 PR-R4) — 새 화면 · 크게 고치는 화면부터 `src/renderer/ui/*.tsx`. 바닐라와 섞는 틀은 `ui/bridge.ts` 하나: 바닐라가 가진 몸통 칸에 `mountIsland` 로 띄우고 닫을 때 내린다(껍데기 — 열기 · 닫기 · Esc · 바깥 누르기 · 포커스 돌려주기 — 는 바닐라 그대로) · 문구는 `useSay`(`core.ts` 가 `StudioUi.connect({ say, showToast })` · 언어가 바뀌면 `main.ts` 가 `textsChanged()`) · 바닐라와 같이 보는 값은 `createStore` + `useStore` · preload 는 `studio` 전역 그대로(화면 `.ts` · `.tsx` 가 부르는 것만 `src/renderer/studio-api.d.ts` 에 타입). 바닐라 `.ts` 는 React 화면을 `./ui/index.ts` 의 `StudioUi` 로 import 한다(전역은 없다). 새 `.tsx` 는 `test/i18n-usage.test.js` `SCRIPT_FILES` 에 더한다. Vite 개발 서버(HMR)는 쓰지 않는다 — CSP `script-src 'self'` 가 React 미리 싣기 인라인 스크립트를 막는다
- renderer 가 실행 중에 만드는 경로는 번들러가 못 본다 — 로고(`assets/logo/…`)는 빌드가 폴더째 복사하고, `ICON_ROOT`(`../../node_modules/material-icon-theme/icons`)는 `dist/renderer` 가 레포 뿌리에서 두 칸 아래라 맞는다(outDir 을 옮기지 않는다)
- preload(`preload.js` · `preload-tray.js`)는 JS + `// @ts-check` — `sandbox: true` 라 한 파일 · `require('electron')` 만 된다(`.mts` · 다른 파일 require 안 됨)
- 데몬 CLI `src/daemon/cli.js` 는 JS + `// @ts-check` — `bin/athena-studio-cli` 가 pane 밖에서 PATH 의 node 로 부를 수 있다(그 node 가 타입 지우기를 못 할 수 있다). 그래서 cli.js 가 부르는 `protocol.js` 도 JS
- 코어 `athena/` 는 `.mjs` 그대로 + JSDoc · 고치는 파일부터 `// @ts-check`(설치본은 node 로 바로 실행 — 빌드를 끼우지 않는다)
- `.mts` 를 CommonJS 에서 `require` 하면 고정된 이름공간 객체다 — 테스트에서 모듈 함수를 바꿔 끼울 수 없다(인자로 넘긴다)

## 검사
- 앱을 고쳤으면 `npm run check` · `npm run typecheck` · `npm test`. node-pty 를 못 불러오면 데몬 통합 테스트가 **skip** 된다(`test/daemon.test.js`) — 통과 숫자만 보지 말고 skip 이 없는지 본다
- 터미널 저장·복원·재접속을 고쳤으면 `test/daemon-reload.test.js` · `test/daemon.test.js`로 화면 내용과 입력 모드(마우스 추적·인코딩 등)를 함께 확인한다. 이전 구현에서 실패·수정 뒤 통과하는 회귀 시험을 남기고, `scope-tests.mjs`의 표준 시험 선택에 포함되는지 확인한다. 격리 화면에서는 재접속 전후 실제 휠 전달도 비교한다(일반 셸·마우스 비사용·기본·SGR 모드). 실제 Claude/Codex 확인은 `docs/development.md`의 재접속 절차를 따르고 격리 실험 결과와 구분한다.
- `npm test` 는 코어를 보지 않는다. `athena/` 를 고쳤으면 고친 곳에 맞는 코어 검사를 따로(`athena/` 에서):
  - `test/packs-test.sh`(본체 하나 · 약 1분) · `test/requests-test.sh`(사람에게 묻는 요청 · 약 30초) · `test/bodies-test.sh`(여러 본체 · update · 약 2분) · `test/bundle-test.sh`(번들 코어 · 약 1분) — 모두 임시 폴더에서 돌고 지운다(`KEEP=1` 이면 남김)
  - PR 자동 리뷰(`scripts/pr-auto.mjs` · `scripts/lib/pr-auto.mjs`)를 고쳤으면 `test/pr-auto-*-test.sh` 여덟 개(주제별 · 공통 준비는 `test/_pr-auto-lib.sh` · 각 몇 초~몇 분 · 가짜 리뷰어 · GitHub 를 건드리지 않는다) — `unit`(판정 · 표시 줄 · 대상 · 라벨) · `diff`(큰 diff) · `reviewers`(가짜 리뷰어 실행 · 직접 실행 판정) · `ship`(ship.sh · commit.sh 이어지는 곳) · `merge`(머지 확인 · 알림 · 끊긴 뒤 이어받기) · `rounds`(리뷰 라운드 · 짧은 리뷰 · 옛 줄 읽기) · `direct`(PR 끔 바로 머지 · 리뷰 문 · 보안 문) · `delegate`(지시문). 검증 범위가 헬퍼 · pr-auto 를 따라 골라 준다
  - 운영 확인 관문(`athena/scripts/lib/live-check.mjs` — 서버 · 데이터 계획서를 done 으로 옮길 때 `- Live check:` 줄 · 현황판 이동 · 자동 완료 · `local-finish.mjs`)을 고쳤으면 `test/live-check-test.sh`(몇 초)
  - 최근 정정(`athena/scripts/recent-corrections.mjs` — 리드 기록 [정정] 줄 → `delegate.sh` 지시문 절 · 학습 후보)을 고쳤으면 `test/recent-corrections-test.sh`(몇 초 · 임시 본체)
  - 주간 점검(`athena/scripts/weekly-check.mjs` — 지난 한 주 정정 · 다시 고친 수 · 리뷰 바퀴 · 토큰 보고서 · 현황판의 한 시간 타이머)을 고쳤으면 `test/weekly-check-test.sh`(몇 초 · 임시 본체 · 가짜 대화 기록)
  - 머지 뒤 전체 검증(`scripts/full-verify.mjs` · `scripts/lib/full-verify.mjs` — 그림자 · 하루 한 번 · 실패 이슈 · 현황판의 한 시간 타이머 · pr-auto 의 머지 뒤 띄우기)을 고쳤으면 `test/full-verify-test.sh`(몇 초 · 임시 코어 사본 · 임시 git 레포 · 가짜 검증 스크립트)
  - 현황판 자동 완료 · 자동 보관 판정(`scripts/board/plan-bind.mjs` · `server.mjs` `autoDonePlans` · `autoArchive` · 묶인 pane)을 고쳤으면 `test/board-auto-test.sh`(몇 초 · gh · 화면을 부르지 않는다)
  - 현황판 PR 자동 리뷰 안전망(`server.mjs` `autoReviewPlans` — 같은 HEAD 한 번 넣기 · 계획서 "- Auto review:" 줄을 지우면 같은 HEAD 다시 넣기)을 고쳤으면 `test/board-auto-review-requeue-test.sh`(몇 초 · 임시 코어 사본 · 가짜 gh · 가짜 처리기 잠금으로 진짜 현황판 서버)
  - 끝난 에이전트 pane 자동 닫기(`scripts/board/pane-close.mjs` · `server.mjs` `closeFinishedPanes`)를 고쳤으면 `test/board-pane-close-test.sh`(1~2분 · 임시 코어 사본 · 가짜 gh · 가짜 화면 CLI 로 진짜 현황판 서버 · 판정 함수는 `board-auto-test.sh`) · 백그라운드 명령이 도는지 보는 판정은 `athena/scripts/lib/agent_turn.py` `background_now` 한 곳(현황판 · reviewer 감시 `reviewer-autoclose.sh` · 끝 알림 훅이 같이 쓴다) — 고쳤으면 `test/reviewer-autoclose-test.sh` · `test/agent-done-notify-test.sh` 도
  - 끝난 작업 워크트리 정리(`scripts/board/worktree-cleanup.mjs` — 계획서 자동 완료 · 자동 보관 · 이슈 [아카이브] 가 같이 쓴다)를 고쳤으면 `test/worktree-cleanup-test.sh`(몇 초 · 임시 git 레포 · 머지됨 · 미커밋 · 안 올린 커밋 · pane 사용 중 · direct)
  - 워크트리 자리 훑기(`scripts/board/worktree-sweep.mjs` — 계획서 정리가 놓친 머지된 워크트리 · 남길 조건 · 기록 `state/worktree-sweep.json` · `server.mjs` 타이머)나 `worktree-cleanup.mjs` 의 반영 판정을 고쳤으면 `test/worktree-sweep-test.sh`(약 1분 · 임시 코어 사본 · 임시 레포 · 가짜 lsof 로 진짜 현황판 서버)
  - 현황판 클로드 학습 폴더 계산(`scripts/board/claude-paths.mjs`)을 고쳤으면 `test/claude-paths-test.sh`(몇 초 · 임시 레포)
  - 현황판 계획서 진행 칸(`scripts/board/plan-progress.mjs` — 기다리는 것 · 마지막 움직임 · 단계 · stale · `scripts/lib/events.mjs` `planActivity`)을 고쳤으면 `test/plan-progress-test.sh`(몇 초 · 임시 사건 기록) · 앱이 읽는 쪽은 `test/work-model.test.js`
  - 일반 빈 칸 자동 완료 알림 · 묶인 pane 이 닫힌 계획서의 이어 갈 이슈 · 머지 · 닫힌 PR 의 자동 리뷰 요청 거두기(`server.mjs` `noteLeftover` · `followUpClosedPlans` · `closeDonePrRequests`)를 고쳤으면 `test/board-plan-followup-test.sh`(몇 초 · 임시 코어 사본 · 가짜 gh · 가짜 화면 CLI 로 진짜 현황판 서버 한 주기)
  - 멈춘 일 고르기(`server.mjs` `applyStale` · POST `/api/stale` — [닫기] Status done · [이어 하기] 아테나 pane 한 줄 · [그대로] `- Stale keep:` 줄 · 지금 멈춘 일만 받기 — 맥 [작업] · 폰 `plan.stale` 이 같은 길 · 고른 결과를 수집 전에 지금 상태에 바로 고쳐 넣기 `patchPlan`)를 고쳤으면 `test/board-stale-test.sh`(약 30초 · 임시 코어 사본 · 가짜 화면 CLI 로 진짜 현황판 서버 · 느린 수집 흉내)
  - 현황판 이슈 탭 Action required 사유(`scripts/board/index.html` `actionReasons` · `leadWord` · `plan-progress.mjs` `asked`)를 고쳤으면 `test/board-issue-reasons-test.sh`(몇 초 · 사유가 겹치는 모든 조합 · 서버를 띄우지 않는다)
  - 이슈 카드에 계획서 합치기(`server.mjs` — 계획서 `Issue:` 줄의 이슈 여럿 · 작업 중 발견) · 계획서 보관 때 묶인 이슈 경로 고치기(`scripts/board/archive.mjs`)를 고쳤으면 `test/board-multi-issue-test.sh`(몇 초 · 임시 코어 사본 · 가짜 gh · 가짜 화면 CLI 로 진짜 현황판 서버 두 주기)
  - GitHub 이슈 감시(`scripts/board/github-issues.mjs` · `server.mjs` `githubIssues` · `/api/github-issues`) · 현황판이 연 아테나 pane 의 셸 시작 질문 복구(`scripts/board/shell-start.mjs`)를 고쳤으면 `test/github-issues-test.sh`(몇 초 · 가짜 gh · 가짜 화면 CLI 로 진짜 현황판 서버 한 주기)
  - 현황판이 pane 에 지시를 넣는 순서(`scripts/board/pane-delivery.mjs` · `server.mjs` `sendToPane` — 질문 창이 떠 있으면 미뤘다가 닫히면 넣기)를 고쳤으면 `test/pane-delivery-test.sh`(몇 초 · 가짜 화면)
  - 현황판 사용량(`server.mjs` `readUsage` · `readClaudeUsage` — `/api/state` `header.usage`, 메뉴 막대가 읽는다)을 고쳤으면 `test/board-usage-test.sh`(몇 초 · 임시 코어 사본에서 진짜 현황판 서버 · 가짜 claude · gh)
  - 무거운 명령 줄서기(`athena/scripts/heavy.sh` 자리 · 메모리 여유 · CPU 부하 조건 · `scripts/lib/packs.mjs` · `server.mjs` 의 잠금 읽기)를 고쳤으면 `test/heavy-test.sh`(약 80초 · 임시 잠금 경로 · 가짜 memory_pressure · 가짜 sysctl 부하 · 가짜 개발 서버 — 개발 서버 자리 놓기 · 대기 시간 환경값)
  - 지문 생성(`athena/scripts/sync-fingerprint.mjs` — 기준 ref 없는 레포 건너뛰기 · pending 정리)을 고쳤으면 `test/sync-fingerprint-test.sh`(몇 초 · 임시 레포 · 네트워크 없음)
  - 역할 에이전트(`scripts/lib/init.mjs` `ROLES` · `scaffoldRoles` · `backfillRoles` · `athena roles backfill` · `init --repos none` · 템플릿 `role-*.md` · `item-context.md` · `athena_config.py` `needs_first_run`) · 서버 판단 재료 채우기(`backfillJudgment` 의 servers)를 고쳤으면 `test/roles-test.sh`(몇 초 · 임시 본체 · 레포 없는 팩 · 미리보기 · 두 번 실행) · 레포 판단 재료는 `test/judgment-test.sh`
  - 역할끼리 직접 넘기기(`athena/scripts/hooks/role-send.py` — 넘김 파일 `docs/knowledge/items/<아이템>/send/<받는 역할>.md` · 팩 밖 이름 거부 · 있는 pane 에 넣기 · 없으면 같은 아이템 칸에 새 계획서로 띄우기 · 양쪽 Progress)를 고쳤으면 `test/role-send-test.sh`(몇 초 · 가짜 화면 CLI · 가짜 delegate.sh · 임시 본체)
  - 역할마다 모델(`scripts/lib/models.mjs` · `athena_config.py` `model_of` · `delegate.sh` `--model` · 팩 `models`)을 고쳤으면 `test/models-test.sh`(몇 초 · 진짜 claude 를 부르지 않는다)
  - red-check(`scripts/red-check.mjs` · `scripts/lib/red-check.mjs` · `scripts/verify/red-check.sh` · `ship.sh` 의 red-check 연결)를 고쳤으면 `test/red-check-test.sh`(몇 초 · 가짜 레포 · 가짜 gh)
  - 토큰 사용량 측정(`scripts/token-usage.mjs` — 역할별 턴 · 토큰 · 단독 턴 · 받은 글 · 2만 자 넘는 범위 없는 Read · 예상 절감)을 고쳤으면 `test/token-usage-test.sh`(몇 초 · 가짜 대화 기록 · 진짜 `~/.claude` 를 읽지 않는다)
  - 절 하나만 찍는 명령(`scripts/doc-section.mjs`)을 고쳤으면 `test/doc-section-test.sh`(몇 초 · 임시 md)
  - 검증 범위 판정(`athena/scripts/verify/_lib.sh` `verify_scope_*` · `verify_key` · `scope-tests.mjs`)을 고쳤으면 `test/verify-scope-test.sh`(몇 초 · 임시 git 레포 · 문서만 고친 수정 판정 `verify_scope_docs_only` · `docs-check.mjs` · 대기 칸 `wait_ms`)
  - Actions 로 넘기기(`scripts/lib/handoff.mjs` · `pr-auto.mjs --handoff` · `commit.sh` · `ship.sh` 의 넘기기 갈래 · `docs/templates/actions/athena-handoff.yml`)를 고쳤으면 `test/handoff-test.sh`(몇 초 · 임시 레포 · 가짜 gh 응답 · 틀의 머지 단계를 진짜 git 으로)
  - git 없는 프로젝트의 맥 실행기(`scripts/local-finish.mjs` · `_lib.sh` `resolve_repo_dir` 의 `ATHENA_VERIFY_GITLESS` · `delegate.sh` 의 안내 줄)를 고쳤으면 `test/local-finish-test.sh`(몇 초 · 임시 코어 사본 · 가짜 화면)
  - 전체 검증이 작업 끝에 한 번만 도는지(`commit.sh` · `reuse.sh` · `ship.sh --direct-merge` · `pr-auto.mjs` 머지 조건 · merge 커밋 재사용 — `verify_key` · 공용 검증 `_generic.sh` 의 열쇠 `verify_use_repo_script`)를 고쳤으면 `test/verify-once-test.sh`(몇 초 · 임시 레포 · 가짜 검증 스크립트로 돈 횟수를 센다)
  - 검증의 코어 시험 동시 실행 · 통과 기록(`athena/scripts/verify/_lib.sh` `run_steps_parallel` · `verify_parallel_jobs` · `core-test-pass.sh` · `athena/test/_lib.sh` 의 기록)을 고쳤으면 `test/verify-parallel-test.sh`(몇 초 · 임시 git 레포). 동시 수는 `ATHENA_VERIFY_JOBS`(기본 코어 수의 절반, 최대 4) · 통과 기록 재사용을 끄려면 `ATHENA_VERIFY_NO_REUSE_CORE=1` · 기록 안 남기기 `ATHENA_TEST_NO_RECORD=1`
  - 레포 규칙 문서 찾기 · 싣기(`athena/scripts/lib/rule_docs.py` · `agent-context.py` 의 규칙 문서 절 · `compact-checkpoint.py` 의 다시 읽기 · `sync-fingerprint.mjs` · `init.mjs` 의 `ruleDocs`)를 고쳤으면 `test/rule-docs-test.sh`(몇 초 · 임시 레포)
  - 대화 압축 훅(`athena/scripts/hooks/compact-checkpoint.py` — 묶인 계획서 찾기 · 스냅샷 · 압축 뒤 안내 · 압축 창 80% 알림) · 대화 원문 찾기(`scripts/transcript-search.mjs`) · 리드 기록(`scripts/lead-log.mjs` · 답 끝 📝 줄을 받아 적는 Stop 훅 `scripts/hooks/lead-log-stop.py`)을 고쳤으면 `test/compact-checkpoint-test.sh`(몇 초 · 임시 본체 사본 · 가짜 대화 기록)
  - 시크릿 차단 훅(`athena/scripts/hooks/secret-guard.py`)을 고쳤으면 `test/secret-guard-test.sh`(몇 초 · 훅에 글자만 넣어 막힘 · 통과를 본다)
  - 서버 보호(`athena/scripts/lib/server_allow.py` 명령 판정 · `scripts/ssh-run.sh` · `scripts/hooks/server-guard.py`)를 고쳤으면 `test/server-guard-test.sh`(몇 초 · 바로 · 확인 표 · 숨긴 명령(sh -c · 치환 · sudo) · 가짜 ssh · scp · 요청으로 확인 · 승인 · 백업 순서). 서버 등록 · 빼기(`scripts/lib/servers.mjs` · `bin/athena server`)는 `test/packs-test.sh` 의 "서버 하나 더하기" 절(가짜 ssh)
  - 아테나 스스로 새로 시작하기(`athena/scripts/lead-fresh.py` — Checkpoint 확인 · 쉴 때 /clear · 계획서 · 대기열 대화 옮기기 · 재개 지시) · 대화 옮기기(`scripts/lib/lead_rebind.py` — 손 /clear 때 `scripts/hooks/pane-session.py` 도 부른다)를 고쳤으면 `test/lead-fresh-test.sh`(몇 초 · 가짜 화면 CLI · 임시 본체 사본) · 묻기 알림과 30분 쉬기(`compact-checkpoint.py` warn · `scripts/lib/lead_fresh_mark.py`)는 `test/compact-checkpoint-test.sh`
  - 에이전트 → 아테나 보내기(`athena/scripts/lead-send.py` — 못 받으면 모아 뒀다 넣기 · 닫혔으면 지금 아테나 pane 으로 · 못 넣으면 계획서 기록)를 고쳤으면 `test/lead-send-test.sh`(약 15초 · 가짜 화면 CLI · 가짜 bin/athena · 임시 본체 사본) — 다시 넣어도 되는 데몬 거절 글은 앱 `test/pane-submit.test.js` 가 같은지 본다
  - 백그라운드 대화의 pane 찾기(`athena/scripts/lib/pane_owner.py` — Claude Code 백그라운드 호스트가 다른 pane 번호를 물려줌 · `pane-session.py` 의 `owner_pane` · `lead-send.py` `caller_lead`)를 고쳤으면 `test/pane-owner-test.sh`(몇 초 · 가짜 ps · 가짜 화면 CLI · 임시 본체 · `HOOK_SRC` · `SEND_SRC` 로 고치기 전과 비교)
  - 위임 에이전트 끝 알림 훅(`athena/scripts/hooks/agent-done-notify.py` · `delegate.sh` · `agent-context.py` 의 훅 설정) · 차례 상태 파일(`athena/scripts/lib/agent_turn.py` — `state/agent-turn` · `state/lead-notices`)을 고쳤으면 `test/agent-done-notify-test.sh`(몇 초 · 가짜 화면 CLI · 임시 본체 사본 · `⏸ 멈춤:` · `질문으로 멈춤` 알림과 `plan.stop` 기록 · 차례 상태 · 받음 확인 기록 · `HOOK_SRC=<옛 훅>` 으로 고치기 전과 비교)
  - 현황판이 안 받은 에이전트 알림을 지키는 것(`athena/scripts/board/turn-watch.mjs` — 2분 다시 넣기 · 10분 [작업] 요청 · 선택 창 알림 · 지시 없이 5분 대기 알림) · 아테나에 알림 넣기 모듈(`athena/scripts/lib/lead-notice.mjs` — pr-auto 와 같이 쓴다)을 고쳤으면 `test/turn-watch-test.sh`(몇 초 · 가짜 넣기 · 가짜 요청) · 선택 창 판정 글(`athena/scripts/lib/prompt-menu.json`)은 앱 `src/lib/core.mts` `PROMPT_MENU` 와 같이 고친다(`test/prompt-menu.test.js`)
  - 계획서 지시 칸 검사(`athena/scripts/lib/plan-check.mjs` · `scripts/plan-check.mjs` · `delegate.sh` 의 띄우기 전 검사 — 경고만)를 고쳤으면 `test/plan-check-test.sh`(몇 초 · `test/fixtures/plan-check/` 의 G1~G4 통과 · B · A · C 걸림 · 사람용 앞부분 빈 칸 `human-empty` · CLI 종료 0 · `plan.check` 기록). 지표 탭 집계(`scripts/lib/metrics.mjs` `planChecks`)는 `test/metrics-test.sh`
  - 다이어그램 테마(`scripts/diagram-theme.mjs` · `.css`)를 고쳤으면 `test/diagram-theme-test.sh`(몇 초) — 그리고 `docs/diagrams/*.html` 에 다시 입힌다
  - 화면 계층(`scripts/lib/screen.py` · `screen.mjs`)을 고쳤으면 `scripts/screen-lint.sh` · `scripts/screen-check/check.sh`(golden 비교) · 경로를 바꿨으면 `scripts/path-lint.sh`
  - 위임 에이전트 훅 설정(`athena/scripts/lib/agent_hooks.py` — `agent-context.py` · `delegate.sh` 가 같이 쓴다) · 큰 파일 통째 읽기 막기 훅(`scripts/hooks/big-read-notice.py` — 같은 파일 첫 번째만 막음) · 시안 관문 훅(`scripts/hooks/send-gate.py` · `scripts/lib/visual_check.py` — `- Visual check:` 줄)을 고쳤으면 `test/agent-hooks-test.sh`(몇 초)
  - 긴 Bash 출력 줄이기 훅(`athena/scripts/hooks/bash-output-trim.py` — 8,000자 넘는 성공 출력은 앞 · 오류 줄 · 뒤 + 전문 파일)을 고쳤으면 `test/bash-trim-test.sh`(몇 초 · 훅에 입력만 넣는다). 줄인 글이 대화에 실리는지는 Claude Code 가 정하니 진짜 `claude -p --settings` 로 한 번 본다
  - 위임 에이전트를 띄우기 전 워크트리 폴더 믿음 미리 적기(`athena/scripts/lib/claude_trust.py` — `delegate.sh` 가 Claude 일 때 부른다 · `~/.claude.json` `projects.<워크트리 실제 경로>.hasTrustDialogAccepted`)를 고쳤으면 `test/claude-trust-test.sh`(몇 초 · 가짜 HOME · 진짜 claude 를 부르지 않는다)
  - reviewer 결론 기다리기(`athena/scripts/review-wait.sh` — 보안 검토를 같이 띄웠으면 `- Security result:` 줄도 같이)를 고쳤으면 `test/review-wait-test.sh`(약 10초 · 임시 레포)
  - `commit.sh` 의 미리 올린 변경 판정(이름 바꾸기 포함)을 고쳤으면 `test/commit-staged-test.sh`(몇 초 · 임시 레포)
  - `pr-auto.mjs` · `learn-review.mjs` 의 직접 실행 판정(`scripts/lib/is-main.mjs`)은 `test/pr-auto-reviewers-test.sh` 끝의 심볼릭 링크 검사가 본다
  - 자세한 것은 `athena/docs/pack.md` "여러 팩 테스트"

## 고칠 때 같이 바꾸는 곳
| 바꾸는 것 | 같이 |
|---|---|
| 데몬 ↔ 앱 · CLI 통신(요청 · 응답 · 알림 형식, 요청 하나 더하기도) | `src/lib/protocol.js` `PROTOCOL`(지금 7)을 올리고 그 위 주석에 한 줄 · `src/daemon/main.mts` · `src/daemon/cli.js` · `src/daemon-client.mts` · 코어 화면 계층 `athena/scripts/lib/screen.py`(CLI 를 부른다) · `athena/scripts/screen-check/fake-bin/athena-studio-cli` · `test/protocol.test.js` · `test/daemon.test.js`. 번호가 다르면 켤 때 데몬 다시 띄우기를 묻고, 사용자가 고르면 **pane 이 모두 닫힌다**(고르지 않으면 옛 데몬에 붙어 바꾸기 · 새 창이 막힌다) — `open-url` 처럼 올리지 않은 예외는 이유를 주석에 남긴 것만, 일반 규칙으로 넓히지 않는다 |
| 데몬 동작(`src/daemon/` · 데몬이 쓰는 `src/lib`) | `src/lib/protocol.js` `DAEMON_CODE` 를 올린다 — 앱이 낮은 판을 보면 pane 을 끄지 않고 새 코드로 바꿔 끼운다. 상태는 `daemon.mts` 인스턴스 칸에만(모듈 변수 금지 · 새 칸은 `afterReload`) · `main.mts` 는 바꿔 끼울 수 없으니 거기 약속이 바뀌면 양쪽 `KERNEL_COMPAT` 을 올린다 · `test/daemon-reload.test.js` |
| 팩 명령 약속(`pack … --json` 출력 · 오류 코드) | 앱 `src/lib/pack.mts` `CONTRACT` 와 코어 `athena/scripts/lib/bodies.mjs` `CONTRACT`(둘 다 4 — 데몬 `PROTOCOL` 과는 별개) · 출력 해석 · `packErrorText` · `scripts/fake-pack.js`(같은 모양으로) · `test/pack.test.js` · 코어 `athena/docs/pack.md` |
| 화면 문구 | 글은 `athena/docs/knowledge/common/writing.md` · 문구 취향 장부대로 · `src/i18n/{ko,en,ja,zh}.json` 네 곳에 같은 키 · 같은 `{자리}`(`test/i18n.test.js`). 문구를 부르는 새 화면 파일은 `test/i18n-usage.test.js` `SCRIPT_FILES` · `HTML_FILES` 에 더한다 |
| 새 `.js` 파일 | `package.json` `check` 목록(자동으로 찾지 않는다) — renderer 새 파일(`.ts`)은 진입점에서 import 하면 `check` 끝의 화면 빌드가 본다 |
| 새 `.mts` 파일 · JS → `.mts` 옮기기 | `package.json` `check` 의 `scripts/check-ts.js` 줄 · 부르는 곳의 `require` 경로(확장자까지) · 테스트의 `require` |
| `CHANGELOG.md` 줄 | **사용자에게 보이는 PR(제목 `feat` · `fix`)은 맨 위 절에 줄 하나 이상** — 머지 전 검사(`scripts/release-files.js gate`)가 머지될 판의 절(끝자리면 지금 minor · feat 면 새 minor)에 최신 태그 때 없던 줄을 요구한다 — 옛 절에 넣은 줄은 치지 않는다(`fix(test)` · `fix(ci)` · `fix(docs)` · `chore` · `docs` · `test` 등은 면제). 판 번호는 적지 않는다 — 그 줄을 처음 넣은 main 커밋의 태그를 git 기록에서 붙여(`scripts/changelog-versions.js`) 업데이트 창 · Release 본문이 이전 판 뒤 줄만 보인다. 이미 쓴 줄 글을 고치면 새 줄로 친다 · 줄은 `athena/docs/knowledge/common/writing.md` 대로 개조식 한 줄(en · 번역 모두 — 핵심 하나 · 명사형 끝(추가 · 수정 · 지원 · 개선 / Add · Fix …) · 세부는 ` — ` 뒤나 괄호에 하나 · 동작 설명 · 이유 문장 · 끝 마침표 없음) · `src/changelog/{ko,ja,zh}.json` 번역(키 = en 줄 · `test/release-notes.test.js`) · 사이트 줄 `docs/site-release-notes.json` 같은 minor 키(손님이 알아챌 것만 · 4개 언어 모두 앱 `CHANGELOG.md` · `src/changelog/` 의 그 줄 그대로 · `test/site-release-notes.test.js` · `docs/development.md` "배포판 (맥)") |
| 순수 로직 | `src/lib/` 에 두고 `test/<이름>.test.js` — Electron 없이 돈다 |
| 스튜디오 집 자리 · 번들 · 업데이트 · 초기화 | `src/lib/studio-home.js` 한 곳(`coreBundlePath` · `resetPlan`) · `test/studio-home.test.js` · `docs/development.md` "스튜디오 집과 데이터" |
| 메뉴 · 단축키 · 화면 동작 | `docs/development.md` "화면" · "팩" · "문제가 생기면" |

## 함정
- **화면은 `dist/renderer/` 를 연다** — `npm start` 를 거치지 않고 `electron .` 으로 바로 켜면(화면 확인 스크립트 등) 빌드가 돌지 않는다. 빌드가 없으면 빈 창 · 있으면 옛 화면이다 — 먼저 `npm run build:renderer`
- **번들은 커밋된 `HEAD:athena` 에서 만든다** — `athena/` 의 미커밋 변경은 `npm start` 에 들어가지 않는다. `athena/` 트리가 같으면 다시 만들지 않고, 만들다 실패해도 앱은 이전 번들 · 이미 푼 코어로 켜진다(`[dev-app] 코어 번들을 만들지 못했어요` 경고만). 켜졌다고 최신 코어가 들어간 것이 아니다 — `npm start` 로그를 본다. (커밋이 필요하다는 뜻이지, 사용자에게 묻지 않고 커밋해도 된다는 뜻은 아니다) 공유 스튜디오 집(`~/.athena-studio`)으로 켜면 HEAD 가 아니라 HEAD 와 `origin/main` 이 갈린 곳(머지된 커밋)까지만 싣는다 — 작업 브랜치 코어 커밋이 공유 코어에 들어가면 squash 머지 뒤 코어가 갈라져 업데이트가 멈춘다(2026-11-26). 브랜치 코어를 앱으로 시험하려면 격리 집(`ATHENA_STUDIO_HOME` · 아래 "격리 실행")
- **데몬은 앱보다 오래 산다** — `DAEMON_CODE` 를 올리면 앱이 켤 때 새 코드로 바꿔 끼운다(pane 유지). 올리지 않았거나 `main.mts` 를 고쳤거나 코드 판이 없는 옛 데몬이면 옛 코드 그대로다. 그때는 [보기 → 작업 창 데몬 다시 띄우기] 가 필요하고 그러면 pane 이 모두 닫힌다 — 사용자가 에이전트를 돌리는 중이면 먼저 묻는다
- **팩 바꾸기는 pane 을 닫지 않는다** — 창이 다른 본체로 다시 붙을 뿐(`src/main/packs.mts` `packOpen` → `athena-dir.mts` `rebindBody`). pane 이 닫히는 것은 사용자가 pane · 탭을 닫을 때 · 옛 터미널 모니터 칸(데몬 dock) 정리 · 데몬 다시 띄우기 · 스튜디오 초기화뿐이다
- **창마다 문맥이 따로** — 본체 · 데몬 연결 · 현황판 · 옆 브라우저 · 모니터 · 팩 상태는 창(`ctx`)마다. 팩 상태를 전역으로 두지 않고, IPC 는 보낸 창의 문맥으로 처리한다. 트레이는 별도 preload(`preload-tray.js`)와 보낸 쪽 검사를 유지한다
- **팩을 바꾸는 명령은 끊지 않는다** — `use` · `new` · `open` · `update` · `import --replace` 는 시간이 넘어도 "오래 걸려요" 만 띄우고 기다린다(`src/main/core-runner.mts` `PACK_TIMEOUTS` 근처). 여기에 일괄 timeout 종료를 넣지 않는다
- **자식 환경은 `core.childEnv` 로** — `ATHENA_STUDIO*` · `CLAUDE_CODE_*` · `CLAUDECODE` · `ATHENA_AGENT` 등을 걷어 낸다(pane 안에서 앱을 켜도 하위 세션으로 오인하지 않게). 그래서 앱을 켤 때 준 `ATHENA_STUDIO_*` 는 팩 명령 · pane 에 넘어가지 않는다
- 개발 앱과 배포판은 앱 데이터만 따로고 스튜디오 집의 코어 · 본체 · 팩 데이터는 같이 쓴다 — 초기화 · 업데이트는 둘 다에 닿는다
- 앱 단축키는 ⌘ 만 — Ctrl 조합은 pane 으로 보낸다

## 격리 실행 (사용자 앱이 켜져 있을 때)
- **켜고 끄기는 이 길로만** — `node scripts/dev-app.js test-start --home <임시>`(`ATHENA_STUDIO_HOME=<임시> npm start` 를 떼어 띄우고 pid 를 `<임시>/test-app.json` 에 적는다 · 로그 `<임시>/test-app.log`) / `node scripts/dev-app.js test-stop --home <임시>`(그 기록의 pid 와 자식 · 앱이 살아 있고 실제 시작 시각이 `<임시>/daemon-dev.json` 에 데몬이 적은 시각과 맞을 때만 그 데몬을 끈다 — 앱이 이미 꺼졌으면 데몬은 끄지 않고 pid 만 알린다). 프로세스 목록에서 Electron · node 를 짐작해 `kill` 하지 않는다 — 사용자 개발 앱까지 끈다(2026-11-08 사고)
- 스튜디오 집(코어 · 본체 · 데이터 · 접속 파일)과 앱 데이터(`<임시>/app/Athena Studio Dev/`)가 모두 `<임시>` 아래로. 사용자 앱 · `~/.athena-studio` 를 건드리지 않는다
- **`HOME` 은 바꾸지 않는다** — 앱은 켤 때의 `HOME` 을 데몬 · pane 에 물려줘서, 바꾸면 pane 안 claude 가 로그인 · 맥 키체인을 못 찾는다(재인증 · '키체인을 찾을 수 없음' — 2026-10-19 실측). Electron 도 `HOME` 을 바꿔도 홈 경로를 그대로 쓴다
- 소켓 경로가 길면 임시 폴더 `athena-studio-<uid>-dev/` 로 떨어진다 — 같은 때 도는 다른 격리 실행과 겹친다
- `--user-data-dir=<…>` · `ATHENA_STUDIO_ENDPOINT=<…>` 를 따로 주면 그 자리가 먼저다. 이 둘만으로는 앱 데이터 · 접속 파일만 갈리고 코어 · 데이터는 진짜 `~/.athena-studio` 를 쓴다 — 격리하려면 `ATHENA_STUDIO_HOME`

## 수동 확인 — 팩
**공통** — 켜진 개발 앱을 끈다(같은 앱 데이터 · 접속 파일을 쓴다). 데몬이 protocol 7 보다 옛 것이면 [보기 → 작업 창 데몬 다시 띄우기] 를 한 번(pane 이 닫힌다 — 하던 에이전트 작업을 끝낸 뒤). 옛 데몬이면 바꾸기 · 새 창 · 새 팩이 막힌다.

**A. 가짜 본체로 화면 흐름** — `ATHENA_STUDIO_FAKE_PACK=1 npm start`(격리하려면 `ATHENA_STUDIO_HOME` 도). 스튜디오 코어는 그대로 준비되고 팩 명령만 `scripts/fake-pack.js` 가 같은 `--json` 모양으로 답한다.
- 가짜도 파일을 만든다: 상태 `$TMPDIR/athena-studio-fake-pack.json`, 가짜 본체 `$TMPDIR/athena-studio-fake-bodies/<id>/`(`CLAUDE.md` · 현황판 서버). 처음으로 돌리려면 둘 다 지운다. `ATHENA_STUDIO_HOME` 으로 옮겨지지 않는다(그리고 `ATHENA_STUDIO_FAKE_PACK_STATE` 는 `childEnv` 가 걷어 내 앱을 거쳐서는 안 먹는다)
1. 시작 화면 "내 팩" 에 acme(맨 위 "지금") · globex · broken. acme → 작업 창 · 탭 줄 `▣ acme ▾`(⌘⇧P) → 목록 + 새로 만들기 · 가져오기 · 내보내기
2. globex 누르기 → 처음이면 본체 만들기 진행 → 이 창이 globex 로(현황판 다시 뜸) · "연결하지 못한 레포: globex-api" 알림. acme 에서 띄운 pane 은 닫히지 않는다 — acme 로 돌아오면 보던 자리 그대로
3. 팩 우클릭 [새 창으로 열기] → 새 창 · 이미 다른 창이 보는 팩을 누르면 그 창이 앞으로. 이름 바꾸기 · 이미지 고르기 · 지우기 · 원래 이름으로
4. 가져오기 → 압축 파일 이름에 `bad` → "팩 밖을 가리키는 링크…" · `corrupt` → "압축 파일 … 을 읽지 못했습니다" · 폴더 이름에 `service` → "고른 곳은 팩이 아닙니다…"(본체 원문은 [자세히] 에 접힌다) / `acme-pack…tar.gz` → 같은 이름 비교 → [가져온 것으로 바꾸기] → "기존 팩은 자동 백업했어요" / git 레포 → `https://u:비번@…` · 공백 든 주소는 거절, `git@github.com:x/newco.git` 은 등록 → "지금 이 팩으로 바꿀까요?" / 기존 아테나 → 작업 기록(계획서 · 이슈 · 보관함 · 워크트리 1개 미커밋) · acme 와 같은 이름 비교
5. 내보내기 → 팩 + 내 작업 기록 / 팩만 → 저장 폴더 → "만들었어요 — 파일 N개 · KB" · [Finder 에서 보기](가짜는 내보낸 파일은 만들지 않는다 — 경로만)
6. 팩 작업이 도는 중에 메뉴에서 또 열기 → "팩 작업이 진행 중이에요" 알림만
- broken 의 "바꾸다 실패해서 되돌렸어요" 는 옛 `pack use` 경로 흉내다 — 지금 화면은 `pack open` 을 불러 broken 도 그냥 열린다

**B. 진짜 본체로** — 꼭 `ATHENA_STUDIO_HOME=<임시>` 로.
1. `ATHENA_STUDIO_HOME=<임시> npm start` → 격리한 스튜디오 집에 코어가 풀리고 현황판이 본체 설정 포트로 뜬다. 팩 acme · globex 는 화면에서 만들거나 가져온다(코어 쪽 손 준비는 `athena/docs/pack.md` "여러 팩 테스트")
2. A→B→A: 바꿀 때마다 현황판 카드 · 계획서 · 이슈가 그 팩 것만 · `repos/` 가 그 팩 레포만 · B 에서 A 계획서가 안 보임 · A 의 pane 은 살아 있음
3. 가져오기 · 내보내기를 코어 fixtures(`athena/test/fixtures/bad-packs` · 같은 이름)로 — 코어 오류 코드마다 안내가 뜨는지
