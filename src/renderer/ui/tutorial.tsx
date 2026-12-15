// 따라하기 튜토리얼 — 화면 위 말풍선이 실제 칸 · 버튼을 차례로 짚는다(주변은 어둡게). [다음] · [건너뛰기] · Esc
// 묶음 둘 — start(처음 시작 안내 · 팩이 없는 시작 화면에서 팩 만들기 전에) · features(기능 안내 · 작업 화면에서 ? 버튼으로).
// start 는 「Athena Studio 둘러보기」([나중에] · [둘러보기])로 시작해 시작 화면의 [새 팩 만들기] · [팩 가져오기]를 짚고,
// 예시 작업 화면(tutorial-demo.tsx — 화면만 그린 가짜 팩)으로 첫 설정 · 칸마다 설명을 보여 준 뒤 시작 화면의 ? 로 끝난다. 어디서 닫든 예시 화면은 사라지고 시작 화면 그대로다.
// start 는 처음 한 번 저절로 뜨고(maybeStart — pack-switch.ts renderPackWelcome), 끝내거나 건너뛰면 localStorage 에 적어 다시 뜨지 않는다.
// features 는 저절로 뜨지 않는다. 탭 줄 ? 버튼(#tutorial-open)이 시작 화면이면 start · 작업 화면이면 features 를 처음부터. 칸(#tutorial)은 켤 때 한 번 띄워 두고 내리지 않는다
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { createStore, mountIsland, useSay, useStore } from './bridge.ts'
import { DemoScreen } from './tutorial-demo.tsx'
import type { DemoPhase } from './tutorial-demo.tsx'

export type Tour = 'start' | 'features'
// 기능 안내 키는 첫 판(0.93) 그대로 — 저절로 띄우지 않게 된 뒤에도 남겨 둔다(쓰지 않는 키지만 지우지 않는다)
const SEEN_KEYS: Record<Tour, string> = { start: 'studio.tutorialStartSeen', features: 'studio.tutorialSeen' }
// 시작 화면이 자리 잡은 뒤에 띄운다
const START_DELAY_MS = 600
// 팩 대화상자 · 진행 표시가 떠 있으면 닫힐 때까지 기다린다
const RETRY_MS = 1000
const GAP = 10
const EDGE = 8
const BUBBLE_WIDTH = 300

// 짚는 칸 — 지금 화면의 요소(index.html). 왼쪽 → 가운데 → 오른쪽 → 위 순. 문구 키는 tutorial.<id>.title · tutorial.<id>.body
// target 은 쉼표 목록이면 보이는 첫 요소(접힌 칸이면 접힌 줄을 짚는다) · ATHENA_PANE 이면 hooks.athenaPane 이 찾은 pane · null 이면 화면 가운데
// demo 가 있으면 그 단계 동안 예시 작업 화면을 그 모양으로 띄운다
const ATHENA_PANE = '@athena'
type Step = { id: string; target: string | null; demo?: DemoPhase }
const FEATURE_STEPS: Step[] = [
  { id: 'packs', target: '#pack-rail' },
  { id: 'spaces', target: '#spaces' },
  { id: 'tabs', target: '#studio-tabs' },
  { id: 'athena', target: ATHENA_PANE },
  { id: 'pane', target: '.pane-head' },
  { id: 'monitor', target: '#dock' },
  { id: 'explorer', target: '#side-panel, #side-rail' },
  { id: 'work', target: '#work-tab' },
  { id: 'board', target: '#board-tab' },
  { id: 'diagrams', target: '#diagrams-open' },
  { id: 'servers', target: '#servers-open' },
  { id: 'browser', target: '#browser-toggle' },
  { id: 'settings', target: '#settings-tab' },
  { id: 'again', target: '#tutorial-open' },
]
// 예시 화면에서 짚을 칸 — 진짜 칸의 id 대신 예시 화면 안의 클래스(위 아이콘 줄은 진짜 버튼 그대로)
const DEMO = '.tutorial-demo'
const DEMO_TARGETS: Record<string, string> = {
  packs: `${DEMO} .pack-rail`,
  spaces: `${DEMO} .spaces`,
  tabs: `${DEMO} .studio-tabs`,
  athena: `${DEMO} .tutorial-demo-athena`,
  pane: `${DEMO} .pane-head`,
  monitor: `${DEMO} .dock`,
  explorer: `${DEMO} .side-panel`,
}
// 처음 시작 안내 — 묻기 → 시작 화면의 실제 버튼(ui/pack-welcome.tsx) → 예시 화면에서 첫 설정 · 칸마다(다시 보기 빼고) → 시작 화면으로 돌아와 ? 다시 보기. 문구 키는 tutorial.start.<id>.*
const WELCOME_ACTION = '#pack-welcome .pack-welcome-action'
const START_STEPS: Step[] = [
  { id: 'start.pack', target: null },
  { id: 'start.new', target: `${WELCOME_ACTION}:nth-of-type(1)` },
  { id: 'start.import', target: `${WELCOME_ACTION}:nth-of-type(2)` },
  { id: 'start.setup', target: DEMO_TARGETS.athena!, demo: 'setup' },
  ...FEATURE_STEPS.filter((step) => step.id !== 'again').map((step) => ({ id: step.id, target: DEMO_TARGETS[step.id] ?? step.target, demo: 'work' as const })),
  { id: 'again', target: '#tutorial-open' },
]

