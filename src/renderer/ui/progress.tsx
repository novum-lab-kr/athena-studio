// 계획서 진행 칸을 화면 글로 — 기다리는 것 · 마지막 움직임 · 단계 한 줄 · 멈춘 일(계획서 20261214-진행-상황-보이기 3단계 · 시안 A)
// [작업] 팝업(work-pop.tsx) · 계획서 상세(plan-view.tsx)가 같이 쓴다. 낱말 · 순서 · 색은 폰(athena-app features/work/progress.ts)과 같다
import { useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { useSay } from './bridge.ts'
import type { Say } from './bridge.ts'

type WorkItem = WorkItemView
export type WaitingFor = NonNullable<WorkItem['waitingFor']>
export type StaleChoice = 'close' | 'resume' | 'keep'

const STALE_CHOICES: StaleChoice[] = ['close', 'resume', 'keep']
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

// 마지막 움직임 — 폰 agoPiece 와 같은 끊음(1분 · 1시간 · 하루) · 모르면(0) 빈 글
export function agoText(say: Say, lastActivity: number, now: number = Date.now()): string {
  if (lastActivity <= 0) return ''
  const gap = Math.max(0, now - lastActivity)
  if (gap < MINUTE) return say('time.justNow')
  if (gap < HOUR) return say('time.minutesAgo', { n: Math.floor(gap / MINUTE) })
  if (gap < DAY) return say('time.hoursAgo', { n: Math.floor(gap / HOUR) })
  return say('progress.ago.days', { count: Math.floor(gap / DAY) })
}

// 목록 둘째 줄 — 마지막 움직임 · n/m 단계만(없으면 옛 한 줄 요약). 리뷰 바퀴 · 새로 시작은 줄마다 붙이면 많아 보여 상세(ProgressHead)에만 —
// 사용자 화면 확인 2026-12-15 「줄마다 표시가 많음」 · 폰 · 현황판도 같은 모양
export function stepsText(say: Say, item: WorkItem): string {
  const steps = item.stage?.steps
  return steps && steps.total > 0 ? say('progress.steps', { checked: steps.checked, total: steps.total }) : ''
}

export function progressMeta(say: Say, item: WorkItem): string {
  const pieces = [agoText(say, item.lastActivity), stepsText(say, item)].filter(Boolean)
  return pieces.length > 0 ? pieces.join(' · ') : item.line
}

// 옛 현황판(칸 없음)은 상태에서 — 끝났으면 none · 답 대기 · 막힘은 answer · 일하는 중은 agent
export function waitOf(item: WorkItem): WaitingFor {
  if (item.waitingFor) return item.waitingFor
  if (item.state === 'wait' || item.state === 'blocked') return 'answer'
  return item.state === 'work' ? 'agent' : 'none'
}

// 기다리는 것 — 색 점 + 낱말(알약 테두리 없이 · 색은 style.css [data-wait])
export function WaitMark({ wait, big = false }: { wait: WaitingFor; big?: boolean }) {
  const say = useSay()
  return (
    <span className={big ? 'wait-mark big' : 'wait-mark'} data-wait={wait}>
      {say(`progress.wait.${wait}`)}
    </span>
  )
}

// 상세 머리 아래 한 줄 — 큰 기다리는 것 · 마지막 움직임, 다음 줄에 리뷰 점(라운드 / 상한) · 새로 시작 N번. 단계 n/m 은 상세 몸통의 큰 막대가 맡는다
export function ProgressHead({ item }: { item: WorkItem }) {
  const say = useSay()
  const wait = waitOf(item)
  const ago = agoText(say, item.lastActivity)
  const review = item.stage?.review
  const fresh = item.stage?.fresh ?? 0
  return (
    <div className="progress-head" data-wait={wait}>
      <span className="progress-rail" aria-hidden="true" />
      <div className="progress-head-main">
        <div className="progress-head-line">
          <WaitMark wait={wait} big />
          {ago !== '' && <span className="progress-ago">{`${say('progress.lastMove')} ${ago}`}</span>}
        </div>
        {(review || fresh > 0) && (
          <div className="progress-head-sub">
            {review && (
              <span className="progress-rounds" title={say('progress.review', { round: review.round, max: review.max })}>
                {say('progress.reviewName')}
                {Array.from({ length: review.max }, (_unused, index) => (
                  <i key={index} className={index < review.round ? 'on' : ''} />
                ))}
              </span>
            )}
            {fresh > 0 && <span>{say('progress.fresh', { count: fresh })}</span>}
          </div>
        )}
      </div>
    </div>
  )
}

// 멈춘 일 아이콘 — ✕ 닫기 · ↻ 이어 하기 · 시계 3일 뒤 다시(현황판 index.html STALE_ICON 과 같은 선)
const STALE_ICON: Record<StaleChoice, ReactNode> = {
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  resume: <path d="M12.5 8a4.5 4.5 0 1 1-1.3-3.2M12.5 2.8v2.5H10" />,
  keep: (
    <>
      <circle cx="8" cy="8" r="5" />
      <path d="M8 5.2V8l2 1.3" />
    </>
  ),
}
const STALE_KEY: Record<StaleChoice, string> = { close: 'C', resume: 'R', keep: 'K' }
const KEY_CHOICE: Record<string, StaleChoice> = { c: 'close', r: 'resume', k: 'keep' }
// 고른 것을 부르는 말 — 그대로는 「3일 뒤 다시」(계획서에 표시하고 3일을 다시 센다)
export const pickWord = (say: Say, choice: StaleChoice): string => say(choice === 'keep' ? 'stale.keepLater' : `stale.${choice}`)

// 줄 오른쪽 아이콘 하나(줄에 올리거나 키보드로 들어가면 보인다) — 멈춘 일 · Action required 의 Blocked 닫기가 같이 쓴다
export function PickIcon({ choice, label, pressed, onPick }: { choice: StaleChoice; label: string; pressed: boolean; onPick: () => void }) {
  return (
    <button type="button" className="wl-icon" data-choice={choice} aria-pressed={pressed} title={label} aria-label={label} onClick={onPick}>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {STALE_ICON[choice]}
      </svg>
    </button>
  )
}

// 멈춘 일 — 접힌 묶음(누르면 펼침) · 줄에 마우스를 올리거나 키보드로 들어가면(focus-within) 아이콘 셋([닫기][이어 하기][3일 뒤 다시]) ·
// 줄에서 C · R · K 로도 고른다 · 같은 것을 다시 고르면 풀린다 · 고른 것이 있으면 아래 적용 막대.
// onApply 가 없으면 적용은 막아 둔다(고르는 것만). onApply 는 성공한 id 를 돌려준다 — 그 줄의 고른 것만 지운다(실패한 줄은 고른 채로 남는다)
export function StaleSection({ items, open, onApply }: { items: WorkItem[]; open: (item: WorkItem) => void; onApply?: (choices: { id: string; choice: StaleChoice }[]) => Promise<string[]> }) {
  const say = useSay()
  const [expanded, setExpanded] = useState(false)
  const [picked, setPicked] = useState<Record<string, StaleChoice>>({})
  const [busy, setBusy] = useState(false)
  if (items.length === 0) return null
  const chosen = items.flatMap((item) => (item.id && picked[item.id] ? [{ id: item.id, choice: picked[item.id] as StaleChoice }] : []))
  const pick = (id: string, choice: StaleChoice): void => setPicked((current) => (current[id] === choice ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)) : { ...current, [id]: choice }))
  const apply = async (): Promise<void> => {
    if (!onApply || busy || chosen.length === 0) return
    setBusy(true)
    try {
      const done = await onApply(chosen)
      setPicked((before) => Object.fromEntries(Object.entries(before).filter(([id]) => !done.includes(id))))
    } finally {
      setBusy(false)
    }
  }
  const onKey = (item: WorkItem) => (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || !item.id) return
    if (event.key === 'Enter') return open(item)
    const choice = KEY_CHOICE[event.key.toLowerCase()]
    if (!choice || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    pick(item.id, choice)
  }
  const counts = STALE_CHOICES.map((choice) => ({ choice, count: chosen.filter((entry) => entry.choice === choice).length })).filter((entry) => entry.count > 0)
  return (
    <section className="wl-sec wl-stale">
      <button className="wl-fold" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {say('stale.title')}
        <span className="wl-count">{String(items.length)}</span>
        <span className="wl-fold-note">{say('stale.note')}</span>
        <span className="wl-chev" aria-hidden="true">
          ›
        </span>
      </button>
      {expanded &&
        items.map((item, index) => {
          const choice = item.id ? picked[item.id] : undefined
          return (
            <div key={item.id ?? index} className="wl-row wl-pick-row" data-tone="none" data-pick={choice || ''} tabIndex={0} aria-label={item.title} aria-keyshortcuts="C R K" onKeyDown={onKey(item)}>
              <button className="wl-main" type="button" tabIndex={-1} onClick={() => open(item)}>
                <span className="wl-title">{item.title}</span>
                <span className="wl-meta">
                  {progressMeta(say, item)}
                  {choice && <b className="wl-picked">{` · ${pickWord(say, choice)}`}</b>}
                </span>
              </button>
              <span className="wl-acts" role="group" aria-label={item.title}>
                {STALE_CHOICES.map((option) => (
                  <PickIcon key={option} choice={option} label={`${pickWord(say, option)} (${STALE_KEY[option]})`} pressed={choice === option} onPick={() => item.id && pick(item.id, option)} />
                ))}
              </span>
            </div>
          )
        })}
      {expanded && chosen.length > 0 && (
        <div className="wl-applybar">
          <span>{counts.map((entry) => `${pickWord(say, entry.choice)} ${entry.count}`).join(' · ')}</span>
          <button className="wl-primary" type="button" disabled={!onApply || busy} onClick={apply}>
            {say('stale.applyNow')}
          </button>
        </div>
      )}
    </section>
  )
}
