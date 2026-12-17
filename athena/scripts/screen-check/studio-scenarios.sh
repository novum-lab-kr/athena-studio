# studio 백엔드(Athena Studio 데몬 CLI) 시나리오 — check.sh 가 불러 SCENARIOS 에 더한다. golden 은 golden/studio_*.txt
# 가짜 athena-studio-cli(fake-bin)가 받은 인자를 ["@studio", …] 로 같은 로그에 적는다 — 화면 계층이 CLI 를 어떤 인자로 부르는지 ·
# 납작한 JSON · 오류 옮기기(종료 1 + {"error","message"} → 그 code · 종료 3 → unavailable)를 고정한다.
# 아테나 스크립트를 studio pane 안(IN_STUDIO)·밖(LIVE — 접속 파일만)에서 돌려 화면에 하는 일을 고정한다.
S=scripts/screen
# studio pane p1(아테나) 안에서 부른 것처럼 — check.sh 의 IN 과 같다
IN_STUDIO=("${IN[@]}")

# 접속 파일(S4 — 데몬이 ~/.athena-studio/daemon.json 에 쓴다) — 살아 있는 것(pid 1 · 소켓 있음) · 소켓이 사라진 것 · pid 가 죽은 것
mkdir -p "$WORK/studio"
: > "$WORK/studio/daemon.sock"
printf '{"socket": "%s", "cli": "%s", "node": "/fake/electron", "pid": 1, "protocol": 3}\n' "$WORK/studio/daemon.sock" "$BIN/athena-studio-cli" > "$WORK/studio/live.json"
printf '{"socket": "%s", "cli": "%s", "node": "/fake/electron", "pid": 1, "protocol": 3}\n' "$WORK/studio/gone.sock" "$BIN/athena-studio-cli" > "$WORK/studio/nosocket.json"
/usr/bin/true & DEAD_PID=$!; wait "$DEAD_PID"
printf '{"socket": "%s", "cli": "%s", "node": "/fake/electron", "pid": %s, "protocol": 3}\n' "$WORK/studio/daemon.sock" "$BIN/athena-studio-cli" "$DEAD_PID" > "$WORK/studio/deadpid.json"
LIVE=(ATHENA_STUDIO_ENDPOINT="$WORK/studio/live.json")

# 백엔드 고르기 · self · inside · capabilities · name
sc_studio_self() {
  step studio "${IN_STUDIO[@]}" -- $S self
  step studio "${IN_STUDIO[@]}" -- $S self --format sh
  step studio "${IN_STUDIO[@]}" -- $S inside
  step studio "${IN_STUDIO[@]}" -- $S capabilities
  step studio "${IN_STUDIO[@]}" -- $S capabilities --has workspaces,nope
  step studio "${IN_STUDIO[@]}" -- $S capabilities --has workspaces,agent-status,process-info
  step studio "${IN_STUDIO[@]}" -- $S name
  # 명시(ATHENA_SCREEN)는 언제나 먼저 — Studio pane 안이어도 none
  step studio "${IN_STUDIO[@]}" ATHENA_SCREEN=none -- $S self
  # pane 밖 — 접속 파일이 살아 있으면 studio(inside 아님) · 소켓이 없거나 pid 가 죽었으면 없는 것으로(none)
  step studio "${LIVE[@]}" -- $S capabilities
  step studio "${LIVE[@]}" -- $S inside
  step studio ATHENA_STUDIO_ENDPOINT="$WORK/studio/nosocket.json" -- $S capabilities
  step studio ATHENA_STUDIO_ENDPOINT="$WORK/studio/deadpid.json" -- $S capabilities
  step studio ATHENA_STUDIO_ENDPOINT="$WORK/studio/deadpid.json" -- $S name
  # 접속 파일로 고른 CLI 에 소켓·node 를 넘긴다(CLI 래퍼가 그 node 로 돈다)
  step studio "${LIVE[@]}" FAKE_STUDIO_SHOW_ENV=1 -- $S pane list --format ids
  # 밖에서 ATHENA_SCREEN=studio 로 고르면 inside 아님 · pane 정보 비움
  step studio ATHENA_SCREEN=studio "${LIVE[@]}" -- $S self
}