const TOURS: Record<Tour, Step[]> = { start: START_STEPS, features: FEATURE_STEPS }

// 지금 묶음 · 단계(null = 닫힘)
type Position = { tour: Tour; index: number }
const current = createStore<Position | null>(null)
let waiting: number | null = null
// 화면 쪽 손잡이(main.ts) — 옆 브라우저(네이티브 뷰)는 덮개로 가릴 수 없어 떠 있는 동안 떼고 닫히면 다시 붙인다(browser.ts) ·
// athenaPane 은 아테나 pane 이 있는 작업 공간 · 탭으로 옮기고 그 pane 요소를 준다(없으면 null)
type Hooks = { hide: () => void; place: () => void; athenaPane: () => Promise<HTMLElement | null> }
let hooks: Hooks | null = null
// 튜토리얼을 열기 전 포커스 — 닫을 때 돌려준다
let focusBefore: HTMLElement | null = null

export function isOpen(): boolean {
  return current.get() !== null
}

function readSeen(tour: Tour): boolean {
  try {
    return localStorage.getItem(SEEN_KEYS[tour]) === '1'
  } catch {
    return false
  }
}

function markSeen(tour: Tour): void {
  try {
    localStorage.setItem(SEEN_KEYS[tour], '1')
  } catch {
    // 기억하지 못해도 이번에는 닫는다
  }
}

// 켤 때 한 번 — 칸(#tutorial)에 띄운다
export function mount(box: HTMLElement, next: Hooks): void {
  hooks = next
  mountIsland(box, <Tutorial />)
}

function open(tour: Tour): void {
  if (!isOpen()) focusBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null
  wentBack = false
  current.set({ tour, index: 0 })
  hooks?.hide()
}

// ? 버튼 — 그 화면의 묶음을 처음부터
export function start(tour: Tour): void {
  cancelPending()
  open(tour)
}

// 화면이 바뀔 때마다 부른다(시작 화면 · 작업 화면) — 그 묶음을 본 적이 없을 때만 한 번 띄운다.
// ready 는 예약이 실행될 때 다시 본다(그사이 화면이 바뀌었으면 띄우지 않는다). 다른 묶음 예약이 걸려 있으면 바꾼다
let waitingTour: Tour | null = null
export function maybeStart(tour: Tour, ready: () => boolean): void {
  if (readSeen(tour) || isOpen() || (waiting !== null && waitingTour === tour)) return
  cancelPending()
  waitingTour = tour
  const later = (delay: number) => {
    waiting = setTimeout(() => {
      waiting = null
      waitingTour = null
      if (readSeen(tour) || isOpen() || !ready()) return
      if (packDialogOpen()) {
        waitingTour = tour
        return later(RETRY_MS)
      }
      open(tour)
    }, delay)
  }
  later(START_DELAY_MS)
}

// 그 묶음이 떠 있으면 닫는다 — 시작 안내 중에 팩을 만들거나 골라 시작 화면이 닫힐 때(본 것으로 친다)
export function stop(tour: Tour): void {
  if (current.get()?.tour === tour) close()
}

// 작업 화면이 꺼지면(시작 화면 · 팩 없음) 아직 뜨지 않은 예약을 거둔다
export function cancelPending(): void {
  if (waiting !== null) clearTimeout(waiting)
  waiting = null
  waitingTour = null
}

function close(): void {
  const position = current.get()
  if (position) markSeen(position.tour)
  current.set(null)
  hooks?.place()
  if (focusBefore?.isConnected) focusBefore.focus()
  focusBefore = null
}

function packDialogOpen(): boolean {
  return document.querySelector('.pack-overlay:not([hidden])') !== null
}

type Rect = { top: number; left: number; width: number; height: number }

