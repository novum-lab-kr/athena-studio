// @ts-check
// 운영 확인 관문 — 서버 · 데이터 계획서는 `- Live check: 전 <…> · 후 <…>` 줄(운영 응답을 고치기 전 · 후로 직접 본 것)이 있어야 done 이 된다.
// 왜: 서버 작업을 운영 응답을 보지 않고 끝으로 올렸다(2026-12-14 2주 점검 · 결정 D1 — 경고는 무시돼 막는다).
// 쓰는 곳: 현황판 setPlanStatus(사람 이동 · 자동 완료 모두 — server.mjs) · local-finish.mjs · 에이전트가 계획서에 Status: done 을 직접 쓸 때(훅 scripts/hooks/done-gate.py 가 아래 CLI 를 부른다). 끄기: 팩 pack.json(또는 팩 데이터 local.json) `"liveCheck": { "off": true }`.
//
// 서버 · 데이터 계획서 판정 — 계획서에 묶인 에이전트(`- Agent:` 줄 · Work ref 끝 `(<에이전트>)` · 정식 "작업 배분" 표 첫 칸) 중 하나가
//   팩 servers[].agents · layer "be" 레포의 agents · 이름 끝 `-be` · 팩 liveCheck.agents(더하기) 에 든다.

import { readFileSync } from 'node:fs'
import { isMainModule } from './is-main.mjs'
import { STATUS_WORD } from './plan-status.mjs'

const LINE = /^- Live check:[ \t]*(.*)$/gm
const BEFORE_AFTER = /전\s+(.+?)\s+·\s+후\s+(.+)$/
const PLACEHOLDER = /^<[^>]*>$/

/** @param {unknown} value @returns {string[]} */
const names = (value) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string' && name) : [])

/** 레포 하나를 맡은 에이전트 — agents · apps[].agent · packagesAgent(config.mjs repoOfAgent 와 같은 범위) @param {any} repo @returns {string[]} */
const repoAgents = (repo) => [
  ...names(repo?.agents),
  ...names(repo?.packagesAgent ? [repo.packagesAgent] : []),
  ...names(Object.values(repo?.apps ?? {}).map((/** @type {any} */ app) => app?.agent)),
]

/** 팩의 모든 에이전트 이름 @param {any} config @returns {string[]} */
const packAgents = (config) => (config?.repos ?? []).flatMap(repoAgents)

/** 운영 확인이 필요한 에이전트 이름 @param {any} config @returns {Set<string>} */
export const liveAgents = (config) => new Set([
  ...(config?.servers ?? []).flatMap((/** @type {any} */ server) => names(server?.agents)),
  ...(config?.repos ?? []).filter((/** @type {any} */ repo) => repo?.layer === 'be').flatMap(repoAgents),
  ...packAgents(config).filter((name) => name.endsWith('-be')),
  ...names(config?.liveCheck?.agents),
])

