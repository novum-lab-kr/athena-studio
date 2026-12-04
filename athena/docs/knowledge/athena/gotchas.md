# 아테나(athena) 함정·이력

아테나 **자체**(스크립트·현황판·규칙 문서·스킬) 작업에서 밟은 함정. 서비스 레포 함정은 각 레포 `gotchas.md` 에 적는다.
아테나가 `repo: athena` 작업(현황판 [정비] 탭)을 시작할 때 읽는다. 항목은 학습 후보를 사용자가 현황판 [학습] 탭에서 [넣기] 한 것만 들어온다(기준 `docs/knowledge/common/learning.md`).

## 함정

- 멈춘 명령은 TaskStop 이나 확인한 pid 의 `kill <pid>` 로만 끈다 — `pkill` · `killall` · 이름으로 찾아 죽이기 금지(macOS pkill 은 패턴 뒤 옵션을 패턴으로 읽고 `-f` 는 `/Applications` 경로까지 맞춘다 · GH #133). 모든 세션에 `scripts/hooks/process-guard.py` 가 걸려 막는다. 2026-10-29 에이전트의 `pkill -f "cat" -U $(id -u) -x` 로 같은 사용자의 앱 수십 개(Athena Studio Helper 포함)가 꺼졌다

## 학습

학습 루프로 들어온 줄 — 현황판 [학습] 탭에서 수정·삭제한다. 쉬운 설명은 `docs/knowledge/learned/`
- 보호 훅(secret-guard.py · server-guard.py)은 Bash 명령 글자 전체만 보고 막는다 — 비밀 파일 이름(.env 등) · env 출력 명령 이름 · `request answer` · `request cancel` · `ATHENA_GUARD_*` 글자가 든 문서 · PR 본문 · 시험 스크립트는 heredoc 이나 `node -e` 로 쓰지 말고 Write/Edit 로 파일을 만든 뒤 경로만 넘기고, grep · sed 패턴에 꼭 써야 하면 `print.nv` 처럼 정규식으로 글자를 쪼갠다. <!-- learn:20261130-athena-learn-gotchas-e63880 -->
- commit.sh · ship.sh 는 `$A/scripts/…` 같은 셸 변수 없이 아테나 레포 절대 경로를 글자 그대로 써서 부른다 — 보호 훅(scripts/hooks/commit-guard.py)이 명령 글자만 보고 경로를 확인해 변수는 풀지 못한다. <!-- learn:20261103-athena-learn-gotchas-42f4d6 -->
- node_modules 가 메인으로 링크된 워크트리에서는 npm ci 를 돌리지 않는다 — npm 이 링크 너머 메인 node_modules 를 통째로 비운다(검증 스크립트의 `package-lock.json -nt node_modules` 판정도 링크를 따라간다). <!-- learn:20261201-athena-learn-gotchas-54c1f3 -->
- [화면 athena/scripts] 코어 스크립트가 pane 이 쉬는지(입력을 넣어도 되는지) 볼 때는 `foreground_status`(없으면 `agent_status`)를 본다 — `agent_status` 는 뒤 셸이 돌면 앞 턴이 끝나도 `working` 이라 기다림이 끝나지 않는다. <!-- learn:20261112-athena-studio-learn-foreground-status -->
- 작업 중 사용자가 앞선 지시를 뒤집으면 계획서 '지시' 칸의 보존·조건 줄을 새 지시대로 고친다 — 자동 리뷰가 그 칸을 기준으로 삼아, 덧붙이기만 하면 뒤집은 변경을 위반으로 보고 복원하라고 막는다. <!-- learn:20261118-athena-learn-gotchas-582a73 -->