# 동작마다 CLI 인자 · 납작한 JSON · 필터(화면 계층이 한다)
sc_studio_ops() {
  step studio "${IN_STUDIO[@]}" -- $S pane list
  step studio "${IN_STUDIO[@]}" -- $S pane list --agent-only --format ids
  step studio "${IN_STUDIO[@]}" -- $S pane list --tab self --format ids
  step studio "${IN_STUDIO[@]}" -- $S pane list --label "🤖 fe · feat/x" --format id
  step studio "${IN_STUDIO[@]}" -- $S pane list --workspace w2 --prefer-tab self --format ids
  step studio "${IN_STUDIO[@]}" -- $S pane list --cwd "$COPY" --format ids
  step studio "${IN_STUDIO[@]}" -- $S pane current --format id
  step studio "${IN_STUDIO[@]}" -- $S pane get p1
  step studio "${IN_STUDIO[@]}" -- $S pane is-shell p3
  step studio-shell,studio "${IN_STUDIO[@]}" -- $S pane is-shell p3
  step studio-shell,studio "${IN_STUDIO[@]}" -- $S pane is-shell ""
  step studio "${IN_STUDIO[@]}" -- $S pane split --target self --direction down --ratio 0.25 --cwd /tmp/x --env A=1 --env B=2 --no-focus
  step studio "${IN_STUDIO[@]}" -- $S pane split --target focused --direction right --focus --format id
  step studio "${IN_STUDIO[@]}" -- $S pane split --target p3 --direction right --ratio 0.5
  step studio "${IN_STUDIO[@]}" -- $S pane run p9 env "ATHENA_BOARD_PORT=4700" node /x/server.mjs
  step studio "${IN_STUDIO[@]}" -- $S pane run p9 less -R --format x
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "첫 줄 --no-focus"
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "[a → b] 보고" --enter
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 --enter
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 글 --enter 더
  # 시작 확인 — 차례 상태 파일이 없는 구조(시험 사본에는 .pack-data 가 없다)는 기다리지 않고 idle 한 줄
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "[a → b] 지시" --enter --wait-start
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 글 --wait-start
  step studio "${IN_STUDIO[@]}" -- $S pane wait-start p2 --timeout 0
  # 일하는 중(차례 상태 working)인 pane — 기다리지 않고 queued · 대기열에 들어가 데몬 전송 확인이 timeout 이어도 오류 아닌 queued(H5)
  mkdir -p "$WORK/pack-data/state/agent-turn"
  printf '{"state": "working", "turn": "t1"}\n' > "$WORK/pack-data/state/agent-turn/p2.json"
  ln -s "$WORK/pack-data" "$COPY/.pack-data"
  step studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "[a → b] 지시" --enter --wait-start
  step studio-runtimeout,studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "[a → b] 지시" --enter --wait-start
  step studio-runtimeout,studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "[a → b] 지시" --enter
  rm -f "$COPY/.pack-data"
  step studio "${IN_STUDIO[@]}" -- $S pane send-keys p2 C-c Enter
  step studio "${IN_STUDIO[@]}" -- $S pane rename p9 "📋 현황판"
  step studio "${IN_STUDIO[@]}" -- $S pane close p9
  step studio "${IN_STUDIO[@]}" -- $S pane read p2 --lines 20 --source visible
  step studio "${IN_STUDIO[@]}" -- $S pane wait-output p2 --match done --timeout 1000
  step studio "${IN_STUDIO[@]}" -- $S pane wait-output p2 --regex 'done$' --lines 5
  step studio "${IN_STUDIO[@]}" -- $S tab list
  step studio "${IN_STUDIO[@]}" -- $S tab list --workspace w1
  step studio "${IN_STUDIO[@]}" -- $S tab get t1
  step studio "${IN_STUDIO[@]}" -- $S tab rename t3 shop-web
  step studio "${IN_STUDIO[@]}" -- $S tab close t3
  step studio "${IN_STUDIO[@]}" -- $S workspace list
  step studio "${IN_STUDIO[@]}" -- $S workspace get w1
  step studio "${IN_STUDIO[@]}" -- $S workspace create --label shop-web --cwd /tmp/x --no-focus
}

