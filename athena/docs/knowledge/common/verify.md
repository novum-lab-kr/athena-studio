# 검증 표준

에이전트와 reviewer는 **같은 스크립트**를 기준으로 하고, 돌았으면 그 출력 표를 보고서의 "검증 결과"에 그대로 붙인다. reviewer·`commit.sh`·머지는 `scripts/verify/reuse.sh` 로 부른다 — 같은 트리로 이미 통과했으면 다시 돌리지 않는다(아래 "재사용").

**언제 돌리나 — 작업이 끝날 때 한 번.** 작업 중에는 고친 부분만 빠르게 확인하고(그 파일의 테스트 · 문법 · 화면) 요청마다 전체 검증을 돌리지 않는다.
- 커밋하는 작업 — `commit.sh` 의 엄격 검증이 그 한 번이다. 직전에 따로 돌리지 않는다. 실패해 고쳤을 때만 다시 돈다
  - 자동 PR · 자동 머지 레포(`autoMerge: true` · `autoMergeManual` 아님 · Actions 넘기기 · PR 끔 제외)는 예외 — `commit.sh` 는 지정 파일 문법만 보고, 그 한 번은 PR 처리기가 리뷰와 같이 도는 같은 HEAD 엄격 검증이다(`docs/pr-auto.md` "리뷰 ‖ 검증" · 머지 뒤 전체 검증은 "머지 뒤 전체 검증"). `ATHENA_VERIFY_FULL=1` 이면 예전대로
- git 이 없는 폴더 — 끝날 때 `node scripts/local-finish.mjs --plan <계획서> --dir <폴더>`(`--repo <이름>` 을 안 주면 폴더 이름). 뒤에서 `scripts/verify/<이름>.sh`(없으면 `_generic.sh`)를 엄격 모드로 돌려 건너뛴 단계도 실패로 친다. 통과하면 Status 를 done 으로(단계 칸이 남았거나 blocked 면 그대로 두고 pane 에 알림) · 실패하면 Status 는 그대로 두고 원문(비밀값 가림)을 부른 pane 으로(없으면 Lead pane). 같은 일이 도는 중이면 거부한다. 검증이 도는 동안 폴더를 또 고치면 그 변경은 이번 결과에 안 들어갈 수 있으니 고친 뒤 다시 부른다. git 이 없으면 통과 기록이 남지 않아(트리 지문을 못 만든다) `reuse.sh` 도 부를 때마다 돌고 `commit.sh` 는 거부한다
- 보고 — 돌지 않았으면 `전체 검증 미실행(커밋 때 돈다)` 이라고 쓴다. 고친 부분 확인을 전체 검증 통과처럼 쓰지 않는다
- 커밋 뒤에는 다시 돌지 않는다 — 트리가 같으면 reviewer · 머지 조건(같은 HEAD 엄격 검증)이 기록을 재사용한다. 기준 브랜치를 합친 merge 커밋도 같다(열쇠가 커밋 뒤 merge-base 를 쓴다 · merge 중 범위는 커밋 뒤 범위까지 덮는다). **안전 쪽으로 다시 도는 경우**: 트리가 한 글자라도 다름 · 인자가 다름(모노레포는 커밋이 앱마다, 머지 조건은 인자 없이라 머지 때 한 번 더) · node 버전 · 검증 스크립트 · 팩 설정이 다름 · 기록에 허용 안 된 건너뜀이 있음. 시험 `test/verify-once-test.sh`

레포별 명령(`scripts/verify/<레포>.sh [인자]`)은 팩 `pack/ROUTING.md` "검증 스크립트", 레포 고유 사정(테스트가 dev 자원에 붙는 레포·알려진 환경 이슈)은 **`docs/knowledge/company/verify.md`**(팩) 에 있다. 함께 읽는다.

