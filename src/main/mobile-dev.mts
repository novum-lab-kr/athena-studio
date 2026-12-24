// ── 모바일 길 — relay 에 붙고 짝 기기마다 브리지를 둔다(배포판은 늘 · 개발판은 relay 주소를 줬을 때) ──
// 계획서 plans/feature/20261110-아테나-모바일-앱.md 4-7 · 4-8(시험 3). 브리지는 여전히 기본 꺼짐 — 이 길이 켜질 때만 팩 레일 프로필 · [허용] 창이 보인다.
// 켜지는 조건: 배포판은 늘(운영 RELEASE_RELAY 고정 · env 무시) · 개발판은 ATHENA_STUDIO_MOBILE_RELAY 가 허용 주소일 때(루프백 ws 또는 운영 RELEASE_RELAY 정확히 — allowedRelay).
// 격리 집(ATHENA_STUDIO_HOME)은 없어도 된다 — 없으면 진짜 스튜디오 집(~/.athena-studio)에서 켠다(2026-11-12 결정 · 폰 실제 데이터 시험).
// 로그인은 웹(mobile-login.mts — relay 를 RELAY_DEV_LOGIN=1 로 띄우면 로그인 페이지에 개발 계정 칸) · 연결 허용은 맥 [허용] 창.
// 열쇠 · 세션 토큰은 <스튜디오 집>/mobile/ 아래 0600 파일에만(mobile-relay.mts) — 로그에 남기지 않는다.
// 폰 푸시(계획서 plans/feature/20261119-폰-푸시-알림-답-필요-일-끝남.md) — 메뉴 막대가 본 pane · 앞 창 요청으로 판정(push-model.mts)하고 붙어 있지 않은 짝 기기에만 relay push.send.
// 직접 길(mobile-lan.mts — 같은 Wi-Fi · Tailscale)도 같은 조건에서만 켠다. 한 기기는 한 번에 한 길 — 직접이 붙으면 그 기기 relay 세션은 쉬고,
// relay 로 hello 가 오면 직접 연결을 닫는다(마지막 hello 가 이긴다). 받는 주소는 relay 세션 안 lan.info 로 알린다.
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import * as core from '../lib/core.mts'
import * as packModel from '../lib/pack.mts'
import { readBattery } from '../lib/mac-battery.mts'
import { createServerPeek } from '../lib/server-status.mts'
import { createIconTokens } from './mobile-look.mts'
import { createMobileBridge, createMergeDetails, createGitMerges, createPaneControl, mobileInputAllowed, readLeadPane, boardActionPoster } from './mobile-bridge.mts'
import type { MergeRunner, MergeBase } from './mobile-bridge.mts'
import type { EventRow, LogEvent, RequestAnswer, AnswerResult, PackView, PackResultLike, RepoChanges, RepoSettings, LookSource, PlanView } from './mobile-bridge.mts'
import { setMergeFromScreen } from './pack-repos.mts'
import type { ChatDirs } from './pane-chat.mts'
import type { PhotoThumb } from '../lib/pane-chat.mts'
import { noMobileWork, createWorkWatch } from '../lib/work-model.mts'
import type { MobileWork } from '../lib/work-model.mts'
import { noMobileUsage } from '../lib/tray-model.mts'
import type { MobileUsage, TrayPane } from '../lib/tray-model.mts'
import { PushMemory, PushMissed, PushWatch, openRequestIds } from '../lib/push-model.mts'
import type { PushEvent, PushGate } from '../lib/push-model.mts'
import { createMobileRelay, loadMacKey } from './mobile-relay.mts'
import type { PendingPair, PeerView } from './mobile-relay.mts'
import { createMobileLan, lanPortOf, DIRECT_FLUSH_MS, DIRECT_WHEEL_SPREAD_MS } from './mobile-lan.mts'
import type { KeyPair } from '../lib/mobile-crypto.mts'
import { createLoginFlow, relayWebBase } from './mobile-login.mts'
import type { FetchLike, LoginFailure } from './mobile-login.mts'
import { mobileLog } from './mobile-log.mts'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
// 운영 relay — 경로는 athena-app relay/src/server.ts WS_PATH('/ws' · WebSocketServer path) · 호스트는 relay/deploy/relay.caddy
export const RELEASE_RELAY = 'wss://relay.athena.novum-lab.com/ws'

// 조건이 빠졌을 때 맥 로그(화면 문구 아님 — 개발판에서만 나온다 · 배포판은 운영 주소로 늘 켠다)
export const MOBILE_DEV_SKIPPED = '[mobile-relay] 개발용 길을 켜지 않아요 — 허용한 relay 주소(루프백 ws 또는 운영 relay)가 있어야 해요'

