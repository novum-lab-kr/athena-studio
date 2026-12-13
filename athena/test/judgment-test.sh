#!/usr/bin/env bash
# 판단 재료(judgment.md) — 뼈대 만들기 · 이미 쓰던 팩 채우기(judgment backfill) · 결정 기록 초안 도구 · 끝난 정식 계획서의 결정 후보 · [넣기] 자리 · 지식 베이스 점검의 낡은 줄.
# 임시 본체(scripts 사본 · 가짜 계획서 · 가짜 레포)에서만 돈다 — 진짜 본체 · GitHub 를 건드리지 않는다. 몇 초.
. "$(dirname "$0")/_lib.sh"
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TASK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/athena-judgment-test.XXXXXX")"
[ "${KEEP:-0}" = 1 ] || trap 'rm -rf "$TASK_TMP"' EXIT
cp -R "$SRC/scripts" "$TASK_TMP/scripts"
cd "$TASK_TMP"
cat > athena.config.json <<'JSON'
{"repos":[{"name":"svc","kind":"single","branch":"main","agents":["svc-fe"]},{"name":"other","kind":"single","branch":"main","agents":["other-be"]}]}
JSON
mkdir -p docs/knowledge issues plans/feature plans/bugfix archive/old-plan

# 계획서 html — plan-html.mjs 가 쓰는 PLAN 블록(JSON)
plan_html() {
  printf '<!doctype html>\n<!-- 결정 콘솔 -->\n<script id="plan-data">\nconst PLAN = %s\n</script>\n' "$1"
}
# 영역 svc 하나 — D1 이유 있음 · D2 확정됐지만 이유 없음 · D3 아직 안 정함
cat > plans/feature/20261201-svc-cache.md <<'MD'
# 캐시 바꾸기

## 결정과 이유
| 결정 | 고른 것 | 이유 | 버린 것 |
|---|---|---|---|
| D1 캐시 자리 | 메모리 | | |
| D2 만료 | 5분 | | |

---
- Scope: svc-fe
MD
plan_html '{"scope":"svc-fe","decisions":[{"id":"D1","title":"캐시 자리","options":[{"label":"메모리"},{"label":"Redis"}],"decided":"메모리","reason":"서버 하나라 충분"},{"id":"D2","title":"만료","options":[{"label":"5분"},{"label":"1시간"}],"decided":"5분","reason":""},{"id":"D3","title":"지표","options":[{"label":"켬"}],"decided":""}]}' > plans/feature/20261201-svc-cache.html
# 영역 둘(svc · other) — 하나로 못 가름
cat > plans/feature/20261202-both.md <<'MD'
# 둘 다

## 작업 배분
| 담당 | 할 일 |
|---|---|
| other-be | API |
| svc-fe | 화면 |
MD
plan_html '{"decisions":[{"id":"D1","title":"응답 모양","options":[{"label":"배열"},{"label":"객체"}],"decided":"배열","reason":"화면이 목록만 씀"}]}' > plans/feature/20261202-both.html
# 보관된 정식 계획서 — meta.json from.plan 이 정식 자리 · 이유는 md 표에서
mkdir -p archive/old-plan
printf '{"from":{"plan":"plans/bugfix/20261120-svc-login.md"}}' > archive/old-plan/meta.json
cat > archive/old-plan/plan.md <<'MD'
# 로그인 고치기

## 결정과 이유
| 결정 | 고른 것 | 이유 | 버린 것 |
|---|---|---|---|
| D1 세션 길이 | 하루 | 보안팀 요청 | 일주일 |

---
- Scope: svc
MD
plan_html '{"decisions":[{"id":"D1","title":"세션 길이","options":[{"label":"하루"},{"label":"일주일"}],"decided":"하루"}]}' > archive/old-plan/plan.html
# 경량 계획서는 보지 않는다
mkdir -p archive/task-plan
printf '{"from":{"plan":"plans/task/20261121-x.md"}}' > archive/task-plan/meta.json
cp archive/old-plan/plan.md archive/task-plan/plan.md
cp archive/old-plan/plan.html archive/task-plan/plan.html

TASK_NODE="$(command -v node)"
"$TASK_NODE" --input-type=module - "$SRC" <<'JS'
import assert from 'node:assert/strict'
import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const source = process.argv[2]
const check = (name, run) => { run(); console.log(`  ✔ ${name}`) }

