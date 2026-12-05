// @ts-check
// 판단 재료(judgment.md) "결정 기록" 줄 만들기 — scripts/judgment-decisions.mjs(초안 찍기) · learn-review.mjs(끝난 정식 계획서의 결정 후보)가 같이 쓴다.
// 결정은 정식 계획서 html 의 PLAN.decisions[](decided · reason), 이유가 비면 md "결정과 이유" 표에서 찾는다. 이유를 지어 넣지 않는다 — 없으면 "확인 필요".
// 어느 지식 영역(레포 · 모노레포 앱 <레포>/<앱>)의 결정인지는 계획서 Scope 줄 · 작업 배분 표 담당 칸 · PLAN.scope 에 적힌 에이전트 · 레포 이름으로만 가른다.
import { existsSync, readFileSync } from 'node:fs'

export const UNKNOWN = '확인 필요'
// 정식 계획서 자리 — 경량(plans/task)은 사용자가 정한 결정이 없다
export const FORMAL_PLAN = /^plans\/(feature|bugfix|refactor)\/[^/]+\.md$/

const PLAN_DATA_BLOCK = /<script id="plan-data">\nconst PLAN = ([\s\S]*?)\n<\/script>/

/**
 * @typedef {{ id: string, title: string, decided: string[], reason: string, dropped: string[] }} Decision
 * @typedef {{ repos?: Array<{ name: string, agents?: string[], apps?: Record<string, { agent?: string }>, packagesAgent?: string }> }} PackConfig
 */

/**
 * html 의 PLAN 블록 — plan-html.mjs 가 쓴 블록은 JSON 이다. JSON 이 아니면(손으로 만든 옛 블록) 읽지 않는다(null)
 * @param {string} html
 * @returns {Record<string, unknown> | null}
 */
export const readPlanData = (html) => {
  const block = html.slice(html.indexOf('-->') + 3).match(PLAN_DATA_BLOCK)?.[1]
  if (!block) return null
  try {
    const data = JSON.parse(block)
    return data && typeof data === 'object' ? data : null
  } catch {
    return null
  }
}

/** @param {unknown} value */
const text = (value) => (typeof value === 'string' ? value.trim() : '')
// 표 칸 안에 들어갈 글 — 줄바꿈 · | 를 걷어 한 줄로
/** @param {string} value */
const oneLine = (value) => value.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '/').trim()

/**
 * md "결정과 이유" 표(| 결정 | 고른 것 | 이유 | 버린 것 |)에서 제목 · id 가 맞는 줄의 이유 · 버린 것
 * @param {string} md
 * @param {string} id
 * @param {string} title
 */
const tableRow = (md, id, title) => {
  const section = md.match(/^## 결정과 이유\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? ''
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim())
    const [head = '', , reason = '', dropped = ''] = cells
    if (!head || /^-+$/.test(head) || head === '결정') continue
    if (title && head.includes(title)) return { reason, dropped }
    // id 가 빈 결정은 id 로 맞추지 않는다 — 빈 정규식은 아무 줄에나 맞는다
    if (id && new RegExp(`(^|[^\\w])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w]|$)`, 'i').test(head)) return { reason, dropped }
  }
  return { reason: '', dropped: '' }
}

/**
 * 확정된 결정만 — decided 가 빈 것은 아직 안 정했다
 * @param {Record<string, unknown> | null} data
 * @param {string} [md]
 * @returns {Decision[]}
 */
export const decidedDecisions = (data, md = '') => {
  const list = Array.isArray(data?.decisions) ? data.decisions : []
  /** @type {Decision[]} */
  const out = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const decided = (Array.isArray(raw.decided) ? raw.decided : [raw.decided]).map(text).filter(Boolean)
    if (!decided.length) continue
    const id = text(raw.id)
    const title = text(raw.title) || id
    /** @type {string[]} */
    const labels = (Array.isArray(raw.options) ? raw.options : []).map((/** @type {{ label?: unknown } | null} */ option) => text(option?.label)).filter(Boolean)
    const row = tableRow(md, id, title)
    const dropped = labels.filter((label) => !decided.includes(label))
    out.push({
      id,
      title: oneLine(title),
      decided: decided.map(oneLine),
      reason: oneLine(text(raw.reason) || row.reason),
      dropped: dropped.length ? dropped.map(oneLine) : (row.dropped ? [oneLine(row.dropped)] : []),
    })
  }
  return out
}

