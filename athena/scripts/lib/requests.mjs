// 사람에게 묻는 요청 — "내 판단이 필요해요" 를 상태 글자로 추측하지 않고 기록으로 남긴다(docs/requests.md)
//
//   자리: 여러 팩 구조면 팩 데이터 state/requests/<id>.json(팩마다 · 본체 링크를 늘리지 않는다), 옛 구조면 본체 .requests/
//   흐름: open → answered(사람이 답함) → delivered(에이전트가 받음 · ack) / cancelled / expired
//         대화로 답을 받았으면(answer --by chat) 에이전트가 이미 받은 것이라 바로 delivered
//         — 단 다른 pane(아테나)이 대신 대화로 답했으면(relayed) 묻던 pane 은 아직 못 봤으니 answered(그 pane 에 보내고 ack 를 기다린다)
//   쓰기는 이 모듈로만 — 폴더 잠금 + 원자 저장 + rev(고칠 때마다 +1). 답할 때 rev 를 주면 그사이 바뀐 요청에는 답하지 않는다(conflict)
//   같은 dedupeKey 로 열린(open · answered) 요청이 있으면 새로 만들지 않고 고친다
//   팩 세대가 바뀐 뒤(가져오기 --replace 등) 만든 요청에 온 답은 거절한다(stale) — 현황판 쓰기의 409 와 같은 규칙
//   pane 이 있는 요청은 그 pane 의 데몬(screen — ATHENA_STUDIO_SOCKET)도 적는다. 개발 앱 · 배포판은 요청 폴더를 같이 쓰지만 데몬이 따로라
//   pane 번호가 겹친다 — 닫힌 pane 판정은 같은 데몬의 pane 목록으로만 한다(listRequests)
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { paths } from './config.mjs'
import { logEvent } from './events.mjs'
import { PackError, takeLock } from './lock.mjs'
import { writeAtomic } from './plan-update.mjs'

export const REQUEST_FORMAT = 1
export const KINDS = ['decision', 'question']
export const STATES = ['open', 'answered', 'delivered', 'cancelled', 'expired']
const LIVE = ['open', 'answered']
// lead = 아테나(리드)가 답함 — 서버 명령 확인 요청(key server-cmd:* · server-put:*)을 리드가 승인할 때(2026-11-21 사용자 결정 · hooks/server-guard.py)
const ANSWER_BY = ['board', 'app', 'chat', 'mobile', 'lead']
const ID_PATTERN = /^r-\d{8}-\d{6}-[0-9a-f]{4}$/

export const requestsDir = (root) => {
  const where = paths(root)
  return where.mode === 'packs' ? join(where.state, 'requests') : join(root, '.requests')
}

const now = () => new Date().toISOString()
const newId = () => {
  const date = new Date()
  const two = (value) => String(value).padStart(2, '0')
  return `r-${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}-${randomBytes(2).toString('hex')}`
}

const readRequest = (dir, id) => {
  try {
    const request = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'))
    return request && request.id === id ? request : null
  } catch {
    return null
  }
}
const readAll = (dir) => {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json') && ID_PATTERN.test(name.slice(0, -5)))
    .map((name) => readRequest(dir, name.slice(0, -5)))
    .filter(Boolean)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}
const save = (dir, request) => writeAtomic(join(dir, `${request.id}.json`), `${JSON.stringify(request, null, 2)}\n`)
// 상태가 바뀔 때마다 사건 기록에도 한 줄(사람 개입 측정 — docs/events.md)
const logState = (root, request) => logEvent(root, 'request', {
  id: request.id, kind: request.kind, state: request.state, plan: request.links?.plan || null, by: request.answer?.by || null, rev: request.rev,
})

// 폴더 잠금 안에서 — 읽고 고치고 쓰기가 다른 쓰기와 섞이지 않게
const withLock = (root, work) => {
  const dir = requestsDir(root)
  mkdirSync(dir, { recursive: true })
  const release = takeLock(join(dir, '.lock'), 'request', { waitMs: 5000, message: (owner) => `요청 폴더를 다른 작업이 쥐고 있다(pid ${owner.pid})` })
  try {
    return work(dir)
  } finally {
    release()
  }
}

const mustGet = (dir, id) => {
  if (!ID_PATTERN.test(String(id || ''))) throw new PackError('usage', `요청 번호 모양이 아니다: ${id}`)
  const request = readRequest(dir, id)
  if (!request) throw new PackError('not-found', `그런 요청이 없다: ${id}`)
  return request
}

