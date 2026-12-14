// 따라하기 튜토리얼 — 화면 위 말풍선이 실제 칸 · 버튼을 차례로 짚는다(주변은 어둡게). [다음] · [건너뛰기] · Esc
// 팩에 처음 들어가면 한 번 뜨고(maybeStart — pack-switch.ts renderPackWelcome), 끝내거나 건너뛰면 localStorage 에 적어 다시 뜨지 않는다.
// 탭 줄 ? 버튼(#tutorial-open)이 start 로 언제든 다시 띄운다. 칸(#tutorial)은 켤 때 한 번 띄워 두고 내리지 않는다
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { createStore, mountIsland, useSay, useStore } from './bridge.ts'

const SEEN_KEY = 'studio.tutorialSeen'
// 시작 화면이 닫히고 작업 창 배치(모니터 펴기 · 양쪽 칸)가 자리 잡은 뒤에 띄운다
const START_DELAY_MS = 600
// 팩 대화상자 · 진행 표시가 떠 있으면 닫힐 때까지 기다린다
const RETRY_MS = 1000
const GAP = 10
const EDGE = 8
const BUBBLE_WIDTH = 300
// 다른 탭으로 옮긴 pane 이 자리 잡을 때까지 다시 재는 때(데몬 상태가 와야 배치된다)
const PANE_SETTLE_MS = [0, 80, 200, 400, 800]

// 짚는 칸 — 지금 화면의 요소(index.html). 왼쪽 → 가운데 → 오른쪽 → 위 순. 문구 키는 tutorial.<id>.title · tutorial.<id>.body
// target 은 쉼표 목록이면 보이는 첫 요소(접힌 칸이면 접힌 줄을 짚는다) · null 이면 hooks.athenaPane 이 찾은 pane
type Step = { id: string; target: string | null }
const STEPS: Step[] = [
  { id: 'packs', target: '#pack-rail' },
  { id: 'spaces', target: '#spaces' },
  { id: 'tabs', target: '#studio-tabs' },
  { id: 'athena', target: null },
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

// 지금 단계(-1 = 닫힘)
const current = createStore(-1)
let waiting: number | null = null
// 화면 쪽 손잡이(main.ts) — 옆 브라우저(네이티브 뷰)는 덮개로 가릴 수 없어 떠 있는 동안 떼고 닫히면 다시 붙인다(browser.ts) ·
// athenaPane 은 아테나 pane 이 있는 작업 공간 · 탭으로 옮기고 그 pane 요소를 준다(없으면 null)
type Hooks = { hide: () => void; place: () => void; athenaPane: () => Promise<HTMLElement | null> }
let hooks: Hooks | null = null
// 튜토리얼을 열기 전 포커스 — 닫을 때 돌려준다
let focusBefore: HTMLElement | null = null

export function isOpen(): boolean {
  return current.get() >= 0
}

function readSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return false
  }
}

function markSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, '1')
  } catch {
    // 기억하지 못해도 이번에는 닫는다
  }
}

// 켤 때 한 번 — 칸(#tutorial)에 띄운다
export function mount(box: HTMLElement, next: Hooks): void {
  hooks = next
  mountIsland(box, <Tutorial />)
}

function open(): void {
  focusBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null
  current.set(0)
  hooks?.hide()
}

export function start(): void {
  if (waiting !== null) clearTimeout(waiting)
  waiting = null
  open()
}

// 팩에 들어가 작업 창이 보일 때마다 부른다 — 본 적이 없을 때만 한 번 띄운다. ready 는 예약이 실행될 때 다시 본다(그사이 시작 화면으로 돌아갔으면 띄우지 않는다)
export function maybeStart(ready: () => boolean): void {
  if (readSeen() || current.get() >= 0 || waiting !== null) return
  const later = (delay: number) => {
    waiting = setTimeout(() => {
      waiting = null
      if (readSeen() || current.get() >= 0 || !ready()) return
      if (packDialogOpen()) return later(RETRY_MS)
      open()
    }, delay)
  }
  later(START_DELAY_MS)
}

// 작업 화면이 꺼지면(시작 화면 · 팩 없음) 아직 뜨지 않은 예약을 거둔다
export function cancelPending(): void {
  if (waiting !== null) clearTimeout(waiting)
  waiting = null
}

function close(): void {
  markSeen()
  current.set(-1)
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
  // 화면 대부분을 차지하는 칸(아테나 pane) — 칸 안쪽 위에 띄운다
  return { top, left }
}

function Tutorial() {
  const say = useSay()
  const index = useStore(current)
  const step = index >= 0 ? STEPS[index] : undefined
  const [rect, setRect] = useState<Rect | null>(null)
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)

  // 짚은 칸 자리 — 창 크기가 바뀌면 다시. 아테나 단계는 그 pane 으로 옮긴 뒤(탭이 바뀌면 배치가 늦게 와서 보일 때까지 다시 잰다) · 아테나 pane 이 없으면 건너뛴다
  useLayoutEffect(() => {
    if (!step) return
    let alive = true
    let nodes: () => Iterable<HTMLElement> = () => document.querySelectorAll<HTMLElement>(step.target as string)
    const measure = () => setRect(targetRect(nodes()))
    const timers: number[] = []
    if (step.target === null) {
      setRect(null)
      hooks?.athenaPane().then((pane) => {
        if (!alive) return
        if (!pane) return next()
        nodes = () => [pane]
        nextRef.current?.focus() // pane 으로 옮기며 터미널에 간 포커스를 말풍선으로
        for (const delay of PANE_SETTLE_MS) timers.push(setTimeout(measure, delay))
      })
    } else measure()
    addEventListener('resize', measure)
    return () => {
      alive = false
      for (const timer of timers) clearTimeout(timer)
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
      else if (event.key === 'Enter') next()
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [step])

  if (!step) return null
  const last = index === STEPS.length - 1
  const spot: CSSProperties | undefined = rect ? { top: rect.top - 3, left: rect.left - 3, width: rect.width + 6, height: rect.height + 6 } : undefined
  const bubbleStyle: CSSProperties = place ? { top: place.top, left: place.left, width: BUBBLE_WIDTH } : { visibility: 'hidden', width: BUBBLE_WIDTH }
  return (
    <div className="tutorial" role="dialog" aria-modal="true" aria-labelledby="tutorial-title">
      {spot ? <div className="tutorial-spot" style={spot} /> : <div className="tutorial-dim" />}
      <div ref={bubbleRef} className="tutorial-bubble" style={bubbleStyle}>
        <div className="tutorial-head">
          <span id="tutorial-title" className="tutorial-title">
            {say(`tutorial.${step.id}.title`)}
          </span>
          <span className="tutorial-count">{say('tutorial.step', { n: index + 1, total: STEPS.length })}</span>
        </div>
        <p className="tutorial-body">{say(`tutorial.${step.id}.body`)}</p>
        <div className="tutorial-foot">
          {last ? (
            <span />
          ) : (
            <button className="tutorial-skip" type="button" onClick={close}>
              {say('tutorial.skip')}
            </button>
          )}
          <button ref={nextRef} className="tutorial-next" type="button" onClick={next}>
            {say(last ? 'common.close' : 'tutorial.next')}
          </button>
        </div>
      </div>
    </div>
  )
}

function next(): void {
  const index = current.get()
  if (index < 0) return
  if (index >= STEPS.length - 1) close()
  else current.set(index + 1)
}
