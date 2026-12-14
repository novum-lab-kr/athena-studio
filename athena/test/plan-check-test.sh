#!/usr/bin/env bash
# 계획서 지시 칸 검사 시험 — test/fixtures/plan-check/ 의 시험 계획서를 scripts/lib/plan-check.mjs 로 검사해 기대값(통과 · 걸림)과 맞는지 본다(몇 초 · 임시 폴더)
#
# 사용: test/plan-check-test.sh     → 항목마다 ✔/✖, 하나라도 ✖ 면 1
#
# 보는 것: 좋은 지시(G1~G4) 경고 0 · 잘못된 멈춤 · 칸 · 설정 · 경로(B1~B12) · 원본 대조(A1 통과 · A2~A7 걸림) · 할 것/안 할 것 충돌(C1) · 넘기기 흩어짐(C2) ·
# 사람용 앞부분 빈 칸(틀 그대로 걸림 · 채우면 통과 · 앞부분 없으면 건너뜀) · 옛 계획서(새 칸 없음)는 건너뜀 · CLI 는 경고가 있어도 종료 0 · 옛 계획서에 아무것도 안 찍음 · --log 는 검사한 계획서만 plan.check 를 남김 ·
# 요청 원문 칸(결정 D4 — 적힘 · 틀 그대로 · 절 없음 · 옛 '## 이해한 것' · 옮긴 범위 · CLI --original 종료 0/3) · 단계 하나 = PR 하나(결정 D5 — 끝난 단계 − 앞 PR 줄 기록 · 둘 이상 경고 · CLI --stages)
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SRC" || exit 1
node --input-type=module - <<'EOF'
import { checkPlan, countKinds, originalMissing, originalOf, stageSplitWarning, stagesOf } from './scripts/lib/plan-check.mjs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? '✔' : '✖'} ${name}${ok || !detail ? '' : ` — ${detail}`}`)
  if (!ok) failed++
}
const FIX = 'test/fixtures/plan-check'
const read = (name) => readFileSync(join(FIX, `${name}.md`), 'utf8')
// 팩 레포 설정 — 실제 팩과 같은 모양(PR 없이 Actions 로 넘기는 레포)
const studio = { name: 'athena-studio', prBase: 'main', autoPr: false, autoMerge: true, actionsHandoff: true }
const web = { name: 'novum-web', prBase: 'main', autoPr: false, autoMerge: true, actionsHandoff: true }
// 본체(roots)와 레포 파일 목록 — 시험 계획서가 가리키는 파일만 둔다(B10 의 core-runer 는 일부러 없음)
const root = mkdtempSync(join(tmpdir(), 'plan-check-'))
mkdirSync(join(root, 'docs'), { recursive: true })
writeFileSync(join(root, 'docs/setup.md'), '')
const repoFiles = [
  'athena/scripts/lib/init.mjs', 'athena/scripts/lib/packs.mjs', 'src/lib/pack.mts', 'src/main/athena-dir.mts', 'src/main/core-runner.mts',
  'src/main/daemon-link.mts', 'src/renderer/ui/notices.tsx', 'src/renderer/ui/settings-pop.tsx',
]
const run = (name, repo, orig = null) => checkPlan(read(name), { repo, roots: [root], repoFiles, orig })
const summary = (result) => result.warnings.map((warning) => `${warning.line ?? '-'}:${warning.kind} ${warning.message}`).join(' | ')