# 실패 옮기기 — CLI 의 {"error","message"} code 그대로 · 종료 3 은 unavailable · 약속 밖 출력은 그대로 흘려보낸다
sc_studio_errors() {
  step studio-notfound,studio "${IN_STUDIO[@]}" -- $S pane get p99
  step studio-timeout,studio "${IN_STUDIO[@]}" -- $S pane wait-output p2 --match never --timeout 1000
  step studio-usage,studio "${IN_STUDIO[@]}" -- $S pane read p2 --ansi
  step studio-down,studio "${IN_STUDIO[@]}" -- $S pane list
  step studio-down,studio "${IN_STUDIO[@]}" -- $S pane split --target self --direction down --format id
  step studio-down,studio "${IN_STUDIO[@]}" -- $S pane is-shell p3
  # --enter 는 데몬의 전송 확인까지 한 요청이며 실패를 그대로 옮긴다(로그에 run 한 줄뿐)
  step studio-down,studio "${IN_STUDIO[@]}" -- $S pane send-text p2 "보고" --enter
  step studio-broken,studio "${IN_STUDIO[@]}" -- $S pane list
  step studio-down,studio "${IN_STUDIO[@]}" -- python3 -c 'import sys; sys.path.insert(0, "scripts/lib"); import screen
try: screen.list_panes()
except screen.ScreenError as error: print(error.code, error.message)'
  # CLI 를 못 찾으면(경로가 실행 파일이 아니고 PATH 에도 없다) unavailable
  step studio "${IN_STUDIO[@]}" ATHENA_STUDIO_CLI=/nope PATH="/usr/bin:/bin" -- /usr/bin/python3 scripts/screen pane list
  step studio "${IN_STUDIO[@]}" ATHENA_STUDIO_CLI=/nope PATH="/usr/bin:/bin" -- /usr/bin/python3 scripts/screen inside
}

# node(scripts/lib/screen.mjs) — 현황판·학습 검토가 쓰는 입구
sc_studio_node() {
  cat > "$WORK/studio-node.mjs" <<'JS'
const { screen, screenSync, screenName } = await import(process.argv[2])
const listed = await screen(['pane', 'list', '--agent-only'])   // 실패면 null
console.log(JSON.stringify(listed && listed.panes.map((pane) => pane.id)))
console.log(JSON.stringify(await screen(['pane', 'send-text', 'p2', 'hi'])))
try {
  console.log(screenSync(['pane', 'current'], { stdio: ['ignore', 'pipe', 'ignore'] }).pane.id)
} catch (error) {
  console.log('screenSync 예외', error.status)
}
console.log(screenName())
JS
  step studio "${IN_STUDIO[@]}" -- node "$WORK/studio-node.mjs" "$COPY/scripts/lib/screen.mjs"
  step studio-down,studio "${IN_STUDIO[@]}" -- node "$WORK/studio-node.mjs" "$COPY/scripts/lib/screen.mjs"
}

