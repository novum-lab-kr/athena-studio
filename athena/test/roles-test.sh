#!/usr/bin/env bash
# 역할 에이전트(pm · strategy · growth · legal) — 레포 없는 팩 만들기(init --repos none · scaffold) · 첫 실행 판정(athena_config.py needs_first_run) ·
# 이미 쓰던 팩에 더하기(athena roles backfill — 미리보기 기본 · --yes · 두 번) · 서버 에이전트 판단 재료 채우기(judgment backfill 의 servers).
# 임시 본체(scripts · bin · 템플릿 사본)에서만 돈다 — 진짜 본체 · 팩을 건드리지 않는다. 몇 초.
. "$(dirname "$0")/_lib.sh"
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TASK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/athena-roles-test.XXXXXX")"
[ "${KEEP:-0}" = 1 ] || trap 'rm -rf "$TASK_TMP"' EXIT
TASK_NODE="$(command -v node)"

# 임시 본체 하나 — scripts/lib/init.mjs · bin/athena · docs/templates/pack
make_body() {
  mkdir -p "$1/docs/templates" "$1/empty"
  cp -R "$SRC/scripts" "$1/scripts"
  cp -R "$SRC/bin" "$1/bin"
  cp -R "$SRC/docs/templates/pack" "$1/docs/templates/pack"
}
first_run() { python3 -c 'import sys; sys.path.insert(0, sys.argv[1] + "/scripts/lib"); from athena_config import needs_first_run; print(needs_first_run(sys.argv[1]))' "$1"; }

