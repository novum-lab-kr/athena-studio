// [작업] 옆 칸 몸통(work-pop-body) — 조용한 목록(시안 A · 색은 줄 왼쪽 막대 + 둘째 줄 앞 짧은 글) · Action required(사람에게 묻는 요청 Question · pane 의 권한 · 고르기 창과 권한 창 알림 요청 Prompt · 막힌 계획서 Blocked + 막힌 이유) · 진행 중(마지막 움직임 순) · 최근 끝난 것 · 접힌 멈춘 일
// PR-R6. 팝업 껍데기(열기 · 닫기 · 머리줄 팩 이름 · Esc · 바깥 누르기 · 첫 버튼 포커스)와 데이터 읽기(workGet · onWorkRequests)는 바닐라 work.ts.
// 바닐라가 목록을 읽거나 요청이 바뀌면 setWork 로 넣고, 여기서는 그리기만 한다. 줄을 누르면 바닐라의 요청 답하기 · 작업 상세를 부른다
import { useState } from 'react'
import { createStore, mountIsland, useSay, useStore } from './bridge.ts'
import type { ReactNode } from 'react'
import type { Say } from './bridge.ts'
import { PickIcon, StaleSection, agoText, pickWord, progressMeta, stepsText, waitOf } from './progress.tsx'
import type { WaitingFor } from './progress.tsx'

// main 의 requestsState · workState(src/main/work.mts) — 모양은 studio-api.d.ts(WorkRequestView · WorkItemView). 줄을 누르면 바닐라(work.ts · detail.ts)가 같은 값을 받아 더 많은 칸을 읽는다
type WorkRequest = WorkRequestView
type WorkState = 'wait' | 'work' | 'blocked' | 'idle' | 'done'
type WorkItem = WorkItemView
type Tone = WaitingFor | 'done'
// Action required 줄의 이유 — 막대 · 짧은 글 색을 나눈다(Question 금 · Prompt 초록 · Blocked 빨강 · 폰 앱과 같은 뜻 · 사용자 2026-12-16)
type Reason = 'question' | 'prompt' | 'blocked'
type WorkData = { boardUp: boolean; requestsError?: string | null; doing: WorkItem[]; done: WorkItem[]; stale: WorkItem[] }

// 줄을 누르면 — 바닐라가 넘긴다(요청 답하기 대화상자 detail.ts · 작업 상세 대화상자 work.ts)
export type WorkActions = { openRequest: (request: WorkRequest) => void; openWorkDetail: (item: WorkItem) => void; applyStale: (choices: StaleChoiceView[]) => Promise<string[]>; closeBlocked: (item: WorkItem) => Promise<void> }

// data: 마지막으로 읽은 목록(workGet — 아직 없으면 null · 읽는 중) · requests: 요청 목록(목록을 읽었으면 그 요청, 아니면 onWorkRequests 의 것)
const workStore = createStore<{ data: WorkData | null; requests: WorkRequest[]; requestsError: string | null }>({ data: null, requests: [], requestsError: null })

// requestsError: 요청 목록을 읽지 못한 까닭 — 있으면 "요청 없음" 대신 실패를 보인다
export function setWork(data: WorkData | null, requests: WorkRequest[], requestsError: string | null = null): void {
  workStore.set({ data, requests, requestsError })
}

// 머리 숫자 — Action required(열린 요청 + 막힌 계획서 · 열린 요청이 있는 계획서는 요청 줄이 대신한다) · 진행 중. 탭 줄 툴팁(work.ts)도 이것으로 센다
function blockedItems(data: WorkData | null): WorkItem[] {
  return data ? data.doing.filter((item) => waitOf(item) === 'answer' && item.state !== 'wait') : []
}
export function counts(data: WorkData | null, requests: WorkRequest[]): { waiting: number; doing: number } {
  const waiting = requests.filter((request) => request.state === 'open').length + blockedItems(data).length
  const doing = data ? data.doing.filter((item) => waitOf(item) !== 'answer').length : 0
  return { waiting, doing }
}

let unmount: (() => void) | null = null

// 팝업이 열릴 때 — 열 때마다 새로 띄운다(내용은 바닐라가 마지막으로 넣은 값부터)
export function open(container: HTMLElement, actions: WorkActions): void {
  close()
  unmount = mountIsland(container, <WorkBody actions={actions} />)
}

export function close(): void {
  if (!unmount) return
  unmount()
  unmount = null
}

