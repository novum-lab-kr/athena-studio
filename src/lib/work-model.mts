// [작업] 팝업 — 현황판 서버 `/api/state` 의 카드(계획서 · 이슈)를 목록으로, `/api/card` 의 계획서 원문을 상세로.
// 칸반 칸 대신 "진행 중 · 최근 끝난 것" 두 묶음과 한 줄 요약만 — 자세한 건 계획서 · pane 으로 간다
const RECENT_DONE_MS = 24 * 3600000
const RECENT_DONE_MAX = 5

// 현황판 카드에서 여기서 읽는 칸만(main 이 /api/state 를 그대로 넘긴다 — 모양은 검사하지 않는다)
export type BoardCard = {
  id?: string
  kind?: string
  archived?: boolean
  title?: string
  status?: string
  column?: string
  working?: boolean
  blocked?: string
  statusNote?: string
  next?: string
  progress?: { checked: number; total: number }
  grade?: string
  scope?: string
  html?: string | null
  agents?: unknown
  mtime?: unknown
  doneAt?: unknown
  // 진행 칸(현황판 board/plan-progress.mjs) — 옛 현황판에는 없다
  waitingFor?: unknown
  actionReason?: unknown
  lastActivity?: unknown
  stage?: unknown
  stale?: unknown
  linkedPlan?: BoardCard
}
type PlanCard = BoardCard & { planId?: string }
// 사람에게 묻는 요청 — plan 이 있는 것만 본다
type WaitingRequest = { plan?: unknown; permission?: unknown }

export type WorkState = 'wait' | 'work' | 'blocked' | 'idle' | 'done'
// 지금 누구를 기다리나(결정 D1 순서) — 사용자 답 · 자동 리뷰 · Actions(바로 머지) · 에이전트 · 아무도 안 움직임
export type WaitingFor = 'answer' | 'review' | 'actions' | 'agent' | 'none'
// Action required(answer) 줄에 왜 들었나 — 열린 요청 · 묶인 pane 의 권한 · 고르기 창 · 막힘(현황판 plan-progress.mjs actionReasonOf · 폰 [닫기] 는 blocked 만)
export type ActionReason = 'question' | 'prompt' | 'blocked'
// 단계 한 줄 재료 — Progress 칸 n/m · 리뷰 바퀴 k/상한 · 새로 시작(lead.fresh) 횟수
export type WorkStage = {
  steps: { checked: number; total: number } | null
  review: { round: number; max: number } | null
  fresh: number
}
export type WorkItem = {
  id: string | undefined
  title: string
  line: string
  state: WorkState
  grade: 'formal' | 'light'
  maintenance: boolean
  html: string | null
  agents: unknown[]
  mtime: number
  doneAt: number
  // 진행 칸 — 현황판이 안 실었으면(옛 현황판) null · 0 · false
  waitingFor: WaitingFor | null
  // Action required 이유 · 막힌 이유(Checkpoint Blocked 첫 줄 — actionReason 이 blocked 일 때만, 아니면 빈 글)
  actionReason: ActionReason | null
  // 현황판이 이유 칸(actionReason)을 실었나 — 옛 현황판은 false(이유는 앱이 상태로 정한다 · 막힘 닫기도 못 받는다 · 맥 [작업] Blocked ✕ 는 true 일 때만)
  reasonSent: boolean
  blockedReason: string
  lastActivity: number
  stage: WorkStage | null
  stale: boolean
}

// 카드 → 계획서 모양 하나로. 이슈에 붙은 계획서(linkedPlan)는 그 계획서 기준으로 본다
function planOf(card: BoardCard | null | undefined): PlanCard | null {
  if (!card || card.archived) return null
  if (card.kind === 'plan') return { ...card, planId: card.id }
  if (card.kind === 'issue' && card.linkedPlan) return { ...card.linkedPlan, title: card.title, planId: card.linkedPlan.id, html: card.linkedPlan.html || null, column: card.column }
  return null
}