const cases = [
  ['G1', studio, 'pass'], ['G2', studio, 'pass'], ['G3', studio, 'pass'], ['G4', web, 'pass'],
  ['B1', studio, 'catch'], ['B2', studio, 'catch'], ['B3', studio, 'catch'], ['B4', studio, 'catch'], ['B5', web, 'catch'], ['B6', web, 'catch'],
  ['B7', web, 'catch'], ['B8', studio, 'catch'], ['B9', studio, 'catch'], ['B10', studio, 'catch'], ['B11', studio, 'catch'], ['B12', studio, 'catch'],
  ['C1', studio, 'catch'], ['C2', studio, 'catch'],
]
for (const [name, repo, expect] of cases) {
  const result = run(name, repo)
  const ok = result.checked && (expect === 'pass' ? result.warnings.length === 0 : result.warnings.length > 0)
  check(`${name} ${expect === 'pass' ? '통과' : '걸림'}`, ok, summary(result) || '경고 없음')
}
const orig = readFileSync(join(FIX, 'orig.md'), 'utf8')
for (const [name, expect] of [['A1', 'pass'], ['A2', 'catch'], ['A3', 'catch'], ['A4', 'catch'], ['A5', 'catch'], ['A6', 'catch'], ['A7', 'catch']]) {
  const result = run(name, studio, orig)
  const ok = result.checked && (expect === 'pass' ? result.warnings.length === 0 : result.warnings.length > 0)
  check(`${name} 원본 대조 ${expect === 'pass' ? '통과' : '걸림'}`, ok, summary(result) || '경고 없음')
}
// 걸려야 할 종류로 걸렸는지 — 대표만
const kindsOf2 = (result) => Object.keys(countKinds(result.warnings))
const kindsOf = (name, repo, origText = null) => Object.keys(countKinds(run(name, repo, origText).warnings))
check('B8 은 ship 옵션으로', kindsOf('B8', studio).includes('ship-option'))
check('B9 는 브랜치 base 로', kindsOf('B9', studio).includes('branch-base'))
check('B10 은 없는 경로로', kindsOf('B10', studio).includes('path-missing'))
check('A3 은 버림 이유로', kindsOf('A3', studio, orig).includes('orig-drop-reason'))
check('A4 는 없는 원본 줄로', kindsOf('A4', studio, orig).includes('orig-bad-number'))
check('C1 은 충돌로', kindsOf('C1', studio).includes('todo-conflict'))
check('C2 는 넘기기 흩어짐으로', kindsOf('C2', studio).includes('handoff-scatter'))
// 옛 계획서 — 새 칸이 없으면 검사하지 않는다
const old = checkPlan('# 옛\n\n## 지시\n> 검사해 줘\n> 화면 고치고 확인받기\n\n## 결과\n', { repo: studio })
check('옛 계획서는 건너뜀', !old.checked && old.warnings.length === 0)
check('지시 절이 없으면 건너뜀', !checkPlan('# 빈\n', {}).checked)
// 받은 뒤 "레포 설정대로" 는 올리는 방식 줄에 맡긴 것 — 옵션 경고 없음 · 그래도 PR 레포에 --direct-merge 를 적으면 경고
const skeleton = (after) => `## 지시\n요청(2026-11-05): 문구 고치기 (←1)\n- 할 것: 문구\n- 조건: 없음\n- 안 할 것: 없음\n- handoff 전 · 후:\n  - 멈춤: 없음\n  - 받은 뒤: ${after}\n`
check('레포 설정대로는 옵션 경고 없음', checkPlan(skeleton('commit.sh → 레포 설정대로 ship.sh'), { repo: studio }).warnings.length === 0)
check('PR 레포에 --direct-merge 는 경고', kindsOf2(checkPlan(skeleton('commit.sh → ship.sh --direct-merge'), { repo: { name: 'pr-repo', prBase: 'dev', autoPr: true, autoMerge: true } })).includes('ship-option'))
check('--ship 이 주어지면 그것으로(handoff 인데 옵션 없음)', kindsOf2(checkPlan(skeleton('commit.sh → ship.sh'), { repo: studio, ship: 'handoff' })).includes('ship-option'))
// 사람용 앞부분 빈 칸(human-empty) — 틀 그대로면 칸마다 경고 · 채우면 없음 · 앞부분이 없는 계획서는 보지 않는다
const template = (file) => readFileSync(file, 'utf8')
const formal = template('docs/plan-template.md').split('```markdown\n')[1].split('\n```')[0]
const emptyOf = (text) => checkPlan(text, { repo: studio }).warnings.filter((warning) => warning.kind === 'human-empty').map((warning) => warning.message.match(/비었음: (.+?) —/)[1]).join(',')
check('정식 틀 그대로면 사람용 칸 7개 모두 경고', emptyOf(formal) === '한눈에 보기,목표,안 할 것,완료 조건,결정과 이유,위험,되돌리기', emptyOf(formal))
const light = template('docs/plan-template-light.md').split('<!-- BEGIN:template -->\n')[1].split('<!-- END:template -->')[0].replaceAll('{{title}}', '문구 고치기')
check('경량 틀 그대로면 완료 조건 · 안 할 것만 경고', emptyOf(light) === '안 할 것,완료 조건', emptyOf(light))
const filled = `# 제목\n\n## 한눈에 보기\n문구를 고친다.\n\n| 항목 | 내용 |\n|---|---|\n| 상태 | 계획 중 |\n\n## 목표\n- 문구가 짧다\n\n## 안 할 것\n- 없음 — 문구만\n\n## 완료 조건\n- [ ] 화면에 새 문구 — 확인: 캡처\n\n## 결정과 이유\n| 결정 | 고른 것 | 이유 | 버린 것 |\n|---|---|---|---|\n| D1 말투 | A 짧게 | 사용자 말 | B 길게 |\n\n## 위험\n| 위험 | 지금 | 대응 |\n|---|---|---|\n| 번역 빠짐 | 없음 | 시험 |\n\n## 되돌리기\n- revert\n\n---\n\n## Checkpoint\n- Status: planned\n\n${skeleton('commit.sh → 레포 설정대로 ship.sh')}`
check('사람용 칸을 채우면 경고 없음', checkPlan(filled, { repo: studio }).warnings.length === 0, summary(checkPlan(filled, { repo: studio })))
check('표에 머리 줄만 있으면 빈 칸', emptyOf(filled.replace('| 번역 빠짐 | 없음 | 시험 |\n', '')) === '위험')
check('앞부분이 없는 계획서는 사람용 칸을 보지 않음', emptyOf(read('G1')) === '' && emptyOf(`## Checkpoint\n\n## 한눈에 보기\n\n${skeleton('commit.sh → 레포 설정대로 ship.sh')}`) === '')
const frontOnly = checkPlan('# 옛 지시\n\n## 한눈에 보기\n\n## Checkpoint\n\n## 지시\n> 고쳐 줘\n', {})
check('지시가 옛 모양이어도 앞부분이 있으면 빈 칸은 본다', frontOnly.checked && frontOnly.warnings.length === 1 && frontOnly.warnings[0].kind === 'human-empty')
// 레포 목록을 못 읽으면 경로 경고를 내지 않는다
check('레포 목록이 없으면 경로 경고 없음', !Object.keys(countKinds(checkPlan(read('B10'), { repo: studio, roots: [root], repoFiles: null }).warnings)).includes('path-missing'))

