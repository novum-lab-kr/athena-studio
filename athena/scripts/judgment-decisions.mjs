#!/usr/bin/env node
// @ts-check
/**
 * 지난 정식 계획서의 확정 결정 → judgment.md "결정 기록" 줄 초안. **출력만 한다** — 판단 재료 · 지식 베이스 파일은 쓰지 않는다.
 * /setup 5단계 작업자가 judgment.md 초안을 쓸 때 부른다(docs/setup.md).
 *
 *   node scripts/judgment-decisions.mjs                 # 모든 영역 — 영역마다 줄 묶음
 *   node scripts/judgment-decisions.mjs --repo <영역>   # 그 영역만(레포 이름 · 모노레포 앱은 <레포>/<앱>) + 그 영역이 후보인 "확인 필요" 계획서
 *   node scripts/judgment-decisions.mjs --json          # 기계용
 *
 * 보는 곳: plans/{feature,bugfix,refactor}/*.md(+ 같은 이름 html) · archive/<이름>/plan.{md,html}(meta.json from.plan 이 정식 계획서인 것만)
 * 결정: html PLAN.decisions[] 중 decided 가 있는 것. 이유는 PLAN reason → md "결정과 이유" 표 → 없으면 "확인 필요"(지어 넣지 않는다)
 * 영역: 계획서 Scope 줄 · 작업 배분 표 담당 칸 · PLAN.scope 의 에이전트 · 레포 이름 — 하나로 못 가르면 "확인 필요"(후보 영역을 같이 찍는다)
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig, paths } from './lib/config.mjs'
import { isDirEntry } from './lib/fs.mjs'
import { FORMAL_PLAN, UNKNOWN, planJudgment } from './lib/judgment.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const repoIndex = argv.indexOf('--repo')
const onlyArea = repoIndex >= 0 ? argv[repoIndex + 1] ?? '' : ''
if (repoIndex >= 0 && !onlyArea) {
  console.error('사용: node scripts/judgment-decisions.mjs [--repo <영역>] [--json]')
  process.exit(2)
}

const config = loadConfig(ROOT)
const where = paths(ROOT)

/** @type {Array<{ plan: string, md: string, html: string }>} */
const sources = []
for (const kind of ['feature', 'bugfix', 'refactor']) {
  const dir = join(where.plans, kind)
  if (!existsSync(dir)) continue
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.md')) continue
    sources.push({ plan: `plans/${kind}/${name}`, md: join(dir, name), html: join(dir, name.replace(/\.md$/, '.html')) })
  }
}
const archiveDir = join(dirname(where.plans), 'archive')
if (existsSync(archiveDir)) {
  for (const entry of readdirSync(archiveDir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
    if (!isDirEntry(archiveDir, entry)) continue
    const dir = join(archiveDir, entry.name)
    let from = ''
    try {
      from = String(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))?.from?.plan ?? '')
    } catch { /* meta 없는 보관함은 건너뛴다 */ }
    if (!FORMAL_PLAN.test(from)) continue
    sources.push({ plan: from, md: join(dir, 'plan.md'), html: join(dir, 'plan.html') })
  }
}

/** @type {import('./lib/judgment.mjs').PlanJudgment[]} */
const results = []
const seen = new Set()
for (const source of sources) {
  if (seen.has(source.plan)) continue // 보관 전 · 뒤가 같이 있으면 plans/ 쪽 하나만
  const found = planJudgment(source.plan, source.md, source.html, config)
  if (!found) continue
  seen.add(source.plan)
  if (onlyArea && found.area !== onlyArea && !(found.area === UNKNOWN && found.candidates.includes(onlyArea))) continue
  results.push(found)
}

// 출력이 파이프로 갈 때 process.exit 가 끝을 자르지 않게 — 출력 뒤에는 exit 를 부르지 않는다
const printText = () => {
  if (!results.length) {
    console.log(onlyArea ? `${onlyArea} — 확정 결정이 있는 정식 계획서가 없다` : '확정 결정이 있는 정식 계획서가 없다')
    return
  }
  /** @type {Map<string, typeof results>} */
  const byArea = new Map()
  for (const result of results) byArea.set(result.area, [...(byArea.get(result.area) ?? []), result])
  const order = [...byArea.keys()].sort((left, right) => Number(left === UNKNOWN) - Number(right === UNKNOWN) || left.localeCompare(right))
  for (const area of order) {
    console.log(`## ${area}`)
    for (const result of byArea.get(area) ?? []) {
      if (area === UNKNOWN) console.log(`<!-- ${result.plan} — 영역 후보: ${result.candidates.join(' · ') || '없음'} -->`)
      for (const item of result.lines) console.log(item.line)
    }
    console.log('')
  }
  console.log('※ 초안이다 — 이유가 "확인 필요"인 줄은 judgment.md 에 옮기지 않고 사용자 질문 후보로 보고한다(docs/setup.md 5단계)')
}
if (asJson) console.log(JSON.stringify(results, null, 2))
else printText()