// 붙어도 되는 relay 주소인지 — 루프백 ws(포트 아무거나) 또는 RELEASE_RELAY 와 칸마다 정확히 같은 것만(문자열 앞부분 비교 X).
// 운영 주소는 계정 · 비밀번호 · 포트 · 쿼리 · 조각이 하나라도 붙으면 거절한다 — env 하나로 세션 토큰이 남의 서버로 가지 않게
export function allowedRelay(raw: string): URL | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol === 'ws:' && LOOPBACK_HOSTS.has(url.hostname)) return url
  const release = new URL(RELEASE_RELAY)
  const same =
    url.protocol === release.protocol &&
    url.hostname === release.hostname &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === release.pathname &&
    url.search === '' &&
    url.hash === ''
  return same ? url : null
}

export type MobileDevOptions = { url: string; base: string; dir: string }

// 켜도 되는지 · 무엇으로 — 조건이 하나라도 빠지면 null(아무것도 만들지 않는다)
// home = 스튜디오 집(main 의 STUDIO.root — ATHENA_STUDIO_HOME 을 줬으면 그 격리 집 · 아니면 ~/.athena-studio)
// 배포판은 늘 운영 RELEASE_RELAY 로 켠다(2026-11-24 결정 — 폰 앱 심사 전제) · env 는 읽지 않는다(루프백 · 개발용 주소가 배포판에 들어가지 않게)
// 개발판은 그대로 — ATHENA_STUDIO_MOBILE_RELAY 가 허용 주소일 때만
export function mobileDevOptions({ env, packaged, home }: { env: NodeJS.ProcessEnv; packaged: boolean; home: string }): MobileDevOptions | null {
  const raw = packaged ? RELEASE_RELAY : env.ATHENA_STUDIO_MOBILE_RELAY
  if (!home || !raw) return null
  const url = allowedRelay(raw)
  if (!url) return null
  const base = relayWebBase(url.href)
  return base ? { url: url.href, base, dir: mobileStateDir(home) } : null
}

// 상태 폴더 — 스튜디오 집 아래(격리 집이면 그 아래)
export const mobileStateDir = (home: string) => path.join(path.resolve(home), 'mobile')

// main 이 넘기는 것 — 지금 앞에 있는 팩 창의 문맥(본체 · 요청 · 현황판)과 앱 설정
type FrontCtx = {
  athenaDir: string | null
  requestsNow(): { supported?: boolean; requests: unknown[] }
  workPeek(options?: { launch?: boolean; onReady?: () => void }): Promise<MobileWork>
  usagePeek(): Promise<MobileUsage>
  workDetail(id: string): Promise<unknown>
  staleApply(choices: unknown, by?: 'app' | 'mobile'): Promise<{ ok: boolean; error?: string; results?: { id: string; ok: boolean; error?: string }[] }>
  answerRequest(id: string, answer: RequestAnswer, by: 'mobile'): Promise<unknown>
  approveRequest(id: string, generation: string, choice: number): Promise<unknown>
  boardPortNow(): number
  serverStatus?: () => Promise<{ servers: unknown[]; history?: Record<string, unknown[]>; sar?: Record<string, unknown[]> }>
  packState: { current?: { id?: unknown } | null; packs?: unknown }
  mergeSettings(): Promise<unknown>
  setAutoMerge(repo: string, values: RepoChanges): Promise<unknown>
  packOpen(id: string): Promise<unknown>
  // 이 창의 데몬 연결(본체 범위) — 폰 pane.create 가 맥 ＋ 와 같은 tab new 를 보낸다
  daemonCall(op: string, args?: object): Promise<{ result?: unknown; error?: string }>
  // 맥 사이드바 이름 · 이미지(pack-repos.mts packRepos · server-status.mts serverList) — 없으면 빈 값
  packRepos?: () => Promise<{ name: string; displayName?: unknown; iconPath?: unknown }[]>
  serverList?: () => Promise<{ name: string }[]>
}

// 폰 스페이스 · 팩 이미지 원천 — 사이드바와 같은 packRepos · serverList · 팩 이미지는 마지막 pack list 의 iconPath(packModel.packIconPath — 화면 ctx.packIcon 과 같은 자리)
export async function lookSource(ctx: Pick<FrontCtx, 'packState' | 'packRepos' | 'serverList'> | null): Promise<LookSource> {
  if (!ctx) return { repos: [], servers: [], packIcons: {} }
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null)
  const [repos, servers] = await Promise.all([ctx.packRepos ? ctx.packRepos().catch(() => []) : [], ctx.serverList ? ctx.serverList().catch(() => []) : []])
  const packIcons: Record<string, string | null> = {}
  for (const pack of packView(ctx.packState).packs) packIcons[pack.id] = packModel.packIconPath(ctx.packState, pack.id)
  return {
    repos: repos.filter((repo) => Boolean(repo) && typeof repo.name === 'string').map((repo) => ({ name: repo.name, displayName: text(repo.displayName), iconPath: text(repo.iconPath) })),
    servers: servers.map((server) => (server && typeof server.name === 'string' ? server.name : '')).filter(Boolean),
    packIcons,
  }
}