function targetRect(nodes: Iterable<HTMLElement>): Rect | null {
  for (const node of nodes) {
    const rect = node.getBoundingClientRect()
    if (rect.width >= 1 && rect.height >= 1) return { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
  }
  return null
}

// 말풍선 자리 — 짚은 칸 아래 → 위 → 오른쪽 → 왼쪽 → 칸 안쪽 위(큰 칸이면) 순, 화면 밖으로 나가지 않게 당긴다. 짚을 칸이 없으면 가운데
function bubblePlace(rect: Rect | null, bubble: { width: number; height: number }): { top: number; left: number } {
  const maxLeft = innerWidth - bubble.width - EDGE
  const maxTop = innerHeight - bubble.height - EDGE
  if (!rect) return { top: Math.max(EDGE, maxTop / 2), left: Math.max(EDGE, maxLeft / 2) }
  const left = Math.max(EDGE, Math.min(rect.left + rect.width / 2 - bubble.width / 2, maxLeft))
  const below = rect.top + rect.height + GAP
  if (below <= maxTop) return { top: below, left }
  const above = rect.top - GAP - bubble.height
  if (above >= EDGE) return { top: above, left }
  // 세로로 긴 칸(왼쪽 작업 공간) — 칸 오른쪽에
  const top = Math.max(EDGE, Math.min(rect.top + GAP * 2, maxTop))
  const right = rect.left + rect.width + GAP
  if (right <= maxLeft) return { top, left: right }
  // 오른쪽 세로 칸(Explorer) — 칸 왼쪽에
  const leftSide = rect.left - GAP - bubble.width
  if (leftSide >= EDGE) return { top, left: leftSide }
  // 화면 대부분을 차지하는 칸(아테나 pane) — 칸 안쪽 오른쪽 위에 띄운다(터미널 글은 왼쪽부터 차서 덜 가린다)
  const inside = rect.left + rect.width - GAP * 2 - bubble.width
  return { top, left: Math.max(EDGE, Math.min(inside, maxLeft)) }
}

function Tutorial() {
  const say = useSay()
  const position = useStore(current)
  const steps = position ? TOURS[position.tour] : []
  const index = position ? position.index : -1
  const step = steps[index]
  const [rect, setRect] = useState<Rect | null>(null)
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const demo = step?.demo ?? null

  // 예시 작업 화면이 떠 있는 동안 — 시작 화면에서 흐린 위 아이콘 줄을 또렷하게 · 숨은 서버 버튼도 보이게(style.css body.tutorial-demo-on).
  // 짚은 칸을 재기 전에 바꿔야 해서 layout effect 로, 재는 effect 보다 먼저 둔다
  useLayoutEffect(() => {
    document.body.classList.toggle('tutorial-demo-on', demo !== null)
  }, [demo])

  // 짚은 칸 자리 — 창 크기가 바뀌면 다시. 아테나 단계는 그 pane 으로 옮긴 뒤(탭이 바뀌면 배치가 늦게 와서 보일 때까지 다시 잰다) · 아테나 pane 이 없으면 건너뛴다
  useLayoutEffect(() => {
    if (!step) return
    let alive = true
    const selector = step.target
    let nodes: () => Iterable<HTMLElement> = () => (selector ? document.querySelectorAll<HTMLElement>(selector) : [])
    const measure = () => setRect(targetRect(nodes()))
    // 다른 탭으로 옮긴 pane 은 데몬 상태가 와야 배치된다 — 크기가 생기거나 바뀔 때마다 다시 잰다
    let watch: ResizeObserver | null = null
    if (selector === ATHENA_PANE) {
      setRect(null)
      hooks?.athenaPane().then((pane) => {
        if (!alive) return
        if (!pane) return wentBack ? prev() : next()
        nodes = () => [pane]
        nextRef.current?.focus() // pane 으로 옮기며 터미널에 간 포커스를 말풍선으로
        measure()
        watch = new ResizeObserver(measure)
        watch.observe(pane)
      })
    } else measure()
    addEventListener('resize', measure)
    return () => {
      alive = false
      watch?.disconnect()
      removeEventListener('resize', measure)
    }
  }, [step])

  useLayoutEffect(() => {
    const bubble = bubbleRef.current
    if (!step || !bubble) return
    setPlace(bubblePlace(rect, { width: bubble.offsetWidth, height: bubble.offsetHeight }))
  }, [step, rect, say])

  useEffect(() => {
    if (!step) return
    nextRef.current?.focus()
    // 터미널(xterm)이 키를 먹기 전에 — Esc 는 건너뛰기, Enter 는 [다음](포커스가 버튼 밖으로 나갔을 때도).
    // 한글 조합 중 · 팩 대화상자가 위에 떠 있으면 손대지 않고, 말풍선 버튼에 포커스가 있으면 Enter 는 그 버튼이 받는다
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || packDialogOpen()) return
      const bubble = bubbleRef.current
      // Tab · Shift+Tab 은 말풍선 버튼 안에서만 돈다 — 뒤쪽 화면 버튼으로 빠지지 않게
      if (event.key === 'Tab' && bubble) {
        const buttons = [...bubble.querySelectorAll<HTMLButtonElement>('button')]
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const move = event.shiftKey ? -1 : 1
        const to = at < 0 ? 0 : (at + move + buttons.length) % buttons.length
        buttons[to]?.focus()
        event.preventDefault()
        event.stopPropagation()
        return
      }
      if (event.key === 'Enter' && bubble?.contains(document.activeElement)) return
      if (event.key === 'Escape') close()
      else if (event.key === 'Enter' || event.key === 'ArrowRight') next()
      else if (event.key === 'ArrowLeft') prev()
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [step])

  if (!step) return null
  const last = index === steps.length - 1
  const spot: CSSProperties | undefined = rect ? { top: rect.top - 3, left: rect.left - 3, width: rect.width + 6, height: rect.height + 6 } : undefined
  const bubbleStyle: CSSProperties = place ? { top: place.top, left: place.left, width: BUBBLE_WIDTH } : { visibility: 'hidden', width: BUBBLE_WIDTH }
  const demoBox = demo ? document.getElementById('tutorial-demo') : null
  // 첫 단계(처음이세요?)는 묻는 말풍선 — [다음] 대신 [둘러보기] · [건너뛰기] 대신 [나중에](닫고 다시 안 띄움 · ? 버튼으로 언제든)
  const asking = step.id === 'start.pack'
  const nextLabel = asking ? 'tutorial.start.tour' : 'tutorial.next'
  const skipLabel = asking ? 'common.later' : 'tutorial.skip'
  return (
    <div className="tutorial" role="dialog" aria-modal="true" aria-labelledby="tutorial-title">
      {demo && demoBox ? createPortal(<DemoScreen say={say} phase={demo} />, demoBox) : null}
      {spot ? <div className="tutorial-spot" style={spot} /> : <div className="tutorial-dim" />}
      <div ref={bubbleRef} className="tutorial-bubble" style={bubbleStyle}>
        <div className="tutorial-head">
          <span id="tutorial-title" className="tutorial-title">
            {say(`tutorial.${step.id}.title`)}
          </span>
          <span className="tutorial-count">{say('tutorial.step', { n: index + 1, total: steps.length })}</span>
        </div>
        <div className="tutorial-body">
          {sentences(say(`tutorial.${step.id}.body`)).map((sentence, at) => (
            <p key={at}>{sentence}</p>
          ))}
        </div>
        <div className="tutorial-foot">
          {last ? (
            <span />
          ) : (
            <button className="tutorial-skip" type="button" onClick={close}>
              {say(skipLabel)}
            </button>
          )}
          <span className="tutorial-nav">
            {index > 0 ? (
              <button className="tutorial-prev" type="button" onClick={prev}>
                {say('tutorial.prev')}
              </button>
            ) : null}
            <button ref={nextRef} className="tutorial-next" type="button" onClick={next}>
              {say(last ? 'common.close' : nextLabel)}
            </button>
          </span>
        </div>
      </div>
    </div>
  )
}

// 본문을 문장마다 한 줄로 — 마침표 · 물음표 뒤에서 끊는다(ko · en 은 뒤에 공백이 있을 때만, ja · zh 는 「。」 뒤에서)
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?](?=\s))\s+|(?<=[。！？])/).filter((part) => part.trim() !== '')
}

// 마지막으로 움직인 방향 — 아테나 pane 이 없어 건너뛰는 단계가 뒤로 갈 때는 더 뒤로 가야 한다
let wentBack = false

// 앞 단계로 — 화면 상태(예시 화면 · 짚는 칸)는 단계에서 정해지니 번호만 줄이면 되돌아간다
function prev(): void {
  const position = current.get()
  if (!position || position.index === 0) return
  wentBack = true
  current.set({ tour: position.tour, index: position.index - 1 })
}

function next(): void {
  const position = current.get()
  if (!position) return
  wentBack = false
  if (position.index >= TOURS[position.tour].length - 1) close()
  else current.set({ tour: position.tour, index: position.index + 1 })
}
