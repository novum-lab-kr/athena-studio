// 탭 줄 팝업 껍데기 — [작업](요청 수 점 · 열기 · 닫기 · 작업 상세) · 현황판 페이지 메뉴 · ⚙ 설정 · 답 전달 알림 · 이벤트 묶기(initWork)
// renderer.js 에서 옮김(R3d · 계획서 "R3 나누기") — 이름 · 동작 그대로, 타입만. 몸통은 React(ui/work-pop.tsx · ui/settings-pop.tsx)
import { $, el, say, showToast, state } from './core.ts'
import { modalOpen, packDialog, packLabel, packs } from './pack-dialogs.ts'
import { welcomeShown } from './pack-switch.ts'
import { backPaneDetail, closePaneDetail, detailPane, goToPane, openRequest, paneLive, setPaneBound, syncDetailButtons } from './detail.ts'
import { browserOpen, hideBrowserView, placeBrowserView } from './browser.ts'
import { StudioUi } from './ui/index.ts'

// ── [작업] 팝업 · 현황판 페이지 메뉴 ────────────────────────────
// 칸반 대신 탭 줄 [작업] — 나를 기다리는 것(사람에게 묻는 요청) · 진행 중 · 최근 끝난 것. 작업을 누르면 상세, 질문을 누르면 앱 안에서 바로 답한다.
// 요청 수는 main 이 요청 폴더를 보다가 바뀔 때 알린다(onWorkRequests) · 목록 전체는 팝업을 열 때 읽는다(현황판을 띄운다)
export let workRequests: WorkRequestsState = { supported: false, requests: [] }
let workData: WorkView | null = null // 마지막으로 읽은 목록(workGet) — 툴팁 숫자 · 팝업 몸통

function renderWorkTab(): void {
  // 숫자는 두지 않는다(사용자) — 있다는 것만 점으로, 수는 툴팁에. 점 · 강조는 열린 요청만(그대로) · 툴팁 수는 팝업 머리 숫자와 같게(Action required = 요청 + 막힌 계획서)
  const asking = workRequests.requests.some((request) => request.state === 'open')
  $('work-ask').hidden = !asking
  $('work-tab').classList.toggle('asking', asking)
  const { doing, waiting } = StudioUi.work.counts(workData, workRequests.requests)
  $('work-tab').dataset.tip = say('work.tip', { doing, waiting })
}