// 요청 원문 칸(결정 D4) — 틀 그대로(docs/plan-template.md · plan-template-light.md 기본값)면 빈 것
const fullTemplate = '# 제목\n\n## 요청 원문\n- YYYY-MM-DD HH:mm "사용자 말 그대로"\n- 옮긴 범위: (이 계획서가 맡는 것 — 원문에서 빼거나 더한 것이 있으면 무엇을 왜)\n\n## 한눈에 보기\n본문\n'
const lightTemplate = "# 제목\n\n## 요청 원문\n- 사용자 말: (원문 따로 없음 — 아테나가 사용자 말 그대로를 적는다)\n- 옮긴 범위: 아래 '## 지시'\n- 이해한 한 줄: (작업자가 첫 구현 전에 채운다)\n\n## 한눈에 보기\n"
const written = '# 제목\n\n## 요청 원문\n- 2026-12-14 23:00 "목록 버튼 색만 바꿔줘"\n- 2026-12-14 23:05 "아 그리고 글자도"\n- 옮긴 범위: 버튼 색 · 글자 — 목록 순서는 뺌\n\n## 한눈에 보기\n'
const lightWritten = '# 제목\n\n## 요청 원문\n- 사용자 말: "PR 쪼개줘"\n- 옮긴 범위: 아래 지시\n- 이해한 한 줄: (작업자가 첫 구현 전에 채운다)\n'
const oldLight = '# 제목\n\n## 이해한 것\n- 사용자 말: "버튼 고쳐"\n- 이해한 한 줄: 버튼 색\n'
check('원문 — 정식 틀 그대로면 빈 것', originalMissing(fullTemplate)?.includes('사용자 말이 없다') === true, String(originalMissing(fullTemplate)))
check('원문 — 경량 틀 기본값이면 빈 것', originalMissing(lightTemplate)?.includes('사용자 말이 없다') === true, String(originalMissing(lightTemplate)))
check('원문 — 절이 없으면 빈 것(이유에 절 이름)', originalMissing('# 제목\n\n## 한눈에 보기\n글\n')?.includes("'## 요청 원문' 절이 없다") === true)
const ofWritten = originalOf(written)
check('원문 — 적은 두 줄을 그대로(시각 포함) · 옮긴 범위', originalMissing(written) === null && ofWritten.said.length === 2 && ofWritten.said[0] === '2026-12-14 23:00 "목록 버튼 색만 바꿔줘"' && ofWritten.scope === '버튼 색 · 글자 — 목록 순서는 뺌', JSON.stringify(ofWritten))
const ofLight = originalOf(lightWritten)
check('원문 — 경량 "사용자 말:" 을 떼고 이해한 한 줄은 원문이 아님', originalMissing(lightWritten) === null && ofLight.said.join('|') === '"PR 쪼개줘"' && ofLight.scope === '아래 지시', JSON.stringify(ofLight))
check("원문 — 옛 '## 이해한 것' 도 같은 칸으로", originalMissing(oldLight) === null && originalOf(oldLight).said.join('|') === '"버튼 고쳐"')
const saidWithFormat = '# 제목\n\n## 요청 원문\n- 2026-12-15 10:00 "파일 이름을 YYYY-MM-DD 로 · 사용자 말 그대로 보여 줘"\n\n## 한눈에 보기\n'
check('원문 — 사용자 말 안의 YYYY-MM-DD · "사용자 말 그대로" 는 원문(틀 줄 전체가 같을 때만 자리표시자)', originalMissing(saidWithFormat) === null && originalOf(saidWithFormat).said.length === 1, String(originalMissing(saidWithFormat)))
check('원문 — 옮긴 범위가 자리표시자면 빈 범위(막지는 않음)', originalOf(fullTemplate.replace('"사용자 말 그대로"', '"색 바꿔"').replace('YYYY-MM-DD HH:mm', '2026-12-14 10:00')).scope === '')

