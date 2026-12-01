// ── 서버 문제 알림 — 맥 알림 · 폰 푸시(계획서 plans/feature/20261125-서버-문제-알림.md) ──
// 읽기 · 판정을 화면이 아니라 여기(main)서 맡는다 — 화면 타이머는 창이 가려지면 늦춰지고, 맥 알림 · 폰 푸시 · 팩 창 목록이 모두 main 에 있다.
// 서버 칸이 닫혀 있어도 본체마다 5분에 한 번 읽는다(결정 D3 — 칸이 열려 있으면 화면이 3분마다 읽고, 그 읽기도 여기로 온다).
// 실제로 읽은 때마다(server-status.mts onRead) 판정(src/lib/server-alert.mts) → 새 문제 · 회복마다 맥 알림 한 장 + 짝 기기 폰에 push.send kind:'server'.
// 알림 글에는 서버 이름 · 서비스 이름 · 마운트 · 숫자 · 이유 이름의 문구만 — 주소 · 사용자 이름 · ssh 오류 원문은 넣지 않는다(서버 칸 화면과 같은 규칙).
// 같은 문제를 한 번만 알리도록 본체마다 기억을 파일에 둔다(<본체>/.pack-data/state/server-alerts.json — 서버 이름 · 종류 · 대상 · 시각 · 값만). 팩 데이터가 없는 본체는 메모리에만
// 메뉴 막대 [알림 끄기] 동안은 맥 알림 · 폰 푸시 모두 내지 않는다(기억은 그대로 — 풀려도 그 사이 것을 몰아 보내지 않는다 · 메뉴 막대 알림과 같다)
// 서버 감시 파일(status.json — src/lib/server-watch.mts) — 같은 읽기마다 접속된 서버에서 `ssh-run.sh <서버> -- cat <파일>`(읽기 명령 · 묻지 않는 것만)로 읽어
// 새 이상 · 회복 · 감시 멈춤마다 맥 알림 한 장 + 아테나(리드) pane 에 한 줄(코어 scripts/lead-send.py — 못 받으면 코어가 모아 뒀다 넣는다).
// 파일이 없는 서버 · 못 읽은 때는 조용히 건너뛴다. 서버에는 아무것도 쓰지 않는다. 기억은 <본체>/.pack-data/state/server-watch.json(서버 이름 · id · 시각만)
// 아테나에 아직 못 보낸 줄은 server-watch-lead.json 에 두고 다음 읽기에 다시 보낸다 — 보냈거나(lead-send 가 넣음 · 모아 둠) 아테나 pane 이 없다고 확인했을 때만 지운다
// [알림 끄기] 는 맥 알림만 거른다 — 아테나 한 줄은 알림이 아니라 리드에게 넘기는 일이라 그대로 보낸다
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Notification } from 'electron'
import * as core from '../lib/core.mts'
import { alertText, memoryFrom, observe } from '../lib/server-alert.mts'
import { BODY_MAX, TITLE_MAX, clipText } from '../lib/push-model.mts'
import { WATCH_COMMAND, forgetServers, leadLine, observeWatch, parseWatch, pendingFrom, pickLeadPane, queueLines, watchMemoryFrom, watchText } from '../lib/server-watch.mts'
import type { LeadCandidate, WatchEvent, WatchMemory } from '../lib/server-watch.mts'
import type { AlertEvent, AlertMemory, AlertSay } from '../lib/server-alert.mts'
import type { PushEvent, PushGate } from '../lib/push-model.mts'
import type { ServerStatusReply } from './server-status.mts'

export type ServerAlertCtx = {
  athenaDir: string | null
  serverStatus?: () => Promise<ServerStatusReply>
  send(channel: string, ...args: unknown[]): void
  show(tab?: string): void
  peekCall(op: string, args?: object): Promise<{ result?: unknown; error?: string }>
}
type ServerAlertDeps = {
  say: AlertSay
  packWindows: ReadonlySet<ServerAlertCtx>
  gate: () => PushGate // 메뉴 막대 거르기(tray.mts pushGate)
  push: (events: readonly PushEvent[], gate: PushGate) => void // 폰 푸시(mobile-dev serverAlerts · 모바일 길이 꺼져 있으면 아무것도)
}

