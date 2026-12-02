// pane [상세] — 현황판 `/api/state` 카드 · pane 화면 글 · 계획서 원문으로 "지금 · 결과 · 내가 할 일 · PR · 기록"을 만든다.
// 요약을 위해 모델을 부르지 않는다 — 화면에 이미 있는 글과 계획서 줄만 고른다. Electron 없이 돌아 `npm test` 로 검사한다
const REPORT_MAX_LINES = 30
const LINE_MAX = 160

// 현황판 카드에서 여기서 읽는 칸만(main 이 /api/state 를 그대로 넘긴다 — 모양은 검사하지 않는다)
export type DetailCard = {
  id?: string
  kind?: string
  archived?: boolean
  title?: string
  status?: string
  statusNote?: string
  next?: string
  blocked?: string
  agents?: string[]
  leadPane?: unknown
  mtime?: unknown
  doneAt?: unknown
  linkedPlan?: DetailCard
}
// 계획서 하나 — agents 는 늘 배열 · 이슈에 붙은 것은 issue 에 이슈 id
export type DetailPlan = DetailCard & { agents: string[]; issue?: string }
// 현황판 /api/state panes 에서 읽는 칸만
type BoardPane = { id: string; agent?: string; role?: string }
// 보관한 계획서 기록(최근 것)
type HistoryItem = { dir?: string; title?: string; summary?: string; leadPane?: unknown; archivedAt?: unknown }

export type LeadRow = { id: string | undefined; title: string; paneId: string | null; who: string | undefined; what: string; sinceMs: number; state: 'wait' | 'now' | 'done'; archived?: boolean }
export type LeadOptions = { panes?: BoardPane[]; since?: Record<string, number>; status?: Record<string, unknown>; waitingPlans?: ReadonlySet<unknown>; now?: number }

const plain = (value: unknown): string => String(value || '').replace(/\*\*/g, '').replace(/`/g, '').trim()
const clip = (value: string, max: number = LINE_MAX): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value)

// 계획서 · 결정 콘솔에 적힌 pane id 가 이 pane 인가 — 옛 화면 id(w2:p33)는 끝 부분으로 맞춘다
export function samePane(value: unknown, paneId: unknown): boolean {
  if (!value || !paneId) return false
  const text = String(value)
  return text === paneId || text.endsWith(`:${paneId}`)
}
const paneKey = (value: unknown): string | undefined => String(value).split(':').pop()

// 카드 → 계획서 모양 하나로. 이슈에 붙은 계획서(linkedPlan)는 이슈 제목으로
function planCards(cards: unknown): DetailPlan[] {
  const plans: DetailPlan[] = []
  const list: (DetailCard | null | undefined)[] = Array.isArray(cards) ? cards : []
  for (const card of list) {
    if (!card || card.archived) continue
    if (card.kind === 'plan') plans.push({ ...card, agents: Array.isArray(card.agents) ? card.agents : [] })
    else if (card.kind === 'issue' && card.linkedPlan) {
      const linked = card.linkedPlan
      plans.push({ ...linked, title: card.title, statusNote: '', agents: Array.isArray(linked.agents) ? linked.agents : [], issue: card.id })
    }
  }
  return plans
}

// pane id → 'agent'(그 계획서를 하는 에이전트 pane) | 'lead'(그 계획서를 맡긴 아테나 pane). 둘 다면 agent
// panes: 현황판 /api/state panes — role 'hermes'(본체 루트에서 도는 claude · 위임 이름표 없음 — 현황판 readPanes)는
// 아테나 pane 이라 맡긴 일이 지금 없어도(다 끝나 보관돼 카드에서 빠져도) 'lead' 로 둔다
export function bindings(cards: unknown, panes: unknown = []): Record<string, 'agent' | 'lead'> {
  const result: Record<string, 'agent' | 'lead'> = {}
  for (const plan of planCards(cards)) {
    for (const paneId of plan.agents) result[paneId] = 'agent'
    if (plan.leadPane) {
      // String(…).split(':').pop() 는 늘 글자 하나를 돌려준다
      const key = paneKey(plan.leadPane) ?? ''
      if (!result[key]) result[key] = 'lead'
    }
  }
  const paneList: (BoardPane | null | undefined)[] = Array.isArray(panes) ? panes : []
  for (const pane of paneList) {
    if (pane && pane.role === 'hermes' && pane.id && !result[pane.id]) result[pane.id] = 'lead'
  }
  return result
}

// 에이전트 pane 이 하는 계획서 — 끝나지 않은 것, 그다음 최근에 고친 것
export function agentPlan(cards: unknown, paneId: string): DetailPlan | null {
  const mine = planCards(cards).filter((plan) => plan.agents.includes(paneId))
  mine.sort((left, right) => Number(left.status === 'done') - Number(right.status === 'done') || (Number(right.mtime) || 0) - (Number(left.mtime) || 0))
  return mine[0] || null
}

const sameDay = (left: number, right: number): boolean => new Date(left).toDateString() === new Date(right).toDateString()
// 보관 시각(현황판 archive.mjs — 'YYYY-MM-DD HH:MM' 서울 시각) → ms
const archivedMs = (value: unknown): number => {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
  return match ? Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:00+09:00`) : 0
}