/** 계획서 글에서 에이전트 이름이 들어갈 수 있는 줄 @param {string} text */
const agentRows = (text) => {
  const rows = [text.match(/^- Agent:\s*(.+)$/m)?.[1] ?? '']
  for (const found of text.matchAll(/^- Work ref:.*\(([^()]+)\)\s*$/gm)) rows.push(found[1] ?? '')
  const section = text.match(/^## \d*\.?\s*작업 배분\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? ''
  for (const found of section.matchAll(/^\|\s*([^|]+?)\s*\|/gm)) rows.push(found[1] ?? '')
  return rows.filter(Boolean)
}

/** 이 계획서에 묶인 운영 확인 대상 에이전트 @param {string} text @param {any} config @returns {string[]} */
export const liveAgentsOf = (text, config) => {
  const rows = agentRows(text)
  const escape = (/** @type {string} */ name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...liveAgents(config)].filter((name) => rows.some((row) => new RegExp(`(?<![\\w-])${escape(name)}(?![\\w-])`).test(row)))
}

// ```코드``` 처럼 한 줄에서 닫은 것은 울타리가 아니다
const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})(.*)$/
const MARKER = /^([-*+]|\d{1,9}[.)])( +|$)/
const RULE = /^([-*_])(?: *\1){2,} *$/
// 문단을 이어 쓴 줄이 될 수 없는 시작(제목 · 인용)
const BLOCK = /^(?:#{1,6}(?: |$)|>)/
const COMMENT = /^<!--/
// 문단 바로 아래에 오면 그 문단을 제목으로 만드는 밑줄
const UNDERLINE = /^(?:=+|-+)$/

/** 탭을 4칸 자리로 편다 @param {string} line */
const spreadTabs = (line) => line.split('\t').reduce((joined, part) => `${joined}${' '.repeat(4 - (joined.length % 4))}${part}`)

/**
 * 코드 블록 · HTML 주석 밖의 줄(원문 그대로) — 규칙은 scripts/lib/markdown_code.py outside_code 와 같다(고치면 같이):
 * 닫는 울타리는 같은 글자 · 같거나 긴 길이 · 뒤에 글 없음 · 앞 공백 3칸까지(목록 항목 안에서는 그 항목의 내용 칸부터 센다) ·
 * 내용 칸보다 덜 들여쓴 글이 나오면 항목과 그 안의 울타리가 같이 끝난다 ·
 * 문단 바로 뒤의 목록 표시는 글이 있고 번호가 1 일 때만 목록이다(이미 연 목록의 다음 항목은 아무 번호나) ·
 * HTML 주석(`<!--` 부터 `-->` 가 있는 줄까지)은 화면에 안 보이는 글이라 뺀다 — 안의 울타리도 울타리가 아니고, 끝난 바로 다음 줄은 새 블록이다
 * @param {string} text
 */
const outsideCode = (text) => {
  /** @type {string[]} */
  const kept = []
  /** @type {number[]} */
  const columns = []
  let fence = ''
  let comment = false
  let paragraph = false
  let emptyItem = false
  const base = () => columns.at(-1) ?? 0
  for (const line of text.split('\n')) {
    const spread = spreadTabs(line).trimEnd()
    let rest = spread.trimStart()
    const indent = spread.length - rest.length
    if (fence) {
      if (!rest || indent >= base()) {
        const [, mark = '', after = ''] = rest.match(FENCE) ?? []
        if (mark[0] === fence[0] && mark.length >= fence.length && !after.trim() && indent <= base() + 3) fence = ''
        continue
      }
      fence = '' // 항목이 끝났다 — 이 줄은 코드 밖 글로 다시 본다
    }
    if (comment) {
      if (!rest || indent >= base()) {
        comment = !rest.includes('-->')
        continue
      }
      comment = false // 항목이 끝나면 그 안의 주석도 끝난다
    }
    if (!rest) {
      if (emptyItem) columns.pop() // 글 없는 항목은 빈 줄에서 끝난다
      emptyItem = false
      paragraph = false
      kept.push(line)
      continue
    }
    emptyItem = false
    // 네 칸 넘게 들여쓴 줄은 새 블록을 열지 못한다 — 열린 문단이 있으면 그 문단의 이어진 줄이다
    const outer = columns.findLast((column) => column <= indent) ?? 0
    const starts = indent - outer <= 3 && [FENCE, MARKER, RULE, BLOCK, COMMENT].some((pattern) => pattern.test(rest))
    const leaves = indent < base()
    if (leaves && paragraph && !starts) {
      kept.push(line)
      continue
    }
    while (columns.length && indent < base()) columns.pop()
    const continues = paragraph && !leaves
    if (continues && (indent - base() > 3 || UNDERLINE.test(rest))) {
      paragraph = indent - base() > 3
      kept.push(line)
      continue
    }
    let column = indent
    while (column - base() <= 3 && !RULE.test(rest)) {
      const [whole = '', mark = '', gap = ''] = rest.match(MARKER) ?? []
      if (!whole) break
      const after = rest.slice(whole.length)
      if (continues && column === indent && (!after || (/\d/.test(mark) && parseInt(mark, 10) !== 1))) break
      rest = after
      // 표시 뒤 공백이 다섯 칸 이상이거나 글이 없으면 내용 칸은 표시 다음 한 칸이다
      columns.push(column + mark.length + (rest && gap.length <= 4 ? gap.length : 1))
      column += whole.length
    }
    emptyItem = !rest
    const indentedCode = column - base() > 3
    const opened = indentedCode ? undefined : rest.match(FENCE)?.[1]
    if (opened) {
      fence = opened
      paragraph = false
      continue
    }
    if (!indentedCode && COMMENT.test(rest)) {
      comment = !rest.includes('-->')
      paragraph = false
      continue
    }
    paragraph = rest !== '' && !indentedCode && !RULE.test(rest) && !BLOCK.test(rest)
    kept.push(line)
  }
  return kept
}

/**
 * Checkpoint 절에서 코드 블록 밖의 줄만 — 완료 조건 · 예시로 적은 줄을 근거로 치지 않는다.
 * 코드 블록 밖의 `## ` 제목으로만 절의 시작 · 끝을 정한다(scripts/lib/visual_check.py checkpoint_text 와 같은 규칙)
 * @param {string} text
 */
export const checkpointText = (text) => {
  let inside = false
  const kept = []
  for (const row of outsideCode(text)) {
    if (row.startsWith('## ')) {
      if (inside) break
      inside = row.trimEnd() === '## Checkpoint'
      continue
    }
    if (inside) kept.push(row)
  }
  return kept.join('\n')
}

/** Checkpoint 의 `- Live check:` 줄 → { before, after } · 없으면 null — 줄이 여럿이면 마지막 줄(미완성 줄 아래에 새로 적은 것) @param {string} text */
export const liveCheckLine = (text) => {
  const raw = [...checkpointText(text).matchAll(LINE)].at(-1)?.[1]?.replace(/`/g, '').trim()
  if (raw === undefined) return null
  const found = raw.match(BEFORE_AFTER)
  const clean = (/** @type {string | undefined} */ part) => (part && !PLACEHOLDER.test(part.trim()) ? part.trim() : '')
  return { before: clean(found?.[1]), after: clean(found?.[2]) }
}

/** done 으로 옮기면 안 되는 이유 한 줄(푸는 법 포함) · 괜찮으면 '' @param {string} text @param {any} config */
export const liveCheckReason = (text, config) => {
  if (config?.liveCheck?.off === true) return ''
  const agents = liveAgentsOf(text, config)
  if (!agents.length) return ''
  const line = liveCheckLine(text)
  const how = '운영 응답을 고치기 전 · 후로 직접 보고 Checkpoint 에 `- Live check: 전 <본 것> · 후 <본 것>` 한 줄을 적은 뒤 다시 옮긴다'
  if (!line) return `서버 · 데이터 계획서(${agents.join(' · ')})에 Live check 줄이 없다 — ${how}`
  if (!line.before || !line.after) return `Live check 줄의 ${line.before ? '후' : '전'} 칸이 비었다 — ${how}`
  return ''
}

/** 계획서 Status 가 done 인가 — 첫 `- Status:` 줄의 첫 상태 낱말 @param {string} text */
export const isDone = (text) => text.match(/^- Status:.*$/m)?.[0].match(STATUS_WORD)?.[0] === 'done'

/** 계획서를 이 글로 바꾸면 막아야 하나 — 지금 done 이 아니고 새 글이 done 일 때만 Live check 를 본다 @param {string} before @param {string} after @param {any} config */
export const doneWriteReason = (before, after, config) => (!isDone(before) && isDone(after) ? liveCheckReason(after, config) : '')

// CLI(훅 done-gate.py) — node scripts/lib/live-check.mjs <지금 계획서 경로> < 바뀔 계획서 글 → 막을 이유 한 줄(괜찮으면 빈 출력) · 팩 설정을 못 읽으면 막지 않는다
if (isMainModule(import.meta.url)) {
  const [planPath] = process.argv.slice(2)
  let before = ''
  try {
    before = planPath ? readFileSync(planPath, 'utf8') : ''
  } catch {}
  const after = readFileSync(0, 'utf8')
  try {
    const { loadConfig } = await import('./config.mjs')
    const reason = doneWriteReason(before, after, loadConfig())
    if (reason) process.stdout.write(`${reason}\n`)
  } catch {}
}