function WorkBody({ actions }: { actions: WorkActions }) {
  const say = useSay()
  const { data, requests, requestsError } = useStore(workStore)
  // 막힌 계획서도 사람 몫 — 요청 줄과 같은 묶음 맨 위에. 열린 요청이 있는 계획서는 요청 줄이 대신한다(같은 일을 두 줄로 보이지 않게)
  const blocked = blockedItems(data)
  const { waiting } = counts(data, requests)
  return (
    <div className="wl">
      {requestsError && <p className="work-empty">{say('work.requestsError', { error: requestsError })}</p>}
      {requests.length + blocked.length > 0 && (
        <Section title={say('progress.wait.answer')} count={waiting}>
          {[
            ...requests.map((request) => {
              const blockedPlan = blockedPlanOf(data, request)
              const reason = requestReason(request, blockedPlan)
              return (
                <ListRow
                  key={request.id}
                  tone="answer"
                  reason={reason}
                  title={request.permission && !request.codexApproval ? say(`work.permission.title.${request.permissionKind || 'permission'}`, { pane: String(request.pane || '') }) : request.title}
                  lead={say(`progress.reason.${reason}`)}
                  meta={[blockedPlan?.blockedReason, requestMeta(say, request)].filter(Boolean).join(' · ')}
                  onClick={() => actions.openRequest(request)}
                />
              )
            }),
            // 줄 앞 짧은 글은 왜 들었나(Prompt · Blocked) — Blocked 면 둘째 줄 맨 앞에 막힌 이유
            // 막힌 계획서(Blocked)만 줄에 올리면 ✕ [닫기] — Question · Prompt 는 답이 먼저라 닫지 않는다(서버 applyStale 도 같은 기준)
            ...blocked.map((item, index) =>
              canCloseBlocked(item) ? (
                <BlockedRow key={item.id ?? index} item={item} close={() => actions.closeBlocked(item)} open={() => actions.openWorkDetail(item)} />
              ) : (
                <ListRow key={item.id ?? index} tone="answer" reason={reasonOf(item)} title={item.title} lead={say(`progress.reason.${reasonOf(item)}`)} meta={actionMeta(say, item)} onClick={() => actions.openWorkDetail(item)} />
              ),
            ),
          ]}
        </Section>
      )}
      {data ? <WorkLists data={data} say={say} actions={actions} /> : <p className="work-empty">{say('work.loading')}</p>}
    </div>
  )
}

// Action required 의 Blocked 줄 중 닫을 수 있는 것 — 현황판이 이유를 보낸 것만(옛 현황판 actionReason 없음이면 닫기 없음 · 폰 canCloseBlocked 와 같다)
function canCloseBlocked(item: WorkItem): boolean {
  return Boolean(item.id) && item.waitingFor === 'answer' && item.reasonSent && item.actionReason === 'blocked'
}

// Blocked 줄 — ListRow 와 같은 모양 + 줄에 올리거나 키보드로 들어가면 오른쪽 ✕(툴팁 「닫기」) · 누르면 취소선을 긋고 확인 팝업(work.ts closeBlocked) ·
// [취소] 면 취소선을 거둔다 · [닫기] 면 닫힌 뒤 다시 읽은 목록에서 줄이 빠진다
function BlockedRow({ item, close, open }: { item: WorkItem; close: () => Promise<void>; open: () => void }) {
  const say = useSay()
  const [asking, setAsking] = useState(false)
  const label = pickWord(say, 'close')
  const ask = (): void => {
    if (asking) return
    setAsking(true)
    close().finally(() => setAsking(false))
  }
  return (
    <div className="wl-row wl-pick-row" data-tone="answer" data-reason="blocked" data-pick={asking ? 'close' : ''}>
      <button className="wl-main" type="button" onClick={open}>
        <span className="wl-title">{item.title}</span>
        <span className="wl-meta">
          <b className="wl-lead">{say('progress.reason.blocked')}</b>
          {' · '}
          {actionMeta(say, item)}
        </span>
      </button>
      <span className="wl-acts" role="group" aria-label={item.title}>
        <PickIcon choice="close" label={label} pressed={asking} onPick={ask} />
      </span>
    </div>
  )
}

// 계획서 줄의 이유 — 칸이 없는 값(옛 화면 상태)이면 막힘은 blocked, 그 밖은 prompt(요청 없이 사람을 기다림 · work-model.mts 와 같은 기준)
function reasonOf(item: WorkItem): Reason {
  if (item.actionReason) return item.actionReason
  return item.state === 'blocked' ? 'blocked' : 'prompt'
}

// 막힌 이유가 있으면 이유 · 마지막 움직임 · 단계(progressMeta 의 한 줄 요약 대신 — 막힌 계획서의 한 줄 요약이 곧 막힌 이유라 두 번 보이지 않게)
function actionMeta(say: Say, item: WorkItem): string {
  if (!item.blockedReason) return progressMeta(say, item)
  return [item.blockedReason, agoText(say, item.lastActivity), stepsText(say, item)].filter(Boolean).join(' · ')
}

