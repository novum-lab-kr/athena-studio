#!/usr/bin/env node
// @ts-check
/**
 * 계획서 '## 지시' 칸 · 사람용 앞부분 빈 칸 검사 — 경고만 하고 막지 않는다(언제나 종료 0 · 인자가 틀렸을 때만 2 · --original 은 아래). 기준은 scripts/lib/plan-check.mjs · 칸 형식은 docs/plan-template-light.md "지시 칸"
 *
 *   node scripts/plan-check.mjs --plan <plans/…md> [--agent <에이전트> | --repo <레포>] [--ship <올리는 방식>] [--dir <작업 트리>] [--orig <원본 파일>] [--log] [--json]
 *     --agent / --repo : 팩 레포 설정(prBase · direct · autoMerge · autoPr)과 레포 파일 목록으로 맞춰 본다(없으면 그 검사만 건너뜀)
 *     --ship  : delegate.sh 의 올리는 방식(handoff · pr-off · auto-pr · direct · manual) — 주면 레포 설정 대신 이것으로 받은 뒤 ship.sh 옵션을 본다
 *     --dir   : 적힌 경로를 찾을 트리(기본 repos/<레포>)
 *     --orig  : 줄이기 전 원본 — 주면 (←N) 대조를 한다
 *     --log   : 검사 결과를 사건 기록(plan.check)에 남긴다 — 지표 탭이 센다. 새 칸이 없어 건너뛴 계획서는 남기지 않는다
 *   node scripts/plan-check.mjs --plan <plans/…md> --original — 요청 원문 칸(## 요청 원문)만 본다: 있으면 지시문에 실을 한 줄(종료 0) · 비었으면 이유 한 줄(stderr · 종료 3). delegate.sh 가 부른다(결정 D4)
 *   node scripts/plan-check.mjs --plan <plans/…md> --stages — 이번 PR 이 담는 단계: 첫 줄 'stages: 1,4'(없으면 'stages: ') · 둘 이상이면 다음 줄에 경고(언제나 종료 0). ship.sh 가 부른다(결정 D5)
 *   출력: 경고가 있을 때만 "⚠ 계획서 경고 N개 …" + 한 줄씩. 새 칸이 없는 옛 계획서는 아무것도 찍지 않는다
 */
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { ATHENA_ROOT, loadConfig, repoOfAgent } from './lib/config.mjs'
import { logEvent } from './lib/events.mjs'
import { checkPlan, countKinds, listRepoFiles, originalMissing, originalOf, stageSplitWarning, stagesOf } from './lib/plan-check.mjs'

const argv = process.argv.slice(2)
const option = (/** @type {string} */ name) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] ?? '' : ''
}
const flag = (/** @type {string} */ name) => argv.includes(`--${name}`)

const planArg = option('plan')
if (!planArg) {
  console.error('사용: node scripts/plan-check.mjs --plan <plans/…md> [--agent <에이전트> | --repo <레포>] [--ship <방식>] [--dir <트리>] [--orig <원본>] [--log] [--json] | --plan <plans/…md> --original | --plan <plans/…md> --stages')
  process.exit(2)
}
const planFile = isAbsolute(planArg) ? planArg : join(ATHENA_ROOT, planArg)
if (!existsSync(planFile)) {
  console.error(`계획서가 없다: ${planArg}`)
  process.exit(2)
}

// 요청 원문 칸만 본다(delegate.sh — 결정 D4). 있으면 지시문에 그대로 실을 한 줄 · 없으면 이유 한 줄과 종료 3
if (flag('original')) {
  const text = readFileSync(planFile, 'utf8')
  const missing = originalMissing(text)
  if (missing) {
    console.error(missing)
    process.exit(3)
  }
  const { said, scope } = originalOf(text)
  const scopeText = scope ? ` · 옮긴 범위: ${scope}` : " · 옮긴 범위: (안 적힘 — 계획서 '## 지시' 가 범위)"
  console.log(`요청 원문(사용자 말 그대로): ${said.join(' / ')}${scopeText}. 지시 · 계획서의 범위가 이 원문과 다르면(빠진 것 · 더해진 것) 시작 전에 아테나에 묻는다.`)
  process.exit(0)
}
// 이번 PR 이 담는 단계(ship.sh — 결정 D5) — 막지 않는다
if (flag('stages')) {
  const text = readFileSync(planFile, 'utf8')
  console.log(`stages: ${stagesOf(text).pending.join(',')}`)
  const warning = stageSplitWarning(text)
  if (warning) console.log(warning)
  process.exit(0)
}
// 사건 기록 · 출력에는 본체 기준 논리 경로(plans/…)로 — 절대 경로로 받았으면 본체 아래일 때만 줄인다
const planRel = planFile.startsWith(`${ATHENA_ROOT}/`) ? planFile.slice(ATHENA_ROOT.length + 1) : planArg

/** @type {{ repos: Array<Record<string, unknown>>, packDir?: string } | null} */
let config = null
try { config = loadConfig(ATHENA_ROOT) } catch { /* 팩이 없으면 레포 설정 검사만 건너뛴다 */ }
const agent = option('agent')
const repoName = option('repo') || (config && agent ? String(repoOfAgent(config, agent)?.name ?? '') : '')
const repo = config?.repos.find((entry) => entry.name === repoName) ?? null
const dir = option('dir') ? resolve(option('dir')) : (repoName ? join(ATHENA_ROOT, 'repos', repoName) : '')
const origFile = option('orig')

const result = checkPlan(readFileSync(planFile, 'utf8'), {
  repo,
  ship: option('ship') || undefined,
  roots: [ATHENA_ROOT, ...(config?.packDir ? [config.packDir] : [])],
  repoFiles: dir && existsSync(dir) ? listRepoFiles(dir) : null,
  orig: origFile ? readFileSync(origFile, 'utf8') : null,
})

if (result.checked && flag('log')) {
  logEvent(ATHENA_ROOT, 'plan.check', { plan: planRel, agent: agent || null, repo: repoName || null, warnings: result.warnings.length, kinds: countKinds(result.warnings) })
}
if (flag('json')) {
  console.log(JSON.stringify({ plan: planRel, ...result }))
} else if (result.warnings.length) {
  console.log(`⚠ 계획서 경고 ${result.warnings.length}개 — ${planRel} (경고만 · 띄우기는 그대로 · 줄 번호는 '## 지시' 다음 줄이 1)`)
  for (const warning of result.warnings) console.log(`  - ${warning.line ? `${warning.line}줄 ` : ''}${warning.message} [${warning.kind}]`)
}