// 아테나 pane 이 맡긴 일 — 계획서마다 한 줄: 나를 기다림(wait) · 지금(now) · 끝남(done — 오늘 끝난 것과 오늘 보관한 것)
// panes: 현황판 /api/state panes(에이전트 이름) · since: pane id → 지금 상태가 된 시각(ms) · waitingPlans: 열린 요청이 있는 계획서 id
export function leadRows(cards: unknown, history: unknown, paneId: string, { panes = [], since = {}, status = {}, waitingPlans = new Set(), now = Date.now() }: LeadOptions = {}): LeadRow[] {
  const rows: LeadRow[] = []
  const seen = new Set<string | undefined>()
  for (const plan of planCards(cards)) {
    if (!samePane(plan.leadPane, paneId) || seen.has(plan.id)) continue
    seen.add(plan.id)
    const agentPane = plan.agents.map((id) => panes.find((pane) => pane.id === id)).find(Boolean) || null
    const row: LeadRow = { id: plan.id, title: String(plan.title || plan.id), paneId: agentPane ? agentPane.id : null, who: agentPane ? agentPane.agent : '', what: plain(plan.statusNote || plan.next || ''), sinceMs: 0, state: 'now' }
    if (plan.status === 'done') {
      if (!sameDay(Number(plan.doneAt) || Number(plan.mtime) || 0, now)) continue
      row.state = 'done'
    } else if (waitingPlans.has(plan.id) || plan.status === 'blocked' || (agentPane && status[agentPane.id] === 'waiting')) {
      row.state = 'wait'
      if (plan.status === 'blocked' && plan.blocked) row.what = plain(plan.blocked)
    }
    const startedAt = agentPane ? since[agentPane.id] : undefined
    if (startedAt) row.sinceMs = now - startedAt
    rows.push(row)
  }
  const historyList: (HistoryItem | null | undefined)[] = Array.isArray(history) ? history : []
  for (const item of historyList) {
    if (!item || !samePane(item.leadPane, paneId)) continue
    const at = archivedMs(item.archivedAt)
    if (!at || !sameDay(at, now)) continue
    rows.push({ id: item.dir, title: String(item.title || item.dir), paneId: null, who: '', what: plain(item.summary || ''), sinceMs: 0, state: 'done', archived: true })
  }
  const rank: Record<LeadRow['state'], number> = { wait: 0, now: 1, done: 2 }
  return rows.sort((left, right) => rank[left.state] - rank[right.state])
}

// ── 화면 글 → 지금 하는 일 한 줄 · 최근 보고 ─────────────────────────────
// Claude Code 화면: 에이전트의 말과 도구는 '⏺ ' 로 시작하고, 말의 둘째 줄부터는 두 칸 들여 쓴다.
// 도구 줄은 '⏺ Bash(…)' · '⏺ User answered …' 모양, 접힌 도구는 '  Ran 2 shell commands' 같은 한 줄이다.
// Codex 0.166은 말·도구 모두 • 로 시작한다. 실행·탐색·수정 묶음은 말에서 뺀다.
const TOOL_BLOCK = /^⏺ ([A-Za-z][\w-]*\(|User answered\b)/
const COLLAPSED_TOOL = /^(Ran|Read|Made|Searched for|Listed|Wrote|Edited|Updated|Found|Fetched) \d+\b/
const CODEX_TOOL = /^• (?:Ran\b|Explored\b|Edited\b|Added\b|Deleted\b|Updated Plan\b|Called\b|Calling\b|Searched\b|Searching\b|Viewed\b|Viewing\b|Waiting\b|Spawned\b|Sent input\b)/
const HEAVY_WAIT = /⏳ 대기 \d+초/

function sayBlocks(lines: readonly string[], engine: unknown): string[][] {
  const blocks: string[][] = []
  let current: string[] | null = null
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '')
    if ((engine === 'claude' && line.startsWith('⏺ ')) || (engine === 'codex' && line.startsWith('• '))) {
      current = (engine === 'codex' ? CODEX_TOOL : TOOL_BLOCK).test(line) ? null : [line.slice(2)]
      if (current) blocks.push(current)
      continue
    }
    if (!current) continue
    if (engine === 'codex' && /^\s*(?:Worked for\b|Working\b.*esc to interrupt|[─━]{3,})/.test(line)) {
      current = null
      continue
    }
    // 첫 칸에 글자가 오면(입력 줄 ❯ · 상태 줄 ✻ · 구분선) 말이 끝났다
    if (line && !/^\s/.test(line)) {
      current = null
      continue
    }
    const text = line.replace(/^ {2}/, '')
    if (COLLAPSED_TOOL.test(text.trim())) continue
    current.push(text)
  }
  return blocks.map((block) => {
    const trimmed = [...block]
    while (trimmed.length && !(trimmed[trimmed.length - 1] ?? '').trim()) trimmed.pop()
    return trimmed
  })
}