// 권한 창 알림 요청이 막힌 계획서(이유 Blocked)를 대신 보이는 줄이면 그 계획서 — 줄 앞은 Blocked · 둘째 줄 맨 앞은 막힌 이유(누르면 그대로 권한 요청을 연다)
function blockedPlanOf(data: WorkData | null, request: WorkRequest): WorkItem | undefined {
  if (!request.permission || !data || !request.plan) return undefined
  return data.doing.find((item) => item.id === request.plan && item.actionReason === 'blocked')
}

function requestReason(request: WorkRequest, blockedPlan: WorkItem | undefined): Reason {
  if (blockedPlan) return 'blocked'
  return request.permission ? 'prompt' : 'question'
}

function requestMeta(say: Say, request: WorkRequest): string {
  return [request.codexApproval ? String(request.pane || '') : '', request.state === 'answered' ? say('work.notDelivered') : '', request.waited ? say('work.waited', { time: request.waited }) : ''].filter(Boolean).join(' · ')
}

// 현황판이 꺼져 있으면 알림 한 줄 · 진행 중(내 답 기다림은 위 묶음으로 · 비었으면 현황판이 떠 있을 때만 "없어요") · 최근 끝난 것(있을 때만) · 멈춘 일(있을 때만 · 접힘)
function WorkLists({ data, say, actions }: { data: WorkData; say: Say; actions: WorkActions }) {
  const doing = data.doing.filter((item) => waitOf(item) !== 'answer')
  return (
    <>
      {!data.boardUp && <p className="work-empty">{say('work.boardDown')}</p>}
      <Section title={say('work.section.doing')} count={doing.length} empty={data.boardUp ? say('work.empty') : ''}>
        {doing.map((item, index) => (
          <ListRow key={item.id ?? index} tone={waitOf(item)} title={item.title} lead={say(`progress.short.${waitOf(item)}`)} meta={progressMeta(say, item)} onClick={() => actions.openWorkDetail(item)} />
        ))}
      </Section>
      {data.done.length > 0 && (
        <Section title={say('work.section.done')} count={data.done.length}>
          {data.done.map((item, index) => (
            <ListRow key={item.id ?? index} tone="done" title={item.title} meta={agoText(say, item.doneAt || item.mtime) || item.line} onClick={() => actions.openWorkDetail(item)} />
          ))}
        </Section>
      )}
      <StaleSection items={data.stale} open={actions.openWorkDetail} onApply={actions.applyStale} />
    </>
  )
}

// 한 줄 — 왼쪽 3px 막대(색 = 기다리는 것) · 제목 · 둘째 줄 [짧은 글(막대와 같은 색)] · 메타.
// 색만으로 뜻을 나르지 않게 짧은 글을 같이 둔다(사용자 결정 2026-12-15 · 시안 A 보완 1)
function ListRow({ tone, reason, title, lead = '', meta, onClick }: { tone: Tone; reason?: Reason; title: string; lead?: string; meta: string; onClick: () => void }) {
  return (
    <button className="wl-row" type="button" data-tone={tone} data-reason={reason} onClick={onClick}>
      <span className="wl-main">
        <span className="wl-title">{title}</span>
        {(lead !== '' || meta !== '') && (
          <span className="wl-meta">
            {lead !== '' && <b className="wl-lead">{lead}</b>}
            {lead !== '' && meta !== '' && ' · '}
            {meta}
          </span>
        )}
      </span>
    </button>
  )
}

// 묶음 — 제목(붙어 다님) 옆 숫자는 0 이면 숨긴다 · 줄이 없으면 빈 글(빈 글도 없으면 제목만)
function Section({ title, count, empty = '', children }: { title: string; count: number; empty?: string; children: ReactNode[] }) {
  return (
    <section className="wl-sec">
      <h3 className="wl-sec-h">
        {title}
        {count > 0 && <span className="wl-count">{String(count)}</span>}
      </h3>
      {children.length > 0 && children}
      {children.length === 0 && empty !== '' && <p className="work-empty">{empty}</p>}
    </section>
  )
}

// 작업 한 줄 — [작업] 팝업과 pane [상세](ui/pane-detail.tsx — 내가 할 일 · 맡긴 일)가 같이 쓴다
export function WorkRow({ className = '', title, meta = '', state, kindLabel = '', onClick }: { className?: string; title: string; meta?: string; state?: WorkState; kindLabel?: string; onClick: () => void }) {
  const say = useSay()
  return (
    <button className={`work-row ${className}`.trim()} type="button" onClick={onClick}>
      <span className="work-row-main">
        <span className="work-row-title">
          {kindLabel !== '' && <span className="work-kind">{kindLabel}</span>}
          {title}
        </span>
        {meta !== '' && <span className="work-row-meta">{meta}</span>}
      </span>
      {state && (
        <span className="work-state" data-state={state}>
          {say(`work.state.${state}`)}
        </span>
      )}
    </button>
  )
}