// 팩 목록 — 폰에 넘길 칸만(본체 경로 · 아이콘 파일 경로는 넣지 않는다)
export function packView(state: FrontCtx['packState'] | null): PackView {
  const name = (value: unknown) => (typeof value === 'string' && value ? value : null)
  const packs = state && Array.isArray(state.packs) ? (state.packs as { id?: unknown; name?: unknown; displayName?: unknown }[]) : []
  return {
    current: state && state.current ? name(state.current.id) : null,
    packs: packs.filter((pack) => Boolean(pack) && typeof pack.id === 'string' && pack.id !== '').map((pack) => ({ id: pack.id as string, name: name(pack.name), displayName: name(pack.displayName) })),
  }
}
type DevDeps = {
  options: MobileDevOptions
  daemonPaths: Parameters<typeof createMobileBridge>[0]['daemonPaths']
  frontCtx: () => FrontCtx | null
  config: () => Record<string, unknown> | null
  boardToken: (athenaDir: string) => Promise<string | null>
  openBrowser: (url: string) => unknown
  macName: () => string | null // 사용자에게 보이는 컴퓨터 이름(맥 [공유] 설정) — 웹 로그인 페이지에 보인다
  fetch: FetchLike
  onChange: () => void // 화면에 보일 것이 바뀜(view 다시 보내기)
  onPairRequest: (request: PendingPair) => void // [허용] 창 · 창이 뒤면 맥 알림
  onLoginFailed: (why: LoginFailure | 'expired_session' | 'account_deleted') => void
  pushGate: () => PushGate // 메뉴 막대의 지금 거르기(tray.mts pushGate) — 끊길 때 다시 보내기 직전에 한 번 더 본다
  onPhoneControl: (pane: string) => void // 맥 → 폰으로 제어가 넘어감(D9) — 그 pane 을 보는 맥 창에 잠깐 알림
  chatDirs?: ChatDirs // 폰 채팅 보기 — Claude · Codex 대화 기록 자리(main 의 CLAUDE_PROJECTS · CODEX_SESSIONS)
  chatThumb?: PhotoThumb // 폰 채팅 보기 — 내 말의 사진 줄이기(main 의 chat-photo.mts)
  log?: (line: string) => void
}

// 본체 실제 경로 → 팩 id — 데몬 작업 공간의 body(앱이 realDir 로 묶은 본체)와 견준다
export function bodyPacks(state: FrontCtx['packState'] | null): Record<string, string> {
  const packs = state && Array.isArray(state.packs) ? (state.packs as { id?: unknown; body?: unknown }[]) : []
  const found: Record<string, string> = {}
  for (const pack of packs) {
    if (!pack || typeof pack.id !== 'string' || !pack.id || typeof pack.body !== 'string' || !pack.body) continue
    let body = path.resolve(pack.body)
    try {
      body = fs.realpathSync(body)
    } catch {}
    found[body] = pack.id
  }
  return found
}

// 서버 상세 칸 — snapshot 의 servers 에는 넣지 않는다(크다 · 서버 화면을 열 때 server.detail 로)
const DETAIL_KEYS = ['ports', 'cpuModel', 'serviceInfo', 'timers', 'cron', 'ufw', 'monarx', 'sites']
export function serverSummary(reading: unknown): unknown {
  if (!reading || typeof reading !== 'object') return reading
  const status = (reading as { status?: unknown }).status
  if (!status || typeof status !== 'object') return reading
  const light = { ...(status as Record<string, unknown>) }
  for (const key of DETAIL_KEYS) delete light[key]
  return { ...(reading as object), status: light }
}

type ServerReply = Awaited<ReturnType<NonNullable<FrontCtx['serverStatus']>>>
type ServerRead = () => Promise<ServerReply>
// 서버 하나의 상세 · 이력(server.detail 답) — 읽은 답에 그 서버가 없으면 null
export function serverDetailOf(all: ServerReply, name: string): { server: unknown; history: unknown[]; sar: unknown[] } | null {
  const server = all.servers.find((reading) => Boolean(reading) && (reading as { name?: unknown }).name === name)
  if (!server) return null
  return { server, history: (all.history && all.history[name]) || [], sar: (all.sar && all.sar[name]) || [] }
}

