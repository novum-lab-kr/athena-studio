#!/usr/bin/env bash
# 임시 본체·가짜 CLI로 학습 검토와 Codex 기록을 확인한다.
. "$(dirname "$0")/_lib.sh"
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TASK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/athena-learn-review-test.XXXXXX")"
trap 'rm -rf "$TASK_TMP"' EXIT
cp -R "$SRC/scripts" "$TASK_TMP/scripts"
printf '{"repos":[],"models":{"learnReview":{"claude":"sonnet","codex":"gpt-test-learn"}}}' > "$TASK_TMP/athena.config.json"
mkdir -p "$TASK_TMP/docs/knowledge" "$TASK_TMP/bin" "$TASK_TMP/codex/sessions/2026/11/03" "$TASK_TMP/claude-only" "$TASK_TMP/codex-only"
cat > "$TASK_TMP/bin/claude" <<'CLI'
#!/bin/sh
if [ "$1 $2" = 'auth status' ]; then [ "${FAKE_CLAUDE_LOGIN:-in}" = in ]; exit $?; fi
cat >/dev/null
printf '%s\n' "$*" >> "$REVIEW_LOG"
# 사용량 한도 — 2026-11-03 PR 235~240 자동 리뷰 Claude 실행 기록의 모양(api_error usage_limit_reached · 글 · 종료 1)
if [ "${FAKE_CLAUDE:-}" = limit ]; then printf '%s' '{"type":"result","is_error":true,"api_error":"usage_limit_reached","result":"You'"'"'ve hit your weekly limit · resets 4am (Asia/Seoul)"}'; exit 1; fi
# 답하기 전에 신호로 끊긴 검토자 — 종료 코드가 없다(status null)
if [ "${FAKE_CLAUDE:-}" = killed ]; then kill -TERM $$; fi
printf '{"structured_output":{"items":[]},"total_cost_usd":0.01,"usage":{"input_tokens":10,"cache_creation_input_tokens":20,"cache_read_input_tokens":999,"output_tokens":5}}'
CLI
cat > "$TASK_TMP/bin/codex" <<'CLI'
#!/bin/sh
if [ "$1 $2" = 'login status' ]; then [ "${FAKE_CODEX_LOGIN:-in}" = in ]; exit $?; fi
cat >/dev/null
printf '%s\n' "$*" >> "$REVIEW_LOG"
schema=''; out=''
while [ $# -gt 0 ]; do
  case "$1" in --output-schema) schema="$2";; -o) out="$2";; esac
  shift
done
"$TASK_NODE" --input-type=module -e 'import { readFileSync } from "node:fs"; const schema=JSON.parse(readFileSync(process.argv[1])); if(schema.additionalProperties!==false || schema.properties.items.items.additionalProperties!==false) process.exit(1)' "$schema" || exit 9
printf '{"items":[]}' > "$out"
# codex exec --json 의 실제 출력 모양(2026-11-09 codex-cli 실측)
printf '%s\n' '{"type":"thread.started","thread_id":"t"}' '{"type":"turn.started"}' '{"type":"turn.completed","usage":{"input_tokens":1000,"cached_input_tokens":600,"cache_write_input_tokens":0,"output_tokens":50,"reasoning_output_tokens":20}}'
CLI
chmod +x "$TASK_TMP/bin/claude" "$TASK_TMP/bin/codex"
cp "$TASK_TMP/bin/claude" "$TASK_TMP/claude-only/claude"
cp "$TASK_TMP/bin/codex" "$TASK_TMP/codex-only/codex"
TASK_NODE="$(command -v node)"; export TASK_NODE
export CODEX_HOME="$TASK_TMP/codex" REVIEW_LOG="$TASK_TMP/calls"
cd "$TASK_TMP"
for tools in bin claude-only codex-only; do
  : > "$REVIEW_LOG"
  env PATH="$TASK_TMP/$tools:/usr/bin:/bin" "$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { askReviewer } from "./scripts/learn-review.mjs"; assert.deepEqual(askReviewer("후보 없음").items, [])'
  if [ "$tools" = codex-only ]; then
    grep -q -- '-m gpt-test-learn' "$REVIEW_LOG"
    grep -q -- '--disable shell_tool' "$REVIEW_LOG"
    grep -q -- '--ignore-user-config' "$REVIEW_LOG"
  else grep -q -- '--tools' "$REVIEW_LOG"; fi
  echo "  ✔ $tools 학습 검토 — 같은 items 형식"