# 아테나 스크립트를 studio pane 안에서(밖은 LIVE — 접속 파일만)
# 스튜디오 화면이면 현황판도 nohup(뒤에서) — 기록이 다음 시나리오로 새지 않게 기다린다(board_outside 와 같다)
sc_studio_board()    { STEP_WAIT="#nohup" step studio "${IN_STUDIO[@]}" "${PORT_ENV[@]}" -- scripts/board.sh; }
sc_studio_board_outside() { STEP_WAIT="#nohup" step studio "${LIVE[@]}" "${PORT_ENV[@]}" -- scripts/board.sh; }
sc_studio_monitor()  { step studio "${IN_STUDIO[@]}" -- scripts/monitor-pane.sh 30; step studio "${LIVE[@]}" -- scripts/monitor-pane.sh; }
sc_studio_up()       { STEP_WAIT="#nohup" step studio "${IN_STUDIO[@]}" ATHENA_BOARD_PORT=47999 -- scripts/athena-up.sh; }
# 첫 실행은 현황판을 뒤에서 띄우는 동안 /setup 을 보낸다 — 둘의 순서는 돌릴 때마다 다르니 #nohup 줄을 기록 끝으로 모아 비교한다
sc_studio_up_firstrun() {
  STEP_WAIT="#nohup" step studio "${IN_STUDIO[@]}" ATHENA_BOARD_PORT=47999 ATHENA_FIRST_RUN=claude -- scripts/athena-up.sh
  python3 - "$RESULT" <<'PY'
import sys
path = sys.argv[1]
lines = open(path, encoding='utf-8').read().splitlines(keepends=True)
board = [line for line in lines if line.startswith('["#nohup"')]
open(path, 'w', encoding='utf-8').write(''.join([line for line in lines if not line.startswith('["#nohup"')] + board))
PY
}
sc_studio_delegate_newws()    { step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh fe "버튼 고쳐 줘 (긴급)" --plan plans/task/20261001-fe-test.md --size normal; cat "$COPY/plans/task/20261001-fe-test.md" >> "$RESULT"; cleanup_runner; }
sc_studio_delegate_existing() { step studio-existing,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh fe --plan plans/task/20261001-fe-test.md --size normal --down; cat "$COPY/plans/task/20261001-fe-test.md" >> "$RESULT"; cleanup_runner; }
# 나눌 자리 자동 — 탭에서 가장 큰 pane(p4 70×40 · 첫 pane p3 이 아니다)을 긴 쪽으로(70 < 40×2 → 아래로)
sc_studio_delegate_sized()    { step studio-existing,studio-sized,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh fe --plan plans/task/20261001-fe-test.md --size normal; cat "$COPY/plans/task/20261001-fe-test.md" >> "$RESULT"; cleanup_runner; }
sc_studio_delegate_here()     { step studio "${IN_STUDIO[@]}" -- scripts/delegate.sh reviewer --here --plan plans/task/20261001-fe-test.md; cat "$COPY/plans/task/20261001-fe-test.md" >> "$RESULT"; cleanup_runner; }
sc_studio_delegate_outside()  { step studio "${LIVE[@]}" -- scripts/delegate.sh fe "조사" --plan plans/task/20261001-fe-test.md; }
sc_studio_delegate_gitless()  { mkdir -p "$WORK/gitless"; step studio "${LIVE[@]}" -- scripts/delegate.sh fe "조사" --plan plans/task/20261001-fe-test.md --cwd "$WORK/gitless"; }
# 역할 에이전트(roles — pm 등)는 레포 대신 아이템 이름 작업 공간에 — --item · 맥락 문서 있는 아이템 폴더가 하나면 그것 · 없으면 띄울 때마다 따로인 임시 new-item-<무작위> · 이름 검사
sc_studio_delegate_role() {
  python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["roles"]=["pm"]; json.dump(cfg, open(path,"w"))' "$COPY/athena.config.json"
  printf -- '---\nname: pm\ndescription: 검사용 역할\n---\n검사용\n' > "$COPY/.claude/agents/pm.md"
  printf '# 역할 검사\n\n## Checkpoint\n- Status: in_progress\n- Agent: pm\n- Work ref: (디스패치할 때 채운다)\n\n## 지시\n검사\n' > "$COPY/plans/task/20261005-pm-test.md"
  # 요청 원문 칸(결정 D4)이 없으면 아테나 pane 에서는 띄우지 않는다 — pane 을 만들기 전에 이유 한 줄 · 종료 2(pane 줄 없음) · 끄기 환경값이면 경고만 하고 띄운다
  step studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md
  step studio-newws,studio "${IN_STUDIO[@]}" ATHENA_SKIP_ORIGINAL_CHECK=1 -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md; cleanup_runner
  printf '# 역할 검사\n\n## 요청 원문\n- 2026-10-05 10:00 "찻집 구독 아이디어 봐 줘"\n\n## Checkpoint\n- Status: in_progress\n- Agent: pm\n- Work ref: (디스패치할 때 채운다)\n\n## 지시\n검사\n' > "$COPY/plans/task/20261005-pm-test.md"
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md; prompt_head; cleanup_runner
  # 같은 계획서 · 아이템 없이 legal 도 → pm 과 다른 임시 칸(new-item-X2 — 다른 아이템을 논의해도 칸이 섞이지 않는다 · PR #416 자동 리뷰)
  printf -- '---\nname: legal\ndescription: 검사용 역할\n---\n검사용\n' > "$COPY/.claude/agents/legal.md"
  python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["roles"]=["pm","legal"]; json.dump(cfg, open(path,"w"))' "$COPY/athena.config.json"
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh legal --plan plans/task/20261005-pm-test.md; cleanup_runner
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md --item shop-idea; cleanup_runner
  mkdir -p "$COPY/docs/knowledge/items/tea-club" "$COPY/docs/knowledge/items/draft"; : > "$COPY/docs/knowledge/items/tea-club/context.md"
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md; cleanup_runner
  step studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md --item 'Bad Name'
  # 아이템 이름 = 레포 이름이면 그 레포 칸 하나로 — 칸이 아직 없으면 폴더를 레포로 만든다(사용자 결정 2026-12-08 "합쳐줘")
  mkdir -p "$COPY/repos/lesson-app"
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md --item lesson-app; cleanup_runner
  # 팩 레포의 "items" 에 든 아이템(이름이 레포와 다르다 — naru → lesson-app)도 그 레포 칸 · 본체 루트에서 · 계획서에 Item 줄
  python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["repos"].append({"name": "lesson-app", "items": ["naru"]}); json.dump(cfg, open(path,"w"))' "$COPY/athena.config.json"
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md --item naru; cleanup_runner
  local naru_session
  naru_session="$(sed -n 's/^- Item: naru (pm · \(.*\))$/\1/p' "$COPY/plans/task/20261005-pm-test.md")"
  # 같은 계획서로 pm 을 하나 더(다른 아이템 · 역할과 이름이 같은 아이템 pm) — 대화마다 Item 줄 하나라 naru 줄은 그대로(PR #447 자동 리뷰)
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md --item pm
  # 계획서에 적은 대화 id 를 claude --session-id 로 넘기는가
  grep -o -- "--session-id [^ ]*$(sed -n 's/^- Item: pm (pm · \(.*\))$/\1/p' "$COPY/plans/task/20261005-pm-test.md")" "$(last_runner)" >> "$RESULT"; cleanup_runner
  # 다시 열기(lib/restore.mjs · pr-auto.mjs — --item 없이 --resume)도 그 대화의 줄을 읽어 같은 칸으로(나중에 띄운 pm · 맥락 문서가 하나뿐인 tea-club 으로 가지 않는다)
  step studio-newws,studio "${IN_STUDIO[@]}" -- scripts/delegate.sh pm --plan plans/task/20261005-pm-test.md --resume "${naru_session:-11111111-2222-3333-4444-555555555555}"; cleanup_runner
  grep '^- Item:' "$COPY/plans/task/20261005-pm-test.md" >> "$RESULT"
  # 대화 id 는 띄울 때마다 다르다 — naru 것만 구별되게 가린다
  sed -E "s/${naru_session:-없음}/<SID-naru>/g; s/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/<SID>/g" "$RESULT" > "$WORK/masked" && cat "$WORK/masked" > "$RESULT"
}
# 역할이 아이템 맥락 문서를 쓰면 자기 임시 칸 new-item-<무작위>(w1)를 아이템 이름으로 — 작업 공간 · 같은 이름 탭 바꾸기(item-workspace.py)
# 맥락 문서가 아닌 파일 · 같은 이름 칸(w2 lesson-app — 레포 칸)이 이미 있음 · 옛 데몬(workspace rename 을 모름)은 바꾸지 않거나 실패를 삼키고 exit 0
sc_studio_item_workspace() {
  printf '{"session_id": "11111111-2222-3333-4444-555555555555", "tool_name": "Write", "tool_input": {"file_path": "%s/docs/knowledge/items/tea-club/context.md"}}' "$COPY" > "$WORK/item.json"
  printf '{"tool_name": "Write", "tool_input": {"file_path": "%s/docs/knowledge/items/tea-club/notes.md"}}' "$COPY" > "$WORK/other.json"
  printf '{"tool_name": "Edit", "tool_input": {"file_path": "%s/docs/knowledge/items/lesson-app/context.md"}}' "$COPY" > "$WORK/same.json"
  STEP_STDIN="$WORK/item.json" step studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_AGENT=pm -- python3 scripts/hooks/item-workspace.py
  STEP_STDIN="$WORK/other.json" step studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_AGENT=pm -- python3 scripts/hooks/item-workspace.py
  STEP_STDIN="$WORK/same.json" step studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_AGENT=pm -- python3 scripts/hooks/item-workspace.py
  STEP_STDIN="$WORK/item.json" step studio-itemws-old,studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_AGENT=pm -- python3 scripts/hooks/item-workspace.py
  # 다른 역할(legal · 자기 임시 칸 w3)이 다른 아이템 맥락 문서를 쓰면 w3 만 — pm 의 임시 칸 w1 은 그대로(PR #416 자동 리뷰)
  printf '{"tool_name": "Write", "tool_input": {"file_path": "%s/docs/knowledge/items/law-desk/context.md"}}' "$COPY" > "$WORK/legal.json"
  STEP_STDIN="$WORK/legal.json" step studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_STUDIO_WORKSPACE_ID=w3 ATHENA_STUDIO_PANE_ID=p3 ATHENA_AGENT=legal -- python3 scripts/hooks/item-workspace.py
  # 계획서 제목을 채우면 pane 이름표만 '🤖 pm · <제목>' 으로(칸은 임시 이름 그대로 — 아이템 이름은 맥락 문서가 정한다)
  printf '# 찻집 구독 첫 사용자 찾기\n' > "$COPY/plans/task/20261208-pm-role.md"
  printf '{"tool_name": "Edit", "tool_input": {"file_path": "%s/plans/task/20261208-pm-role.md"}}' "$COPY" > "$WORK/plan.json"
  STEP_STDIN="$WORK/plan.json" step studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_AGENT=pm ATHENA_PLAN=plans/task/20261208-pm-role.md -- python3 scripts/hooks/item-workspace.py
  # 팩 레포의 "items" 에 든 아이템이면 임시 칸을 그 레포 이름(fe-web)으로 · 계획서에 Item 줄
  python3 -c 'import json,sys; path=sys.argv[1]; cfg=json.load(open(path)); cfg["repos"].append({"name": "fe-web", "items": ["tea-club"]}); json.dump(cfg, open(path,"w"))' "$COPY/athena.config.json"
  printf '# 찻집\n\n## Checkpoint\n- Work ref: x\n' > "$COPY/plans/task/20261208-pm-role.md"
  STEP_STDIN="$WORK/item.json" step studio-itemws,studio "${IN_STUDIO[@]}" ATHENA_AGENT=pm ATHENA_PLAN=plans/task/20261208-pm-role.md -- python3 scripts/hooks/item-workspace.py
  grep '^- Item:' "$COPY/plans/task/20261208-pm-role.md" >> "$RESULT"
}
sc_studio_workspace_up() {
  printf '#!/usr/bin/env bash\nfake-log athena-up "FIRST_RUN=${ATHENA_FIRST_RUN:-}"\n' > "$COPY/scripts/athena-up.sh"
  printf '{"cwd": "%s", "source": "startup"}' "$COPY" > "$WORK/payload.json"
  STEP_STDIN="$WORK/payload.json" STEP_WAIT='#athena-up' step studio "${IN_STUDIO[@]}" -- python3 scripts/hooks/workspace-up.py
  STEP_STDIN="$WORK/payload.json" step studio "${LIVE[@]}" -- python3 scripts/hooks/workspace-up.py
}
sc_studio_setup_check() {
  rm -f "$COPY/athena.config.json"
  printf '{"cwd": "%s", "source": "startup"}' "$COPY" > "$WORK/payload.json"
  STEP_STDIN="$WORK/payload.json" step studio "${IN_STUDIO[@]}" -- python3 scripts/hooks/setup-check.py
  STEP_STDIN="$WORK/payload.json" step studio "${LIVE[@]}" -- python3 scripts/hooks/setup-check.py
}
sc_studio_compact() {
  # 계획서 Work ref 가 다른 모양의 id(w1:p1)면 studio pane p1 과 섞이지 않아야 한다. studio id 로 적힌 계획서는 찾는다
  printf '# 스튜디오 압축 검사\n\n## Checkpoint\n- Updated: 2026-10-01\n- Status: in_progress\n- Work ref: /tmp · 🌿 main · pane p2 (fe)\n' > "$COPY/plans/task/20261004-fe-studio.md"
  printf '{"cwd": "%s", "source": "compact"}' "$COPY" > "$WORK/payload.json"
  STEP_STDIN="$WORK/payload.json" step studio "${IN_STUDIO[@]}" -- python3 scripts/hooks/compact-checkpoint.py post
  STEP_STDIN="$WORK/payload.json" step studio "${IN_STUDIO[@]}" ATHENA_STUDIO_PANE_ID=p2 -- python3 scripts/hooks/compact-checkpoint.py post
}
sc_studio_plan_html() { step studio "${IN_STUDIO[@]}" -- node scripts/plan-html.mjs plans/refactor/20261003-lead.md --add "$WORK/decisions.json"; }
# 부른 pane(p2)과 포커스된 pane(p1 — fixture pane_current)이 다를 때 — 보낼 pane · 요청 pane 은 부른 p2 여야 한다(GitHub #107)
sc_studio_caller_pane() {
  step studio-p2,studio "${IN_STUDIO[@]}" ATHENA_STUDIO_PANE_ID=p2 -- node scripts/plan-html.mjs plans/task/20261001-fe-test.md --add "$WORK/decisions.json"
  step studio-p2,studio "${IN_STUDIO[@]}" ATHENA_STUDIO_PANE_ID=p2 -- node scripts/athena.mjs request open --kind question --title 검사
}
sc_studio_server() { board_server studio p2 p8; }   # Studio pane 환경(IN)으로 띄운다