// 지금 상태 — 답을 기다림(그 계획서에 열린 요청) · 일하는 중 · 막힘 · 쉬는 중 · 완료
function stateOf(plan: PlanCard, waitingPlans: ReadonlySet<unknown>): WorkState {
  if (plan.status === 'done' || plan.column === 'done') return 'done'
  if (waitingPlans.has(plan.planId)) return 'wait'
  if (plan.working) return 'work'
  if (plan.status === 'blocked') return 'blocked'
  return 'idle'
}

const WAITING_FOR: readonly string[] = ['answer', 'review', 'actions', 'agent', 'none']
// 끝난 계획서는 아무것도 안 기다린다 · 열린 요청은 앱이 받은 목록이 먼저(stateOf 의 'wait' 와 같은 기준) · 막힘도 사람 몫(현황판 plan-progress.mjs 와 같은 규칙 —
// 옛 현황판이어도 같게) — 그 밖은 현황판이 본 값(없으면 null)
function waitingForOf(plan: PlanCard, waitingPlans: ReadonlySet<unknown>): WaitingFor | null {
  if (plan.status === 'done' || plan.column === 'done') return 'none'
  if (waitingPlans.has(plan.planId) || plan.status === 'blocked') return 'answer'
  return typeof plan.waitingFor === 'string' && WAITING_FOR.includes(plan.waitingFor) ? (plan.waitingFor as WaitingFor) : null
}
const ACTION_REASONS: readonly string[] = ['question', 'prompt', 'blocked']
// 열린 질문 요청은 앱이 받은 목록이 먼저 · 그다음 현황판이 본 값 · 옛 현황판(칸 없음)이면 막힘 → blocked, 그 밖의 answer → prompt(권한 창 알림 요청 · 요청 없이 창에서 멈춤)
function actionReasonOf(plan: PlanCard, questionPlans: ReadonlySet<unknown>, waitingFor: WaitingFor | null): ActionReason | null {
  if (waitingFor !== 'answer') return null
  if (questionPlans.has(plan.planId)) return 'question'
  if (typeof plan.actionReason === 'string' && ACTION_REASONS.includes(plan.actionReason)) return plan.actionReason as ActionReason
  return plan.status === 'blocked' ? 'blocked' : 'prompt'
}
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
// 분수 칸 { a, b } — 둘 다 숫자일 때만
function fractionOf<Key extends string>(value: unknown, top: Key, bottom: Key): Record<Key, number> | null {
  if (!isRecord(value) || typeof value[top] !== 'number' || typeof value[bottom] !== 'number') return null
  return { [top]: value[top], [bottom]: value[bottom] } as Record<Key, number>
}
function stageOf(value: unknown): WorkStage | null {
  if (!isRecord(value)) return null
  const steps = fractionOf(value.steps, 'checked', 'total')
  const review = fractionOf(value.review, 'round', 'max')
  return { steps, review, fresh: Number(value.fresh) || 0 }
}

// 한 줄 — 막힌 이유 → 상태 메모 → 다음 → 진행률 순으로 있는 것
function lineOf(plan: PlanCard): string {
  if (plan.status === 'blocked' && plan.blocked) return plan.blocked
  const progress = plan.progress && plan.progress.total ? `${plan.progress.checked}/${plan.progress.total}` : ''
  const text = plan.statusNote || plan.next || ''
  return [text, progress].filter(Boolean).join(' · ')
}

// 진행 중으로 보는 계획서 상태 — pane 이 닫혀 있어도 목록에 든다(멈춘 일을 가려내려면 다 보여야 한다 · 3단계)
const OPEN_STATUSES: readonly string[] = ['in_progress', 'ready_for_review', 'blocked']