// 단계 하나 = PR 하나(결정 D5) — Progress 의 '- [x] N단계' 가운데 앞 PR 줄 '· 단계 N)' 에 없는 것이 이번 몫
const staged = (progress, prLines = '') => `# 제목\n\n## Checkpoint\n- Status: in_progress\n${prLines}\n### Progress\n${progress}\n### Next\n- [x] 9단계 Next 칸은 세지 않음\n`
const one = staged('- [x] 1단계 데이터\n- [ ] 2단계 화면\n')
check('단계 — 하나뿐이면 경고 없음', stageSplitWarning(one) === null && stagesOf(one).pending.join(',') === '1', JSON.stringify(stagesOf(one)))
const two = staged('- [x] 1단계 데이터\n- [x] **2단계** 화면\n- [ ] 3단계\n')
const twoWarn = stageSplitWarning(two) ?? ''
check('단계 — 둘이면 경고 · 나눌 단계 이름', twoWarn.includes('단계 2개') && twoWarn.includes('나눌 단계: 1단계 · 2단계'), twoWarn)
const shipped = staged('- [x] 1단계 데이터\n- [x] 2단계 화면\n', '- PR: https://github.com/o/r/pull/1 (feat/a → main, draft · 2026-12-14 10:00 · 단계 1)\n')
check('단계 — 앞 PR 줄에 적힌 단계는 뺀다', stageSplitWarning(shipped) === null && stagesOf(shipped).pending.join(',') === '2' && stagesOf(shipped).shipped.join(',') === '1', JSON.stringify(stagesOf(shipped)))
const directShipped = staged('- [x] 1단계 데이터\n- [x] 2단계 화면\n', '- Shipped stages: 1 · 바로 머지 web @abc1234 · 2026-12-14 10:00\n')
check('단계 — PR 없이 올린 단계(Shipped stages 줄 · 바로 머지 · Actions 넘기기)도 뺀다', stageSplitWarning(directShipped) === null && stagesOf(directShipped).pending.join(',') === '2', JSON.stringify(stagesOf(directShipped)))
check('단계 — Progress 밖(Next) 체크 줄은 세지 않음', !stagesOf(two).done.includes(9))
check('단계 — 단계 줄이 없는 계획서는 경고 없음', stageSplitWarning(staged('- [x] 조사\n- [x] 고침\n')) === null)

rmSync(root, { recursive: true, force: true })
process.exit(failed ? 1 : 0)
EOF
LIB_STATUS=$?