SCENARIOS+=(studio_self studio_ops studio_errors studio_node studio_board studio_board_outside studio_monitor
  studio_up studio_up_firstrun studio_delegate_newws studio_delegate_existing studio_delegate_sized studio_delegate_here studio_delegate_outside studio_delegate_gitless studio_delegate_role studio_item_workspace
  studio_workspace_up studio_setup_check studio_compact studio_plan_html studio_caller_pane studio_server)

# 탭 밖 고정 칸(dock — 앱 하단 에이전트 모니터, 프로토콜 3): pane list 에 tab_id·workspace_id 가 null 인 '🛰 에이전트 모니터' 가 섞인다
# 탭·workspace 로 거르면 빠지고(pane 밖 self 의 '' 와도 맞지 않는다) · 이름표로 찾으면 잡혀 모니터를 새로 띄우지 않고 그 칸을 다시 쓴다
sc_studio_dock() {
  step studio-dock,studio "${IN_STUDIO[@]}" -- $S pane list --tab self --format ids
  step studio-dock,studio "${IN_STUDIO[@]}" -- $S pane list --workspace self --format ids
  step studio-dock,studio "${IN_STUDIO[@]}" -- $S pane list --prefer-tab self --format ids
  step studio-dock,studio "${IN_STUDIO[@]}" -- $S pane list --agent-only --format ids
  step studio-dock,studio "${IN_STUDIO[@]}" -- $S pane list --label "🛰 에이전트 모니터" --prefer-workspace self --format id
  step studio-dock,studio "${LIVE[@]}" -- $S pane list --tab self --format ids
  step studio-dock,studio "${LIVE[@]}" -- $S pane list --workspace self --format ids
  # 고정 칸은 나눌 수 없다 — 데몬의 usage 를 그대로(fixture studio-docksplit)
  step studio-docksplit,studio-dock,studio "${IN_STUDIO[@]}" -- $S pane split --target p20 --direction right
  # 모니터: studio 면 아무것도 띄우지 않는다(고정 칸이 남아 있어도 · 앱 화면이 모니터) · athena-up 도 모니터를 띄우지 않는다
  step studio-dock,studio "${IN_STUDIO[@]}" -- scripts/monitor-pane.sh
  STEP_WAIT="#nohup" step studio-dock,studio "${IN_STUDIO[@]}" ATHENA_BOARD_PORT=47999 -- scripts/athena-up.sh
}
sc_studio_dock_server() { board_server studio-dock,studio p2 p20; }
SCENARIOS+=(studio_dock studio_dock_server)

