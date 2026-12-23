// ── 폰 채팅 보기 — pane 의 대화 기록 파일을 찾아 따라 읽는다(맥 브리지 chat.open · chat.close) ──
// pane ↔ 대화는 코어 훅 pane-session.py 가 적는 <본체>/.pack-data/state/pane-sessions/<pane>.json 의 session · engine(catch-up.mts 와 같은 기록).
// 기록 파일: Claude 는 ~/.claude/projects/<시작 폴더>/<session>.jsonl — 훅의 cwd 는 지금 폴더라 시작 폴더와 다를 수 있어 못 찾으면 폴더들을 뒤진다.
// Codex 는 $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<시각>-<session>.jsonl.
// 화면(터미널) 바이트가 아니라 글만 보낸다 — 연 pane 마다 1초에 한 번 크기만 보고 늘어난 만큼만 읽는다.
// 대화가 바뀌었는데 새 기록 파일이 아직 없으면 지금 파일 폴더(+ cwd 짐작 자리)만 보고, 기록 폴더 전체 뒤지기는 CHAT_SCAN_MS 에 한 번
import fs from 'node:fs'
import path from 'node:path'
import { projectDirName } from '../lib/agent-feed.mts'
import { chatMessagesFromChunk, chatToolDetail, toolCallAt, toolResultIn, withChatPhotos } from '../lib/pane-chat.mts'
import type { ChatMessage, ChatPictures, ChatToolCall, ChatToolDetail, PhotoThumb } from '../lib/pane-chat.mts'

export type ChatEngine = 'claude' | 'codex'
export type ChatSource = { engine: ChatEngine; session: string; file: string }
export type ChatDirs = { projectsDir: string; codexSessionsDir: string | null }

export const CHAT_POLL_MS = 1000
// 새 기록 파일을 못 찾았을 때 기록 폴더 전체를 다시 뒤지는 간격(~/.claude/projects 는 폴더가 수백 개)
export const CHAT_SCAN_MS = 30_000
export const CHAT_LIMIT = 100
export const CHAT_LIMIT_MAX = 300
// 처음 열 때 끝에서 읽는 양 — 도구 결과가 큰 줄이 많아 넉넉히. 그보다 앞은 읽지 않는다
export const CHAT_TAIL_BYTES = 8 * 1024 * 1024
// 한 번에 따라 읽는 양 — 이보다 많이 늘었으면 나눠 읽는다(다음 주기)
const CHAT_STEP_BYTES = 4 * 1024 * 1024

// 도구 줄 펼치기 — 그 줄부터 결과를 찾아 앞으로 읽는 한 번의 양 · 다 합쳐 CHAT_TAIL_BYTES 까지만 찾는다
const CHAT_TOOL_STEP_BYTES = 1024 * 1024
const TOOL_ID = /^(\d{1,15})\.(\d{1,4})$/

const SESSION_ID = /^[0-9a-fA-F-]{8,64}$/
const PANE_ID = /^[\w-]{1,32}$/

// 본체들 중 그 pane 의 기록 — 여럿이면 가장 최근(at). engine 이 지금 pane 의 에이전트와 다르면 옛 기록이라 쓰지 않는다
export async function paneSession(pane: string, bodies: string[], agent: unknown): Promise<{ engine: ChatEngine; session: string; cwd: string | null } | null> {
  if (!PANE_ID.test(pane) || (agent !== 'claude' && agent !== 'codex')) return null
  let best: { engine: ChatEngine; session: string; cwd: string | null; at: string } | null = null
  for (const body of new Set(bodies)) {
    const record: unknown = await fs.promises.readFile(path.join(body, '.pack-data', 'state', 'pane-sessions', `${pane}.json`), 'utf8').then(JSON.parse, () => null)
    if (!record || typeof record !== 'object') continue
    const { session, engine = 'claude', cwd, at } = record as { session?: unknown; engine?: unknown; cwd?: unknown; at?: unknown }
    if (typeof session !== 'string' || !SESSION_ID.test(session) || engine !== agent) continue
    const stamp = typeof at === 'string' ? at : ''
    if (!best || stamp > best.at) best = { engine: agent, session, cwd: typeof cwd === 'string' ? cwd : null, at: stamp }
  }
  return best && { engine: best.engine, session: best.session, cwd: best.cwd }
}