# CLI — 임시 코어 사본(본체 뿌리)에서 돌려 사건 기록 자리 · 종료 코드 · 출력을 본다
TMP="$(mktemp -d "${TMPDIR:-/tmp}/plan-check-cli.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/scripts/lib" "$TMP/plans/task"
cp scripts/plan-check.mjs "$TMP/scripts/"
cp scripts/lib/*.mjs "$TMP/scripts/lib/"
cp test/fixtures/plan-check/B1.md "$TMP/plans/task/b1.md"
printf '# 옛\n\n## 지시\n> 화면 고치고 확인받기\n' > "$TMP/plans/task/old.md"
CLI_FAIL=0
cli_check() { if [ "$2" = 0 ]; then echo "  ✔ $1"; else echo "  ✖ $1${3:+ — $3}"; CLI_FAIL=1; fi; }
OUT="$(node "$TMP/scripts/plan-check.mjs" --plan plans/task/b1.md --log 2>&1)"; CODE=$?
cli_check 'CLI 는 경고가 있어도 종료 0' "$CODE" "종료 $CODE"
case "$OUT" in *'계획서 경고'*) cli_check 'CLI 가 경고를 찍음' 0 ;; *) cli_check 'CLI 가 경고를 찍음' 1 "$OUT" ;; esac
OUT="$(node "$TMP/scripts/plan-check.mjs" --plan plans/task/old.md --log 2>&1)"; CODE=$?
[ "$CODE" = 0 ] && [ -z "$OUT" ]; cli_check '옛 계획서는 아무것도 안 찍음' $? "종료 $CODE · $OUT"
EVENTS="$TMP/.events.jsonl"
COUNT="$(grep -c '"type":"plan.check"' "$EVENTS" 2>/dev/null || true)"
[ "$COUNT" = 1 ]; cli_check '--log 는 검사한 계획서만 plan.check 1줄' $? "${COUNT:-0}줄"
grep -q '"plan":"plans/task/b1.md"' "$EVENTS" 2>/dev/null; cli_check 'plan.check 에 본체 기준 경로' $?
# --original(delegate.sh 가 부른다) — 있으면 지시문에 실을 한 줄 · 종료 0 / 비었으면 이유 한 줄 · 종료 3
printf '# 원문\n\n## 요청 원문\n- 2026-12-14 10:00 "버튼 색만 바꿔"\n- 옮긴 범위: 버튼 색\n' > "$TMP/plans/task/orig.md"
OUT="$(node "$TMP/scripts/plan-check.mjs" --plan plans/task/orig.md --original 2>&1)"; CODE=$?
[ "$CODE" = 0 ] && case "$OUT" in *'요청 원문(사용자 말 그대로): 2026-12-14 10:00 "버튼 색만 바꿔" · 옮긴 범위: 버튼 색.'*) true ;; *) false ;; esac
cli_check '--original 은 원문 그대로 한 줄 · 종료 0' $? "종료 $CODE · $OUT"
OUT="$(node "$TMP/scripts/plan-check.mjs" --plan plans/task/b1.md --original 2>&1)"; CODE=$?
[ "$CODE" = 3 ] && case "$OUT" in *"'## 요청 원문' 절이 없다"*) true ;; *) false ;; esac
cli_check '--original 은 원문이 없으면 이유 · 종료 3' $? "종료 $CODE · $OUT"
# --stages(ship.sh 가 부른다) — 첫 줄 stages: · 둘 이상이면 경고 줄 · 언제나 종료 0
printf '# 단계\n\n## Checkpoint\n- PR: https://github.com/o/r/pull/1 (feat/a → main, draft · 2026-12-14 10:00 · 단계 1)\n\n### Progress\n- [x] 1단계 a\n- [x] 2단계 b\n- [x] 3단계 c\n' > "$TMP/plans/task/stages.md"
OUT="$(node "$TMP/scripts/plan-check.mjs" --plan plans/task/stages.md --stages 2>&1)"; CODE=$?
[ "$CODE" = 0 ] && [ "$(head -1 <<<"$OUT")" = 'stages: 2,3' ] && case "$OUT" in *'나눌 단계: 2단계 · 3단계'*) true ;; *) false ;; esac
cli_check '--stages 는 이번 단계 · 경고 · 종료 0' $? "종료 $CODE · $OUT"
OUT="$(node "$TMP/scripts/plan-check.mjs" --plan plans/task/old.md --stages 2>&1)"; CODE=$?
[ "$CODE" = 0 ] && [ "$OUT" = 'stages: ' ]; cli_check '--stages 는 단계 없으면 빈 줄 하나' $? "종료 $CODE · $OUT"
node "$TMP/scripts/plan-check.mjs" >/dev/null 2>&1; CODE=$?
[ "$CODE" = 2 ]; cli_check '인자가 없으면 종료 2' $? "종료 $CODE"

[ "$LIB_STATUS" = 0 ] && [ "$CLI_FAIL" = 0 ]