// cards(/api/state) + 열린 요청 → { doing, done, stale, counts }. 서비스 · 정비 구분 없이 한 목록(정비는 표시만)
//   doing 맨 위는 내 답을 기다리는 것(waitingFor answer) · 나머지는 마지막 움직임 순 — 화면이 answer 줄만 따로 묶는다
//   stale 멈춘 일 — 3일 넘게 안 움직인 진행 중 · 리뷰 대기 계획서(현황판 stale 칸). 내 답을 기다리는 것은 멈춘 일로 치지 않는다(맨 위에 남는다)
//   맥 [작업] · 현황판 · 폰이 같은 규칙이라 멈춘 일 수가 같다
export function workList(cards: unknown, requests: unknown = [], now: number = Date.now()): { doing: WorkItem[]; done: WorkItem[]; stale: WorkItem[]; counts: { doing: number } } {
  const requestList: WaitingRequest[] = Array.isArray(requests) ? requests : []
  const waitingPlans = new Set(requestList.filter((request) => request.plan).map((request) => request.plan))
  // 권한 창 알림(permission)은 질문이 아니다 — Action required 이유는 Prompt
  const questionPlans = new Set(requestList.filter((request) => request.plan && request.permission !== true).map((request) => request.plan))
  const cardList: (BoardCard | null | undefined)[] = Array.isArray(cards) ? cards : []
  // 이슈 여럿이 한 계획서를 가리키면(linkedPlan 이 같다) 한 줄만 — 앞의 것(현황판 멈춘 일 묶음과 같은 규칙)
  const seen = new Set<unknown>()
  const plans: PlanCard[] = []
  for (const plan of cardList.map(planOf)) {
    if (!plan || seen.has(plan.planId)) continue
    seen.add(plan.planId)
    plans.push(plan)
  }
  const items = plans.map((plan): WorkItem & { open: boolean } => {
    const waitingFor = waitingForOf(plan, waitingPlans)
    const actionReason = actionReasonOf(plan, questionPlans, waitingFor)
    return {
      id: plan.planId,
      title: String(plan.title || plan.planId),
      line: lineOf(plan),
      state: stateOf(plan, waitingPlans),
      grade: plan.grade === 'formal' ? 'formal' : 'light',
      maintenance: plan.scope === 'hermes',
      html: plan.html || null,
      agents: Array.isArray(plan.agents) ? plan.agents : [],
      mtime: Number(plan.mtime) || 0,
      // 완료로 바뀐 시각(현황판 사건 기록) — 없으면(기록 전에 끝난 것) 파일을 마지막으로 고친 시각
      doneAt: Number(plan.doneAt) || Number(plan.mtime) || 0,
      waitingFor,
      actionReason,
      reasonSent: typeof plan.actionReason === 'string' && ACTION_REASONS.includes(plan.actionReason),
      blockedReason: actionReason === 'blocked' ? String(plan.blocked || '') : '',
      lastActivity: Number(plan.lastActivity) || 0,
      stage: stageOf(plan.stage),
      stale: plan.stale === true,
      open: OPEN_STATUSES.includes(String(plan.status)),
    }
  })
  // 진행 중 = 지금 도는 일 + 내 답을 기다리는 일 + 진행 중 · 리뷰 대기 · 막힘 계획서(pane 이 닫혀 있어도)
  const live = items.filter((item) => item.state !== 'done' && (item.state === 'wait' || item.state === 'work' || item.agents.length > 0 || item.open))
  const isStale = (item: WorkItem): boolean => item.stale && item.waitingFor !== 'answer'
  // 움직임을 모르면(옛 현황판) 파일 고친 시각으로 줄 세운다
  const movedAt = (item: WorkItem): number => item.lastActivity || item.mtime
  const answerFirst = (item: WorkItem): number => (item.waitingFor === 'answer' ? 0 : 1)
  const doing = live.filter((item) => !isStale(item)).sort((left, right) => answerFirst(left) - answerFirst(right) || movedAt(right) - movedAt(left)).map(withoutOpen)
  const stale = live.filter(isStale).sort((left, right) => movedAt(left) - movedAt(right)).map(withoutOpen)
  const done = items.filter((item) => item.state === 'done' && now - item.doneAt < RECENT_DONE_MS).sort((left, right) => right.doneAt - left.doneAt).slice(0, RECENT_DONE_MAX).map(withoutOpen)
  return { doing, done, stale, counts: { doing: doing.length } }
}
// 거르는 데만 쓴 칸(open)을 뺀다
const withoutOpen = ({ open: _open, ...item }: WorkItem & { open: boolean }): WorkItem => item