const isFile = (file: string) => fs.promises.stat(file).then((stat) => stat.isFile(), () => false)
const listDir = (dir: string) => fs.promises.readdir(dir).catch(() => [] as string[])

// 대화 기록 파일 — 못 찾으면 null. near — 먼저 볼 폴더(같은 pane 의 지금 기록 파일 폴더 · 새 대화도 거기 생긴다)
// scan 이 false 면 짐작 자리만 보고 기록 폴더 전체는 뒤지지 않는다
export async function sessionFile(found: { engine: ChatEngine; session: string; cwd: string | null }, dirs: ChatDirs, { near = null, scan = true }: { near?: string | null; scan?: boolean } = {}): Promise<string | null> {
  const name = `${found.session}.jsonl`
  if (found.engine === 'claude') {
    const guesses = new Set([found.cwd ? path.join(dirs.projectsDir, projectDirName(found.cwd)) : null, near].filter((dir): dir is string => Boolean(dir)))
    for (const dir of guesses) {
      const guess = path.join(dir, name)
      if (await isFile(guess)) return guess
    }
    if (!scan) return null
    for (const dir of await listDir(dirs.projectsDir)) {
      const file = path.join(dirs.projectsDir, dir, name)
      if (await isFile(file)) return file
    }
    return null
  }
  if (!dirs.codexSessionsDir) return null
  if (near) {
    const hit = (await listDir(near)).find((file) => file.startsWith('rollout-') && file.endsWith(`-${name}`))
    if (hit) return path.join(near, hit)
  }
  if (!scan) return null
  // 새 날짜부터(이어 쓴 세션도 처음 만든 날 폴더에 있다)
  const desc = (list: string[]) => list.filter((item) => /^\d+$/.test(item)).sort().reverse()
  for (const year of desc(await listDir(dirs.codexSessionsDir))) {
    for (const month of desc(await listDir(path.join(dirs.codexSessionsDir, year)))) {
      for (const day of desc(await listDir(path.join(dirs.codexSessionsDir, year, month)))) {
        const dayDir = path.join(dirs.codexSessionsDir, year, month, day)
        const hit = (await listDir(dayDir)).find((file) => file.startsWith('rollout-') && file.endsWith(`-${name}`))
        if (hit) return path.join(dayDir, hit)
      }
    }
  }
  return null
}