## 실행 전 확인
- **워크트리 대상**: 스크립트는 기본으로 메인 체크아웃(`repos/<레포>`)을 검증한다. 워크트리를 검증하려면 `ATHENA_VERIFY_DIR=<워크트리> scripts/verify/<레포>.sh`. `delegate.sh <에이전트> --cwd <워크트리>`로 띄운 pane(reviewer 포함)은 이 값이 이미 들어 있다. 다른 레포의 워크트리를 가리키면 (일반 모드) 경고를 내고 메인 체크아웃을 검증하므로, 여러 레포를 리뷰할 때는 호출마다 붙인다. 결과 표 제목의 브랜치로 어느 트리를 검증했는지 확인한다
- **Node 버전**: 레포 `.nvmrc`와 현재 `node -v`가 같아야 한다. 스크립트가 다르면 경고 단계로 표시한다. 맞추는 법은 `nvm use <버전>`. 값은 각 레포 `.nvmrc`(지문 `.sync/snapshots/<레포>.json` 의 `nvmrc`). `.nvmrc` 가 없으면 검사가 조용히 생략된다
- **작업 base 최신 여부**: 작업 브랜치가 `origin/<prBase>` 보다 뒤처졌으면(`git log --oneline HEAD..origin/<prBase>`) 검증 실패가 내 변경 때문이 아닐 수 있다. 반영이 필요하면 사용자에게 묻는다. 메인 체크아웃을 pull 하지 않는다
- **생성물**: Orval(`__generated__/`)·Relay 아티팩트가 없으면 타입 검사가 실패하거나 건너뛴다. 스크립트가 유무를 확인해 이유를 표시한다
- **타입 검사 단계**(`scripts/verify/_lib.sh` `typecheck_step` — 공용 `_generic.sh` 가 부르고, 레포 스크립트도 부를 수 있다): 지금 폴더에 `tsconfig.json` · `jsconfig.json` · pyright 설정(`pyrightconfig.json` · `pyproject.toml` 의 `[tool.pyright]`)이 있을 때만 줄이 생긴다 — 없으면 그 레포 검증은 지금과 같다. 순수 TS(`allowJs` · `checkJs` 없음)는 오류 하나라도 실패, 섞어 쓰는 중(`allowJs` · `checkJs` · `jsconfig`) · pyright 는 **바뀐 파일**(기준 `origin/<prBase>` merge-base 대비 커밋 + 미커밋 + 미추적)의 오류만 실패이고 전체 오류 수는 결과 칸에 숫자로만 남는다. 레포 스크립트는 `typecheck_step <레포> --all|--changed` 로 정해 부를 수 있다. 기준 ref 를 못 찾으면 미커밋 파일만 보고 그 사실을 결과 칸에 적는다

## 결과 해석
| 표시 | 뜻 |
|---|---|
| ✅ 통과 | 그대로 보고 |
| ❌ 실패 | 마지막 40줄 로그가 함께 출력된다. **내 변경 때문인지 환경 때문인지 구분해서** 보고 |
| ⏭ 건너뜀 | 이유가 함께 표시된다. "통과"라고 쓰지 말고 건너뛴 사실과 이유를 그대로 보고 |
| ⏭ 건너뜀(규칙) | 스크립트가 규칙으로 정한 건너뜀(`skip_step_rule` — 예: 화면 파일이 안 바뀌어 화면 회귀를 안 돌림, `scripts/verify/changed-screen.sh`). 엄격 모드에서도 실패가 아니다. 건너뛴 사실은 그대로 보고 |
| ♻️ 재사용(@시각) | 같은 트리 내용·검증 스크립트·인자로 그 시각에 통과한 기록을 다시 찍은 것(`reuse.sh`). 그 단계의 원래 결과가 함께 적힌다 |

**엄격 모드**(`ATHENA_VERIFY_STRICT=1`, `scripts/commit.sh` 가 켠다 — 커밋 전 검증): 건너뜀(⏭)도 ❌ 실패로 친다. 허용은 사용자 확인 후 `commit.sh --allow-skip "<단계 이름>"`(= `ATHENA_VERIFY_ALLOW_SKIP`)으로만. `ATHENA_VERIFY_DIR` 가 그 레포의 워크트리가 아니면 메인 체크아웃으로 돌지 않고 exit 2 로 멈춘다.