// 폰 서버 목록(snapshot servers) · 서버 상세(server.detail)는 같은 읽기를 나눠 쓴다 — 지난 답으로 바로 답하고
// 오래됐으면 뒤에서 한 번만 다시 읽어 달라졌을 때 onChanged(브리지 changed ['servers']). 지난 답이 없을 때만 읽을 때까지 기다린다.
// 상세가 ctx.serverStatus 를 바로 기다리면 캐시가 지난 뒤 ssh 상태(25초) · sar(30초)가 끝날 때까지 답이 없어 폰이 15초에 포기했다(2026-11-21)
// 실패는 peek 까지 넘긴다 — 뒤에서 다시 읽다 실패하면 지난 답을 그대로 두고 다음 부름에 다시(빈 값으로 덮지 않는다)
export function createMobileServers(peek: (key: string, read: ServerRead, onChanged: () => void) => Promise<ServerReply> = createServerPeek<ServerReply>()) {
  return {
    // 지난 답이 없을 때 못 읽었으면 빈 목록
    list: (key: string, serverStatus: ServerRead, onChanged: () => void) =>
      peek(key, serverStatus, onChanged).then((all) => all.servers.map(serverSummary), () => [] as unknown[]),
    // 지난 답이 없을 때 못 읽었거나 없는 서버면 null
    detail: (key: string, name: string, serverStatus: ServerRead, onChanged: () => void) =>
      peek(key, serverStatus, onChanged).then((all) => serverDetailOf(all, name), () => null),
  }
}

// 머지 상세 · git 기록 읽기 — 셸 없이 인자로만 · 20초 · 실패는 null(gh 로그인 안 됨 · 커밋 없음 · 네트워크 없음 등).
// fetch 가 인증을 물으며 붙잡지 않게 GIT_TERMINAL_PROMPT=0
const runMergeCommand: MergeRunner = (command, args, cwd) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd, env: { ...core.childEnv(process.env), GIT_TERMINAL_PROMPT: '0' }, encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(error ? null : stdout))
  })

// 머지를 읽을 레포 · 브랜치 — 본체 팩 pack.json repos[] 의 prBase(없으면 branch · 코어 plan-check 와 같은 순서). 못 읽으면 빈 목록
export async function mergeBases(athenaDir: string | null): Promise<MergeBase[]> {
  if (!athenaDir) return []
  const pack: { repos?: unknown } | null = await fs.promises.readFile(path.join(athenaDir, 'pack', 'pack.json'), 'utf8').then(JSON.parse, () => null)
  const repos: unknown[] = pack && Array.isArray(pack.repos) ? pack.repos : []
  return repos.flatMap((repo) => {
    const row = (repo && typeof repo === 'object' ? repo : {}) as { name?: unknown; prBase?: unknown; branch?: unknown }
    const base = typeof row.prBase === 'string' && row.prBase ? row.prBase : row.branch
    return typeof row.name === 'string' && row.name && typeof base === 'string' && base ? [{ repo: row.name, base }] : []
  })
}

// 화면(팩 레일 프로필 · 메뉴 · 디바이스 창 · [허용] 창)에 넘기는 것 — 토큰 · 열쇠 · 계정 id 는 넣지 않는다
export type MobileView = {
  enabled: true
  signedIn: boolean
  signingIn: boolean
  signingUntil: string | null // 로그인 시도가 끝나는 시각(ISO) — 로그인 중일 때만
  connected: boolean
  name: string | null
  devices: PeerView[]
  pending: PendingPair[]
  accountUrl: string
}

// 화면 이름 — 공급자가 준 이름 · 이메일, 없으면 개발 계정 이름(dev:<이름>). apple · google 의 sub 은 보이지 않는다
export function displayName(name: string | null, account: string | null): string | null {
  if (name) return name
  return account && account.startsWith('dev:') ? account.slice(4) || null : null
}

type EventsModule = { readEvents?: (root: string) => EventRow[]; logEvent?: (root: string, type: string, fields: object) => void }
// 사건 기록은 본체 코어의 events.mjs 로(자리 · 모양을 코어와 같게 — pane-watch.mts 의 plan-bind 와 같은 방식)
async function eventsModule(athenaDir: string | null): Promise<EventsModule | null> {
  if (!athenaDir) return null
  try {
    return (await import(pathToFileURL(path.join(path.resolve(athenaDir), 'scripts', 'lib', 'events.mjs')).href)) as EventsModule
  } catch {
    return null
  }
}