const { scaffold } = await import(join(process.cwd(), 'scripts/lib/init.mjs'))
const config = JSON.parse(readFileSync('athena.config.json', 'utf8'))
check('scaffold — 레포마다 judgment.md 뼈대(절 넷) · 있는 파일은 안 덮음', () => {
  scaffold({ athenaRoot: source, packDir: join(process.cwd(), 'pack'), config })
  const file = 'pack/knowledge/svc/judgment.md'
  const text = readFileSync(file, 'utf8')
  for (const heading of ['## 결정 기록', '## 위험 지도', '## 중요한 것', '## 알려진 빚']) assert.ok(text.includes(heading), heading)
  assert.match(text, /^# svc 판단 재료/)
  writeFileSync(file, '# 손으로 쓴 것\n')
  scaffold({ athenaRoot: source, packDir: join(process.cwd(), 'pack'), config })
  assert.equal(readFileSync(file, 'utf8'), '# 손으로 쓴 것\n')
})

const run = (...args) => execFileSync(process.execPath, ['scripts/judgment-decisions.mjs', ...args], { encoding: 'utf8' })
check('judgment-decisions — 확정 결정만 · 이유 없으면 확인 필요 · 영역 판정 · 보관본 포함 · 경량 제외', () => {
  const results = JSON.parse(run('--json'))
  assert.deepEqual(results.map((result) => [result.plan, result.area]).sort(), [
    ['plans/bugfix/20261120-svc-login.md', 'svc'],
    ['plans/feature/20261201-svc-cache.md', 'svc'],
    ['plans/feature/20261202-both.md', '확인 필요'],
  ])
  const cache = results.find((result) => result.plan.endsWith('svc-cache.md'))
  assert.deepEqual(cache.lines.map((item) => [item.id, item.reason]), [['D1', true], ['D2', false]])
  assert.equal(cache.lines[0].line, '- **캐시 자리** — 고른 것: 메모리 · 이유: 서버 하나라 충분 · 버린 것: Redis · 근거: plans/feature/20261201-svc-cache.md D1 · 날짜: 2026-12-01')
  assert.match(cache.lines[1].line, /이유: 확인 필요/)
  const old = results.find((result) => result.plan.endsWith('svc-login.md'))
  assert.match(old.lines[0].line, /이유: 보안팀 요청 · 버린 것: 일주일/)
  assert.deepEqual(results.find((result) => result.area === '확인 필요').candidates, ['other', 'svc'])
})
check('judgment-decisions --repo — 그 영역 + 그 영역이 후보인 확인 필요 계획서 · 글 출력', () => {
  const text = run('--repo', 'other')
  assert.match(text, /## 확인 필요/)
  assert.match(text, /20261202-both\.md — 영역 후보: other · svc/)
  assert.doesNotMatch(text, /캐시 자리/)
})

const { decidedDecisions } = await import(join(process.cwd(), 'scripts/lib/judgment.mjs'))
check('decidedDecisions — id · 제목이 빈 결정은 md 표의 아무 줄 이유도 가져오지 않음 · id 특수문자', () => {
  const md = '## 결정과 이유\n| 결정 | 고른 것 | 이유 | 버린 것 |\n|---|---|---|---|\n| D1 캐시 | 메모리 | 엉뚱한 이유 | Redis |\n| D(2) 만료 | 5분 | 맞는 이유 | |\n'
  const [blank, special] = decidedDecisions({ decisions: [{ decided: '켬' }, { id: 'D(2)', decided: '5분' }] }, md)
  assert.equal(blank?.reason, '')
  assert.equal(special?.reason, '맞는 이유')
})

// 결정 후보 — 지식 베이스(judgment.md)가 있어야 올린다
const { proposeJudgment } = await import(join(process.cwd(), 'scripts/learn-review.mjs'))
const cachePlan = 'plans/feature/20261201-svc-cache.md'
check('proposeJudgment — judgment.md 가 없으면 건너뜀', () => {
  assert.match(proposeJudgment(cachePlan, join(process.cwd(), cachePlan), false)[0], /건너뜀 — 결정 기록: docs\/knowledge\/svc\/judgment\.md 없음/)
})
cpSync('pack/knowledge/svc', 'docs/knowledge/svc', { recursive: true })
writeFileSync('docs/knowledge/svc/judgment.md', readFileSync(join(source, 'docs/templates/pack/judgment.md'), 'utf8').replace('{{knowledgeLabel}}', 'svc'))
let issueFile = ''
check('proposeJudgment — 이유 있는 결정만 후보 · 미리보기는 쓰지 않음 · 같은 결정은 한 번만 · 경량 · 영역 모름은 건너뜀', () => {
  const preview = proposeJudgment(cachePlan, join(process.cwd(), cachePlan), true)
  assert.equal(preview.length, 1)
  assert.match(preview[0], /^\(예정\) 결정 기록 후보/)
  assert.equal(execFileSync('ls', ['issues'], { encoding: 'utf8' }), '')
  const made = proposeJudgment(cachePlan, join(process.cwd(), cachePlan), false)
  assert.equal(made.length, 1)
  issueFile = made[0].split('→ ')[1]
  assert.match(issueFile, /^issues\/\d{8}-svc-learn-judgment-[0-9a-f]{6}\.md$/)
  const text = readFileSync(issueFile, 'utf8')
  assert.match(text, /^basis: plan$/m)
  assert.match(text, /^target: docs\/knowledge\/svc\/judgment\.md#결정 기록$/m)
  assert.match(text, /^\*\*캐시 자리\*\* — 고른 것: 메모리 · 이유: 서버 하나라 충분/m)
  assert.deepEqual(proposeJudgment(cachePlan, join(process.cwd(), cachePlan), false), [])
  assert.deepEqual(proposeJudgment('plans/task/20261201-x.md', join(process.cwd(), cachePlan), false), [])
  const both = 'plans/feature/20261202-both.md'
  assert.match(proposeJudgment(both, join(process.cwd(), both), false)[0], /영역을 하나로 못 가름\(후보 other · svc\)/)
})

const { applyLearn, discardLearn } = await import(join(process.cwd(), 'scripts/board/learn.mjs'))
check('[버리기] 뒤 — 휴지통(.board-trash/<날짜>/issues/)에 같은 후보가 있으면 다시 안 올림', () => {
  const plan = 'plans/bugfix/20261120-svc-login.md'
  writeFileSync(plan, readFileSync('archive/old-plan/plan.md', 'utf8'))
  writeFileSync(plan.replace(/\.md$/, '.html'), readFileSync('archive/old-plan/plan.html', 'utf8'))
  const made = proposeJudgment(plan, join(process.cwd(), plan), false)
  assert.equal(made.length, 1)
  const file = made[0].split('→ ')[1]
  assert.equal(discardLearn(file).error, undefined)
  assert.ok(!existsSync(file))
  assert.deepEqual(proposeJudgment(plan, join(process.cwd(), plan), false), [])
})
check('[넣기] — judgment.md 의 "결정 기록" 절 끝(다음 절 앞)에 들어감 · 그 뒤 같은 결정은 다시 안 올림', () => {
  const result = applyLearn(issueFile)
  assert.equal(result.error, undefined)
  const text = readFileSync('docs/knowledge/svc/judgment.md', 'utf8')
  const at = text.indexOf('**캐시 자리**')
  assert.ok(at > text.indexOf('## 결정 기록') && at < text.indexOf('## 위험 지도'), text)
  assert.doesNotMatch(text, /## 학습/)
  assert.deepEqual(proposeJudgment(cachePlan, join(process.cwd(), cachePlan), false), [])
})
JS
echo "  ✔ 판단 재료 — 뼈대 · 초안 도구 · 결정 후보 · [넣기]"

# 지식 베이스 점검 — judgment.md 의 사라진 경로도 낡은 줄로(길이 · 화면 몰림은 gotchas.md 만)
mkdir -p repos/svc/src
git -C repos/svc init -q
printf 'x\n' > repos/svc/src/alive.ts
git -C repos/svc add src/alive.ts
git -C repos/svc -c user.name=t -c user.email=t@t commit -qm init
git -C repos/svc update-ref refs/remotes/origin/main HEAD
cat >> docs/knowledge/svc/judgment.md <<'MD'
- **`src/alive.ts` 결제 흐름** — 왜 위험: 돈 · 근거: `src/alive.ts` · 날짜: 2026-12-01
- **`src/vanished.ts` 옛 인증** — 왜 위험: 세션 · 근거: `src/vanished.ts` · 날짜: 2026-12-01
MD
out="$("$TASK_NODE" scripts/gotchas-check.mjs --area svc)"
echo "$out" | grep -q '사라진 경로: src/vanished.ts' || { echo "  ✖ judgment.md 낡은 줄을 못 잡음"; echo "$out"; exit 1; }
if echo "$out" | grep -q '사라진 경로: src/alive.ts'; then echo "  ✖ 있는 파일을 낡았다고 함"; exit 1; fi
echo "  ✔ gotchas-check — judgment.md 의 사라진 경로를 낡은 줄로"
"$TASK_NODE" scripts/gotchas-check.mjs --area svc --write >/dev/null
tidy="$(ls issues/*-svc-learn-gotchas-tidy.md)"
grep -q '판단 재료 `docs/knowledge/svc/judgment.md`' "$tidy" || { echo "  ✖ 정리 후보에 판단 재료 자리가 없음"; cat "$tidy"; exit 1; }
echo "  ✔ 정리 후보 — 줄 자리를 판단 재료로 표시"

# 이미 쓰던 팩에 판단 재료 채우기(athena judgment backfill) — 판단 재료 전 프로필 · judgment.md 없는 영역 · 이미 있는 것 · 두 번 실행
BF="$TASK_TMP/backfill"
mkdir -p "$BF/docs/templates" "$BF/packs/t"
cp -R "$SRC/scripts" "$BF/scripts"
cp -R "$SRC/bin" "$BF/bin"
cp -R "$SRC/docs/templates/pack" "$BF/docs/templates/pack"
printf '{"pack":"packs/t"}' > "$BF/athena.config.json"
printf '{"name":"t","repos":[{"name":"svc","kind":"single","branch":"main","agents":["svc-fe"]},{"name":"api","kind":"single","branch":"main","layer":"be","agents":["api-be","api-two"]},{"name":"done","kind":"single","branch":"main","agents":["done-fe"]},{"name":"bare","kind":"single","branch":"main","agents":["bare-fe"]}]}' > "$BF/packs/t/pack.json"
"$TASK_NODE" --input-type=module - "$BF" <<'JS'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
const root = process.argv[2]
const pack = join(root, 'packs/t')
const check = (name, run) => { run(); console.log(`  ✔ ${name}`) }
const { backfillJudgment, scaffold } = await import(join(root, 'scripts/lib/init.mjs'))
const config = JSON.parse(readFileSync(join(pack, 'pack.json'), 'utf8'))
// 새 뼈대(지금 템플릿) — 채운 결과가 이것과 같아야 한다
scaffold({ athenaRoot: root, packDir: pack, config })
const fresh = Object.fromEntries(['svc-fe', 'api-be', 'api-two', 'done-fe'].map((agent) => [agent, readFileSync(join(pack, 'agents', `${agent}.md`), 'utf8')]))
// 판단 재료 전 프로필 — 지금 템플릿에서 #411 · #412 가 더한 것을 뺀 모양(읽기 줄 · 먼저 말하기 절 · 지식 목록 · 보고 줄)
const old = (text) => text
  .replace(/\n5\. `docs\/knowledge\/[^`]+\/judgment\.md`[^\n]*/, '')
  .replace(/\n\n## 먼저 말하기\n[\s\S]*?(?=\n\n## )/, '')
  .replace(' · `judgment.md`.', '.')
  .replace(/\n끝에 한 줄 — `판단 재료:[^\n]*/, '')
for (const agent of ['svc-fe', 'api-be', 'api-two']) writeFileSync(join(pack, 'agents', `${agent}.md`), old(fresh[agent]))
rmSync(join(pack, 'knowledge/svc/judgment.md'))
rmSync(join(pack, 'knowledge/api/judgment.md'))
// 손으로 고친 판단 재료 전 프로필 — 시작 전 끝에 줄 하나 더 · 시작 전 절이 없는 것
writeFileSync(join(pack, 'agents/done-fe.md'), fresh['done-fe'])
writeFileSync(join(pack, 'agents/bare-fe.md'), '---\nname: bare-fe\n---\n\n## 보고\n형식.\n')
const extra = old(fresh['svc-fe']).replace('**전체**\n\n## 그다음은', '**전체**\n5. 앱 층 기준\n6. 화면 기준\n\n## 그다음은')
assert.notEqual(extra, old(fresh['svc-fe']))
writeFileSync(join(pack, 'agents/svc-fe.md'), extra)
const svcBefore = extra
check('backfill 미리보기 — 아무것도 안 씀 · 더할 곳 · 건너뛸 곳', () => {
  const results = backfillJudgment({ athenaRoot: root, packDir: pack, config })
  const by = Object.fromEntries(results.map((item) => [item.path.slice(pack.length + 1), item]))
  assert.equal(by['agents/svc-fe.md']?.state, 'add')
  assert.deepEqual(by['agents/api-be.md']?.added, ['시작 전 judgment.md 읽기', '먼저 말하기 절', '지식 목록', '보고 판단 재료 줄'])
  assert.equal(by['agents/done-fe.md']?.state, 'kept')
  assert.equal(by['agents/bare-fe.md']?.state, 'skip')
  assert.match(by['agents/bare-fe.md']?.missed.join() ?? '', /시작 전" 절이 없어/)
  assert.equal(by['knowledge/svc/judgment.md']?.state, 'add')
  assert.equal(by['knowledge/api/judgment.md']?.state, 'add')
  assert.equal(by['knowledge/done/judgment.md']?.state, 'kept')
  assert.equal(results.filter((item) => item.path.endsWith('knowledge/api/judgment.md')).length, 1)
  assert.equal(readFileSync(join(pack, 'agents/svc-fe.md'), 'utf8'), svcBefore)
  assert.ok(!existsSync(join(pack, 'knowledge/svc/judgment.md')))
})
check('backfill 쓰기 — 판단 재료 전 프로필이 지금 템플릿과 같아짐(BE 계약 변경 문단 앞에 보고 줄) · 뼈대 · 있는 것은 그대로', () => {
  writeFileSync(join(pack, 'knowledge/done/judgment.md'), '# 손으로 쓴 것\n')
  backfillJudgment({ athenaRoot: root, packDir: pack, config, write: true })
  assert.equal(readFileSync(join(pack, 'agents/api-be.md'), 'utf8'), fresh['api-be'])
  assert.equal(readFileSync(join(pack, 'agents/api-two.md'), 'utf8'), fresh['api-two'])
  assert.match(fresh['api-be'], /판단 재료:[^\n]*\n\n\*\*계약 변경\*\*/)
  // 시작 전 끝에 손으로 더한 줄 — gotchas 뒤에 5 로 들어가고 뒤 번호를 민다
  const svc = readFileSync(join(pack, 'agents/svc-fe.md'), 'utf8')
  assert.match(svc, /4\. `docs\/knowledge\/svc\/gotchas\.md` \*\*전체\*\*\n5\. `docs\/knowledge\/svc\/judgment\.md` \*\*전체\*\*[^\n]*\n6\. 앱 층 기준\n7\. 화면 기준\n\n## 먼저 말하기\n/)
  assert.match(readFileSync(join(pack, 'knowledge/svc/judgment.md'), 'utf8'), /^# svc 판단 재료\n[\s\S]*## 결정 기록[\s\S]*## 위험 지도[\s\S]*## 중요한 것[\s\S]*## 알려진 빚/)
  assert.equal(readFileSync(join(pack, 'agents/done-fe.md'), 'utf8'), fresh['done-fe'])
  assert.equal(readFileSync(join(pack, 'knowledge/done/judgment.md'), 'utf8'), '# 손으로 쓴 것\n')
  assert.equal(readFileSync(join(pack, 'agents/bare-fe.md'), 'utf8'), '---\nname: bare-fe\n---\n\n## 보고\n형식.\n')
})
check('backfill 두 번 — 아무것도 안 바뀜', () => {
  const snapshot = () => execFileSync('find', [pack, '-type', 'f', '-exec', 'shasum', '{}', '+'], { encoding: 'utf8' })
  const before = snapshot()
  const results = backfillJudgment({ athenaRoot: root, packDir: pack, config, write: true })
  assert.equal(snapshot(), before)
  assert.deepEqual([...new Set(results.map((item) => item.state))].sort(), ['kept', 'skip'])
})
check('athena judgment backfill — 기본 미리보기 · --yes 로 씀 · 다음 단계 안내', () => {
  writeFileSync(join(pack, 'agents/svc-fe.md'), svcBefore)
  const run = (...extraArgs) => execFileSync(join(root, 'bin/athena'), ['judgment', 'backfill', ...extraArgs], { encoding: 'utf8', env: { ...process.env, ATHENA_DATA_DIR: join(root, 'data') } })
  const preview = run()
  assert.match(preview, /미리보기 — 더할 곳 1개/)
  assert.match(preview, /\+ \(예정\) agents\/svc-fe\.md — /)
  assert.match(preview, /쓰려면: bin\/athena judgment backfill --yes/)
  assert.equal(readFileSync(join(pack, 'agents/svc-fe.md'), 'utf8'), svcBefore)
  const wrote = run('--yes')
  assert.match(wrote, /\+ agents\/svc-fe\.md — /)
  assert.match(wrote, /다음: 아테나에게 "판단 재료 채워줘"/)
  assert.match(readFileSync(join(pack, 'agents/svc-fe.md'), 'utf8'), /\n## 먼저 말하기\n/)
  assert.match(run('--yes'), /더할 곳 0개 \(모두 이미 있다\)/)
})
JS
echo "✅ 통과"