**재사용** — 검증 스크립트가 통과하면 `scripts/verify/_lib.sh` 가 열쇠(트리 내용 + 검증 스크립트 + 인자)로 레포 밖(`${XDG_CACHE_HOME:-~/.cache}/athena/verify-pass/`, 7일 지나면 지움)에 결과 표를 기록한다. `scripts/verify/reuse.sh <레포> [인자]` 는 같은 열쇠면 다시 돌리지 않고 그 표를 `♻️ 재사용(@시각)` 으로 찍는다.
- 트리 내용 = 추적 파일 + 미추적 파일(무시 제외)의 지금 내용 — 커밋 여부·스테이징과 무관하다. 한 글자라도 바뀌면 다시 돈다
- 검증 스크립트 = 그 레포 스크립트 + `scripts/verify/` 코어 파일 + 팩 `pack.json`. 하나라도 바뀌면 다시 돈다. 공용 검증(`_generic.sh`)으로 넘기기만 하는 레포 스크립트(팩 틀의 `exec` 한 줄)도 그 레포 스크립트 · 인자로 기록한다 — 고유 단계를 더한 스크립트가 `_generic.sh` 를 부르면 재사용되지 않으니 `_lib.sh` 로 직접 쓴다
- 실행 환경 = `node -v` · python3 유무. Node 버전이 다른 셸이면 다시 돈다(Node 버전 건너뜀이 환경으로 정해지므로)
- 검증하는 동안 트리가 바뀌었으면 기록하지 않는다. 공용 검증은 설치가 안 돼(`node_modules` · ruff · pytest 등) 건너뛴 단계가 있어도 기록하지 않는다
- 엄격 모드에서는 기록에 건너뜀(⏭, 규칙 건너뜀 제외)이 있으면 그 단계가 모두 `--allow-skip` 에 있을 때만 재사용한다
- 꼭 다시 돌려야 하면 `reuse.sh` 대신 `scripts/verify/<레포>.sh` 를 부른다

**사건 기록** — 실제로 돈 검증은 `verify` 사건 한 줄(`docs/events.md` · 재사용은 남기지 않는다)로 남고, 끝에 `plan`(환경 `ATHENA_PLAN` — `delegate.sh` 로 띄운 pane 과 `commit.sh --plan` 의 검증에는 차 있고 사람이 직접 돌리면 빈 값) · `ms`(`_lib.sh` 를 source 한 때부터 — `heavy.sh` 줄서기는 빠진다) · `scope`(scoped · full · docs)와 `wait_ms` · `wait_why`(줄서기 시간·마지막 이유 — `ms` 에는 안 들어간다)가 붙는다. 검증 요약 끝에도 `⏳ 줄서기 N초 — 마지막 이유` 한 줄이 남는다(`| tail` · `grep` 으로 걸러도 결과에 남는다). 현황판 [지표] 탭 · `scripts/metrics.mjs` 의 "검증" 구간이 이 `ms` 를 계획서마다 합한 것이다. pane 밖에서 돌린 검증을 계획서에 넣고 싶으면 `ATHENA_PLAN=plans/… scripts/verify/<레포>.sh`

**계획서 Validation 줄** — 실제로 돈 검증은 `ATHENA_PLAN` 이 `plans/…md` 이고 그 파일이 있으면 Validation 절에 `- <시각> <레포> @<sha> 통과|실패 N (<범위> · <초>초) — <인자>` 한 줄을 스스로 적는다(`scripts/lib/plan_autofill.py` · 바로 위가 같은 레포 · sha · 결과면 안 적는다 · 재사용은 안 적는다). 보고의 "검증 결과" 표는 그대로 보고에 붙인다.