// 폰(모바일 브리지 snapshot.work)에 싣는 작업 목록 — 맥 [작업] 팝업과 같은 workList 결과에서 폰에 필요 없는 칸(html 경로)만 뺀다.
// agents 는 묶인 pane id(문자열)만. boardUp · boardError 는 createWorkPeek 가 붙인다(현황판을 못 띄웠으면 false + 이유 한 줄)
export type MobileWorkItem = Omit<WorkItem, 'html' | 'agents' | 'reasonSent'> & { agents: string[] }
// stale(멈춘 일)은 3단계에 더한 칸 — 옛 폰은 모르는 칸이라 버린다
export type MobileWork = { boardUp: boolean; boardError: string | null; doing: MobileWorkItem[]; done: MobileWorkItem[]; stale: MobileWorkItem[] }
// 폰 카드 둘째 줄 — 계획서 본문 한 줄 그대로면 길고 어수선해서 다듬는다: 앞의 "(누가 · 날짜 시각)" 머리 · 강조 표시(** · `)를 빼고
// 공백을 한 칸으로, PHONE_LINE_MAX 자를 넘으면 자르고 … (맥 [작업] 은 그대로)
export const PHONE_LINE_MAX = 80
export function phoneLine(line: string): string {
  const clean = line
    .replace(/^\s*\([^()]*\d{4}-\d{2}-\d{2}[^()]*\)\s*/, '')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = [...clean]
  return chars.length > PHONE_LINE_MAX ? `${chars.slice(0, PHONE_LINE_MAX - 1).join('').trimEnd()}…` : clean
}
const mobileItem = (item: WorkItem): MobileWorkItem => ({
  id: item.id,
  title: item.title,
  line: phoneLine(item.line),
  state: item.state,
  grade: item.grade,
  maintenance: item.maintenance,
  agents: item.agents.filter((agent): agent is string => typeof agent === 'string'),
  mtime: item.mtime,
  doneAt: item.doneAt,
  waitingFor: item.waitingFor,
  // 앱 1.3.0 부터 읽는 칸 — 옛 폰은 모르는 칸이라 버린다 · 막힌 이유는 둘째 줄처럼 다듬는다
  actionReason: item.actionReason,
  blockedReason: phoneLine(item.blockedReason),
  lastActivity: item.lastActivity,
  stage: item.stage,
  stale: item.stale,
})
export function mobileWork(cards: unknown, requests: unknown = [], now: number = Date.now()): Pick<MobileWork, 'doing' | 'done' | 'stale'> {
  const list = workList(cards, requests, now)
  return { doing: list.doing.map(mobileItem), done: list.done.map(mobileItem), stale: list.stale.map(mobileItem) }
}
// 현황판이 없을 때(못 띄움 · 못 읽음 · 앞 창 없음) — 목록은 비우고 이유가 있으면 한 줄
export const noMobileWork = (boardError: string | null = null): MobileWork => ({ boardUp: false, boardError, doing: [], done: [], stale: [] })