export function startMobileDev(deps: DevDeps) {
  const log = deps.log || mobileLog
  const front = () => deps.frontCtx()
  const logEvent: LogEvent = (type, fields) => {
    const ctx = front()
    void eventsModule(ctx && ctx.athenaDir).then((events) => {
      if (ctx && ctx.athenaDir && events && typeof events.logEvent === 'function') events.logEvent(ctx.athenaDir, type, fields)
    })
  }
  const relay = createMobileRelay({
    url: deps.options.url,
    dir: deps.options.dir,
    log,
    onChange: deps.onChange,
    onPairRequest: deps.onPairRequest,
    onSignedOut: (why) => deps.onLoginFailed(why === 'expired' ? 'expired_session' : 'account_deleted'),
    // 맥 로그아웃 — relay 에서 이 기기 · 토큰 · 쌍 · 연결 요청을 지운다(protocol.md auth.logout {} → {} · 답 뒤 close 4004). 실패해도 로컬은 지운다
    remoteLogout: (call) => call('auth.logout', {}),
    createBridge: (transport, peer) => newBridge(transport, peer),
    onSessionOpen: (peer, send) => {
      lan.dropPeer(peer)
      send(lan.info())
    },
    onPeersChanged: () => lan.dropRemoved(),
  })
  // 제어 주인(D9) — 기기(브리지)끼리 · main 의 맥 입력 · 크기 요청과 같이 본다
  const control = createPaneControl({ onPhoneTook: (pane) => deps.onPhoneControl(pane) })
  // 머지는 바뀌지 않으니 상세는 기기끼리 같이 쓴다(앞 창 본체가 바뀌면 키 — 레포#PR — 가 같아도 다른 레포일 수 있어 본체마다 따로)
  const mergeCaches = new Map<string, ReturnType<typeof createMergeDetails>>()
  // git 기록 머지(손 머지 · 직접 push 포함)도 기기끼리 · 본체마다 — fetch 를 기기 수만큼 하지 않는다
  const gitMergeCaches = new Map<string, ReturnType<typeof createGitMerges>>()
  // 팩 · 레포 이미지 토큰 — 기기끼리 같이 쓴다(같은 파일은 한 번만 읽는다)
  const iconTokens = createIconTokens()
  // 서버 상태 — 기기끼리 · 목록과 상세가 같이 쓴다. 지난 값으로 바로 답하고 오래됐으면 뒤에서 다시 읽는다(달라지면 그 기기에 changed ['servers'] · createMobileServers)
  const mobileServers = createMobileServers()
  const mergeDetails = () => {
    const dir = front()?.athenaDir || ''
    let cache = mergeCaches.get(dir)
    if (!cache) {
      cache = createMergeDetails({ athenaDir: () => dir || null, run: runMergeCommand })
      mergeCaches.set(dir, cache)
    }
    return cache
  }
  const gitMerges = () => {
    const dir = front()?.athenaDir || ''
    let cache = gitMergeCaches.get(dir)
    if (!cache) {
      cache = createGitMerges({ athenaDir: () => dir || null, bases: () => mergeBases(dir || null), run: runMergeCommand })
      gitMergeCaches.set(dir, cache)
    }
    return cache
  }
  // 작업 목록 실시간 갱신 — 폰이 붙어 있는 동안만 앞 창 현황판을 띄우지 않고 주기로 읽어 달라졌을 때만 changed ['work'](work-model createWorkWatch)
  const workWatch = createWorkWatch({
    read: async () => {
      const ctx = front()
      return ctx ? ctx.workPeek({ launch: false }) : noMobileWork()
    },
  })
  // 사용량 실시간 갱신 — 맥 메뉴 막대처럼 15초마다 떠 있는 현황판 header.usage 를 읽어 달라졌을 때만 changed ['usage']
  const usageWatch = createWorkWatch({
    read: async () => {
      const ctx = front()
      return ctx ? ctx.usagePeek() : noMobileUsage()
    },
    parts: ['usage'],
  })
  // 맥 배터리 실시간 갱신 — 같은 간격으로 읽어 달라졌을 때만 changed ['battery']
  const batteryWatch = createWorkWatch({ read: readBattery, parts: ['battery'] })
  // 브리지는 두 길이 같다 — 출력 묶음 · 휠 나눠 넣기 간격만 길마다(relay 는 mobile-bridge 기본값 · 직접은 DIRECT_FLUSH_MS · DIRECT_WHEEL_SPREAD_MS)
  function newBridge(transport: Parameters<typeof createMobileBridge>[0]['transport'], peer: string, flushMs?: number, wheelSpreadMs?: number) {
    const bridge = (
      createMobileBridge({
        daemonPaths: deps.daemonPaths,
        transport,
        ...(flushMs === undefined ? {} : { flushMs }),
        ...(wheelSpreadMs === undefined ? {} : { wheelSpreadMs }),
        control,
        inputAllowed: () => mobileInputAllowed(deps.config()),
        requests: () => {
          const ctx = front()
          return ctx ? ctx.requestsNow().requests : []
        },
        // 맥 [작업] 팝업과 같은 목록 — 앞 창의 현황판을 맥처럼 띄워 읽는다(겹침 · 재사용은 work.mts workPeek) · 앞 창이 없으면 빈 값
        work: async (onReady) => {
          const ctx = front()
          return ctx ? ctx.workPeek({ onReady }) : noMobileWork()
        },
        // 맥 메뉴 막대 사용량과 같은 원천(현황판 header.usage) — 띄우지 않고 읽는다(브리지가 work 다음에 부르니 work 가 띄운 현황판을 본다)
        usage: async () => {
          const ctx = front()
          return ctx ? ctx.usagePeek() : noMobileUsage()
        },
        battery: readBattery,
        servers: async () => {
          const ctx = front()
          const serverStatus = ctx && ctx.serverStatus
          if (!ctx || !serverStatus) return []
          return mobileServers.list(ctx.athenaDir || '', serverStatus, () => bridge.changed(['servers']))
        },
        serverDetail: async (name) => {
          const ctx = front()
          const serverStatus = ctx && ctx.serverStatus
          if (!ctx || !serverStatus) return null
          return mobileServers.detail(ctx.athenaDir || '', name, serverStatus, () => bridge.changed(['servers']))
        },
        // 계획서 하나 — 맥 [작업] 계획서 화면과 같은 길(앞 창 현황판 /api/card · work.mts workDetail). 앞 창이 없거나 못 읽으면 null
        planDetail: async (id) => {
          const ctx = front()
          const found = ctx ? ((await ctx.workDetail(id).catch(() => null)) as ({ ok?: unknown } & Partial<PlanView>) | null) : null
          return found && found.ok === true && typeof found.text === 'string' ? (found as PlanView) : null
        },
        // 멈춘 일 고르기 — 맥 [작업] 과 같은 길(앞 창 work.mts staleApply · by mobile). 앞 창이 없으면 받지 않는다
        staleApply: async (choices) => {
          const ctx = front()
          return ctx ? ctx.staleApply(choices, 'mobile') : { ok: false, error: 'no-window' }
        },
        bodyPacks: () => {
          const ctx = front()
          return bodyPacks(ctx ? ctx.packState : null)
        },
        look: () => lookSource(front()),
        iconTokens,
        get mergeDetails() {
          return mergeDetails()
        },
        get gitMerges() {
          return gitMerges()
        },
        mac: () => ({ name: deps.macName() }),
        devices: () => relay.devices(directFront()),
        // 폰 푸시 공개 열쇠(push.key) — 그 기기 기록에(relay.json peers[].pushKey)
        pushKey: (publicKey) => relay.setPushKey(peer, publicKey),
        events: async () => {
          const ctx = front()
          const events = await eventsModule(ctx && ctx.athenaDir)
          return ctx && ctx.athenaDir && events && typeof events.readEvents === 'function' ? events.readEvents(ctx.athenaDir) : []
        },
        answerRequest: async (id, answer) => {
          const ctx = front()
          if (!ctx) return { ok: false, error: 'no-window' }
          return (await ctx.answerRequest(id, answer, 'mobile')) as AnswerResult
        },
        approveRequest: async (id, generation, choice) => {
          const ctx = front()
          if (!ctx) return { ok: false, error: 'no-window' }
          return (await ctx.approveRequest(id, generation, choice)) as AnswerResult
        },
        athenaDir: () => {
          const ctx = front()
          return ctx ? ctx.athenaDir : null
        },
        leadPaneOf: (plan) => {
          const ctx = front()
          return ctx && ctx.athenaDir ? readLeadPane(ctx.athenaDir, plan) : null
        },
        postDecision: async (body) => {
          const ctx = front()
          const token = ctx && ctx.athenaDir ? await deps.boardToken(ctx.athenaDir) : null
          if (!ctx || !token) return { status: 503, body: { ok: false, error: 'board-unavailable' } }
          return boardActionPoster({ port: ctx.boardPortNow(), token })(body)
        },
        packs: () => {
          const ctx = front()
          return packView(ctx ? ctx.packState : null)
        },
        repoSettings: async () => {
          const ctx = front()
          return ctx ? ((await ctx.mergeSettings()) as RepoSettings) : { ok: false, repos: [] }
        },
        // ⚙ 설정 팝업(settings:set-merge)과 같은 길 — 값을 한 번 더 추린 뒤 코어 pack set-auto-merge
        setRepo: async (repo, changes) => {
          const ctx = front()
          if (!ctx) return { ok: false, error: 'no-window' }
          return (await setMergeFromScreen({ setAutoMerge: (name, values) => ctx.setAutoMerge(name, values as RepoChanges) }, repo, changes)) as PackResultLike
        },
        openPack: async (id) => {
          const ctx = front()
          if (!ctx) return { ok: false, error: 'no-window' }
          return (await ctx.packOpen(id)) as PackResultLike
        },
        // 폰 pane.create — 맥 ＋ 와 같은 데몬 요청(tab new · core.newTabRequest 가 작업 공간을 알 때 보내는 모양)을 앞 창 연결로.
        // 크기는 넘기지 않는다(같은 본체 탭 크기) · 브리지가 id 를 찾은 본체와 지금 앞 창이 다르면 만들지 않는다
        newTab: async (athenaDir, workspaceId) => {
          const ctx = front()
          if (!ctx || ctx.athenaDir !== athenaDir) return { error: 'front-changed' }
          const made = await ctx.daemonCall('tab new', { workspace: workspaceId })
          const result = made.result && typeof made.result === 'object' ? (made.result as { pane?: unknown }) : null
          return result ? { pane: result.pane } : { error: made.error || 'failed' }
        },
        logEvent,
        ...(deps.chatDirs ? { chatDirs: deps.chatDirs } : {}),
        ...(deps.chatThumb ? { chatThumb: deps.chatThumb } : {}),
      })
    )
    workWatch.add(bridge)
    usageWatch.add(bridge)
    batteryWatch.add(bridge)
    return {
      ...bridge,
      async stop() {
        workWatch.remove(bridge)
        usageWatch.remove(bridge)
        batteryWatch.remove(bridge)
        await bridge.stop()
      },
    }
  }
  const login = createLoginFlow({
    base: deps.options.base,
    fetch: deps.fetch,
    openBrowser: deps.openBrowser,
    onSignedIn: (result) => relay.signIn(result),
    onFailed: (why) => deps.onLoginFailed(why),
    onChange: deps.onChange,
    deviceName: deps.macName,
    log,
  })
  let macKey: KeyPair | null = null
  const lan = createMobileLan({
    port: lanPortOf(deps.config()),
    macKey: () => macKey,
    peerOfKey: (publicKey) => relay.peerOfKey(publicKey),
    peerAllowed: (peer) => relay.peers().includes(peer),
    createBridge: (transport, peer) => newBridge(transport, peer, DIRECT_FLUSH_MS, DIRECT_WHEEL_SPREAD_MS),
    onDirectOpen: (peer) => relay.pauseSession(peer),
    // 직접 길이 닫혔거나 앱이 뒤로 갔다 — 앞에 있는 동안 그 기기 몫에서 빠진 푸시를 그 기기에만 다시(끊기기 전 60초 안 · 아직 열려 있는 요청만 · 지금 거르기(알림 끔 · 창이 앞)를 한 번 더 — push-model PushMissed)
    onDirectClose: (peer) => resendMissed(peer),
    onDirectAway: (peer, away) => {
      if (away) resendMissed(peer)
      deps.onChange()
    },
    onAddressesChanged: (info) => relay.broadcast(info),
    macId: () => relay.status().deviceId,
    log,
  })
  // 직접 길로 붙어 앱이 앞에 있는 기기 — 뒤로 간 폰은 연결이 남아 있어도 푸시를 받는다
  function directFront(): string[] {
    const { peers, away } = lan.status()
    return peers.filter((peer) => !away.includes(peer))
  }
  function resendMissed(peer: string) {
    if (stopped) return
    const ctx = front()
    for (const event of pushMissed.take(peer, Date.now(), ctx ? openRequestIds(requestList(ctx)) : null, deps.pushGate())) void relay.resend(peer, event)
  }
  // 폰 푸시 판정 — 앞 창(본체)이 바뀌면 처음부터(메뉴 막대 알림과 같다 · 요청은 그때 목록을 기준으로).
  // 보낸 것의 기억(같은 pane 60초 묶기 · 보낸 사건 id)은 판정을 새로 만들어도 이어 간다
  const pushMemory = new PushMemory()
  let pushCtx: { ctx: FrontCtx; dir: string | null } | null = null
  let pushWatch = new PushWatch(pushMemory)
  const requestList = (ctx: FrontCtx) => {
    const now = ctx.requestsNow()
    return now.supported === false ? null : now.requests
  }
  function pushFor(ctx: FrontCtx): PushWatch {
    if (!pushCtx || pushCtx.ctx !== ctx || pushCtx.dir !== ctx.athenaDir) {
      pushCtx = { ctx, dir: ctx.athenaDir }
      pushWatch = new PushWatch(pushMemory)
      pushWatch.requests(requestList(ctx))
    }
    return pushWatch
  }
  // 직접 길로 앞에 붙은 기기도 붙은 것(결정 B1 — 폰 앱이 붙어 있지 않을 때만) — 그래서 빠진 것은 기기마다 적어 두었다가 그 길이 닫히거나 앱이 뒤로 갈 때 다시 보낸다(위 onDirectClose)
  const pushMissed = new PushMissed()
  const sendPush = (events: PushEvent[]) => {
    const busy = directFront()
    const now = Date.now()
    for (const event of events) {
      pushMissed.note(busy, event, now)
      void relay.push(event, busy)
    }
  }
  log(`[mobile-relay] 개발용 길 켬 — 상태 폴더 ${deps.options.dir}`)
  let stopped = false
  // 저장한 토큰이 있으면 붙는다 · 없으면 로그아웃 상태로 기다린다. relay 가 맥 열쇠를 만들고(처음이면) 나서 직접 길을 연다 — 같은 열쇠 파일을 읽는다
  void relay.start().then(() => {
    if (stopped) return
    macKey = loadMacKey(deps.options.dir)
    return lan.start()
  })
  const view = (): MobileView => {
    const status = relay.status()
    return {
      enabled: true,
      signedIn: status.signedIn,
      signingIn: !status.signedIn && login.pending(),
      signingUntil: status.signedIn ? null : login.until(),
      connected: status.connected,
      name: displayName(status.name, status.account),
      devices: relay.devices(directFront()),
      pending: relay.pending(),
      accountUrl: `${deps.options.base}/account`,
    }
  }
  return {
    relay,
    lan,
    view,
    signIn: () => login.start(),
    // 로그인 중 [취소] — 맥이 기다리기만 멈춘다(relay 쪽 시도는 그대로 두면 10분 뒤 저절로 끝난다 · 늦게 온 athena:// 는 state 가 없어 버린다)
    cancelSignIn: () => login.cancel(),
    // 로그아웃 — relay 에 auth.logout 먼저(위 remoteLogout) → 답 · 4004 · 실패와 상관없이 로컬 토큰 · 허용 기기를 지운다
    signOut: async () => {
      login.cancel()
      await relay.signOut()
    },
    handleLink: (link: unknown) => login.handleLink(link),
    // 맥 화면 입력(main pane:input) — 폰이 가진 pane 이면 맥 크기로 되돌린다
    macInput: (pane: string, data: string) => control.macInput(pane, data),
    // 맥 화면 포커스(main pane:focus — pane 누르기 · 창이 앞으로) — 폰이 가진 pane 이면 맥 크기로
    macFocus: (pane: string) => control.macFocus(pane),
    // 맥 화면 크기 요청(main pane:resize) — 폰이 가진 pane 이면 true(데몬에 보내지 않고 기억만 · 부르는 쪽이 받은 것처럼 답한다)
    macResize: (pane: string, cols: number, rows: number) => control.macResize(pane, { cols, rows }),
    // 앞 창의 요청이 바뀌었다(main — work.mts publishRequests) — 붙어 있는 폰에 changed ['requests', 'work']
    // gate — 메뉴 막대 [알림 끄기] · Studio 창이 앞 · 지금 보고 있는 pane(tray.mts pushGate) · 폰 푸시도 맥 알림처럼 거른다
    requestsChanged: (gate?: PushGate) => {
      workWatch.requestsChanged()
      const ctx = front()
      if (ctx) sendPush(pushFor(ctx).requests(requestList(ctx), gate))
    },
    // 메뉴 막대가 앞 창 pane 을 읽었다(tray.mts — 4초마다 · 입력 대기를 보탠 것) — 확인 요청 · 일 끝남이면 폰 푸시
    panesPolled: (ctx: FrontCtx, panes: readonly TrayPane[], gate?: PushGate) => {
      if (ctx !== front()) return
      sendPush(pushFor(ctx).panes(panes, Date.now(), gate))
    },
    // 서버 문제 · 회복(src/main/server-alert.mts — 맥 알림과 같은 사건) — 앞 창과 상관없이 본체마다. 다른 폰 푸시와 같이 거른다(메뉴 막대 [알림 끄기] · 맥 앞에 사람이 있음)
    // relay 가 아직 kind:'server' 를 모르면 bad_request — 로그에 코드만 남고 맥 알림은 이미 나갔다
    serverAlerts: (events: readonly PushEvent[], gate: PushGate) => {
      if (gate.muted || gate.active) return
      sendPush([...events])
    },
    openAccount: () => deps.openBrowser(`${deps.options.base}/account`),
    async stop() {
      stopped = true
      login.cancel()
      await Promise.all([relay.stop(), lan.stop()])
    },
  }
}