**코어 시험 출력** — `athena/test/*-test.sh` 는 `test/_lib.sh` 로 통과 줄(들여 쓴 `✔`)을 숨기고 실패 줄 · 절 제목 · 끝의 `✅ 통과` · 요약 `통과 N · 실패 M · Ns` 만 보인다. 종료 코드는 시험 그대로. 전부 보려면 `ATHENA_TEST_VERBOSE=1`.

## red-check (이번 테스트가 이번 변경을 정말 검사하나)
"테스트 추가했고 통과" 가 맞아도 그 테스트가 구현 없이도 통과하면 아무것도 검사하지 않는 것이다. `scripts/verify/red-check.sh --dir <워크트리> [--repo <레포>] [--committed] [--json]` 이 기계로 본다 — 바뀐 파일(기준 `merge-base origin/<prBase> HEAD` 대비 커밋 + 미커밋 + 미추적 · `--committed` 면 HEAD 트리만 — 테스트 내용 · 인라인 판별도 HEAD 에서)을 팩 `redCheck.tests` 글롭으로 테스트/구현으로 나누고, base 로 임시 워크트리를 만들어 **이번 테스트 파일만 지금 내용으로** 복사한 뒤(구현은 base 그대로) 그 파일을 하나씩 `redCheck.run` 으로 돌린다. 임시 워크트리는 끝나면(실패 · 끊김도) 지운다 · heavy.sh 로 줄을 선다. 칸 설정은 `docs/pack.md` "redCheck".
- **언제** — `ship.sh` 가 PR 올릴 때(미리보기 · `--yes` · `--auto-push` — HEAD · merge-base · `redCheck` 칸이 같으면 지난 결과를 다시 쓴다 · `error` 는 다시 쓰지 않는다). 결과는 미리보기에 한 줄 · 계획서 Validation 의 `- red-check:` 줄(레포 · 브랜치마다 한 줄 — PR 본문 "검증" 절 · reviewer · PR 자동 리뷰가 계획서로 본다)에 남고, 아래 ⚠️ 결과면 PR 본문 "확인 필요" 에 한 줄 들어간다(에이전트가 쓴 `--body-file` 에도 — 그 파일은 두고 사본에). 결과가 경고가 아니게 되면 전에 넣은 그 줄을 지운다. 이미 열린 PR 에 push 만 할 때는 본문을 바꾸지 않고 계획서 줄만 바뀐다. 실행이 끊기면(heavy.sh 감시 · Ctrl+C) 돌던 테스트 묶음을 끄고 임시 워크트리를 지운다. 손으로 돌려 보고에 붙여도 된다
- **막지 않는다**(결정 D1 경고만) — 어느 결과도 PR · push 를 멈추지 않는다. ⚠️ 는 사람이 · 리뷰어가 볼 것