const cleanOptions = (options) => (Array.isArray(options) ? options : [])
  .filter((option) => option && String(option.label || '').trim())
  .map((option) => ({ label: String(option.label).trim(), ...(option.desc ? { desc: String(option.desc) } : {}), ...(option.recommended ? { recommended: true } : {}) }))

// 계획서 경로 — 본체 기준 논리 경로(plans/…md)로 저장한다. 본체 안의 절대 경로는 상대로 바꾼다(밖이면 그대로 — 읽을 때 resolve 가 맞게 푼다)
const logicalPlan = (root, plan) => {
  const text = String(plan || '').trim()
  if (!text) return null
  if (!isAbsolute(text)) return text
  const inside = relative(resolve(root), text)
  return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside : text
}

// pane 이 사는 데몬 — 준 값(screen) · 없으면 부른 곳의 소켓(pane 셸 · 현황판 · 앱이 넣는다) · 모르면 null(닫힌 pane 판정을 하지 않는다)
const screenOf = (input) => String(input.screen || process.env.ATHENA_STUDIO_SOCKET || '').trim() || null

// 열기 — { kind, title, body?, options?, links?: { plan, html, issue }, pane?, screen?, dedupeKey? }
export const openRequest = (root, input) => {
  const kind = String(input.kind || '')
  if (!KINDS.includes(kind)) throw new PackError('usage', `종류는 ${KINDS.join(' · ')} 중 하나다: ${kind || '(없음)'}`)
  const title = String(input.title || '').trim()
  if (!title) throw new PackError('usage', '제목(--title)이 필요하다')
  const where = paths(root)
  const fields = {
    kind,
    title,
    body: String(input.body || ''),
    options: cleanOptions(input.options),
    links: { plan: logicalPlan(root, input.links?.plan), html: input.links?.html || null, issue: input.links?.issue || null },
    pane: input.pane || null,
    screen: input.pane ? screenOf(input) : null,
  }
  const dedupeKey = String(input.dedupeKey || '').trim() || null
  return withLock(root, (dir) => {
    const same = dedupeKey ? readAll(dir).find((request) => request.dedupeKey === dedupeKey && LIVE.includes(request.state)) : null
    if (same) {
      // 답을 받은 뒤(answered) 다시 열면 새 질문이다 — 답을 지우고 open 으로
      // 옵션을 안 준 호출(CLI · 호출자 모두 "없음" 은 빈 배열)은 있던 선택지를 지우지 않는다 — 새로 주면 바꾼다
      const options = fields.options.length ? fields.options : same.options
      const updated = { ...same, ...fields, options, state: 'open', answer: null, rev: same.rev + 1, updatedAt: now() }
      save(dir, updated)
      logState(root, updated)
      return { ok: true, request: updated, reused: true }
    }
    const request = {
      format: REQUEST_FORMAT,
      id: newId(),
      ...fields,
      pack: where.packId,
      generation: where.generation,
      dedupeKey,
      state: 'open',
      rev: 1,
      createdAt: now(),
      updatedAt: now(),
      answer: null,
      deliveredAt: null,
      closedReason: null,
    }
    save(dir, request)
    logState(root, request)
    return { ok: true, request, reused: false }
  })
}