async function readRange(file: string, start: number, end: number): Promise<Buffer> {
  const handle = await fs.promises.open(file, 'r')
  try {
    const buffer = Buffer.alloc(end - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

// 처음 열기 — 끝에서 최근 limit 개. offset 은 다음에 읽을 자리(덜 쓴 줄의 시작).
// thumb — 폰이 사진을 달라고 했을 때만(내 말의 사진을 줄여 싣는다 · 보낼 limit 개만 줄인다)
export async function readRecent(file: string, limit: number, thumb: PhotoThumb | null = null): Promise<{ messages: ChatMessage[]; offset: number; rest: Buffer }> {
  const { size } = await fs.promises.stat(file)
  const start = Math.max(0, size - CHAT_TAIL_BYTES)
  const pictures: ChatPictures | undefined = thumb ? new Map() : undefined
  const read = chatMessagesFromChunk(await readRange(file, start, size), start, start > 0, pictures)
  const recent = read.messages.slice(-limit)
  return { messages: thumb && pictures ? withChatPhotos(recent, pictures, thumb) : recent, offset: size - read.rest.length, rest: read.rest }
}

function parseLine(line: Buffer): unknown {
  try {
    return JSON.parse(line.toString('utf8'))
  } catch {
    return null
  }
}

// 도구 줄 하나의 명령 · 결과 — id(`<줄 바이트 위치>.<블록 번호>`)의 줄을 읽고, 그 뒤 줄에서 같은 호출 id 의 결과를 찾는다.
// end — 다 쓴 줄의 끝(그 뒤는 덜 쓴 줄일 수 있다). 줄 시작이 아닌 위치 · 도구 호출이 아닌 블록이면 null
export async function readToolDetail(file: string, id: string, end: number): Promise<ChatToolDetail | null> {
  const match = TOOL_ID.exec(id)
  if (!match) return null
  const start = Number(match[1])
  const index = Number(match[2])
  if (start >= end) return null
  if (start > 0 && (await readRange(file, start - 1, start))[0] !== 10) return null
  const stop = Math.min(end, start + CHAT_TAIL_BYTES)
  let call: ChatToolCall | null = null
  let rest: Buffer = Buffer.alloc(0)
  for (let position = start; position < stop; ) {
    const more = await readRange(file, position, Math.min(stop, position + CHAT_TOOL_STEP_BYTES))
    if (!more.length) break
    position += more.length
    const chunk = Buffer.concat([rest, more])
    let lineStart = 0
    for (let newline = chunk.indexOf(10, lineStart); newline >= 0; newline = chunk.indexOf(10, lineStart)) {
      const line = chunk.subarray(lineStart, newline)
      lineStart = newline + 1
      if (!call) {
        call = toolCallAt(parseLine(line), index)
        if (!call) return null
        if (!call.callId) return chatToolDetail(call, null)
      } else if (line.includes(call.callId)) {
        // 호출 id 글자가 든 줄만 JSON 으로 읽는다(결과가 큰 다른 줄은 건너뛴다)
        const result = toolResultIn(parseLine(line), call.callId)
        if (result) return chatToolDetail(call, result)
      }
    }
    rest = Buffer.from(chunk.subarray(lineStart))
  }
  return call ? chatToolDetail(call, null) : null
}

// scanAt — 이 pane 의 새 기록을 찾으려 기록 폴더 전체를 마지막으로 뒤진 때(대화가 바뀐 뒤에만 쓴다)
// thumb — 이 pane 을 연 폰이 사진을 달라고 했으면 줄이는 함수(아니면 null — 옛 앱 · 글 끝에 장 수만)
type Watched = { source: ChatSource; offset: number; rest: Buffer; thumb: PhotoThumb | null; scanAt?: number }
export type ChatEmit = (message: { event: 'chat.messages'; pane: string; messages: ChatMessage[] } | ({ event: 'chat.reset'; pane: string; messages: ChatMessage[] } & Omit<ChatSource, 'file'>)) => void

// 브리지 하나(기기 하나)의 채팅 보기들. bodies(pane) — 그 pane 기록을 찾을 본체 목록 · agent(pane) — 지금 pane 의 에이전트(claude · codex · 그 밖)
// thumb — 사진 줄이기(없으면 폰이 달라고 해도 사진을 싣지 않는다)
export function createPaneChat({ dirs, bodies, agent, emit, thumb = null, pollMs = CHAT_POLL_MS, now = Date.now }: { dirs: ChatDirs; bodies: (pane: string) => Promise<string[]>; agent: (pane: string) => Promise<unknown>; emit: ChatEmit; thumb?: PhotoThumb | null; pollMs?: number; now?: () => number }) {
  const watched = new Map<string, Watched>()
  let timer: NodeJS.Timeout | null = null
  let polling = false
  let stopped = false
  let paused = false // 폰이 뒤로 갔다 — 읽지 않는다(offset 이 남아 풀면 밀린 줄부터 이어 읽는다)

  async function find(pane: string, paneAgent: unknown, options?: { near?: string | null; scan?: boolean }): Promise<ChatSource | null> {
    const found = await paneSession(pane, await bodies(pane), paneAgent)
    const file = found && (await sessionFile(found, dirs, options))
    return found && file ? { engine: found.engine, session: found.session, file } : null
  }

  // photos — 폰이 내 말의 사진을 달라고 했다(chat.open photos: true)
  async function open(pane: string, limit: number, photos = false): Promise<({ messages: ChatMessage[] } & Omit<ChatSource, 'file'>) | null> {
    const paneAgent = await agent(pane)
    const source = await find(pane, paneAgent)
    if (!source || stopped) return null
    const paneThumb = photos ? thumb : null
    const recent = await readRecent(source.file, limit, paneThumb)
    watched.set(pane, { source, offset: recent.offset, rest: recent.rest, thumb: paneThumb })
    if (!timer) timer = setInterval(() => void poll(), pollMs)
    return { engine: source.engine, session: source.session, messages: recent.messages }
  }

  function close(pane: string) {
    watched.delete(pane)
    if (!watched.size && timer) {
      clearInterval(timer)
      timer = null
    }
  }

  // 도구 줄 펼치기 — 채팅을 연 pane 의 지금 기록에서만. 대화가 바뀌었으면(session 이 다르면) 옛 id 라 null
  async function tool(pane: string, session: string, id: string): Promise<ChatToolDetail | null> {
    const item = watched.get(pane)
    if (!item || item.source.session !== session) return null
    return readToolDetail(item.source.file, id, item.offset).catch(() => null)
  }

  // 한 pane — 대화가 바뀌었으면(/clear · 새 세션) reset · 아니면 늘어난 만큼만
  async function step(pane: string, item: Watched) {
    const paneAgent = await agent(pane)
    const found = await paneSession(pane, await bodies(pane), paneAgent)
    if (found && (found.session !== item.source.session || found.engine !== item.source.engine)) {
      // 새 기록 파일이 아직 없을 수 있다(/clear 직후) — 매초는 지금 파일 폴더만, 전체 뒤지기는 CHAT_SCAN_MS 에 한 번
      const scan = item.scanAt === undefined || now() - item.scanAt >= CHAT_SCAN_MS
      if (scan) item.scanAt = now()
      const source = await find(pane, paneAgent, { near: path.dirname(item.source.file), scan })
      if (!source || watched.get(pane) !== item) return
      const recent = await readRecent(source.file, CHAT_LIMIT, item.thumb)
      watched.set(pane, { source, offset: recent.offset, rest: recent.rest, thumb: item.thumb })
      emit({ event: 'chat.reset', pane, engine: source.engine, session: source.session, messages: recent.messages })
      return
    }
    const stat = await fs.promises.stat(item.source.file).catch(() => null)
    if (!stat) return
    const end = item.offset + item.rest.length
    if (stat.size < end) {
      // 파일이 줄었다(지워 새로 씀) — 처음부터 다시
      const recent = await readRecent(item.source.file, CHAT_LIMIT, item.thumb)
      if (watched.get(pane) !== item) return
      Object.assign(item, { offset: recent.offset, rest: recent.rest })
      emit({ event: 'chat.reset', pane, engine: item.source.engine, session: item.source.session, messages: recent.messages })
      return
    }
    if (stat.size === end) return
    const more = await readRange(item.source.file, end, Math.min(stat.size, end + CHAT_STEP_BYTES))
    if (watched.get(pane) !== item) return
    const pictures: ChatPictures | undefined = item.thumb ? new Map() : undefined
    const read = chatMessagesFromChunk(Buffer.concat([item.rest, more]), item.offset, false, pictures)
    item.offset = end + more.length - read.rest.length
    item.rest = read.rest
    if (read.messages.length) emit({ event: 'chat.messages', pane, messages: item.thumb && pictures ? withChatPhotos(read.messages, pictures, item.thumb) : read.messages })
  }

  async function poll() {
    if (polling || stopped || paused) return
    polling = true
    try {
      for (const [pane, item] of [...watched]) {
        if (paused) return
        await step(pane, item).catch(() => {})
      }
    } finally {
      polling = false
    }
  }

  return {
    open,
    close,
    isOpen: (pane: string) => watched.has(pane),
    tool,
    poll,
    // 멈춤 · 다시 — 이미 도는 읽기는 끝까지 가서 emit 한다(offset 을 넘겼으니 부르는 쪽이 그 알림을 버리면 안 된다)
    pause(on: boolean) {
      paused = on
      if (!on) void poll()
    },
    stop() {
      stopped = true
      watched.clear()
      if (timer) clearInterval(timer)
      timer = null
    },
  }
}