| 결과 | 뜻 | 할 일 |
|---|---|---|
| ✅ `ok (assertion)` | 구현 없이(base) 단정이 실패 — 테스트가 이번 변경을 검사한다 | 그대로 |
| ✅ `ok (compile · 약한 근거)` | base 에서 불러오기 · 문법 단계에서 실패(새 구현 파일이 없어서 등) — 단정까지 가지 못해 **검사한다는 근거는 약하다** | 새 모듈을 불러오기만 하는 테스트가 아닌지 본다 |
| ✅ `ok (other)` | 단정도 불러오기도 아닌 실패 — 흔히 base 에 아직 없는 함수를 불러 `TypeError: … is not a function`. compile 처럼 **약한 근거**일 때가 많다 | 결과 줄에 종류가 섞이면(`assertion 1 · other 1`) 파일마다 진행 줄(stderr)을 본다 |
| ⚠️ `non-discriminating` | 구현을 base 로 되돌려도 통과 — 그 파일(결과에 적힌 것)은 이번 변경을 검사하지 않는다 | 테스트가 바뀐 동작을 단정하게 고치거나, 정말 의도한 것이면(동작 그대로인 리팩터 · 이미 있던 동작을 덮는 테스트 보강) 보고 · PR 본문에 이유 |
| ℹ️ `no-tests` | 바뀐 테스트 파일이 없다(`tests` 글롭 기준) | 동작을 바꾼 변경이면 테스트가 필요한지 본다 · 문서 · 설정만이면 그대로 |
| ⏭ `test-only` | 구현은 그대로이고 테스트만 바뀌었다 — 돌리지 않는다(테스트만 고친 PR 은 정상) | 그대로 |
| ⚠️ `unsupported` | 테스트와 구현이 한 파일(바뀐 `.py` 의 doctest `>>>` · `.rs` 의 `#[cfg(test)]`) — 나눌 수 없다. 또는 테스트 경로가 심볼릭 링크(원본이든 base 쪽이든) — 링크를 따라 구현 · 바깥 파일을 덮지 않게 복사하지 않는다 | 사람이 리뷰 |
| ⚠️ `error` | 설정이 틀림 · 기준 ref 없음(fetch) · 명령을 못 찾음(126 · 127) · 300초 넘김 · 신호로 끝남 — **통과로 치지 않는다** | 이유를 보고 고치거나 보고에 그대로 |
| ⏭ 건너뜀(규칙) | 팩에 `redCheck` 칸이 없는 레포 — `ship.sh` 는 줄을 서지 않고 계획서 · 본문에도 남기지 않는다 | 그대로 |

예외 · 한계
- 실패 종류는 출력 글로 가른다(factory-format red-check 와 같은 정규식 — `Cannot find module` · `ModuleNotFoundError` · `SyntaxError` … 가 보이면 compile, `AssertionError` · `expected …` … 면 assertion, 둘 다 아니면 other)
- 구현 쪽에는 테스트 글롭에 안 맞는 모든 바뀐 파일이 들어간다 — 문서만 바뀌고 테스트가 바뀌었으면 `non-discriminating` 이 나온다(구현 변경이 없으니 맞는 말이다 · 이유를 적는다). 테스트 도우미 파일(fixture 등)이 글롭에 안 맞으면 base 것이 쓰인다
- 지운 테스트 파일은 돌리지 않고 구현으로도 치지 않는다. 여러 파일 중 하나라도 base 에서 통과하면 전체가 `non-discriminating` · 결과에 그 파일만

**화면 회귀(screen-check)는 화면 파일이 바뀐 때만** — 코어 레포 검증이 `scripts/verify/changed-screen.sh` 로 판단한다(기준 ref 대비 커밋된 변경 + 미커밋 + 미추적). 화면 파일 = 화면 계층 자체 · screen-check 시나리오가 돌리는 스크립트 · 화면 계층을 부르는 코드 · 그것들이 불러 쓰는 파일. 손으로 적은 목록이 아니라 그때그때 코드에서 찾는다. 늘 돌리려면 검증 인자 `--full`

**검증은 수정한 범위만 돌린다** — 팩 검증 스크립트가 `_lib.sh` 의 `verify_scope_init <레포>` 로 바뀐 파일(`verify_changed_files` 와 같은 셈 — 기준 ref 대비 커밋 + 미커밋 + 미추적)을 읽고, 바뀐 곳에 해당하는 단계만 돌린다. 안 돈 단계는 `skip_step_rule` 로 표에 이유와 함께 남는다(엄격 모드에서도 실패가 아니다). 쓰는 법은 `_lib.sh` 머리 주석(`verify_scope_has` · `verify_scope_only` · `verify_scope_why`).
- **모르면 전체**: `--full`(또는 `ATHENA_VERIFY_FULL=1`) · 기준 ref 를 못 찾음 · 바뀐 파일 없음 · package.json / lockfile / tsconfig · jsconfig · vite.config · `.nvmrc` · pyproject · `.github/` · `scripts/verify/` 변경
- **옛 코어 설치본**에는 함수가 없다 — 팩 스크립트는 `declare -F verify_scope_init` 로 확인하고 없으면 전체를 돌린다
- **athena-studio**: 바뀐 파일이 모두 `athena/` 면 앱 문법 · 루트/renderer 타입 검사 · 앱 시험을 건너뛰고 코어 타입 검사만. 시험은 `scripts/verify/scope-tests.mjs` 가 코드에서 찾아 바뀐 파일에 닿는 것만(앱 `test/*.test.js` · 코어 `athena/test/*.sh`) — 시험 파일의 `import`/`require` · 시험에 적힌 경로를 따라간다. 한계: 셸이 셸을 부르는 것 · 이어 붙여 만든 경로는 못 따라가니 의심되면 `--full`
- **재사용(`reuse.sh`)**: 통과 열쇠에 기준 merge-base 가 들어간다 — 트리가 같아도 기준이 달라지면(범위가 달라질 수 있어) 다시 돈다
- 시험: `athena/test/verify-scope-test.sh`