export function screenDigest(text: unknown, engine: unknown = 'claude'): { now: string; report: string[]; heavy: boolean } {
  const lines = String(text || '').split('\n')
  const blocks = sayBlocks(lines, engine)
  const last = blocks[blocks.length - 1] || []
  const first = last.find((line) => line.trim()) || ''
  // 최근 보고 — 가장 최근의 여러 줄짜리 말(마지막 말이 '돌리는 중입니다' 같은 한 줄이어도 앞의 보고를 보여 준다)
  const report = [...blocks].reverse().find((block) => block.filter((line) => line.trim()).length >= 2) || []
  return {
    now: clip(plain(first)),
    report: report.slice(0, REPORT_MAX_LINES).map((line) => plain(line)),
    heavy: lines.slice(-30).some((line) => HEAVY_WAIT.test(line)),
  }
}

// 지금 — 일하는 중(work) · 쉬는 중(idle) · 멈춤(stop + 까닭) · 에이전트 없음(gone)
// agentStatus: 데몬 상태(working · waiting · idle · null) · waiting: 화면이 고르기 · 권한 질문
// (입력창에 보내지 않은 글은 보지 않는다 — Claude Code 의 회색 추천 글까지 잡아 별것 아닌 멈춤을 띄웠다 · 사용자 2026-10-27)
export type NowInput = { agentStatus: unknown; waiting?: boolean; heavy?: boolean; hasRequest?: boolean; planStatus?: string | undefined }
export type NowState = { state: 'gone' | 'stop' | 'work' | 'idle'; reason: 'question' | 'request' | 'heavy' | 'blocked' | null }
export function nowState({ agentStatus, waiting = false, heavy = false, hasRequest = false, planStatus = '' }: NowInput): NowState {
  if (!agentStatus) return { state: 'gone', reason: null }
  if (waiting || agentStatus === 'waiting') return { state: 'stop', reason: 'question' }
  if (hasRequest) return { state: 'stop', reason: 'request' }
  if (agentStatus === 'working') return heavy ? { state: 'stop', reason: 'heavy' } : { state: 'work', reason: null }
  if (planStatus === 'blocked') return { state: 'stop', reason: 'blocked' }
  return { state: 'idle', reason: null }
}