export const BACKGROUND_MS = 5 * 60 * 1000 // 칸이 닫혀 있어도(D3)
const TICK_MS = 60 * 1000 // 이만큼마다 본체마다 마지막 실제 읽기가 BACKGROUND_MS 지났는지 본다
const WATCH_TIMEOUT = 25000 // ssh-run.sh 접속 10초 + cat
const hash = (...parts: string[]) => crypto.createHash('sha256').update(parts.join('\n')).digest('base64url').slice(0, 22)

export function setupServerAlerts(deps: ServerAlertDeps) {
  const memories = new Map<string, AlertMemory>() // 본체 → 기억
  const lastRead = new Map<string, number>() // 본체 → 마지막 실제 읽기 시각
  let timer: ReturnType<typeof setInterval> | null = null

  const memoryFile = (dir: string) => {
    const packData = path.join(dir, '.pack-data')
    return fs.existsSync(packData) ? path.join(packData, 'state', 'server-alerts.json') : null
  }
  const memoryOf = (dir: string): AlertMemory => {
    const known = memories.get(dir)
    if (known) return known
    const file = memoryFile(dir)
    let loaded: unknown = null
    try {
      loaded = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    } catch {
      loaded = null
    }
    const memory = memoryFrom(loaded)
    memories.set(dir, memory)
    return memory
  }
  const saveMemory = async (dir: string, memory: AlertMemory) => {
    const file = memoryFile(dir)
    if (!file) return
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    await fs.promises.writeFile(temp, `${JSON.stringify(memory)}\n`)
    await fs.promises.rename(temp, file)
  }

  const ctxOfDir = (dir: string) => [...deps.packWindows].find((ctx) => ctx.athenaDir && core.sameDir(ctx.athenaDir, dir)) || null

  // 누르면 그 본체 창의 서버 칸이 그 서버로 열린다(창이 닫혔으면 아무것도)
  function notify(dir: string, server: string, text: { title: string; body: string }) {
    if (!Notification.isSupported()) return
    const notification = new Notification({ title: text.title, body: text.body, silent: true })
    notification.on('click', () => {
      const ctx = ctxOfDir(dir)
      if (!ctx) return
      ctx.show('work')
      ctx.send('server:open', server)
    })
    notification.show()
  }

  // 사건 하나 → 폰 푸시 하나 · id 는 사건마다 다르게(relay 10분 중복 거르기) · collapse 는 같은 본체 · 서버 · 문제면 같게(폰에서 문제 → 회복이 한 장으로 바뀐다)
  // relay 가 알 수 있는 것은 해시뿐 — 서버 이름은 암호 안에만
  const pushEvent = (dir: string, event: AlertEvent, text: { title: string; body: string }, now: number): PushEvent => ({
    kind: 'server',
    id: hash('server', dir, event.server, event.kind, event.target, event.type, String(now)),
    collapse: hash('server-collapse', dir, event.server, event.kind, event.target),
    title: clipText(text.title, TITLE_MAX),
    body: clipText(text.body, BODY_MAX),
    server: event.server,
  })

  // 실제 읽기 하나(server-status.mts onRead) — 같은 본체 창 화면에도 넘긴다(칸이 닫혀 있어도 버튼 점이 맞게)
  function read(ctx: ServerAlertCtx, reply: ServerStatusReply) {
    const dir = ctx.athenaDir
    if (!dir) return
    const now = Date.now()
    lastRead.set(dir, now)
    for (const each of deps.packWindows) if (each.athenaDir && core.sameDir(each.athenaDir, dir)) each.send('server:read', reply)
    void readWatch(ctx, dir, reply).catch(() => {})
    const memory = memoryOf(dir)
    const before = JSON.stringify(memory)
    const events = observe(memory, reply.servers, now)
    if (JSON.stringify(memory) !== before) void saveMemory(dir, memory).catch(() => {})
    if (!events.length) return
    const gate = deps.gate()
    if (gate.muted) return
    const pushes: PushEvent[] = []
    for (const event of events) {
      const text = alertText(event, deps.say)
      notify(dir, event.server, text)
      pushes.push(pushEvent(dir, event, text, now))
    }
    try {
      deps.push(pushes, gate)
    } catch {
      // 폰에 못 보내도 맥 알림은 이미 나갔다
    }
  }

  // ── 서버 감시 파일(status.json) ──
  const watchMemories = new Map<string, WatchMemory>()
  const watching = new Set<string>() // 본체 — 읽는 중이면 또 읽지 않는다
  const pendingLeads = new Map<string, string[]>() // 본체 → 아테나에 아직 못 보낸 줄
  const watchFile = (dir: string, name: string) => {
    const packData = path.join(dir, '.pack-data')
    return fs.existsSync(packData) ? path.join(packData, 'state', name) : null
  }
  const loadJson = (file: string | null): unknown => {
    try {
      return file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    } catch {
      return null
    }
  }
  const watchMemoryOf = (dir: string): WatchMemory => {
    const known = watchMemories.get(dir)
    if (known) return known
    const memory = watchMemoryFrom(loadJson(watchFile(dir, 'server-watch.json')))
    watchMemories.set(dir, memory)
    return memory
  }
  const pendingOf = (dir: string): string[] => {
    const known = pendingLeads.get(dir)
    if (known) return known
    const pending = pendingFrom(loadJson(watchFile(dir, 'server-watch-lead.json')))
    pendingLeads.set(dir, pending)
    return pending
  }
  const saveJson = async (dir: string, name: string, value: unknown) => {
    const file = watchFile(dir, name)
    if (!file) return
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    await fs.promises.writeFile(temp, `${JSON.stringify(value)}\n`)
    await fs.promises.rename(temp, file)
  }
  const savePending = async (dir: string, pending: string[]) => {
    pendingLeads.set(dir, pending)
    await saveJson(dir, 'server-watch-lead.json', { lines: pending }).catch(() => {})
  }

  // 서버 하나의 감시 파일 — 못 읽으면(파일 없음 · 접속 실패 · 옛 코어 · 묻는 명령으로 바뀜) null.
  // 묻는 명령이면 ssh-run.sh 가 [작업] 요청을 연다 — 몇 분마다 도는 읽기라 먼저 같은 판정(server_allow.py check)으로 걸러 묻지 않게 한다
  const run = (dir: string, file: string, args: string[]): Promise<{ ok: boolean; stdout: string }> => new Promise((resolve) => {
    execFile(file, args, { cwd: dir, env: core.childEnv(process.env), encoding: 'utf8', timeout: WATCH_TIMEOUT, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve({ ok: !error, stdout: stdout || '' }))
  })
  const readWatchOf = async (dir: string, server: string): Promise<string | null> => {
    const script = path.join(dir, 'scripts', 'ssh-run.sh')
    const allow = path.join(dir, 'scripts', 'lib', 'server_allow.py')
    if (!fs.existsSync(script) || !fs.existsSync(allow)) return null
    if (!(await run(dir, 'python3', [allow, 'check', WATCH_COMMAND])).ok) return null
    const read = await run(dir, 'bash', [script, server, '--', WATCH_COMMAND])
    return read.ok ? read.stdout : null
  }

  // 아테나 pane 한 줄 — 받을 아테나 pane 을 고르고 코어 lead-send.py 로(못 받으면 코어 대기열). 돌려주는 것 = 아직 못 보낸 줄(다음 읽기에 다시).
  // 지우는 때: lead-send 가 0 으로 끝남(넣음 · 코어가 모아 둠) · pane 목록은 읽었는데 이 본체 아테나 pane 이 없음 · 코어에 lead-send.py 가 없음(옛 코어 — 다시 해도 못 보낸다)
  const sendToLead = async (ctx: ServerAlertCtx, dir: string, lines: string[]): Promise<string[]> => {
    const sender = path.join(dir, 'scripts', 'lead-send.py')
    if (!lines.length || !fs.existsSync(sender)) return []
    const listed = await ctx.peekCall('pane list').catch((error: unknown) => ({ error: String(error), result: undefined }))
    if (listed.error || !listed.result) return lines // 데몬 일시 오류 — 다음 읽기에 다시
    const panes = ((listed.result as { panes?: (LeadCandidate & { name?: string })[] } | undefined)?.panes ?? []).map((pane) => ({ ...pane, label: pane.label || pane.name }))
    const usedAt = (id: string) => {
      try {
        const record: unknown = JSON.parse(fs.readFileSync(path.join(dir, '.pack-data', 'state', 'pane-sessions', `${id}.json`), 'utf8'))
        return record && typeof record === 'object' && typeof (record as { at?: unknown }).at === 'string' ? (record as { at: string }).at : ''
      } catch {
        return ''
      }
    }
    const lead = pickLeadPane(panes, (cwd) => core.sameDir(cwd, dir), usedAt)
    if (!lead) return []
    // 차례대로(같은 아테나 앞으로 줄 선다) — 하나가 실패하면 그 줄부터 남겨 순서를 지킨다
    for (const [index, line] of lines.entries()) if (!(await run(dir, 'python3', [sender, lead, line])).ok) return lines.slice(index)
    return []
  }

  async function readWatch(ctx: ServerAlertCtx, dir: string, reply: ServerStatusReply) {
    if (watching.has(dir)) return
    watching.add(dir)
    try {
      const memory = watchMemoryOf(dir)
      const before = JSON.stringify(memory)
      forgetServers(memory, new Set(reply.servers.map((server) => server.name)))
      const events: WatchEvent[] = []
      // 접속된 서버만(접속 안 됨은 서버 문제 알림이 따로 알린다)
      for (const server of reply.servers.filter((reading) => reading.status.ok)) {
        const status = parseWatch((await readWatchOf(dir, server.name)) ?? '')
        if (status) events.push(...observeWatch(memory, server.name, status, Date.now()))
      }
      // 보낼 줄을 기억보다 먼저 파일에 둔다 — 그 사이 앱이 꺼져도 알린 것으로만 남고 줄을 잃지 않게. 보낸 뒤 남은 줄만 다시 적는다
      const pending = events.length ? queueLines(pendingOf(dir), events.map(leadLine)) : pendingOf(dir)
      if (events.length) await savePending(dir, pending)
      if (JSON.stringify(memory) !== before) await saveJson(dir, 'server-watch.json', memory).catch(() => {})
      if (!deps.gate().muted) for (const event of events) notify(dir, event.server, watchText(event, deps.say))
      if (!pending.length) return
      const left = await sendToLead(ctx, dir, pending)
      if (left.length !== pending.length) await savePending(dir, left)
    } finally {
      watching.delete(dir)
    }
  }

  // 본체마다 한 창만 읽는다(같은 본체 창이 둘이어도) — 마지막 실제 읽기가 BACKGROUND_MS 지났을 때
  function tick() {
    const seen: string[] = []
    const now = Date.now()
    for (const ctx of deps.packWindows) {
      const dir = ctx.athenaDir
      if (!dir || !ctx.serverStatus || seen.some((other) => core.sameDir(other, dir))) continue
      seen.push(dir)
      if (now - (lastRead.get(dir) ?? 0) < BACKGROUND_MS) continue
      // 읽기가 끝나면 onRead 가 lastRead 를 적는다 — 실패해도 이번 차례는 친다(1분마다 다시 시도하지 않게)
      lastRead.set(dir, now)
      ctx.serverStatus().catch(() => {})
    }
  }

  return {
    read,
    start() {
      if (!timer) timer = setInterval(tick, TICK_MS)
    },
  }
}