## 알려진 환경 이슈 (코드 문제가 아님)
- 회사 레포마다 다르다 — `docs/knowledge/company/verify.md` "알려진 환경 이슈"

## 무거운 명령 (`scripts/heavy.sh` — 2026-10-29 `AGENTS.md` 5절에서 옮김)

**읽을 때**: `heavy.sh` 가 오래 기다리거나 137 로 끝났을 때 · 무거운 명령을 새로 정할 때. 늘 지킬 요지는 `AGENTS.md` 5절.

- 대상: `pnpm/npm install` · `next build` · `next dev` · `tsc` · 테스트 · `relay` · `pkg:link/unlink` · `docker build` — 앞에 `<athena>/scripts/heavy.sh` 를 붙여 돌린다
- 한 대 공용 잠금 **자리 3개**(`ATHENA_HEAVY_SLOTS` 기본 3 · 1 이면 예전처럼 하나 · 1번 `/tmp/hermes-heavy.lock` · 2번부터 `.lock.2` · `.lock.3`) — 빈 자리를 잡고 다 차면 기다린다. **둘째 이후 자리는 메모리 여유가 `ATHENA_HEAVY_SECOND_FREE` %(기본 30) 이상이고 1분 부하가 `ATHENA_HEAVY_MAX_LOAD`(기본 = 코어 수) 미만일 때만** 잡고 아니면 첫 자리를 기다린다(못 읽으면 안 잡는다 · 이유는 "부하 N / 코어 M — 둘째 자리 대기" 로 보인다). `xcodebuild` 는 코어를 다 쓰니 `-jobs <코어 절반>` 처럼 코어 일부만 쓰게 한다(2026-10-30 xcodebuild + 검증이 겹쳐 부하 124). 대기 메시지에 자리마다 누가 쓰는지 나온다. 자리마다 137 안전장치 · what/root 기록이 그대로다. 시험 `athena/test/heavy-test.sh`
- **개발 서버는 시작하는 동안만 자리를 쓴다** — 첫 낱말이 `next`·`npm`·`pnpm`·`yarn`·`bun`·`npx`·`vite` 이고 `next dev` · `npm run dev`(낱말 `dev`) · `vite`(build·optimize·preview 없음)면 개발 서버로 보고(그 밖에 맨 `storybook dev` · Athena Studio 개발 앱 `node <…>/dev-app.js start` — 코어 update 가 끝나지 않는 이 잠금 때문에 본체를 건너뛰지 않게 · Expo 개발 서버(Metro) `expo start` · `npx expo start` · 지금 폴더 `package.json` 의 `start` 가 `expo start` 인 `npm/pnpm/yarn/bun [run] start` — 폰 시험 중 Metro 가 자리를 끝까지 쥐었다 2026-11-14 · 그 밖의 `npm start` 처럼 이름만으로 끝나는지 모르는 것은 넣지 않는다), 자손이 TCP 포트를 열었거나(= 요청에 답할 수 있다) `ATHENA_HEAVY_DEV_START` 초(기본 60)가 지나면 자리를 놓고 "▶ 개발 서버 시작 끝" 을 찍는다. **감시(자식 300개 · 메모리 15% → 137)는 놓은 뒤에도 끝까지** 간다. 모르는 명령은 예전처럼 끝날 때까지 쥔다. 끄려면 `ATHENA_HEAVY_DEV_RELEASE=0`
- 기다린 시간·마지막 이유는 안쪽 명령에 `ATHENA_HEAVY_WAIT_SEC` · `ATHENA_HEAVY_WAIT_WHY` 로 넘어가 검증이 결과·사건 기록에 남긴다
- **문서만 고친 수정**(바뀐 파일이 모두 `.md`·`.mdx`·`.markdown`·`.txt`·`.rst` — 단 `.claude/` `.github/` `scripts/` `test(s)/` `fixtures/` `templates/` `prompts/` `docs/knowledge/` 아래와 시험·번들이 읽는 `CHANGELOG.md` · `athena/AGENTS.md` · `athena/CLAUDE.md` · `athena/docs/plan-template-light.md` 는 문서가 아니다 · 이름 바꾸기는 원본도 센다 — 이거나 팩 `pack.json` `repos[].staticDocs`(경로 정규식 배열) 에 맞는 정적 파일)은 시험·빌드를 건너뛰고 `scripts/verify/docs-check.mjs` 로 읽기 · UTF-8 · NUL · 충돌 표시만 본다(`scope=docs`). 지운 파일이 있거나 하나라도 아니면 지금처럼 돈다 · `--full` 은 전체
- 1분 부하가 코어×1.2 를 넘으면 내려갈 때까지 대기, 끝나거나 실패해도 잠금을 푼다
- **도는 동안 감시해서** 자식 프로세스가 300개를 넘거나 메모리 여유가 15% 아래면 그 명령과 자식을 모두 끄고 137 로 끝낸다 — 그러면 폭주한 것이니 원인을 찾기 전에는 다시 돌리지 않고 알린다
- 검증 스크립트(`scripts/verify/*.sh`) · `commit.sh` 검증은 스스로 줄을 선다. 기다리는 동안은 코드 작업을 먼저 하고, `next dev` 는 확인이 끝나면 바로 끈다(잠금을 쥐고 있다)
- 여러 에이전트를 동시에 띄워도 무거운 명령은 이걸로 자동 조절된다(2026-10-02 동시 빌드로 컴퓨터가 죽은 뒤)
- 멈춘 명령은 TaskStop 이나 확인한 pid 의 `kill <pid>` 로만 끈다 — `pkill` · `killall` · 이름으로 찾아 죽이기 금지(macOS pkill 은 패턴 뒤 옵션을 패턴으로 읽고 `-f` 는 `/Applications` 경로까지 맞춘다 · GH #133). 모든 세션에 `scripts/hooks/process-guard.py` 가 걸려 막는다

## 앱 화면 확인 (iOS 시뮬레이터 · Android 에뮬레이터 — `scripts/sim.mjs`)

**읽을 때**: 모바일 앱(Expo · React Native · 네이티브) 화면을 고쳤을 때 — 사용자가 폰을 들지 않고 바뀐 화면을 보게. 폰(Expo Go · 터널 Metro) 흐름은 그대로 두고 그 옆에 쓴다.

- 도구: `node <athena>/scripts/sim.mjs` — `list` · `boot <기기>` · `shutdown <기기>` · `open <URL>` · `shot` · `tap <x> <y>` · `swipe`(Android) · `serve` · `unserve`(쓰는 법 파일 맨 위). 좌표는 화면 비율 0..1. iOS 는 `xcrun simctl` · 누르기는 `npx -y serve-sim@0.1.49`(판 고정 · 처음 한 번 내려받기), Android 는 `adb`(PATH → `ANDROID_HOME` → `ANDROID_SDK_ROOT` → `~/Library/Android/sdk`). 도구가 없으면 그 플랫폼만 `list` 에 이유가 나오고 종료 3 — 설치하지 말고 보고에 적는다
- **만드는 동안은 브라우저로 본다** — 브라우저로 볼 수 있는 앱 · 화면이면 폰 크기 창에서 확인하고 캡처한다. 앱마다 브라우저로 되는지 · 켜는 명령은 레포 지식(`docs/knowledge/<레포>/`)에 적는다. 적혀 있지 않으면 레포 스크립트 · 설정을 보고 확인한다
- **시뮬레이터 · 에뮬레이터는 마지막에 한 번** — 브라우저로 못 보는 것(네이티브 화면 · 제스처 · iOS 에서만 생기는 문제)만 모아서 본다. 볼 것이 없으면 켜지 않는다. 동시에 한 대만 — iOS · Android 를 둘 다 봐야 하면 하나를 끄고 다음 것을 켠다
- 시뮬레이터 순서: `list` → 켜진 기기가 있으면 그것을 쓴다(없을 때만 `boot` — `heavy.sh` 자리를 잡고 켠다) → Metro 가 떠 있는지 본다(없으면 `expo start` 를 `heavy.sh` 로 — 개발 서버라 시작만 자리를 쓴다) → `open exp://127.0.0.1:<포트>` 나 앱 딥링크(`<scheme>://…`)로 바뀐 화면까지 → `shot --plan <계획서>`(계획서 옆 `<이름>.shots/`) → 내가 켠 serve-sim 서버가 있으면 `unserve` → `shutdown <기기>` → 보고에 붙인다(`reporting.md` "앱 화면 캡처")
- **켠 에이전트가 확인이 끝나면 바로 끈다** — `shutdown` 은 같은 pane 이 `boot` 로 켠 기기만 끈다. 사용자 · Studio 칸 · 다른 pane 이 켰거나 다른 쪽이 쓰는 중이면 끄지 않고 이유를 찍는다(종료 1). 그때는 `simctl shutdown` · `adb emu kill` 로 우회하지 말고 켜 둔 채 이유를 보고에 적는다. 내가 켜지 않은 기기를 쓴 pane 도 다 보면 `shutdown` 을 부른다 — 기기는 그대로 두고 내 사용 표시만 지워 켠 pane 이 끌 수 있다
- **Simulator 앱 창을 사용자가 눈으로 보는 중인지는 `shutdown` 이 모른다** — 사용자가 그 기기를 보고 있다고 했거나 이어서 보겠다고 했으면 끄지 않는다
- **Metro 는 끄지 않는다** — 사용자가 폰 Expo Go 로 쓰는 중일 수 있다. 끝난 뒤 예상 못 한 종료를 보면 다시 켜기 전에 원인부터(`reporting.md`)
- **루프백 포트는 시뮬레이터끼리 같이 쓴다** — 시뮬레이터 앱은 맥의 127.0.0.1 을 그대로 쓰니, 앱이 고정 포트로 서버를 여는 경우 두 시뮬레이터에 같은 앱을 켜면 둘째가 그 포트를 못 연다. 예: 슝(syung) 앱 지도 서버 `MAP_PORT` 38127(2026-10-30 learn). 하나만 켜서 보거나 그 포트를 쓰는 쪽을 먼저 닫게 사용자에게 알린다
- 시뮬레이터로 확인하지 못하는 것: 푸시 알림(실기 토큰) · 카메라 · 생체 인증 · 실제 센서 · 성능 · 실기 전용 네이티브 모듈 · 앱스토어 빌드 서명. 이것들은 "실기에서만 확인 가능"으로 보고에 나눠 적는다
- Studio 의 옆 브라우저 서랍(⌘⇧B) [시뮬레이터] 탭이 같은 `sim.mjs` 를 불러 사용자가 직접 누르며 본다 — 에이전트가 띄운 화면을 사용자가 이어서 볼 수 있다(칸이 열려 있으면 `shutdown` 이 끄지 않는다)