# ── 1. 레포 없는 팩 — init --repos none → scaffold ──────────────────────────
NEW="$TASK_TMP/new"
make_body "$NEW"
[ "$(first_run "$NEW")" = True ] || { echo "  ✖ 팩 없는 본체가 첫 실행이 아님"; exit 1; }
(cd "$NEW" && ATHENA_DATA_DIR="$NEW/data" bin/athena init --pack acme --repos none --root empty >/dev/null)
(cd "$NEW" && ATHENA_DATA_DIR="$NEW/data" bin/athena scaffold >/dev/null)
"$TASK_NODE" --input-type=module - "$NEW" <<'JS'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const root = process.argv[2]
const pack = join(root, 'packs/acme')
const check = (name, run) => { run(); console.log(`  ✔ ${name}`) }
const roles = ['pm', 'strategy', 'growth', 'legal']
check('init --repos none — pack.json repos 빈 목록 · roles 넷', () => {
  const json = JSON.parse(readFileSync(join(pack, 'pack.json'), 'utf8'))
  assert.deepEqual(json.repos, [])
  assert.deepEqual(json.roles, roles)
})
check('ROUTING — 역할 에이전트 절 · 넷 모두 표에', () => {
  const text = readFileSync(join(pack, 'ROUTING.md'), 'utf8')
  assert.match(text, /^## 역할 에이전트$/m)
  for (const role of roles) assert.match(text, new RegExp(`^\\| ${role} \\| `, 'm'))
})
check('scaffold — 역할 프로필 넷(자리 표시 다 채움 · 공통 절 · 먼저 말하기 · 체크리스트 · 판단 재료 줄) · 아이템 폴더 안내 · 링크', () => {
  for (const role of roles) {
    const text = readFileSync(join(pack, 'agents', `${role}.md`), 'utf8')
    assert.doesNotMatch(text, /\{\{/, role)
    assert.doesNotMatch(text, /<!-- 끝 -->/, role)
    assert.match(text, new RegExp(`^name: ${role}$`, 'm'))
    assert.match(text, /^tools: .*AskUserQuestion.*WebSearch/m)
    for (const heading of ['## 시작 전', '## 먼저 말하기', '## 판단 규칙', '## 체크리스트', '## 레포 없는 단계 출력', '## 기록', '## 보고']) assert.ok(text.includes(`\n${heading}`), `${role} ${heading}`)
    assert.match(text, /docs\/knowledge\/items\/<아이템>\/context\.md/)
    assert.match(text, /^끝에 한 줄 — `판단 재료:/m)
    assert.equal(text.match(/^\d\. /gm)?.length, 3 + 8, `${role} 시작 전 3 + 체크리스트 8`)
    assert.ok(lstatSync(join(root, '.claude/agents', `${role}.md`)).isSymbolicLink(), `${role} 링크`)
  }
  assert.match(readFileSync(join(pack, 'agents/legal.md'), 'utf8'), /법률 자문이 아니다/)
  // pm 만 — 레포 전 흐름 그림 · 화면 시안(Artifact 로 올림 · 흐름은 flow.json 을 쓰면 item-sketch 훅이 그림)
  const pm = readFileSync(join(pack, 'agents/pm.md'), 'utf8')
  assert.match(pm, /^tools: .*, Artifact$/m)
  assert.match(pm, /^## 시안 스케치 \(레포가 생기기 전에만\)$/m)
  assert.match(pm, /sketches\/<이름>\.flow\.json/)
  assert.match(pm, /docs\/knowledge\/items\/design-taste\.md/)  // 취향 장부 — 팩 공통(items 는 팩 폴더 링크라 팩과 함께 내보내진다)
  for (const role of roles.filter((role) => role !== 'pm')) assert.doesNotMatch(readFileSync(join(pack, 'agents', `${role}.md`), 'utf8'), /Artifact|시안 스케치/, role)
  assert.ok(existsSync(join(pack, 'knowledge/items/README.md')))
  assert.ok(existsSync(join(root, 'docs/knowledge/items/README.md')))
})
JS
[ "$(first_run "$NEW")" = False ] || { echo "  ✖ 역할만 있는 팩을 첫 실행으로 봄"; exit 1; }
echo "  ✔ needs_first_run — 팩 없음 True · 레포 없이 역할만 있는 팩 False"

# 아이템 맥락 문서 템플릿 — 12개 절(0 ~ 11)
for section in 0 1 2 3 4 5 6 7 8 9 10 11; do
  grep -q "^## $section\. " "$SRC/docs/templates/pack/item-context.md" || { echo "  ✖ item-context.md 에 $section 절이 없음"; exit 1; }
done
echo "  ✔ item-context.md — 0 ~ 11 절"

# ── 2. 이미 쓰던 팩 — roles backfill · 서버 판단 재료 채우기 ──────────────
OLD="$TASK_TMP/old"
make_body "$OLD"
mkdir -p "$OLD/packs/t/agents" "$OLD/packs/t/knowledge/servers/box"
printf '{"pack":"packs/t"}' > "$OLD/athena.config.json"
printf '{"name":"t","repos":[{"name":"svc","kind":"single","branch":"main","agents":["svc-fe"]}],"servers":[{"name":"box","host":"box-host","agents":["box-ops"]}]}\n' > "$OLD/packs/t/pack.json"
printf '# t 라우팅\n\n## 에이전트\n| 에이전트 | 레포 |\n|---|---|\n| svc-fe | svc |\n' > "$OLD/packs/t/ROUTING.md"
[ "$(first_run "$OLD")" = False ] || { echo "  ✖ 레포 있는 팩을 첫 실행으로 봄"; exit 1; }
"$TASK_NODE" --input-type=module - "$OLD" <<'JS'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const root = process.argv[2]
const pack = join(root, 'packs/t')
const check = (name, run) => { run(); console.log(`  ✔ ${name}`) }
const run = (...extraArgs) => execFileSync(join(root, 'bin/athena'), ['roles', 'backfill', ...extraArgs], { cwd: root, encoding: 'utf8', env: { ...process.env, ATHENA_DATA_DIR: join(root, 'data') } })
const snapshot = () => execFileSync('find', [pack, '-type', 'f', '-exec', 'shasum', '{}', '+'], { encoding: 'utf8' })
// 손으로 고친 pm 프로필 — 그대로 둬야 한다
writeFileSync(join(pack, 'agents/pm.md'), '# 손으로 쓴 pm\n')
check('roles backfill 미리보기 — 아무것도 안 씀 · 더할 곳(pack.json roles · 프로필 셋 · 안내 · ROUTING 절) · 있는 pm 은 그대로', () => {
  const before = snapshot()
  const preview = run()
  assert.equal(snapshot(), before)
  assert.match(preview, /미리보기 — 더하거나 고칠 곳 6개/)
  assert.match(preview, /\+ \(예정\) pack\.json — roles: pm, strategy, growth, legal/)
  assert.match(preview, /= 그대로 agents\/pm\.md/)
  assert.match(preview, /\+ \(예정\) ROUTING\.md — ROUTING 역할 절/)
  assert.match(preview, /쓰려면: bin\/athena roles backfill --yes/)
})
check('roles backfill --yes — 쓰고 링크 · 있던 것(레포 · 서버 · 손으로 쓴 pm · ROUTING 앞부분)은 그대로', () => {
  const routingBefore = readFileSync(join(pack, 'ROUTING.md'), 'utf8')
  run('--yes')
  const json = JSON.parse(readFileSync(join(pack, 'pack.json'), 'utf8'))
  assert.deepEqual(json.roles, ['pm', 'strategy', 'growth', 'legal'])
  assert.equal(json.repos[0].name, 'svc')
  assert.equal(json.servers[0].name, 'box')
  assert.equal(readFileSync(join(pack, 'agents/pm.md'), 'utf8'), '# 손으로 쓴 pm\n')
  for (const role of ['strategy', 'growth', 'legal']) assert.ok(existsSync(join(root, '.claude/agents', `${role}.md`)), role)
  const routing = readFileSync(join(pack, 'ROUTING.md'), 'utf8')
  assert.ok(routing.startsWith(routingBefore), 'ROUTING 앞부분')
  assert.equal(routing.match(/^## 역할 에이전트$/gm)?.length, 1)
})
check('roles backfill 두 번 — 아무것도 안 바뀜 · 더할 곳 0개', () => {
  const before = snapshot()
  assert.match(run('--yes'), /더하거나 고칠 곳 0개 \(모두 이미 있다\)/)
  assert.equal(snapshot(), before)
})
const { ROLE_LINE_UPDATES } = await import(join(root, 'scripts/lib/init.mjs'))
check('roles backfill — 옛 질문 줄(한 번에 하나씩)만 새 줄(모아서 한 번에 · 결정 콘솔)로 · 손으로 쓴 줄은 그대로 · 두 번 돌려도 같다', () => {
  const old = `# 손으로 쓴 legal\n${ROLE_LINE_UPDATES[0][0]}\n- ${ROLE_LINE_UPDATES[1][0]}\n`
  writeFileSync(join(pack, 'agents/legal.md'), old)
  assert.match(run(), /~ \(예정\) agents\/legal\.md — 역할 프로필 legal — 질문 줄을/)
  assert.equal(readFileSync(join(pack, 'agents/legal.md'), 'utf8'), old)
  run('--yes')
  assert.equal(readFileSync(join(pack, 'agents/legal.md'), 'utf8'), `# 손으로 쓴 legal\n${ROLE_LINE_UPDATES[0][1]}\n- ${ROLE_LINE_UPDATES[1][0]}\n`)
  assert.match(run(), /= 그대로 agents\/legal\.md/)
  for (const [, line] of ROLE_LINE_UPDATES) {
    const templates = ['role-common.md', 'role-pm.md'].map((name) => readFileSync(join(root, 'docs/templates/pack', name), 'utf8')).join('\n')
    assert.ok(templates.split('\n').includes(line), `템플릿에 새 줄이 있어야 한다: ${line}`)
  }
})
check('roles backfill — pack.json roles 를 사용자가 줄였으면 그 목록만', () => {
  const json = JSON.parse(readFileSync(join(pack, 'pack.json'), 'utf8'))
  writeFileSync(join(pack, 'pack.json'), `${JSON.stringify({ ...json, roles: ['legal'] }, null, 2)}\n`)
  assert.match(run(), /= 그대로 pack\.json — roles: legal/)
})

// 서버 에이전트 — 판단 재료 전 프로필(먼저 말하기 · judgment 읽기 줄 없음)에 judgment backfill 이 더하고 뼈대를 만든다
const { backfillJudgment } = await import(join(root, 'scripts/lib/init.mjs'))
// 서버 뼈대 자체(server add)는 ssh 가 필요해 packs-test.sh "서버 하나 더하기" 가 본다 — 여기서는 지금 템플릿을 그대로 채워 쓴다
const template = readFileSync(join(root, 'docs/templates/pack/server-agent.md'), 'utf8')
const fresh = template.replace(/\{\{(\w+)\}\}/g, (_, key) => ({ name: 'box', host: 'box-host', agent: 'box-ops', today: '2026-12-07' })[key] ?? '')
check('server-agent.md · server-judgment.md 템플릿 — 먼저 말하기 · judgment 읽기 · 판단 재료 보고 줄 · 뼈대 절 넷', () => {
  assert.match(fresh, /\n## 먼저 말하기\n/)
  assert.match(fresh, /docs\/knowledge\/servers\/box\/judgment\.md/)
  assert.match(fresh, /^끝에 한 줄 — `판단 재료:/m)
  const judgment = readFileSync(join(root, 'docs/templates/pack/server-judgment.md'), 'utf8')
  for (const heading of ['## 결정 기록', '## 위험 지도', '## 중요한 것', '## 알려진 빚']) assert.ok(judgment.includes(heading), heading)
})
check('judgment backfill — 판단 재료 전 서버 프로필에 먼저 말하기 · 없는 서버 judgment.md 를 더함 · 두 번째는 그대로', () => {
  const config = JSON.parse(readFileSync(join(pack, 'pack.json'), 'utf8'))
  const old = fresh
    .replace(/\n5\. `docs\/knowledge\/servers\/[^`]+\/judgment\.md`[^\n]*/, '')
    .replace(/\n\n## 먼저 말하기\n[\s\S]*?(?=\n\n## )/, '')
  assert.notEqual(old, fresh)
  writeFileSync(join(pack, 'agents/box-ops.md'), old)
  const preview = backfillJudgment({ athenaRoot: root, packDir: pack, config })
  const by = Object.fromEntries(preview.map((item) => [item.path.slice(pack.length + 1), item.state]))
  assert.equal(by['agents/box-ops.md'], 'add')
  assert.equal(by['knowledge/servers/box/judgment.md'], 'add')
  assert.equal(readFileSync(join(pack, 'agents/box-ops.md'), 'utf8'), old)
  backfillJudgment({ athenaRoot: root, packDir: pack, config, write: true })
  const after = readFileSync(join(pack, 'agents/box-ops.md'), 'utf8')
  assert.match(after, /\n## 먼저 말하기\n/)
  assert.match(after, /servers\/box\/judgment\.md/)
  assert.match(readFileSync(join(pack, 'knowledge/servers/box/judgment.md'), 'utf8'), /## 위험 지도/)
  const again = backfillJudgment({ athenaRoot: root, packDir: pack, config, write: true })
  assert.equal(again.find((item) => item.path.endsWith('agents/box-ops.md'))?.state, 'kept')
})
JS
echo "✅ 통과"