// 목록 — 기본은 열린 것(open · answered). 이때 아래 둘을 expired 로 닫는다.
// 1) 묻던 pane 이 닫힌 요청(open · answered · 종류 무관) — 기다리는 에이전트가 없고 다시 보내기도 안 된다.
//    panes = () => ({ screen, ids }) | null — 지금 데몬의 소켓과 살아 있는 pane id. 판정할 요청이 있을 때만 한 번 부른다.
//    null(화면을 못 읽음 · 데몬 꺼짐 · 시간 초과) · 다른 데몬의 pane · 데몬을 모르는 옛 요청은 닫지 않는다(모르면 남긴다)
// 2) 계획서가 없어졌거나 done 이 된 결정 콘솔. 단 질문(question)은 계획서 상태만으로 닫지 않는다 — 답 없이(open) 또는 받기 전에(answered)
//    사라지면 에이전트가 영원히 기다린다(docs/requests.md). 계획서가 done 이거나 없어도 에이전트가 ack 하거나 사람이 취소할 때까지 남는다
// 3) 답한 지 STALE_ANSWER_HOURS 가 지나도 ack 가 없는 answered — 묻던 pane 이 다른 일로 넘어가 다시 받지 않는다(2026-11-24 r-…-0112).
//    답(answer)은 파일에 그대로 남고 상태만 expired — [작업] 에서 "못 감" 으로 영원히 남지 않게(2026-11-25 추가 요청)
const STALE_ANSWER_HOURS = 24
const answeredLongAgo = (request) => {
  const at = Date.parse(request.answer?.at ?? request.updatedAt ?? '')
  return Number.isFinite(at) && Date.now() - at > STALE_ANSWER_HOURS * 3600 * 1000
}
const close = (root, dir, request, closedReason) => {
  Object.assign(request, { state: 'expired', closedReason, rev: request.rev + 1, updatedAt: now() })
  save(dir, request)
  logState(root, request)
}
const SERVER_KEY = /^server-(cmd|put):/
export const listRequests = (root, { all = false, panes = null } = {}) => withLock(root, (dir) => {
  const requests = readAll(dir)
  let live
  const liveOf = () => {
    if (live === undefined) live = (panes && panes()) || null
    return live
  }
  for (const request of requests) {
    if (!LIVE.includes(request.state)) continue
    if (request.state === 'answered' && answeredLongAgo(request)) {
      close(root, dir, request, `답한 지 ${STALE_ANSWER_HOURS}시간이 지나도 받지 않았다`)
      continue
    }
    if (request.pane && request.screen && panes) {
      const seen = liveOf()
      if (seen && seen.screen === request.screen && !seen.ids.has(request.pane)) {
        close(root, dir, request, '묻던 pane 이 닫혔다')
        continue
      }
    }
    if (!request.links?.plan) continue
    // 결정 콘솔에 묶인 decision(--html · plan-html 과 pr-auto 의 plan:<계획서> 키)만 계획서와 닫는다 — 콘솔 없는 decision 은 질문처럼 답을 기다린다
    const consoleBound = request.kind === 'decision' && (request.links?.html || request.dedupeKey?.startsWith('plan:'))
    if (!consoleBound) continue
    const planFile = resolve(root, request.links.plan)
    const text = existsSync(planFile) ? readFileSync(planFile, 'utf8') : null
    if (text !== null && !/^- Status:\s*done\b/m.test(text)) continue
    close(root, dir, request, text === null ? '계획서가 없어졌다' : '계획서가 done')
  }
  return { ok: true, requests: all ? requests : requests.filter((request) => LIVE.includes(request.state)) }
})

// 계획서에 열린 질문(권한 창 알림 perm: 은 빼고)이 없을 때만 work() 를 요청 폴더 잠금 안에서 부른다 → { asked, result }
// 질문 열기(openRequest)와 같은 잠금이라 확인하고 쓰는 사이에 질문이 끼지 못한다(현황판 Blocked [닫기] — 잠금 순서 요청 폴더 → 계획서)
export const withNoOpenQuestion = (root, plan, work) => withLock(root, (dir) => {
  const asked = readAll(dir).some((request) => request.links?.plan === plan
    && (request.state === 'open' || (request.state === 'answered' && !answeredLongAgo(request)))
    && !String(request.dedupeKey ?? '').startsWith('perm:'))
  return asked ? { asked: true, result: null } : { asked: false, result: work() }
})
export const showRequest = (root, id) => withLock(root, (dir) => ({ ok: true, request: mustGet(dir, id) }))