// ── 계획서 원문 → 기록(요청 · 진행 · 다음 · 막힘 · 검증) · PR · 자동 리뷰 ─────────
function section(text: string, heading: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => new RegExp(`^#{2,3}\\s*${heading}(?:\\s|$)`).test(line.trim()))
  if (start < 0) return []
  // 찾은 줄은 #{2,3} 로 시작한다
  const depth = (lines[start] ?? '').trim().match(/^#+/)?.[0].length ?? 0
  const body: string[] = []
  for (const line of lines.slice(start + 1)) {
    const head = line.match(/^(#+)\s/)
    if (head && (head[1] ?? '').length <= depth) break
    body.push(line)
  }
  return body
}
const isNone = (value: string): boolean => !value || /^(없음|\(확정 전\)|아직 없음|none)/i.test(value) || /^\(.*\)$/.test(value)
const items = (lines: readonly string[]): string[] => lines.map((line) => line.trim()).filter((line) => /^(-|\d+\.)\s+/.test(line)).map((line) => plain(line.replace(/^(-|\d+\.)\s+(\[[ xX]\]\s+)?/, ''))).filter((line) => !isNone(line))
const field = (text: string, name: string): string => plain((text.match(new RegExp(`^\\s*-\\s*${name}:\\s*(.+)$`, 'm')) || [])[1] || '')

// 요청 — '## 지시'(> 인용 · 요청마다 ### 절), 지시 절이 없는 옛 정식은 개요의 '요청 사항' 아래 번호 줄
function requestLines(source: string): string[] {
  const instruction = section(source, '지시').map((line) => plain(line.replace(/^>\s?/, '').replace(/^#+\s*/, ''))).filter(Boolean)
  if (instruction.length) return instruction.slice(-10).map((line) => clip(line, 400))
  const lines = source.split('\n')
  const start = lines.findIndex((line) => /^\s*-\s*요청 사항/.test(line))
  if (start < 0) return []
  const out: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (!/^\s{2,}\S/.test(line)) break
    out.push(clip(plain(line.trim().replace(/^(\d+\.|-)\s+/, '')), 400))
  }
  return out
}

export function planRecord(text: unknown) {
  const source = String(text || '')
  const checkpoint = section(source, 'Checkpoint').join('\n')
  const statusRaw = field(checkpoint, 'Status')
  const progress = section(source, 'Progress').map((line) => line.trim()).filter((line) => /^-\s+\[[ xX]\]/.test(line))
    .map((line) => ({ done: /^-\s+\[[xX]\]/.test(line), text: plain(line.replace(/^-\s+\[[ xX]\]\s+/, '')) }))
  const prs = [...checkpoint.matchAll(/^\s*-\s*PR:\s*(.+)$/gm)].flatMap((match) => [...(match[1] ?? '').matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)].map((url) => url[0]))
  return {
    title: plain((source.match(/^#\s+(.+)$/m) || [])[1] || ''),
    status: (statusRaw.match(/planned|in_progress|blocked|ready_for_review|done/) || [''])[0],
    statusNote: plain(statusRaw.replace(/^(planned|in_progress|blocked|ready_for_review|done)\s*[—-]?\s*/, '')),
    request: requestLines(source),
    progress,
    next: items(section(source, 'Next')),
    blocked: items(section(source, 'Blocked')),
    validation: items(section(source, 'Validation')).slice(0, 8),
    prs: [...new Set(prs)],
    // PR 마다 한 줄씩 있을 수 있다
    autoReview: [...checkpoint.matchAll(/^\s*-\s*Auto review:\s*(.+)$/gm)].map((match) => plain(match[1])),
    reviewResult: field(checkpoint, 'Review result'),
  }
}

// [상세] 의 계획서 칸 — 계획서 원문 줄(record) 위에 현황판 카드 값을 얹는다.
// 제목은 원문 제목이 비면(원문을 못 읽었거나 # 줄이 없으면) 현황판 카드 제목으로 — 펼치기 뒤에 두어 원문의 빈 제목이 덮지 않게 한다
export function detailPlan(plan: DetailPlan & { html?: string; created?: unknown }, record: ReturnType<typeof planRecord>, readable: boolean) {
  return { ...record, id: plan.id, html: plan.html || null, title: record.title || plan.title || '', created: Number(plan.created) || 0, readable }
}

// ── 맡긴 일 줄 → 같은 상세 칸에서 계획서 보기 ─────────────────────────────
// 줄을 누르면: 담당 pane 이 살아 있으면 그 pane 상세, 아니면(진행 중인데 pane 없음 · 끝남 · 보관) 계획서 — 바깥 앱으로 열지 않는다
export type RowTarget = { to: 'pane'; paneId: string } | { to: 'plan'; id: string }
export function rowTarget(row: { id?: string | undefined; paneId?: string | null }, paneLive: (paneId: string) => boolean): RowTarget | null {
  if (row.paneId && paneLive(row.paneId)) return { to: 'pane', paneId: row.paneId }
  return row.id ? { to: 'plan', id: row.id } : null
}

// 줄 id 가 가리키는 자리 — 계획서(plans/**.md · 현황판 /api/card) 또는 보관 폴더(archive/<이름> · /api/history/item). 그 밖 · ".." 는 거절
export type PlanSource = { kind: 'plan'; id: string } | { kind: 'archive'; dir: string }
export function planSource(id: unknown): PlanSource | null {
  if (typeof id !== 'string' || id.includes('\0')) return null
  const parts = id.split('/')
  if (parts.includes('..')) return null
  if (/^plans\/.+\.md$/.test(id)) return { kind: 'plan', id }
  if (parts.length === 2 && parts[0] === 'archive' && parts[1] && parts[1] !== '.') return { kind: 'archive', dir: id }
  return null
}

// 줄에서 연 계획서 칸 — 에이전트 pane 상세의 계획서 칸과 같은 모양(detailPlan). 줄 제목은 원문 제목이 비었을 때만 쓴다. text 가 null 이면 못 읽음
export function rowPlan(id: string, title: string, text: string | null) {
  return detailPlan({ id, title, agents: [] }, planRecord(text), text !== null)
}