// 띄운 것을 확인한 뒤 이만큼은 ensure(pack status · lsof)를 다시 돌리지 않고 읽기만 한다 — 그 사이 꺼졌으면(못 읽음) 바로 다시 띄운다
export const WORK_PEEK_REUSE_MS = 30000
// 현황판을 띄우는 것이 이보다 걸리면 폰 snapshot 을 붙잡지 않는다 — '띄우는 중' 으로 먼저 답하고 끝나면 onReady 로 알린다
export const WORK_PEEK_START_WAIT_MS = 2000
// 늦게 실패한 까닭은 이만큼 그대로 준다 — 알림을 받은 폰이 바로 다시 읽을 때 또 띄우느라 알림이 돌지 않게
export const WORK_PEEK_FAILED_KEEP_MS = 10000
type WorkPeekDeps = {
  dir: () => string | null // 지금 본체(팩을 바꾸면 달라진다)
  ensure: () => Promise<{ ok: boolean; error?: string }> // 현황판을 찾거나 띄운다(맥 [작업] 과 같은 것)
  cards: () => Promise<unknown[] | null> // /api/state 의 cards — 못 읽으면 null
  requests: () => unknown
  now?: () => number
  reuseMs?: number
  startWaitMs?: number
  starting?: () => string // 띄우는 동안 폰에 보일 한 줄
}
type WorkPeekOptions = {
  launch?: boolean
  onReady?: () => void // 띄우는 중으로 먼저 답했을 때 끝나면(성공 · 실패) 한 번 — 없으면 끝까지 기다린다. 같은 함수는 한 번만 부른다
}
// 폰용 작업 목록 읽기 — 겹쳐 부르면 도는 것 하나를 같이 기다린다. 실패는 던지지 않고 boardUp:false(snapshot 전체가 실패하지 않게)
// launch:false 면 띄우지 않고 지금 떠 있는 현황판만 읽는다(주기 확인 createWorkWatch 용 — 맥 트레이처럼)
export function createWorkPeek(deps: WorkPeekDeps): (options?: WorkPeekOptions) => Promise<MobileWork> {
  const now = deps.now || (() => Date.now())
  const reuseMs = deps.reuseMs ?? WORK_PEEK_REUSE_MS
  let busy: Promise<MobileWork> | null = null
  let ensured: { dir: string | null; at: number } | null = null
  let ensuring = false // 지금 띄우는 중(카드만 읽는 중은 아니다)
  const waiting = new Set<() => void>() // 띄우는 중으로 먼저 답한 곳
  const onEnsure = new Set<() => void>() // 제한 시간을 넘겨 카드를 기다리는 곳 — 띄우기로 넘어가면 바로 부른다
  let failed: { dir: string | null; at: number; work: MobileWork } | null = null
  async function peek(): Promise<MobileWork> {
    const dir = deps.dir()
    const fresh = ensured !== null && ensured.dir === dir && now() - ensured.at < reuseMs
    let cards = fresh ? await deps.cards() : null
    if (!cards) {
      ensured = null
      ensuring = true
      for (const begin of [...onEnsure]) begin()
      const board = await deps.ensure().finally(() => {
        ensuring = false
      })
      if (!board.ok) return noMobileWork(board.error || null)
      cards = await deps.cards()
      if (cards) ensured = { dir, at: now() }
    }
    // 읽는 사이 팩을 바꿨으면 지난 팩 카드를 보내지 않는다
    if (!cards || dir !== deps.dir()) return noMobileWork()
    return { boardUp: true, boardError: null, ...mobileWork(cards, deps.requests(), now()) }
  }
  async function look(): Promise<MobileWork> {
    const dir = deps.dir()
    const cards = await deps.cards()
    if (!cards || dir !== deps.dir()) return noMobileWork()
    return { boardUp: true, boardError: null, ...mobileWork(cards, deps.requests(), now()) }
  }
  // 띄우기가 길어지면 '띄우는 중' 으로 먼저 답한다
  async function soon(reading: Promise<MobileWork>, onReady: () => void): Promise<MobileWork> {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deps.startWaitMs ?? WORK_PEEK_START_WAIT_MS)
    })
    const work = await Promise.race([reading, late])
    clearTimeout(timer)
    if (work) return work
    const starting = () => {
      waiting.add(onReady)
      return noMobileWork(deps.starting ? deps.starting() : null)
    }
    if (ensuring) return starting()
    // 아직 카드를 읽는 중 — 읽히면 그대로, 못 읽어 띄우기로 넘어가면 그때 바로 '띄우는 중'
    let begin = () => {}
    const began = new Promise<MobileWork>((resolve) => {
      begin = () => resolve(starting())
      onEnsure.add(begin)
    })
    return Promise.race([reading, began]).finally(() => onEnsure.delete(begin))
  }
  return (options) => {
    if (options && options.launch === false) return look().catch(() => noMobileWork())
    const onReady = options && options.onReady
    if (onReady && failed && failed.dir === deps.dir() && now() - failed.at < WORK_PEEK_FAILED_KEEP_MS) return Promise.resolve(failed.work)
    if (!busy) {
      const dir = deps.dir()
      failed = null
      busy = peek()
        .catch(() => noMobileWork())
        .then((work) => {
          busy = null
          if (!waiting.size) return work
          if (!work.boardUp) failed = { dir, at: now(), work }
          const told = [...waiting]
          waiting.clear()
          for (const tell of told) tell()
          return work
        })
    }
    return onReady ? soon(busy, onReady) : busy
  }
}