// 답하기 — { choice?, text?, by, rev?, relayed? }. 대화로 받은 답(by chat)은 바로 delivered.
// relayed = 묻던 pane 이 아닌 곳에서 대화로 답했다 — 묻던 pane 에 보내야 하니 answered 로 둔다(athena.mjs request answer)
// 서버 확인 요청(키 server-cmd: · server-put:)은 누가 답하든 바로 delivered — 답을 쓰는 것은 ack 가 아니라 ssh-run.sh 의 다시 실행
// (ATHENA_SERVER_APPROVED · server_allow.py approved() 가 delivered 도 받고 60분 · 한 번만). 취소 답은 받을 에이전트가 없어
// answered 로 영원히 남았다(2026-11-24 r-…-2c6e · r-…-738f — 아테나가 --by lead 로 "취소")
export const answerRequest = (root, id, { choice = '', text = '', by = '', rev = null, relayed = false } = {}) => {
  if (!ANSWER_BY.includes(by)) throw new PackError('usage', `--by 는 ${ANSWER_BY.join(' · ')} 중 하나다`)
  if (!String(choice).trim() && !String(text).trim()) throw new PackError('usage', '답(--choice 또는 --text)이 필요하다')
  const where = paths(root)
  return withLock(root, (dir) => {
    const request = mustGet(dir, id)
    if (rev !== null && Number(rev) !== request.rev) throw new PackError('conflict', `요청이 그사이 바뀌었다(rev ${request.rev} — 받은 rev ${rev}) — 다시 읽고 답한다`, { request })
    if (request.state !== 'open') throw new PackError('conflict', `이미 ${request.state} 인 요청이다`, { request })
    if (where.generation !== null && request.generation !== null && request.generation !== where.generation) {
      throw new PackError('stale', `팩이 그사이 바뀌었다(세대 ${request.generation} → ${where.generation}) — 이 요청에는 답할 수 없다`, { request })
    }
    const at = now()
    const answer = { choice: String(choice).trim() || null, text: String(text).trim() || null, by, at }
    const delivered = (by === 'chat' && !relayed) || SERVER_KEY.test(request.dedupeKey ?? '')
    Object.assign(request, { state: delivered ? 'delivered' : 'answered', answer, deliveredAt: delivered ? at : null, rev: request.rev + 1, updatedAt: at })
    save(dir, request)
    logState(root, request)
    return { ok: true, request }
  })
}

// pane 에 넣을 한 줄 — 에이전트는 [요청 <id>] 를 보고 ack 한다. 앱(src/lib/requests.mts deliveryLine)과 같은 모양
export const deliveryLine = (request, answer) => {
  const parts = [answer?.choice, answer?.text].map((part) => String(part || '').replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean)
  return `[요청 ${request.id}] ${request.title} — 답: ${parts.join(' · ')}`.slice(0, 2000)
}

// 받음 — 에이전트가 답을 받았다. 같은 요청을 두 번 받아도 그대로(already)
export const ackRequest = (root, id) => withLock(root, (dir) => {
  const request = mustGet(dir, id)
  if (request.state === 'delivered') return { ok: true, request, already: true }
  if (request.state !== 'answered') throw new PackError('conflict', `답이 아직 없거나 닫힌 요청이다(${request.state})`, { request })
  const at = now()
  Object.assign(request, { state: 'delivered', deliveredAt: at, rev: request.rev + 1, updatedAt: at })
  save(dir, request)
  logState(root, request)
  return { ok: true, request, already: false }
})

export const cancelRequest = (root, id, { reason = '' } = {}) => withLock(root, (dir) => {
  const request = mustGet(dir, id)
  if (!LIVE.includes(request.state)) throw new PackError('conflict', `이미 ${request.state} 인 요청이다`, { request })
  Object.assign(request, { state: 'cancelled', closedReason: String(reason).trim() || null, rev: request.rev + 1, updatedAt: now() })
  save(dir, request)
  logState(root, request)
  return { ok: true, request }
})

// 계획서 결정 콘솔 → 요청 하나(계획서마다 dedupeKey plan:<경로>). 안 정한 결정이 있으면 열고, 다 정했으면 받은 것으로 닫는다.
// plan-html.mjs 가 부른다 — 결정 콘솔 요청은 규칙에 기대지 않고 늘 생긴다
export const syncPlanRequest = (root, { mdFile, htmlFile, plan }) => {
  const decisions = plan.decisions ?? []
  const open = decisions.filter((decision) => decision.decided == null)
  const dedupeKey = `plan:${mdFile}`
  if (open.length) {
    return openRequest(root, {
      kind: 'decision',
      title: plan.title || mdFile,
      body: open.map((decision) => `- ${decision.title}${decision.desc ? ` — ${decision.desc}` : ''}`).join('\n'),
      links: { plan: mdFile, html: htmlFile },
      pane: plan.leadPane || null,
      dedupeKey,
    })
  }
  return withLock(root, (dir) => {
    const live = readAll(dir).find((request) => request.dedupeKey === dedupeKey && LIVE.includes(request.state))
    if (!live) return { ok: true, request: null }
    const at = now()
    const answer = live.answer ?? { choice: decisions.map((decision) => `${decision.id}=${[].concat(decision.decided).join(',')}`).join(' '), text: null, by: 'chat', at }
    Object.assign(live, { state: 'delivered', answer, deliveredAt: at, rev: live.rev + 1, updatedAt: at })
    save(dir, live)
    logState(root, live)
    return { ok: true, request: live }
  })
}