# 백엔드 고르기 — pane 안 표시가 athena.config.json "screen" 보다 먼저 · 설정이 모르는 값이면 자동(auto)으로 떨어진다
# 옛 설정의 "screen": "herdr"(지원을 걷어 낸 백엔드) + Studio pane 안 → studio · + pane 밖이면 접속 파일 → studio · 접속 파일도 없으면 none (오류 없이)
# 설정 none + Studio pane 안 → studio · 설정 studio + pane 밖이면 설정이 데몬 접속 파일보다 먼저(데몬이 죽었어도 studio)
sc_studio_config_screen() {
  local saved
  saved="$(cat "$COPY/athena.config.json")"
  setscreen() { python3 -c 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d["screen"]=sys.argv[2]; json.dump(d, open(p,"w"))' "$COPY/athena.config.json" "$1"; }
  setscreen herdr
  step studio "${IN_STUDIO[@]}" -- $S self
  step studio "${LIVE[@]}" -- $S capabilities
  step studio -- $S capabilities
  setscreen none
  step studio "${IN_STUDIO[@]}" -- $S self
  setscreen studio
  step studio "${LIVE[@]}" ATHENA_STUDIO_ENDPOINT="$WORK/studio/deadpid.json" -- $S capabilities
  printf '%s\n' "$saved" > "$COPY/athena.config.json"
}
SCENARIOS+=(studio_config_screen)

# 주소 열기 — Studio pane 안 · pane 밖(접속 파일)이면 데몬 op open-url(그 본체 창의 옆 브라우저) ·
# http(s) 가 아니거나 · 옛 데몬(op 모름 usage) · 붙은 앱 창 없음(not_found) · 데몬 없음이면 기본 브라우저(open)로 떨어진다
sc_studio_open_url() {
  local url="http://localhost:47999/plans/refactor/20261003-lead.html"
  step studio "${IN_STUDIO[@]}" -- $S open-url "$url"
  step studio "${LIVE[@]}" -- $S open-url "$url"
  step studio "${IN_STUDIO[@]}" -- $S open-url docs/diagrams/index.html
  step studio-oldurl,studio "${IN_STUDIO[@]}" -- $S open-url "$url"
  step studio-noapp,studio "${LIVE[@]}" -- $S open-url "$url"
  step studio-down "${IN_STUDIO[@]}" -- $S open-url "$url"
  step studio "${IN_STUDIO[@]}" ATHENA_BOARD_PORT=47999 FAKE_BOARD_UP=1 -- bash -c 'touch plans/refactor/20261003-lead.html && scripts/board.sh open plans/refactor/20261003-lead.md'
  step studio "${IN_STUDIO[@]}" ATHENA_BOARD_PORT=47999 FAKE_BOARD_UP=1 -- scripts/board.sh
}
SCENARIOS+=(studio_open_url)