// 탭 줄 버튼 아래에 붙인다 — 오른쪽 끝을 버튼 오른쪽에 맞춘다. 옆 칸(.side — [작업])은 탭 줄 바로 아래 · 창 오른쪽 끝에(높이는 CSS 가 바닥까지)
function placeUnder(pop: HTMLElement, button: HTMLElement): void {
  if (pop.classList.contains('side')) {
    const bar = document.querySelector('.tabbar') ?? button
    pop.style.top = `${Math.round(bar.getBoundingClientRect().bottom)}px`
    pop.style.right = '0px'
    return
  }
  const rect = button.getBoundingClientRect()
  pop.style.top = `${Math.round(rect.bottom + 6)}px`
  pop.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`
}

let popBefore: Element | null = null
// 팝업이 떠 있는 동안 — 옆 브라우저는 네이티브 뷰라 z-index 로 못 이기니 잠깐 뗀다(browser.ts placeBrowserView 도 이 동안 붙이지 않는다)
export const popOpen = (): boolean => !$('work-pop').hidden || !$('board-menu').hidden || !$('settings-pop').hidden
function syncPopBrowser(): void {
  if (!browserOpen) return
  if (popOpen()) hideBrowserView()
  else placeBrowserView() // 대화상자가 떠 있으면 placeBrowserView 가 붙이지 않는다(닫힐 때 syncModal 이 붙인다)
}
// 팝업만 닫는다 — 브라우저는 건드리지 않는다(팝업 → 팝업 · 팝업 → 대화상자로 넘어갈 때 번쩍이지 않게)
function hidePops(): void {
  for (const [pop, button] of [['work-pop', 'work-tab'], ['board-menu', 'board-tab'], ['settings-pop', 'settings-tab']] as [string, string][]) {
    if ($(pop).hidden) continue
    $(pop).hidden = true
    if (pop === 'settings-pop') StudioUi.settings.close() // React 몸통을 내린다(다음에 열 때 읽는 중부터)
    if (pop === 'work-pop') StudioUi.work.close()
    $(button).setAttribute('aria-expanded', 'false')
    $(button).classList.remove('active')
  }
  if (popBefore instanceof HTMLElement && popBefore.isConnected) popBefore.focus({ preventScroll: true })
  popBefore = null
}
export function closePops(): void {
  hidePops()
  syncPopBrowser()
}
function openPop(pop: string, button: string): void {
  hidePops()
  popBefore = document.activeElement
  placeUnder($(pop), $(button))
  $(pop).hidden = false
  $(button).setAttribute('aria-expanded', 'true')
  $(button).classList.add('active')
  syncPopBrowser()
}

// 몸통(work-pop-body)은 React(ui/work-pop.tsx) — 여기는 머리줄 팩 이름(「작업 globex ✕」)과 그릴 값 넘기기만
function renderWorkPop(): void {
  $('work-pop-title').textContent = (packs.current && packLabel(packs.current)) || ''
  StudioUi.work.setWork(workData, workData ? workData.requests : workRequests.requests, (workData ? workData.requestsError : workRequests.error) || null)
}

async function toggleWorkPop(): Promise<void> {
  if (!$('work-pop').hidden) return closePops()
  if (!state || !state.valid || welcomeShown()) return
  openPop('work-pop', 'work-tab')
  renderWorkPop()
  StudioUi.work.open($('work-pop-body'), { openRequest, openWorkDetail, applyStale, closeBlocked })
  const first = $('work-pop-body').querySelector('button')
  if (first) first.focus({ preventScroll: true })
  workData = await studio.workGet()
  if ($('work-pop').hidden) return renderWorkTab()
  if (workData && Array.isArray(workData.requests)) workRequests = { supported: workData.supported, requests: workData.requests, error: workData.requestsError }
  renderWorkTab()
  renderWorkPop()
}

function toggleBoardMenu(): void {
  if (!$('board-menu').hidden) return closePops()
  if (!state || !state.valid || welcomeShown()) return
  openPop('board-menu', 'board-tab')
  $('board-menu').querySelector('button')!.focus({ preventScroll: true })
}

// 멈춘 일 고르기 — 닫기(Status done) · 이어 하기(아테나에 한 줄) · 그대로(계획서에 표시 · 3일 다시 셈)를 현황판 /api/stale 로(현황판 · 폰과 같은 길).
// 돌려주는 것 = 성공한 계획서 id(그 줄만 고른 것을 지운다) · 끝나면 [작업] 을 다시 읽는다
// 한 번에 STALE_MAX(100)개까지 받으니 나눠 보낸다 — 한 묶음을 못 보내면 그 묶음과 남은 것은 모두 실패로 센다
const STALE_BATCH = 100
async function applyStale(choices: StaleChoiceView[]): Promise<string[]> {
  const results: { id: string; ok: boolean; error?: string }[] = []
  for (let start = 0; start < choices.length; start += STALE_BATCH) {
    const reply = await studio.staleApply(choices.slice(start, start + STALE_BATCH))
    if (!reply.results) {
      results.push(...choices.slice(start).map((choice) => ({ id: choice.id, ok: false, error: reply.error || '' })))
      break
    }
    results.push(...reply.results)
  }
  const done = results.filter((entry) => entry.ok).map((entry) => entry.id)
  const failed = results.filter((entry) => !entry.ok)
  if (failed.length) showToast(say('stale.failed', { count: failed.length, error: failed[0]?.error || '' }))
  else showToast(say('stale.applied', { count: done.length }), 'info')
  workData = await studio.workGet()
  renderWorkTab()
  renderWorkPop()
  return done
}

// Action required 의 Blocked 줄 ✕ — 앱 안 확인 팝업(packDialog)을 [작업] 팝업 위에 띄우고 [닫기] 면 멈춘 일 [닫기] 와 같은 길(applyStale close · 같은 결과 알림)
async function closeBlocked(item: WorkItemView): Promise<void> {
  if (!item.id) return
  const answer = await packDialog({ title: say('work.closeBlockedAsk', { title: item.title }), small: true, actions: [{ label: say('common.cancel'), value: null }, { label: say('stale.close'), value: 'close', kind: 'danger' }] })
  if (answer === 'close') await applyStale([{ id: item.id, choice: 'close' }])
}

// 작업 상세 — 계획서 화면 하나(몸통은 React ui/plan-view.tsx · 껍데기는 packDialog). md 원문 · 결정 콘솔 · pane 으로 가기는 그 안의 아이콘 버튼
async function openWorkDetail(item: WorkItemView): Promise<void> {
  // 조회를 기다리는 동안 팝업을 둔다 — 브라우저를 뗀 채로 유지(팝업 · 대화상자 어느 쪽도 없는 틈이 생기면 크기 감시가 다시 붙인다)
  const detail = await studio.workDetail(item.id as string)
  const pane = item.agents.find(paneLive)
  const body = el('div', 'plan-view-root')
  StudioUi.planView.open(body, { id: item.id as string, state: item.state, detail, showConsole: Boolean(item.html), showPane: Boolean(pane), item })
  hidePops() // 대화상자를 여는 같은 동기 구간에서 팝업을 내린다 — 대화상자가 바로 브라우저를 뗀다(닫히면 syncModal 이 붙인다)
  const choice = await packDialog({ title: item.title, body: [body], close: true })
  StudioUi.planView.close()
  if (choice === 'plan') studio.workOpenPlan(item.id as string, null)
  else if (choice === 'console') studio.workOpenPlan(item.id as string, item.html)
  else if (choice === 'pane') goToPane(pane)
}

// ── ⚙ 설정 팝업 — 이 창 팩의 레포별 PR 자동 리뷰 · 머지 + 앱 업데이트 ─────────────────────
// 몸통(settings-pop-body)은 React(ui/settings-pop.tsx) — 여기는 껍데기(열기 · 닫기 · 머리줄 팩 이름)와 ⚙ 의 업데이트 점만
function applyAppUpdate(next: AppUpdateView | null): void {
  $('settings-tab').classList.toggle('has-update', Boolean(next && (next.state === 'behind' || next.phase === 'ready')))
  StudioUi.settings.setAppUpdate(next || null)
}

function toggleSettingsPop(): void {
  if (!$('settings-pop').hidden) return closePops()
  if (!state || !state.valid || welcomeShown()) return
  openPop('settings-pop', 'settings-tab')
  $('settings-pop-pack').textContent = (packs.current && packLabel(packs.current)) || ''
  StudioUi.settings.open($('settings-pop-body'))
}

// 답은 저장했지만 pane 에 못 넣은 이유마다 문구
const SAVED_TEXT: Record<NonNullable<WorkAnswerReply['reason']>, string> = { 'no-pane': 'work.savedNoPane', 'prompt-open': 'work.savedPromptOpen', 'unconfirmed': 'work.savedUnconfirmed' }

export function reportDelivery(result: WorkAnswerReply | null | undefined): void {
  if (!result || !result.ok) return showToast(say('work.answerFailed', { message: (result && result.message) || '' }))
  if (result.delivered) return showToast(say('work.sent'), 'success')
  showToast(say(SAVED_TEXT[result.reason || 'no-pane']), 'info')
}

export function initWork(): void {
  $('work-tab').addEventListener('click', toggleWorkPop)
  $('board-tab').addEventListener('click', toggleBoardMenu)
  $('settings-tab').addEventListener('click', toggleSettingsPop)
  studio.onAppUpdate(applyAppUpdate)
  studio.appUpdateStatus().then((next) => next && !next.error && applyAppUpdate(next))
  for (const item of document.querySelectorAll<HTMLElement>('#board-menu [data-section]')) {
    item.addEventListener('click', () => {
      closePops()
      studio.openBoardSection(item.dataset.section as string)
    })
  }
  $('diagrams-open').addEventListener('click', async () => {
    closePops()
    const result = await studio.openDiagrams()
    if (result && result.ok) return
    showToast(result && result.error === 'missing' ? say('board.diagramsMissing') : say('board.diagramsFailed', { message: (result && result.message) || '' }))
  })
  $('work-pop-close').addEventListener('click', () => closePops())
  $('work-pop-pages').addEventListener('click', () => {
    closePops()
    openPop('board-menu', 'board-tab')
  })
  // 바깥을 누르거나 Esc — 닫는다(대화상자가 떠 있으면 대화상자가 Esc 를 먼저 받는다).
  // 팝업 위에 띄운 대화상자(Blocked 닫기 확인)를 누르거나 Esc 로 닫을 때는 팝업을 그대로 둔다
  document.addEventListener('mousedown', (event) => {
    if (modalOpen()) return
    if ((event.target as Element).closest('#work-pop, #board-menu, #settings-pop, #work-tab, #board-tab, #settings-tab')) return
    closePops()
  })
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || modalOpen()) return
    if (event.key === 'Escape' && (!$('work-pop').hidden || !$('board-menu').hidden || !$('settings-pop').hidden)) {
      event.preventDefault()
      closePops()
    }
  })
  window.addEventListener('resize', closePops)
  // pane [상세] — 바깥을 누르거나 Esc 면 닫는다(다른 팝업과 같은 관례). 아이콘을 다시 눌러도 닫힌다
  document.addEventListener('mousedown', (event) => {
    if (detailPane === null || (event.target as Element).closest('#pane-detail, .pane-detail-btn')) return
    closePaneDetail()
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || detailPane === null) return
    event.preventDefault()
    closePaneDetail()
  })
  $('pane-detail-close').addEventListener('click', closePaneDetail)
  $('pane-detail-back').addEventListener('click', backPaneDetail)
  studio.onPaneBound((next) => {
    setPaneBound(next && typeof next === 'object' ? next : {})
    syncDetailButtons()
  })
  studio.paneBound().then((next) => {
    setPaneBound(next && typeof next === 'object' ? next : {})
    syncDetailButtons()
  }).catch(() => {})
  studio.onWorkRequests((next) => {
    workRequests = next && Array.isArray(next.requests) ? next : { supported: false, requests: [] }
    if (workData) workData = { ...workData, requests: workRequests.requests.map((request) => ({ ...request, waited: (workData!.requests.find((known) => known.id === request.id) || {}).waited || '' })) }
    renderWorkTab()
    if (!$('work-pop').hidden) renderWorkPop()
  })
  studio.onWorkOpen((id) => {
    const request = id && workRequests.requests.find((entry) => entry.id === id)
    if (request) return openRequest(request)
    if ($('work-pop').hidden) toggleWorkPop()
  })
  studio.workRequests().then((next) => {
    if (next && Array.isArray(next.requests)) workRequests = next
    renderWorkTab()
  })
  renderWorkTab()
}