/**
 * 계획서 파일 이름 앞 날짜(YYYYMMDD-…) → YYYY-MM-DD · 없으면 확인 필요
 * @param {string} planPath
 */
export const planDate = (planPath) => {
  const match = planPath.split('/').pop()?.match(/^(\d{4})(\d{2})(\d{2})-/)
  return match ? `${match[1]}-${match[2]}-${match[3]}` : UNKNOWN
}

/**
 * judgment.md "결정 기록" 한 줄(템플릿의 줄 형식)
 * @param {Decision} decision
 * @param {string} planPath 본체 기준 논리 경로(plans/…md)
 */
export const decisionLine = (decision, planPath) => [
  `- **${decision.title}** — 고른 것: ${decision.decided.join(' · ')}`,
  `이유: ${decision.reason || UNKNOWN}`,
  `버린 것: ${decision.dropped.length ? decision.dropped.join(' / ') : '없음'}`,
  `근거: ${planPath}${decision.id ? ` ${decision.id}` : ''}`,
  `날짜: ${planDate(planPath)}`,
].join(' · ')

/**
 * 에이전트 · 레포 이름 → 지식 영역(learn-review knowledgeOfAgent 와 같은 규칙)
 * @param {PackConfig} config
 */
export const areaNames = (config) => {
  /** @type {Map<string, string[]>} */
  const names = new Map()
  for (const repo of config.repos ?? []) {
    const apps = Object.entries(repo.apps ?? {})
    // 레포 이름만 적혔으면 — 앱이 여럿인 모노레포는 어느 앱인지 모른다(후보 여럿)
    names.set(repo.name, apps.length ? apps.map(([app]) => `${repo.name}/${app}`) : [repo.name])
    for (const agent of repo.agents ?? []) names.set(agent, [repo.name])
    for (const [app, spec] of apps) if (spec?.agent) names.set(spec.agent, [`${repo.name}/${app}`])
    if (repo.packagesAgent) names.set(repo.packagesAgent, [`${repo.name}/packages`])
  }
  return names
}

/**
 * 계획서가 가리키는 지식 영역 — Scope 줄 · 작업 배분 표 담당 칸 · PLAN.scope 만 본다(본문 전체를 훑지 않는다)
 * @param {string} md
 * @param {Record<string, unknown> | null} data
 * @param {PackConfig} config
 * @returns {string[]}
 */
export const planAreas = (md, data, config) => {
  const scope = md.match(/^- Scope:(.*)$/m)?.[1] ?? ''
  const table = md.match(/^##\s*(?:\d+\.\s*)?작업 배분\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? ''
  const owners = table.split('\n').filter((line) => line.startsWith('|')).map((line) => line.split('|')[1] ?? '').join(' ')
  const haystack = [scope, owners, text(data?.scope)].join('\n')
  const found = new Set()
  for (const [name, areas] of areaNames(config)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(^|[^\\w-])${escaped}([^\\w-]|$)`, 'm').test(haystack)) for (const area of areas) found.add(area)
  }
  return [...found].sort()
}

/** @typedef {{ plan: string, area: string, candidates: string[], lines: Array<{ id: string, reason: boolean, line: string }> }} PlanJudgment */

/**
 * 계획서 하나의 결정 줄 — 영역이 하나면 그 영역, 아니면 확인 필요(후보 영역을 같이)
 * @param {string} planPath 논리 경로(plans/…md)
 * @param {string} mdFile 실제 md 파일
 * @param {string} htmlFile 실제 html 파일
 * @param {PackConfig} config
 * @returns {PlanJudgment | null}
 */
export const planJudgment = (planPath, mdFile, htmlFile, config) => {
  if (!existsSync(htmlFile)) return null
  const md = existsSync(mdFile) ? readFileSync(mdFile, 'utf8') : ''
  const data = readPlanData(readFileSync(htmlFile, 'utf8'))
  const decisions = decidedDecisions(data, md)
  if (!decisions.length) return null
  const areas = planAreas(md, data, config)
  return {
    plan: planPath,
    area: areas.length === 1 && areas[0] ? areas[0] : UNKNOWN,
    candidates: areas,
    lines: decisions.map((decision) => ({ id: decision.id, reason: Boolean(decision.reason), line: decisionLine(decision, planPath) })),
  }
}