done
: > "$REVIEW_LOG"
env PATH="$TASK_TMP/bin:/usr/bin:/bin" FAKE_CLAUDE_LOGIN=out "$TASK_NODE" --input-type=module -e 'import { askReviewer } from "./scripts/learn-review.mjs"; askReviewer("후보 없음")'
grep -q -- '-m gpt-test-learn' "$REVIEW_LOG"
echo '  ✔ Claude 로그인 안 됨 → Codex 학습 검토'
env PATH="$TASK_TMP/bin:/usr/bin:/bin" FAKE_CLAUDE_LOGIN=out FAKE_CODEX_LOGIN=out "$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { askReviewer } from "./scripts/learn-review.mjs"; assert.throws(()=>askReviewer("x"), /로그인된/)'
echo '  ✔ 둘 다 로그인 안 됨 → 명시적 실패'
# 토큰 — 앱 일별 토큰과 같은 셈(cache_read 뺌) · Codex 는 input - cached + output
env PATH="$TASK_TMP/claude-only:/usr/bin:/bin" "$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { askReviewer } from "./scripts/learn-review.mjs"; const answer = askReviewer("x"); assert.equal(answer.tokens, 35); assert.equal(answer.tool, "claude")'
env PATH="$TASK_TMP/codex-only:/usr/bin:/bin" "$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { askReviewer } from "./scripts/learn-review.mjs"; const answer = askReviewer("x"); assert.equal(answer.tokens, 450); assert.equal(answer.tool, "codex")'
"$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { codexTokens, claudeTokens } from "./scripts/lib/review-cli.mjs"
const done = (usage) => JSON.stringify({ type: "turn.completed", usage })
assert.equal(codexTokens(`{"type":"turn.started"}\n${done({ input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 })}\n${done({ input_tokens: 50, cached_input_tokens: 0, output_tokens: 5 })}\n`), 125)
assert.equal(codexTokens("Reading prompt from stdin...\n{\"type\":\"turn.started\"}\n"), null)
assert.equal(codexTokens(""), null)
assert.equal(claudeTokens("깨진"), null)'
echo '  ✔ 토큰 — Claude (input + cache_creation + output) · Codex (input - cached + output · turn 합)'
# #19 — Claude 사용량 한도면 Codex 로 이어 간다(고치기 전: '학습 검토 실패' 로 멈췄다) · Codex 가 없으면 한도라고 밝혀 실패
: > "$REVIEW_LOG"
env PATH="$TASK_TMP/bin:/usr/bin:/bin" FAKE_CLAUDE=limit "$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { askReviewer } from "./scripts/learn-review.mjs"; assert.deepEqual(askReviewer("후보 없음").items, [])' >/dev/null
grep -q -- '--tools' "$REVIEW_LOG" && grep -q -- '-m gpt-test-learn' "$REVIEW_LOG" || { echo '  ✖ Claude 한도 → Codex 로 안 넘어감'; exit 1; }
echo '  ✔ Claude 사용량 한도 → Codex 학습 검토'
env PATH="$TASK_TMP/bin:/usr/bin:/bin" FAKE_CLAUDE=limit FAKE_CODEX_LOGIN=out "$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { askReviewer } from "./scripts/learn-review.mjs"; assert.throws(()=>askReviewer("x"), /사용량 한도/)'
echo '  ✔ Claude 한도 · Codex 없음 → 한도라고 밝혀 실패'
# 옛 본체에 남은 주 도구 기록(codex)은 읽지 않는다 — 늘 Claude 먼저(2026-12-10 · 아테나 · 에이전트는 Claude Code 로만)
: > "$REVIEW_LOG"; printf '{"main":"codex"}\n' > "$TASK_TMP/.athena-main-tool.json"
env PATH="$TASK_TMP/bin:/usr/bin:/bin" "$TASK_NODE" --input-type=module -e 'import { askReviewer } from "./scripts/learn-review.mjs"; askReviewer("후보 없음")'
grep -q -- '--tools' "$REVIEW_LOG" && ! grep -q -- '-m gpt-test-learn' "$REVIEW_LOG" || { echo '  ✖ 옛 주 도구 codex 기록을 보고 Codex 를 먼저 불렀다'; exit 1; }
rm -f "$TASK_TMP/.athena-main-tool.json"
echo '  ✔ 옛 주 도구 codex 기록 → 그래도 Claude 먼저'
"$TASK_NODE" --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findTranscripts, condense } from './scripts/learn-review.mjs'
const file = join(process.env.CODEX_HOME, 'sessions/2026/11/03/rollout-test.jsonl')
const header = `이 작업의 계획서: ${process.cwd()}/plans/task/test.md — 계속`
const records = [
  {type:'session_meta',payload:{cwd:process.cwd()}},
  // #20 — 실제 rollout(codex-cli 0.166 · 2026-11-04 확인) 모양: 첫 user 메시지 한 개에 AGENTS.md 본문 · 환경 문맥 두 블록
  {type:'response_item',payload:{type:'message',role:'user',content:[
    {type:'input_text',text:`# AGENTS.md instructions for ${process.cwd()}\n\n<INSTRUCTIONS>\nAGENTS_BODY_SENTINEL\n</INSTRUCTIONS>`},
    {type:'input_text',text:`<environment_context>\n  <cwd>${process.cwd()}</cwd>\n  <shell>zsh</shell>\n</environment_context>`}]}},
  {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:header}]}},
  {type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'결과 확인'}]}},
  {type:'event_msg',payload:{type:'agent_message',message:'중복 금지'}},
  {type:'response_item',payload:{type:'function_call',name:'exec_command',arguments:JSON.stringify({cmd:'node --check scripts/x.mjs'})}},
  {type:'response_item',payload:{type:'function_call_output',output:'결과 본문 금지'}},
  // 도구 결과 — 실제 rollout 의 세 가지 오류 모양 · 성공 결과(본문은 넣지 않는다)
  {type:'response_item',payload:{type:'custom_tool_call',name:'exec',input:'const out = await exec("git status")\nreturn out'}},
  {type:'response_item',payload:{type:'custom_tool_call',name:'exec',input:'await exec("'+'y'.repeat(300)+'CUT_SENTINEL")'}},
  {type:'response_item',payload:{type:'custom_tool_call_output',output:[{type:'input_text',text:'Script failed\nWall time 0.4 seconds\nOutput:\n\nScript error:\nCommand blocked by PreToolUse hook: SCRIPT_ERROR_SENTINEL\n두 번째 줄 금지'}]}},
  {type:'response_item',payload:{type:'custom_tool_call_output',output:[{type:'input_text',text:'Script completed\nWall time 1.5 seconds\nOutput:\n\n'+JSON.stringify({chunk_id:'a1',wall_time_seconds:0,exit_code:1,original_token_count:3,output:'EXIT_ERROR_SENTINEL\n자세한 줄 금지\n'})}]}},
  {type:'response_item',payload:{type:'custom_tool_call_output',output:[{type:'input_text',text:'Script completed\nWall time 1 seconds\nOutput:\n\n'+JSON.stringify({chunk_id:'a2',wall_time_seconds:0,exit_code:0,original_token_count:3,output:'SUCCESS_SENTINEL'})}]}},
  {type:'response_item',payload:{type:'function_call_output',output:'Tool call blocked by PreToolUse hook: HOOK_BLOCK_SENTINEL. Tool: request_user_input'}},
  {type:'response_item',payload:{type:'custom_tool_call_output',output:[{type:'input_text',text:'Script completed\nWall time 1 seconds\nOutput:\n\n'+JSON.stringify({status:'fulfilled',value:{chunk_id:'a3',exit_code:2,output:'NESTED_ERROR_SENTINEL'}})}]}},
  {type:'response_item',payload:{type:'custom_tool_call_output',output:[{type:'input_text',text:'Script completed\nWall time 1 seconds\nOutput:\n\n'+'x'.repeat(800)+'LONG_TAIL_SENTINEL'}]}},
]
writeFileSync(file, records.map(record=>JSON.stringify(record)).join('\n')+'\n')
assert.ok((await findTranscripts('plans/task/test.md')).includes(file))
assert.ok(!(await findTranscripts('plans/task/other.md')).includes(file))
const text = await condense(file)
assert.ok(text.includes('👤 '+header) && text.includes('🤖 결과 확인'))
assert.ok(text.includes('🔧 exec_command: node --check'))
// #15 — custom_tool_call(exec) 의 input 도 🔧 줄에(한 줄로 · Claude tool_use 와 같은 200자 자르기)
assert.ok(text.includes('🔧 exec: const out = await exec("git status") return out'), text)
assert.ok(text.includes('🔧 exec: await exec("yyy') && !text.includes('CUT_SENTINEL'), text)
assert.ok(!text.includes('중복 금지') && !text.includes('결과 본문 금지'))
// Codex 가 넣은 지시 · 환경 문맥은 사용자 말이 아니다
assert.ok(!text.includes('AGENTS_BODY_SENTINEL') && !text.includes('<environment_context>') && !text.includes('AGENTS.md instructions'), text)
// 도구 오류는 Claude tool_result is_error 와 같은 자리 · 같은 규칙(❌ 첫 줄 · 300자)
assert.ok(text.includes('❌ Command blocked by PreToolUse hook: SCRIPT_ERROR_SENTINEL') && !text.includes('두 번째 줄 금지'), text)
assert.ok(text.includes('❌ (exit 1) EXIT_ERROR_SENTINEL') && !text.includes('자세한 줄 금지'), text)
assert.ok(text.includes('❌ Tool call blocked by PreToolUse hook: HOOK_BLOCK_SENTINEL'), text)
assert.ok(text.includes('❌ (exit 2) NESTED_ERROR_SENTINEL'), text)
assert.ok(!text.includes('SUCCESS_SENTINEL') && !text.includes('LONG_TAIL_SENTINEL') && !text.includes('Script completed'), text)
assert.equal(text.split('\n').filter((row) => row.startsWith('❌')).length, 4, text)
console.log('  ✔ Codex 기록 검색·요약 — 계획서 구분 · 지시·환경 문맥 제외 · 도구 오류만 ❌ · 중복·결과 본문 제외')
JS
mkdir -p "$TASK_TMP/docs/knowledge/athena" "$TASK_TMP/issues" "$TASK_TMP/.claude/skills"
echo '# 함정' > "$TASK_TMP/docs/knowledge/athena/gotchas.md"
"$TASK_NODE" --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { writeIssue } from './scripts/learn-review.mjs'
import { listLearn, applyLearn } from './scripts/board/learn.mjs'
const item = { kind: 'guard', knowledge: 'athena', section: '직접 커밋', scope: 'app/x', skill: '', title: '직접 커밋 막기', explain: '설명', rule: 'commit-guard.py 에 직접 커밋을 막고 commit.sh 를 안내', basis: 'run', evidence: '직접 커밋됨', strengthen: '옛 줄', repeatOf: '', ifUnknown: '또 직접 커밋', signal: 'done' }
const file = writeIssue(item, 'plans/task/t.md', false).match(/issues\/(\S+\.md)/)[1]
const text = readFileSync(`issues/${file}`, 'utf8')
assert.match(text, /^target: guard:athena#직접 커밋$/m)
assert.match(text, /^## 정비할 곳\n.*commit-guard/m)
assert.ok(!/^scope:|^strengthen:|## (지식 베이스|공책)에 넣을 문장/m.test(text))
const card = listLearn().candidates.find((candidate) => candidate.id === `issues/${file}`)
assert.equal(card.guard, true)
assert.equal(card.rule, item.rule)
assert.match(applyLearn(`issues/${file}`).error, /정비 후보/)
console.log('  ✔ 정비 후보(guard) — 이슈 쓰기 · [학습] 탭 읽기 · 지식 베이스에 넣기 거부')
JS
# 끝내 실패한 검토 — 파일 누수 · 실패 이유 · 포기한 뒤에만 계획서 한 줄(2026-12-23 완료 계획서가 현황판에서 안 빠지던 것)
HOME="$TASK_TMP/leak-home" CODEX_HOME="$TASK_TMP/leak-codex" "$TASK_NODE" --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { findTranscripts } from './scripts/learn-review.mjs'
import { scanSessions } from './scripts/lib/session-work.mjs'
const claudeDir = join(process.env.HOME, '.claude/projects/-tmp-leak')
const codexDir = join(process.env.CODEX_HOME, 'sessions/2026/12/23')
for (const dir of [claudeDir, codexDir]) mkdirSync(dir, { recursive: true })
const filler = `${JSON.stringify({ type: 'progress', text: 'x'.repeat(900) })}\n`.repeat(400)  // 한 번에 다 읽히지 않는 크기
for (let index = 0; index < 60; index += 1) {
  writeFileSync(join(claudeDir, `s${index}.jsonl`), `${JSON.stringify({ type: 'user', message: { role: 'user', content: '다른 일' } })}\n${filler}`)
  writeFileSync(join(codexDir, `rollout-${index}.jsonl`), `${JSON.stringify({ type: 'session_meta', payload: { cwd: '/tmp/other' } })}\n${filler}`)
}
const openFiles = async () => {
  await new Promise((done) => setTimeout(done, 200))
  return readdirSync('/dev/fd').length
}
const before = await openFiles()
await findTranscripts('plans/task/none.md')
const afterFind = await openFiles()
assert.ok(afterFind - before < 10, `대화 기록을 훑은 뒤 열린 파일이 ${afterFind - before}개 남음`)
await scanSessions({ projectsDir: '/nonexistent', codexSessionsDir: codexDir, worktrees: '/tmp/worktrees', cachePath: join(process.env.HOME, 'cache.json') })
const afterScan = await openFiles()
assert.ok(afterScan - afterFind < 10, `Codex 기록을 훑은 뒤 열린 파일이 ${afterScan - afterFind}개 남음`)
console.log('  ✔ 대화 기록을 중간까지만 읽어도 파일을 닫는다')
JS
"$TASK_NODE" --input-type=module -e 'import assert from "node:assert/strict"; import { spawnSync } from "node:child_process"; import { spawnFailure } from "./scripts/lib/review-cli.mjs"
assert.equal(spawnFailure(spawnSync("true", { cwd: "/nonexistent-learn" })), "코드 null · 오류 ENOENT")
assert.equal(spawnFailure(spawnSync("sh", ["-c", "kill -TERM $$"])), "코드 null · 신호 SIGTERM")
assert.equal(spawnFailure(spawnSync("sh", ["-c", "exit 3"])), "코드 3")'
echo '  ✔ 실패 이유 — 못 띄우면 오류 코드 · 끊기면 신호'
QUEUE="$TASK_TMP/queue"; LEARN_HOME="$TASK_TMP/learn-home"
mkdir -p "$QUEUE" "$LEARN_HOME/.claude/projects/-tmp-job" "$TASK_TMP/plans/task"
mkdir -p docs/knowledge/common .claude/agents
# 여러 팩 본체처럼 plans 는 팩 데이터로 가는 링크다 — 이 링크로 온 계획서는 안쪽으로 친다
mkdir -p .pack-data && mv plans .pack-data/plans && ln -s .pack-data/plans plans
echo '# 배우기' > docs/knowledge/common/learning.md; echo '# 검토자' > .claude/agents/learn-reviewer.md
for name in retry giveup; do
  printf '# %s\n\n## Checkpoint\n- Status: done\n- Work ref: x\n\n### Progress\n- [x] a\n' "$name" > "plans/task/$name.md"
done
# 대화 기록이 있어야 건너뛰지 않고 검토한다
for plan in task/retry task/giveup linked/outside task/linked; do
  "$TASK_NODE" -e 'const { realpathSync, writeFileSync } = require("node:fs"); const [plan, dir] = process.argv.slice(1)
writeFileSync(`${dir}/${plan.replace("/", "-")}.jsonl`, `${JSON.stringify({ type: "user", message: { role: "user", content: `이 작업의 계획서: ${realpathSync(".")}/plans/${plan}.md — 계속` } })}\n`)' "$plan" "$LEARN_HOME/.claude/projects/-tmp-job"
done
printf '{"plan":"plans/task/retry.md","head":"merged-7","attempts":0}' > "$QUEUE/1-retry.json"
printf '{"plan":"plans/task/giveup.md","head":"merged-8","attempts":2}' > "$QUEUE/2-giveup.json"
# plans/ 밖 파일을 가리키는 일 — 검토도 거부하고 포기할 때도 그 파일을 건드리지 않는다
printf '# 밖\n- Work ref: x\n- Learn review: 옛 줄\n' | tee docs/outside.md > "$TASK_TMP/outside.before"
printf '{"plan":"plans/../docs/outside.md","head":"merged-9","attempts":2}' > "$QUEUE/0-outside.json"
# plans/ 안의 폴더 링크 · 파일 링크로 밖을 가리켜도 같다
ln -s "$TASK_TMP/docs" plans/linked
ln -s "$TASK_TMP/docs/outside.md" plans/task/linked.md
printf '{"plan":"plans/linked/outside.md","head":"merged-9","attempts":2}' > "$QUEUE/0-linkdir.json"
printf '{"plan":"plans/task/linked.md","head":"merged-9","attempts":2}' > "$QUEUE/0-linkfile.json"
# 뒤에서 띄울 때는 learn_exec 를 바로 부른다 — 그래야 $! 가 셸이 아니라 감시기 pid 다(bash 3.2 는 learn_env & 의 $! 가 셸이라 끄면 감시기가 남는다)
learn_exec() { exec env HOME="$LEARN_HOME" CODEX_HOME="$TASK_TMP/none" ATHENA_LEARN_QUEUE="$QUEUE" PATH="$TASK_TMP/bin:/usr/bin:/bin" "$@"; }
learn_env() { (learn_exec "$@"); }
learn_exec FAKE_CLAUDE=killed "$TASK_NODE" scripts/learn-review.mjs --watch > "$TASK_TMP/watch.log" 2>&1 &
WATCH_PID=$!
trap 'kill "$WATCH_PID" 2>/dev/null || true; wait "$WATCH_PID" 2>/dev/null || true; rm -rf "$TASK_TMP"' EXIT
for _ in $(seq 1 150); do sed -n '/giveup.md @/,$p' "$TASK_TMP/watch.log" | grep -q '대기 중' && break; sleep 0.2; done
WATCHER="$(cat "$QUEUE/.watcher.lock/pid")" # 감시기가 스스로 적은 pid
kill "$WATCH_PID" 2>/dev/null || true; wait "$WATCH_PID" 2>/dev/null || true
if kill -0 "$WATCHER" 2>/dev/null; then kill "$WATCHER"; echo "  ✖ 시험이 띄운 감시기가 남음(pid $WATCHER · \$! $WATCH_PID)"; exit 1; fi
echo '  ✔ 시험이 띄운 감시기는 끄면 사라진다'
trap 'rm -rf "$TASK_TMP"' EXIT # 끈 프로세스의 pid 를 끝에서 다시 끄지 않는다
grep -q '^- Learn review:' plans/task/retry.md && { echo '  ✖ 다시 해 볼 일인데 계획서에 줄이 생김'; exit 1; }
ls "$QUEUE"/*-retry1.json >/dev/null
grep -Eq '^- Learn review: [0-9-]+ @merged-8 · 실패 3번 — claude -p 실패\(코드 null · 신호 SIGTERM\)' plans/task/giveup.md || { echo '  ✖ 포기한 검토의 이유가 계획서에 없음'; cat plans/task/giveup.md "$TASK_TMP/watch.log"; exit 1; }
grep -rq 'SIGTERM' "$QUEUE/failed"
[ -f "$QUEUE/failed/0-outside.json" ] && [ -f "$QUEUE/failed/0-linkdir.json" ] && [ -f "$QUEUE/failed/0-linkfile.json" ] && [ -L plans/task/linked.md ] && cmp -s docs/outside.md "$TASK_TMP/outside.before" || { echo '  ✖ plans/ 밖 파일에 실패 줄을 적음'; cat docs/outside.md "$TASK_TMP/watch.log"; exit 1; }
echo '  ✔ plans/ 밖을 가리키는 일(.. · 폴더 링크 · 파일 링크)은 포기해도 그 파일을 건드리지 않음'
echo '  ✔ 재시도 중에는 계획서에 안 적고 · 포기하면 이유 한 줄(PR 표시 포함)과 failed/ 기록'
learn_env "$TASK_NODE" scripts/learn-review.mjs --plan plans/task/giveup.md --head merged-8 > "$TASK_TMP/again.log" 2>&1
grep -Eq '^- Learn review: [0-9-]+ @merged-8 · 0건 \(배우기 검토자\)$' plans/task/giveup.md && [ "$(grep -c '^- Learn review:' plans/task/giveup.md)" = 1 ] || { echo '  ✖ 포기한 검토를 다시 돌려도 검토하지 않음'; cat "$TASK_TMP/again.log"; exit 1; }
learn_env "$TASK_NODE" scripts/learn-review.mjs --plan plans/task/giveup.md --head merged-8 | grep -q '이미 검토했다'
echo '  ✔ 포기한 검토는 다시 돌리면 검토하고 줄을 바꾼다 · 성공한 뒤에는 건너뛴다'
echo '✅ 통과'