// ── 상세 — 계획서 md 에서 몇 줄만 ────────────────────────────────────────
const plain = (value: unknown): string => String(value || '').replace(/\*\*/g, '').replace(/`/g, '').trim()
function section(text: string, heading: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => new RegExp(`^#{2,3}\\s*${heading}\\s*$`).test(line.trim()))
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
const bullets = (lines: readonly string[]): string[] => lines.map((line) => line.trim()).filter((line) => /^(-|\d+\.)\s+/.test(line)).map((line) => plain(line.replace(/^(-|\d+\.)\s+(\[[ xX]\]\s+)?/, '')))
const field = (text: string, name: string): string => plain((text.match(new RegExp(`^\\s*-\\s*${name}:\\s*(.+)$`, 'm')) || [])[1] || '')
const isNone = (value: string): boolean => !value || /^(없음|\(확정 전\)|아직 없음|none)/i.test(value)

export type PlanDetail = {
  why: string
  decided: string[]
  progress: { checked: number; total: number; now: string }
  validation: string
  results: string[]
  next: string
  blocked: string
}

// 계획서 원문 → { why, decided, progress: { checked, total, now }, validation, results, next, blocked }
// templateLines — 코어 현황판이 알려 주는 고치지 않은 템플릿 자리 줄(plan-bind.mjs TEMPLATE_PLACEHOLDER_LINES). 이 줄은 진행 칸으로 세지 않는다
export function planDetail(text: unknown, templateLines: string[] = []): PlanDetail {
  const source = String(text || '')
  // 왜 — 개요의 "요청 사항:" 줄, 없으면 제목 아래 첫 문단(Checkpoint 전), 그것도 없으면 "한눈에 보기" 첫 문단(사람용 앞부분이 있는 계획서)
  let why = field(source, '요청 사항')
  if (!why) {
    const intro = (source.split(/^## /m)[0] ?? '').split('\n').slice(1).map((line) => line.trim()).filter((line) => line && !line.startsWith('>') && !line.startsWith('#'))
    why = plain(intro[0] || '')
  }
  if (!why) {
    // 표 줄 · 틀의 안내 글 "(…)" 은 문단이 아니다
    const overview = section(source, '한눈에 보기').map((line) => line.trim()).filter((line) => line && !/^[|>#]/.test(line) && !/^\(.*\)$/.test(line))
    why = plain(overview[0] || '')
  }
  const progressLines = section(source, 'Progress').map((line) => line.trim()).filter((line) => /^-\s+\[[ xX]\]/.test(line) && !templateLines.includes(line))
  const checked = progressLines.filter((line) => /^-\s+\[[xX]\]/.test(line)).length
  const current = progressLines.find((line) => /^-\s+\[ \]/.test(line))
  const decided = bullets(section(source, 'Decisions')).filter((line) => !isNone(line))
  const validation = bullets(section(source, 'Validation')).filter((line) => !isNone(line))
  const blocked = bullets(section(source, 'Blocked')).filter((line) => !isNone(line))
  const results = [...source.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)].map((match) => match[0]).filter((url, index, all) => all.indexOf(url) === index)
  return {
    why,
    decided,
    progress: { checked, total: progressLines.length, now: current ? plain(current.replace(/^-\s+\[ \]\s+/, '')) : '' },
    validation: validation[0] || '',
    results,
    next: bullets(section(source, 'Next'))[0] || '',
    blocked: blocked[0] || '',
  }
}

// 다이어그램 목록 파일 — 코어가 앱 언어마다 만든다(index.html 은 한국어 · 그 밖은 index.<언어>.html · athena/scripts/build-diagram-index.mjs).
// 그 언어 목록이 없으면(언어별 목록을 만들지 않는 옛 코어) index.html. exists 는 docs/diagrams 기준 파일 이름을 받는다
export function diagramIndexFile(language: string, exists: (file: string) => boolean): string {
  const localized = `index.${language}.html`
  return language !== 'ko' && /^[a-z]{2}$/.test(language) && exists(localized) ? localized : 'index.html'
}

// 폰에 작업 목록이 바뀐 것을 알리는 주기 — 맥 트레이가 현황판 /api/state 를 읽는 간격(src/main/tray.mts 15초)과 같게
export const WORK_WATCH_MS = 15000
type WorkListener = { changed(parts: string[]): void }
type WorkWatchDeps = {
  read: () => Promise<unknown> // 띄우지 않고 읽은 지금 값(작업 목록 · 사용량 · 배터리)
  parts?: string[] // 달라졌을 때 알릴 칸 — 없으면 ['work'](사용량 감시는 ['usage'] · 배터리 감시는 ['battery'] — mobile-dev)
  everyMs?: number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}
// 연결된 폰(브리지)이 있는 동안에만 목록을 주기로 읽어, 실제로 달라졌을 때만 changed ['work'] 를 보낸다.
// 요청이 바뀐 것은 맥이 이미 아니(work.mts publishRequests) 타이머 없이 바로 ['requests', 'work']
export function createWorkWatch(deps: WorkWatchDeps) {
  const everyMs = deps.everyMs ?? WORK_WATCH_MS
  const parts = deps.parts || ['work']
  const setTimer = deps.setTimer || ((run, ms) => setInterval(run, ms))
  const clearTimer = deps.clearTimer || ((timer) => clearInterval(timer as NodeJS.Timeout))
  const listeners = new Set<WorkListener>()
  let timer: unknown = null
  let last: string | null = null // 마지막으로 본 목록(null = 아직 기준 없음 — 처음 읽은 것은 알리지 않는다)
  let round = 0 // 폰이 모두 끊겼다 다시 붙으면 앞 읽기의 결과를 버린다
  let reading = false
  const notify = (parts: string[]) => {
    for (const listener of [...listeners]) {
      try {
        listener.changed(parts)
      } catch {
        // 한 기기에 못 보내도 다른 기기는 받는다
      }
    }
  }
  // quiet — 방금 알린 뒤 기준만 새로 잡는다(같은 변화를 두 번 알리지 않게)
  async function check(quiet: boolean): Promise<void> {
    if (reading) return
    reading = true
    const mine = round
    try {
      const key = JSON.stringify(await deps.read())
      if (mine !== round || !listeners.size) return
      if (!quiet && last !== null && key !== last) notify(parts)
      last = key
    } catch {
      // 못 읽은 주기는 건너뛴다
    } finally {
      reading = false
    }
  }
  return {
    add(listener: WorkListener) {
      listeners.add(listener)
      if (timer !== null) return
      last = null
      timer = setTimer(() => void check(false), everyMs)
      void check(true)
    },
    remove(listener: WorkListener) {
      listeners.delete(listener)
      if (listeners.size || timer === null) return
      clearTimer(timer)
      timer = null
      last = null
      round += 1
    },
    requestsChanged() {
      if (!listeners.size) return
      notify(['requests', 'work'])
      void check(true)
    },
    watching: () => timer !== null,
  }
}

// ── 멈춘 일 고르기(3단계 · 사용자 답 2026-12-15) — 맥 [작업] · 폰 plan.stale 이 현황판 POST /api/stale 로 보내기 전에 모양만 본다 ──
// close(Status done) · resume(아테나에 이어 가라는 한 줄) · keep(계획서에 표시 · 3일 다시 셈). 지금 멈춘 일인지는 현황판이 다시 본다
export const STALE_CHOICES = ['close', 'resume', 'keep'] as const
export type StaleChoice = { id: string; choice: (typeof STALE_CHOICES)[number] }
export const STALE_MAX = 100
// 맞지 않는 것이 하나라도 있으면 null — 일부만 보내지 않는다. id 는 plans/…md 만 · '..' 는 막는다(workDetail 과 같은 검사)
export function staleChoices(value: unknown): StaleChoice[] | null {
  if (!Array.isArray(value) || !value.length || value.length > STALE_MAX) return null
  const picked: StaleChoice[] = []
  for (const entry of value) {
    const id = entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : null
    const choice = entry && typeof entry === 'object' ? (entry as { choice?: unknown }).choice : null
    if (typeof id !== 'string' || !/^plans\/[^\0]+\.md$/.test(id) || id.split('/').includes('..')) return null
    const known = STALE_CHOICES.find((name) => name === choice)
    if (!known) return null
    picked.push({ id, choice: known })
  }
  return picked
}
