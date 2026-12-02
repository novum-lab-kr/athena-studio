// Athena Studio 메인 프로세스 — 창 · 메뉴(단축키) · 작업 창(데몬에 붙기) · 현황판 서버 · 아테나 폴더 설정
// 창마다 팩 하나 — 창마다 그 팩 본체(athenaDir) · 데몬 연결(본체로 묶임) · 현황판 · 옆 브라우저 · 모니터를 따로 갖는다(createPackWindow).
// 앱 전체에 하나인 것: 언어 · 앱 설정 · 데몬 프로세스 · 메뉴 · 메뉴 막대(Tray — 앞에 있는 창의 팩만)
// Electron main 진입점(package.json main) — ES 모듈(.mts · 빌드 없음 · Electron 44 가 타입만 지우고 읽는다).
// Electron 은 이 파일을 끝까지 읽은 뒤에 ready 를 낸다(2026-10-27 실측 — 맨 위 await 1.5초를 넣어도 ready 전) — 아래 app.setName · setPath 는 그대로 ready 전이다.
// 가져온 모듈은 이 파일 본문보다 먼저 돈다 — src/main/*.mts 는 맨 위에서 함수 · 상수만 만든다(app 자리를 읽지 않는다)
import { app, autoUpdater, BrowserWindow, Menu, Notification, dialog, globalShortcut, ipcMain, shell } from 'electron'
import type { IpcMainEvent, IpcMainInvokeEvent, MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import * as core from './lib/core.mts'
import * as daemonClient from './daemon-client.mts'
import * as agentLanguage from './lib/agent-language.mts'
import * as tokenUsage from './lib/token-usage.mts'
import * as i18n from './lib/i18n.mts'
import os from 'node:os'
import { oldPanesNotice } from './lib/open-panes.mts'
import { appendPackLog } from './lib/pack.mts'
import type { AppConfig } from './lib/core.mts'
import { newMonitor, createMonitorLogs } from './main/monitor-logs.mts'
import { createFiles, guarded } from './main/files.mts'
import { createBoard } from './main/board.mts'
import { installExplorer } from './main/explorer-panel.mts'
import { installAthenaAgent } from './main/athena-agent.mts'
import { installPackRepos, setMergeFromScreen } from './main/pack-repos.mts'
import { installWork } from './main/work.mts'
import { installAthenaDir } from './main/athena-dir.mts'
import { installPacks } from './main/packs.mts'
import { installSideBrowser } from './main/side-browser.mts'
import { installSimulator } from './main/simulator.mts'
import { installDrawerWindow } from './main/drawer-window.mts'
import { installPackWindow } from './main/pack-window.mts'
import { APP_UPDATE_CHECK_MS, createAppUpdater } from './main/app-updater.mts'
import { createCoreRunner, changelogFile, changelogVersionsFile } from './main/core-runner.mts'
import { installDaemonLink } from './main/daemon-link.mts'
import { installWorkspaces } from './main/workspaces.mts'
import { installServerStatus } from './main/server-status.mts'
import { setupServerAlerts } from './main/server-alert.mts'
import { installSshSetup } from './main/ssh-setup.mts'
import type { SshKey } from './main/ssh-setup.mts'
import type { HostInput } from './lib/ssh-config.mts'
import type { RegisterSource } from './main/ssh-setup.mts'
import type { ServerStatusReply } from './main/server-status.mts'
import type { ServerEntry } from './lib/server-status.mts'
import { SSH_ALIAS } from './lib/server-status.mts'
import { installAgentMonitor } from './main/agent-monitor.mts'
import { mobileLog, quietStream, relayMissingNote } from './main/mobile-log.mts'
import { installPaneWatch } from './main/pane-watch.mts'
import { installCatchUp } from './main/catch-up.mts'
import { setupTray } from './main/tray.mts'
import { chatThumb } from './main/chat-photo.mts'
import type { PackCtx, Size } from './main/daemon-link.mts'
import type { ExplorerCtx } from './main/explorer-panel.mts'
import type { AthenaAgentCtx } from './main/athena-agent.mts'
import type { MergeChanges, PackReposCtx } from './main/pack-repos.mts'
import type { WorkCtx, RequestsState } from './main/work.mts'
import type { AthenaDirCtx } from './main/athena-dir.mts'
import type { PacksCtx } from './main/packs.mts'
import type { SideBrowserCtx } from './main/side-browser.mts'
import type { SimulatorCtx } from './main/simulator.mts'
import type { DrawerWindowCtx } from './main/drawer-window.mts'
import type { PackWindowCtx } from './main/pack-window.mts'
import type { TrayCtx } from './main/tray.mts'

// studio-home 은 JS · 사전은 JSON — 다른 src/main/*.mts 와 같은 require 캐시의 것을 쓴다
// 앱을 켠 터미널이 닫힌 뒤 console.* 쓰기 실패(EIO)가 main 오류 창을 띄우지 않게 — 모바일 기록뿐 아니라 main 의 모든 console 쓰기(#297 과 같은 길)
quietStream(process.stdout)
quietStream(process.stderr)
const require = createRequire(import.meta.url)
const studioHome: typeof import('./lib/studio-home.js') = require('./lib/studio-home.js')
type Dictionary = Record<string, string>
type Ensured = Awaited<ReturnType<typeof daemonClient.ensureDaemon>>
type DaemonLinkConnection = Ensured['connection']

// 팩 창 문맥(createPackWindow 의 ctx) — 각 묶음(src/main/*.mts)이 읽고 붙이는 칸을 모두 합친 것 + 아래 IPC · 메뉴가 부르는 것
// (묶음 쪽 타입이 unknown 으로 둔 칸은 여기서 부르는 모양만 적는다 — 모양은 그 묶음의 구현과 같다)
type Loose = { [key: string]: unknown } | null | undefined
type Point = { x?: unknown; y?: unknown } | null
type MainCalls = {
  uiTab: string
  packAbort: AbortController | null
  athenaState(): unknown
  pickAthenaDir(): Promise<unknown>
  installAthena(): Promise<unknown>
  refreshPacks(): Promise<unknown>
  packOpen(id: string, options: { newWindow: boolean }): Promise<unknown>
  packNew(): Promise<unknown>
  packInspect(kind: string, source: string | null): Promise<unknown>
  packImport(token: string, choice: string): Promise<unknown>
  packExport(kind: string): Promise<unknown>
  packIcon(id: string): Promise<unknown>
  packSetName(id: string, name: string | null): Promise<unknown>
  packSetIcon(id: string, clear: boolean, usePicked: boolean): Promise<unknown>
  packPickIcon(kind: string): Promise<unknown>
  repoIcon(name: string): Promise<unknown>
  repoSetName(name: string, displayName: string | null): Promise<unknown>
  repoSetIcon(name: string, clear: boolean, usePicked: boolean): Promise<unknown>
  packContextMenu(id: string, point: Point): unknown
  show(tab?: string): void
  close(): void
  mergeSettings(): Promise<unknown>
  setAutoMerge(repo: string, values: MergeChanges): Promise<unknown>
  callInfo(name: string): Promise<unknown>
  callStart(name: string, options: { branch: string; reuse: boolean }): Promise<unknown>
  packRestore(options: { discard: boolean }): Promise<unknown>
  openAthenaAgent(size: Record<string, unknown>, options: { keepView: boolean }): Promise<unknown>
  codexHookTrust(engine?: string): Promise<unknown>
  newTab(size: Size): Promise<unknown>
  closeTab(tabId: string): Promise<unknown>
  newWorkspace(size: Size): Promise<unknown>
  deletePack(id: string, options: { withWorktrees: boolean }): Promise<unknown>
  bodyBehind(): Promise<unknown>
  removeRepo(name: string): Promise<unknown>
  closeWorkspace(workspaceId: string): Promise<unknown>
  spaceContextMenu(target: { repo: string | null; workspace: string | null }, point: Point): Promise<unknown>
  addRepo(dir: string, name: string | null): Promise<unknown>
  startSetup(dir: string): Promise<unknown>
  serverList(): Promise<ServerEntry[]>
  serverHosts(): Promise<unknown>
  removeServer(name: string): Promise<unknown>
  openServer(name: string, size: Size): Promise<unknown>
  serverContextMenu(point: Point): Promise<unknown>
  serverStatus(): Promise<ServerStatusReply>
  serverAnalyze(name: string, size: Size): Promise<unknown>
  sshKeys(): Promise<SshKey[]>
  sshKeyBrowse(): Promise<string | null>
  serverHostDetail(alias: string): Promise<unknown>
  serverRegister(source: RegisterSource): Promise<unknown>
  sshTrustHostKey(source: RegisterSource, fingerprints: string[]): Promise<unknown>
  sshKeyUpload(source: RegisterSource): Promise<unknown>
  serverCall(name: string): Promise<unknown>
  explorerList(workspaceId: unknown, relative: unknown, paneId?: unknown): Promise<unknown>
  explorerStatus(workspaceId: unknown, paneId?: unknown): Promise<unknown>
  explorerOpen(workspaceId: unknown, relative: unknown, paneId?: unknown): Promise<unknown>
  closePane(paneId: string): Promise<unknown>
  paneContextMenu(point: Point, title?: string): Promise<unknown>
  openBoardExternal(): Promise<unknown>
  workState(): Promise<unknown>
  workPeek(options?: { launch?: boolean }): Promise<unknown>
  usagePeek(): Promise<unknown>
  refreshRequests(): Promise<unknown>
  answerRequest(id: string, answer: { choice: string; text: string; rev?: unknown }, by?: 'app' | 'mobile'): Promise<unknown>
  redeliverRequest(id: string): Promise<unknown>
  approveRequest(id: string, generation: string, choice: number): Promise<unknown>
  openPlan(id: string, html: string | null): Promise<unknown>
  openBoardSection(section: string): Promise<unknown>
  openDiagrams(): Promise<unknown>
  diagramsReady(): Promise<boolean>
  workDetail(id: string): Promise<unknown>
  paneBound(): unknown
  paneTokens(): unknown
  paneDetail(paneId: string): Promise<unknown>
  planDetail(id: string, title: string): Promise<unknown>
  pollPanes(): Promise<unknown>
  prepareBoardPort(): void
  watchRequests(): void
  isBrowserContents(contents: WebContents): boolean
  openInBrowser(url: string, options?: { background?: boolean }): void
  closeSentConsole(contents: WebContents): void
  placeBrowser(rect: { x: number; y: number; width: number; height: number } | null, fromDetached?: boolean): void
  hideBrowser(fromDetached?: boolean): void
  browserCommand(name: string, value: string): unknown
}
type PackWindow = PackCtx & ExplorerCtx & AthenaAgentCtx & PackReposCtx & WorkCtx & AthenaDirCtx & PacksCtx & SideBrowserCtx & SimulatorCtx & DrawerWindowCtx & PackWindowCtx & TrayCtx & MainCalls

const isMac = process.platform === 'darwin'
// 앱 신원 — 개발 앱(npm start)과 배포판이 앱 데이터(설정 · 데몬 소켓) · 데몬 접속 파일을 같이 쓰지 않는다.
// 앱 데이터 자리는 ready 전에 정해야 한다. ATHENA_STUDIO_HOME — 격리 실행(시험): 스튜디오 집 · 앱 데이터를 그 아래로
const IDENTITY = studioHome.appIdentity({ packaged: app.isPackaged })
const STUDIO_HOME_OVERRIDE = process.env.ATHENA_STUDIO_HOME || null
app.setName(IDENTITY.name)
// --user-data-dir 로 직접 준 자리는 그대로 둔다(AGENTS.md '격리 실행')
if (!app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', studioHome.userDataDir({ appData: app.getPath('appData'), identity: IDENTITY, override: STUDIO_HOME_OVERRIDE }))
}
// 스튜디오 집 — ~/.athena-studio/{core,bodies,data,daemon.json}. 본체 · 데이터 · 포트를 모두 이 아래에 둔다
const STUDIO = studioHome.studioLayout({ home: app.getPath('home'), override: STUDIO_HOME_OVERRIDE, identity: IDENTITY })
// 대화 기록 자리 — Claude Code ~/.claude/projects · Codex $CODEX_HOME/sessions(없으면 ~/.codex/sessions — 코어 scripts/lib/codex-local.mjs codexHome 과 같다)
const CLAUDE_PROJECTS = path.join(app.getPath('home'), '.claude', 'projects')
const CODEX_SESSIONS = path.join(process.env.CODEX_HOME || path.join(app.getPath('home'), '.codex'), 'sessions')
// pane [상세] 토큰 — 대화 기록 읽은 자리 · 합계를 창 사이에 같이 쓴다(기록 파일은 팩 · 창과 상관없는 Claude Code · Codex 자리)
const paneTokens = tokenUsage.createTokenUsage({ projectsDir: CLAUDE_PROJECTS, codexSessionsDir: CODEX_SESSIONS })
// 앱이 들고 온 아테나 코어(git 번들) — 앱 리소스 자리 하나(개발 앱은 npm start 가 레포 athena/ 에서 만든다)
const CORE_BUNDLE = studioHome.coreBundlePath({ appRoot: path.join(import.meta.dirname, '..'), packaged: app.isPackaged, resourcesPath: process.resourcesPath })
// 앱 아이콘 — 둥근 사각형 앱 아이콘(1024 · Dock · 윈도우·리눅스 창). 개발 앱은 아래쪽 주황 DEV 띠를 얹은 것(scripts/dev-app.js ICON 과 같다).
// 화면 안 로고는 화이트판(athena-logo-white.png)
const APP_ICON = path.join(import.meta.dirname, 'renderer', 'assets', 'logo', app.isPackaged ? 'athena-app-icon.png' : 'athena-dev-app-icon.png')
// 보이는 이름 — 개발 앱은 Athena Dev(메뉴 막대 · Dock 은 .dev-app/Athena Dev.app 번들 이름 · scripts/dev-app.js). 데이터 폴더 이름(IDENTITY.name)과 따로다
const DISPLAY_NAME = app.isPackaged ? 'Athena' : 'Athena Dev'
// 창 · 빈 옆 브라우저 바탕 — renderer style.css --bg 와 같은 값
const APP_BACKGROUND = '#16171a'
// Ctrl 조합은 pane 안(셸·에이전트) 몫이라 앱 단축키는 Cmd(맥) · Alt(그 밖)로만 건다
const TAB_KEY = isMac ? 'Command' : 'Alt'

// 앱 설정(언어 · 열린 팩 창 목록 windows · 옛 현황판 포트 …) — 켤 때(whenReady) 읽는다. 그 전에는 null 이고 쓰는 곳은 모두 그 뒤
let config = null as unknown as AppConfig
const packWindows = new Set<PackWindow>() // 열린 팩 창 — createPackWindow 의 문맥
let lastFocused: PackWindow | null = null // 마지막으로 앞에 있던 팩 창(메뉴 · 메뉴 막대가 이 창 기준)

// ── 언어 ──────────────────────────────────────────────────
// 사전은 src/i18n/<언어>.json. 앱 설정 language → 없으면 시스템 언어(app.getLocale()) → 네 언어 밖이면 영어.
// 화면 · 트레이 창은 preload 가 i18n:get 으로 사전을 받고, 바꾸면 i18n:changed 로 다시 받는다
const DICTIONARIES: Record<string, Dictionary> = Object.fromEntries(i18n.LANGUAGES.map((lang) => [lang, require(`./i18n/${lang}.json`) as Dictionary]))
let language = i18n.FALLBACK_LANGUAGE
const say = (key: string, values?: Record<string, unknown>): string => i18n.t(DICTIONARIES[language], key, values, DICTIONARIES[i18n.FALLBACK_LANGUAGE])
const i18nPayload = () => ({ language, dictionary: DICTIONARIES[language], fallback: DICTIONARIES[i18n.FALLBACK_LANGUAGE] })
const reloadKey = () => (isMac ? '⌘' : 'Alt+')

// 메뉴 [보기 → 언어] — 고른 언어를 앱 설정에 적고 메뉴 · 트레이 · 창을 다시 그린다
function setLanguage(next: string): void {
  if (!i18n.LANGUAGES.includes(next) || next === language) return
  language = next
  config = { ...config, language: next }
  core.saveConfig(configFile(), config)
  buildMenu()
  refreshTray()
  for (const window of [...[...packWindows].map((ctx) => ctx.win), trayPanel()]) {
    if (window && !window.isDestroyed()) window.webContents.send('i18n:changed', i18nPayload())
  }
  if (trayPanel() && trayPanel()!.isVisible()) sendTrayUpdate()
  for (const ctx of packWindows) syncAgentLanguage(ctx.athenaDir)
}

// 에이전트 답 언어 — 앱 언어를 본체 .claude/settings.local.json 의 language 로(lib/agent-language.mts).
// 코어 훅이 메시지마다 다시 읽어서 켜 둔 세션에도 다음 메시지부터 먹는다. .claude 가 없는 폴더(본체 아님)는 건드리지 않는다
function syncAgentLanguage(dir: string | null): void {
  if (!dir || !fs.existsSync(path.join(dir, '.claude'))) return
  const file = agentLanguage.settingsFile(dir)
  try {
    const next = agentLanguage.withLanguage(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, language)
    if (next !== null) fs.writeFileSync(file, next)
  } catch (error) {
    console.error(`[agent-language] ${file}: ${(error as Error).message}`)
  }
}

const configFile = () => path.join(app.getPath('userData'), 'config.json')
const boardLogFile = () => path.join(app.getPath('userData'), 'board.log')

// 맥에서 Finder · Dock 으로 켠 앱은 PATH 가 /usr/bin:/bin 뿐이다. 로그인 셸의 PATH 를 받아 쓴다
function loadLoginPath(): Promise<string | null> {
  const loginShell = process.env.SHELL || '/bin/zsh'
  return new Promise((resolve) => {
    execFile(
      loginShell,
      ['-ilc', `printf '%s%s%s' '${core.PATH_MARK}' "$PATH" '${core.PATH_MARK}'`],
      // 대화형 zsh 는 SIGTERM 을 무시해서 시간이 넘어도 안 끝난다(셸이 느리면 창이 그만큼 늦게 뜬다) — SIGKILL 로 끊는다
      { timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8' },
      (error, stdout) => resolve(core.parseMarkedPath(stdout || '')),
    )
  })
}

// ── 팩 창 찾기 ─────────────────────────────────────────────
// IPC 는 보낸 창 기준 — 맨 위 프레임(앱 화면)에서 온 것만. 하위 프레임 · 서랍 안 페이지는 창 문맥을 얻지 못한다
function ctxOf(event: IpcMainEvent | IpcMainInvokeEvent): PackWindow | null {
  for (const ctx of packWindows) {
    if (ctx.win && !ctx.win.isDestroyed() && event.sender === ctx.win.webContents && event.senderFrame === event.sender.mainFrame) return ctx
  }
  return null
}

// 메뉴 · 메뉴 막대가 다룰 창 — 앞에 있는 팩 창, 없으면 마지막으로 앞에 있던 창, 그것도 없으면 아무 창
function frontCtx(): PackWindow | null {
  const focused = BrowserWindow.getFocusedWindow()
  for (const ctx of packWindows) if (ctx.win === focused) return ctx
  if (lastFocused && packWindows.has(lastFocused)) return lastFocused
  return [...packWindows][0] || null
}

function ctxOfBody(dir: string): PackWindow | null {
  return [...packWindows].find((ctx) => ctx.athenaDir && core.sameDir(ctx.athenaDir, dir)) || null
}

// 열린 창 목록을 앱 설정에 — 다음에 켤 때 다시 연다. 끄는 중(⌘Q)에는 닫히는 창을 빼지 않는다
function saveWindows(): void {
  if (quitting) return
  const dirs = [...packWindows].map((ctx) => ctx.athenaDir).filter(Boolean)
  // 옛 데몬이라 아직 열지 않은 창도 목록에 남긴다 — 데몬을 새로 띄우면 연다
  for (const dir of heldDirs) if (!dirs.some((other) => core.sameDir(other, dir))) dirs.push(dir)
  config = core.withWindows(config, dirs)
  core.saveConfig(configFile(), config)
}

// ── 작업 창 (데몬) — 프로세스는 앱 전체에 하나 ───────────────────────
// 옛 데몬(protocol 이 다른 데몬)에 [나중에] 로 그대로 붙어 쓰는 중 — 창을 본체로 묶지 못해 팩 창이 여럿이면 pane 이 섞인다.
// 그동안은 새 팩 창을 열지 않는다. 창 하나일 때는 지금 그대로 쓴다
let daemonOld = false
const browserUrls = new Map<string, { urls: string[]; active: number }>() // 본체 실제 경로 → 옆 브라우저에 열어 둔 탭 주소(팩을 바꿨다 돌아오면)
let heldDirs: string[] = [] // 옛 데몬이라 켤 때 다시 열지 않은 팩 창 본체 — 맞는 데몬에 붙으면 연다

// 맞는 데몬에 붙었다 — 미뤄 둔 팩 창을 연다
function releaseHeldWindows(): void {
  if (!heldDirs.length) return
  const dirs = heldDirs
  heldDirs = []
  setImmediate(() => {
    for (const dir of dirs) if (core.checkAthenaDir(dir).ok) openBody(dir)
    saveWindows()
  })
}

// 셸 pane 은 데몬이 갖는다(src/daemon) — 앱은 붙어서 보여 주기만 한다. 앱을 닫아도 데몬·셸·에이전트는 계속 돈다
const daemonPaths = () =>
  core.daemonPaths({
    userData: app.getPath('userData'),
    home: app.getPath('home'),
    tmpdir: app.getPath('temp'),
    uid: process.getuid!(),
    endpoint: process.env.ATHENA_STUDIO_ENDPOINT || STUDIO.endpoint,
    socketTag: IDENTITY.socketTag,
  })

// 데몬 쪽 오류 중 화면에 보이는 것 — 연결 끊김 · 붙기 실패는 사전 문구로(나머지 데몬 오류는 데몬이 쓴 글 그대로)
function daemonErrorText(error: Error & { code?: unknown; log?: unknown }): string {
  if (error.code === 'unavailable') return say('error.daemonDisconnected')
  if (error.code === 'attach-failed') return say('error.daemonAttach', { path: error.log })
  return error.message
}

// 데몬과 앱의 프로토콜이 다르다 — 다시 띄우면 모든 pane·에이전트가 닫히므로 묻는다(S3). 창이 여럿이어도 한 번만 묻는다
let restartAsking: Promise<boolean> | null = null
function askRestartDaemon(result: Ensured, parentWindow: BrowserWindow | null): Promise<boolean> {
  if (!restartAsking) {
    restartAsking = (async () => {
      const hello = result.hello as { panes?: number } | null
      const count = (hello && hello.panes) || 0
      const choice = await dialog.showMessageBox(parentWindow as BrowserWindow, {
        type: 'warning',
        message: say('dialog.daemonVersion.message'),
        detail: say('dialog.daemonVersion.detail', { count }),
        buttons: [say('common.later'), say('dialog.daemonVersion.restart')],
        defaultId: 0,
        cancelId: 0,
      })
      if (choice.response !== 1) return false
      await result.connection.call('shutdown').catch(() => null)
      result.connection.close()
      await daemonClient.waitDaemonGone(daemonPaths().socket)
      return true
    })().finally(() => setTimeout(() => (restartAsking = null), 0))
  }
  return restartAsking
}

// 코드 판이 낮은데 바꿔 끼우지 못한 데몬 — 무엇이 닫히는지 앱 안 화면으로 보여 주고(pack-dialogs.ts showOldPanes), 사용자가 누를 때만 다시 띄운다. 앱을 켜 있는 동안 한 번만 · 닫을 pane 이 없거나 목록을 못 읽으면 띄우지 않는다
// pane list 는 attach 전 연결(모든 팩을 본다)로 묻는다 — 다시 띄우면 다른 팩의 pane 도 닫힌다
let oldCodeNoticed = false
let oldCodeAsking = false // 안내를 보낸 뒤에만 [지금 모두 닫기] 를 받는다
async function noticeOldCode(connection: DaemonLinkConnection, parentWindow: BrowserWindow | null): Promise<void> {
  if (oldCodeNoticed) return
  oldCodeNoticed = true
  const view = await oldPanesNotice(() => connection.call('pane list'), os.homedir())
  // 안내를 띄우지 않았으면 "한 번" 을 쓰지 않는다 — 다음 연결 때 다시 본다(그때도 저절로 끄지 않는다)
  if (!view || !parentWindow || parentWindow.isDestroyed()) {
    oldCodeNoticed = false
    return
  }
  oldCodeAsking = true
  const contents = parentWindow.webContents
  if (contents.isLoading()) contents.once('did-finish-load', () => contents.send('old-panes:show', view))
  else contents.send('old-panes:show', view)
}

// 개발용 — 데몬 파일을 고쳤을 때 새로 띄운다(모든 창의 pane 이 닫힌다)
async function restartDaemon(): Promise<void> {
  const ctx = frontCtx()
  const choice = await dialog.showMessageBox((ctx ? ctx.win : null) as BrowserWindow, {
    type: 'warning',
    message: say('dialog.daemonRestart.message'),
    detail: say('dialog.daemonRestart.detail'),
    buttons: [say('common.cancel'), say('dialog.daemonRestart.confirm')],
    defaultId: 0,
    cancelId: 0,
  })
  if (choice.response === 1) await shutdownDaemon(ctx)
}

async function shutdownDaemon(ctx: ReturnType<typeof frontCtx>): Promise<void> {
  const connection = ctx ? await ctx.connectDaemon().catch(() => null) : null
  if (connection) await connection.call('shutdown').catch(() => null)
  // 옛 연결이 닫혀 화면이 screen:disconnected 를 먼저 받은 뒤에 resync 를 보낸다 — 거꾸로 가면 다시 붙는 중에 끊김 표시로 덮인다
  // (옛 데몬이 빨리 내려가면 waitDaemonGone 이 바로 돌아와 resync 가 앞섰다 · 2026-10-28 화면 확인에서 재현). 답 없는 소켓이면 1초만 기다린다
  const detached = [...packWindows].map((each) => each.detachScreen())
  await Promise.race([Promise.all(detached), new Promise((resolve) => setTimeout(resolve, 1000))])
  await daemonClient.waitDaemonGone(daemonPaths().socket)
  for (const each of packWindows) each.send('screen:resync')
}

// 스튜디오 초기화(메뉴 보기) — 처음 켠 것처럼: 현황판 · 데몬(모든 pane · 에이전트)을 끄고 스튜디오 집의 코어 · 본체 · 팩 데이터 ·
// 이 앱의 데몬 파일을 지운 뒤 창 목록을 비우고 앱을 다시 띄운다. 회사 레포 클론 · 언어 설정 · 다른 앱의 접속 파일은 둔다
async function resetStudio(): Promise<void> {
  const ctx = frontCtx()
  const plan = studioHome.resetPlan(STUDIO)
  const choice = await dialog.showMessageBox((ctx ? ctx.win : null) as BrowserWindow, {
    type: 'warning',
    message: say('dialog.studioReset.message'),
    detail: say('dialog.studioReset.detail', { packs: plan.packs.join(', ') || say('dialog.studioReset.noPacks'), path: STUDIO.root }),
    buttons: [say('common.cancel'), say('dialog.studioReset.confirm')],
    defaultId: 0,
    cancelId: 0,
  })
  if (choice.response !== 1) return
  quitting = true // 창이 닫히며 창 목록을 다시 적지 않게
  // 현황판은 본체가 있을 때 그 토큰으로 끈다(지운 뒤에는 끌 방법이 없다)
  for (const board of plan.boards) await stopStaleBoard(board.port, board.dir).catch(() => false)
  const connection = ctx ? await ctx.connectDaemon().catch(() => null) : null
  if (connection) await connection.call('shutdown').catch(() => null)
  for (const each of packWindows) each.detachScreen()
  await daemonClient.waitDaemonGone(daemonPaths().socket)
  try {
    studioHome.resetHome(STUDIO, plan)
  } catch (error) {
    dialog.showErrorBox(say('dialog.studioReset.message'), say('error.studioReset', { message: (error as Error).message }))
  }
  config = core.withWindows(config, [])
  core.saveConfig(configFile(), config)
  app.relaunch()
  app.exit(0)
}

// ── 공용 도우미 — src/main/*.mts(에이전트 모니터 기록 읽기 · Explorer · 파일 뷰어 · 현황판) ─────
// 쓰는 것(기록 폴더 · 화면 문구 · 현황판 로그 · 데몬 자리 · 팩 명령)은 인자로 넘긴다. runPack 은 아래(코어 · 팩 명령)에서 정의돼 부를 때 찾는다
const { findMonitorLogs } = createMonitorLogs({ projectsDir: CLAUDE_PROJECTS, codexSessionsDir: CODEX_SESSIONS })
const { resolveInside } = createFiles({ say })
const { startBoard, stopStaleBoard } = createBoard({ say, boardLogFile, daemonPaths, runPack: (args, options) => runPack(args, options) })

// ── 앱 업데이트(⚙ 설정 팝업 맨 아래 · 개발 앱 체크아웃만 — 결정 D2) — src/main/app-updater.mts ─────────────
// 쓰는 것(electron app · dialog · 화면 문구 · 스튜디오 집 자리 · 팩 창 목록)은 인자로 넘긴다
const { moveToApplicationsAtLaunch, relaunchIfUnfinished, appVersion, appUpdateView, checkAppUpdate, runAppUpdate, restartAppUpdate, showAppUpdateNotice, stopInstallBeforeQuit } = createAppUpdater({ app, dialog, say, language: () => language, studio: STUDIO, packWindows, focusedWindow: () => frontCtx()?.win })

// ── 회사 팩 — 본체 명령(공용) ────────────────────────────────
// 팩 일은 아테나 본체가 한다 — 스튜디오는 `node scripts/athena.mjs pack … --json` 을 부르고, 기다리고, 결과를 보여 준다.
// 약속: 코어 `pack … --json` 출력(contract 4 · 코어는 athena/). 팩 파일 · 링크는 직접 만지지 않는다.
// 가져오기에서 [열고 작업 되살리기] — 되살릴 팩 id. 그 팩을 연 창이 아테나를 켤 때(openAthenaAgent) 한 번 되살리고 지운다
let restoreArmedFor: string | null = null
// 사람에게 묻는 요청 — 요청 폴더 감시를 놓칠 때를 대비해 이만큼마다 한 번 더 읽는다
const REQUESTS_POLL_MS = 30000
const packLogFile = () => path.join(app.getPath('userData'), 'pack.log')

// 아테나 폴더 · 스튜디오 코어 준비 · 코어 · 팩 명령 실행 — src/main/core-runner.mts(PACK_TIMEOUTS 도 거기 — 팩을 바꾸는 명령은 시간이 넘어도 끊지 않는다).
// 쓰는 것(electron app · dialog · 화면 문구 · 지금 언어 · 스튜디오 집 자리 · 코어 번들 · 데몬 자리 · 팩 로그 자리)은 인자로 넘긴다
const { athenaReposRoot, prepareStudioCore, updateStudioCore, updateGate, showCoreUpdateNotice, revealCoreUpdateBackup, coreInstallError, runCore, runPack, contractBlock } = createCoreRunner({ app, shell, changelog: changelogFile(app.isPackaged, process.resourcesPath), changelogVersions: changelogVersionsFile(app.isPackaged, process.resourcesPath), say, language: () => language, studio: STUDIO, coreBundle: CORE_BUNDLE, daemonPaths, packLogFile, onUpdateState: (running) => { for (const ctx of packWindows) ctx.send('core-update:state', running) }, onCaughtUp: (outcome) => afterCoreUpdate(outcome) })

// [Finder 에서 보기] — 방금 만든 파일만
let lastPackFile: string | null = null
function packReveal(): void {
  if (lastPackFile && fs.existsSync(lastPackFile)) shell.showItemInFolder(lastPackFile)
}

// 열린 팩 창들의 팩 id — 팩 줄이 '열려 있음' 을 보여 준다
const openPackIds = (): string[] => [...packWindows].map((ctx) => ctx.packState.current && ctx.packState.current.id).filter((id): id is string => Boolean(id))

// 레지스트리가 바뀌었다(이름 · 이미지 · 가져오기 · 새 팩) — 모든 팩 창의 목록을 새로
function refreshAllPacks(): void {
  for (const ctx of packWindows) ctx.refreshPacks().catch(() => {})
}

// ── 팩 창 ─────────────────────────────────────────────────
// 창 하나 = 팩 본체 하나. welcome — 앱을 켤 때 첫 창이면 시작 화면 규칙(launchWelcome)을 본다
function createPackWindow(athenaDir: string | null, { welcome = false }: { welcome?: boolean } = {}): PackWindow {
  // 처음 칸만 — 나머지(send · athenaState · daemonCall …)는 아래에서 붙인다
  const start: Pick<PackWindow, 'athenaDir' | 'win' | 'packState' | 'packBusy' | 'packAbort' | 'uiTab'> = {
    athenaDir: athenaDir || null,
    win: null,
    packState: { supported: false },
    packBusy: null, // 지금 하는 일(가져오기 · 내보내기 …) — 창마다 한 번에 하나
    packAbort: null, // 기다리는 중 · 검사 중이면 취소할 수 있다
    uiTab: 'work',
  }
  const ctx = start as PackWindow
  syncAgentLanguage(ctx.athenaDir)
  // ── 데몬 연결 · pane · 작업 공간 · 에이전트 모니터 · pane [상세] · 따라잡기 — src/main/*.mts(ctx 에 같은 이름으로 붙는다) ──
  let launchWelcome: boolean | null = welcome ? null : false // 켤 때 시작 화면 — 첫 창만 정한다(null = 아직 안 정함)
  let packBoardPort: number | null = null // 이 본체 현황판 포트(pack status) — 옛 본체면 null(앱 설정 boardPort)
  const monitor = newMonitor()

  const send = (channel: string, ...args: unknown[]): void => {
    if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(channel, ...args)
  }
  ctx.send = send
  ctx.packProgress = (step: unknown) => send('pack:progress', step)

  ctx.athenaState = () => {
    const check = core.checkAthenaDir(ctx.athenaDir)
    return {
      athenaDir: ctx.athenaDir,
      valid: check.ok,
      missing: check.missing,
      boardUrl: core.boardUrl(boardPortNow()),
      installDir: STUDIO.core, // 처음 켤 때 앱이 코어를 푸는 자리(~/.athena-studio/core)
      tabKey: isMac ? '⌘' : 'Alt+',
      platform: process.platform,
      athenaWorkspace: core.ATHENA_WORKSPACE, // 하단 에이전트 모니터는 이 이름이고 아테나 폴더인 작업 공간에서만 보인다
      athenaRealDir: ctx.athenaDir ? core.realDir(ctx.athenaDir) : null, // 화면은 심볼릭 링크를 못 풀어서 main 이 푼 경로도 준다
    }
  }

  // 데몬 연결(창마다 하나 · 이 창의 본체로 묶인다 · protocol 5) — 옛 데몬 표시(daemonOld)는 main.mts 가 갖는다
  installDaemonLink(ctx, { say, daemonPaths, daemonErrorText, askRestartDaemon, setDaemonOld: (old) => (daemonOld = old), noticeOldCode, releaseHeldWindows, openUrl: (target, url) => openUrl(target, url, { background: true }) })
  const daemonCall = ctx.daemonCall
  // pane · 탭 · 작업 공간 닫기 · 새 작업 공간 · 팩 레포 더하기 · 빼기 · 우클릭 메뉴
  // 묶음은 runCore · runPack 답에서 읽는 칸만 적은 모양으로 받는다(같은 함수)
  installWorkspaces(ctx, { app, dialog, Menu, say, studio: STUDIO, tabKey: TAB_KEY, runCore: runCore as unknown as Parameters<typeof installWorkspaces>[1]['runCore'] })
  // 에이전트 모니터 — monitor 는 위(팩을 바꿀 때 resetMonitor 가 비운다)
  installAgentMonitor(ctx, { monitor, findMonitorLogs })
  // pane [상세] · pane 목록 갱신(pollPanes) · 작업 공간 브랜치
  installPaneWatch(ctx, { monitor, paneTokens })
  // 팩 본체가 주 본체 코어보다 뒤처졌으면 따라잡기(catchUpBody)
  installCatchUp(ctx, { studio: STUDIO, updating: () => updateGate.active(), runPack: runPack as unknown as Parameters<typeof installCatchUp>[1]['runPack'], packLogFile })

  // ── 오른쪽 Explorer · 아테나 에이전트 · 되살리기 · 팩 레포 · 현황판 · 요청 · [작업] — src/main/*.mts ──
  // ctx 에 같은 이름으로 붙는다(부르는 쪽 · IPC 는 그대로). 쓰는 것(화면 문구 · 코어 명령 · 현황판 · 앱 설정)은 인자로 넘긴다
  installExplorer(ctx, { say, resolveInside })
  installAthenaAgent(ctx, { say, runPack, waitCoreUpdate: () => updateGate.wait(), disarmRestore: () => (restoreArmedFor = null), chooseAgent: async () => {
    const choice = await dialog.showMessageBox(ctx.win as BrowserWindow, {
      type: 'question', message: say('agent.chooseTitle'), detail: say('agent.chooseDetail'),
      buttons: ['Claude', 'Codex', say('agent.chooseCancel')], defaultId: 0, cancelId: 2,
    })
    return choice.response === 0 ? 'claude' : choice.response === 1 ? 'codex' : null
  } })
  installPackRepos(ctx, { say, runPack, daemonPaths })
  // 서버 탐색기 · 서버 목록(pack.json servers) — 실제로 읽을 때마다 서버 문제 알림 판정(src/main/server-alert.mts)
  installServerStatus(ctx, { onRead: (reply) => serverAlerts.read(ctx, reply) })
  installSshSetup(ctx, { dialog })
  // 요청 목록은 이 창 변수 그대로 — pane [상세] 도 읽는다
  let requestsState: RequestsState = { supported: false, requests: [], error: null }
  installWork(ctx, {
    say,
    runCore,
    runPack,
    startBoard,
    stopStaleBoard,
    waitCoreUpdate: () => updateGate.wait(),
    reloadKey,
    language: () => language,
    requestsPollMs: REQUESTS_POLL_MS,
    trayRequestsChanged: (target) => {
      trayRequestsChanged(target as PackWindow)
      // 폰은 앞 창의 요청을 본다 — 앞 창 것이 바뀌었을 때만 알린다(src/main/mobile-dev.mts requestsChanged)
      if (mobileDev && target === frontCtx()) mobileDev.requestsChanged(pushGate())
    },
    appConfig: () => config,
    saveAppConfig: (next) => {
      config = next as AppConfig
      core.saveConfig(configFile(), config)
    },
    packBoardPort: () => packBoardPort,
    setPackBoardPort: (port) => (packBoardPort = port),
    requestsState: () => requestsState,
    setRequestsState: (next) => (requestsState = next),
    logRequestsError: (line) => void appendPackLog(packLogFile(), `\n── ${new Date().toISOString()} requests ${line}\n`),
  })
  const boardPortNow = ctx.boardPortNow

  // ── 아테나 폴더 · 회사 팩 · 팩 표시 이름 · 이미지 · 옆 브라우저 · 창 — src/main/*.mts ──
  // ctx 에 같은 이름으로 붙는다(부르는 쪽 · IPC 는 그대로). 쓰는 것(electron · 화면 문구 · 코어 명령 · 창 찾기 · 앱 값)은 인자로 넘긴다
  installAthenaDir(ctx, {
    app,
    dialog,
    say,
    studio: STUDIO,
    athenaReposRoot,
    prepareStudioCore,
    coreInstallError,
    ctxOfBody,
    saveWindows,
    syncAgentLanguage,
    monitor,
    setPackBoardPort: (port) => (packBoardPort = port),
    hasTray,
    pollTray,
  })
  installPacks(ctx, {
    app,
    dialog,
    Menu,
    say,
    studio: STUDIO,
    runPack,
    contractBlock,
    packWindows,
    openPackIds,
    refreshAllPacks,
    ctxOfBody,
    openBody,
    daemonOld: () => daemonOld,
    restoreArmedFor: () => restoreArmedFor,
    disarmRestore: () => (restoreArmedFor = null),
    setLastPackFile: (file) => (lastPackFile = file),
    launchWelcome: () => launchWelcome,
    setLaunchWelcome: (value) => (launchWelcome = value),
    updating: () => updateGate.active(),
    packListFile: () => path.join(app.getPath('userData'), 'pack-lists.json'),
  })
  // 떼어 낸 서랍 창 — [새 창으로] 를 누르면 웹 · 시뮬레이터 두 탭이 함께 옮겨 가는 창(옆 브라우저 · 시뮬레이터보다 먼저 — 둘이 그 창을 host 로 쓴다)
  installDrawerWindow(ctx, { appBackground: APP_BACKGROUND })
  // 옆 브라우저 — 창마다 서랍 하나(탭 뷰는 그 안에 · 본체별 탭 주소 browserUrls 는 창끼리 같이 쓴다)
  installSideBrowser(ctx, { say, browserUrls, browserPartition: BROWSER_PARTITION, watchConsoleSends, appBackground: APP_BACKGROUND })
  // 시뮬레이터 칸 — 서랍의 [시뮬레이터] 탭(본체 코어 scripts/sim.mjs 를 부른다)
  installSimulator(ctx)
  // 창 — 만들고 focus · close · closed 를 건다
  installPackWindow(ctx, {
    packWindows,
    openPackIds,
    saveWindows,
    openUrl,
    hasTray,
    pollTray,
    monitor,
    appIcon: APP_ICON,
    appBackground: APP_BACKGROUND,
    quitting: () => quitting,
    lastFocused: () => lastFocused,
    setLastFocused: (next) => (lastFocused = next as PackWindow | null),
  })
  packWindows.add(ctx)
  ctx.prepareBoardPort()
  ctx.watchRequests()
  return ctx
}

// 본체 경로 → 그 창(있으면 앞으로, 없으면 새로). 창 하나 = 본체 하나
function openBody(body: unknown): { error?: string; code?: string; existing?: boolean } {
  if (typeof body !== 'string' || !path.isAbsolute(body) || !core.checkAthenaDir(body).ok) return { error: say('pack.open.badBody') }
  const existing = ctxOfBody(body)
  if (existing) {
    existing.show()
    return { existing: true }
  }
  if (daemonOld) return { error: say('pack.open.oldDaemon'), code: 'old-daemon' }
  try {
    core.ensureAthenaConfig(body, athenaReposRoot(body))
  } catch {}
  const ctx = createPackWindow(body)
  saveWindows()
  ctx.show()
  return { existing: false }
}

// ── 새 창 · 링크 ──────────────────────────────────────────
// 터미널 링크 · 맨 위 페이지 이동 — localhost(계획서 · 테스트 화면)는 그 창 옆 브라우저, 그 밖 http(s) 는 기본 브라우저
// ctx — 링크를 연 팩 창(묶음마다 문맥 타입이 달라 object 로 받는다 · 들어오는 것은 모두 createPackWindow 의 ctx)
// background — 에이전트가 연 것(open-url). 새 결정 콘솔이 보던 화면을 뺏지 않는다
function openUrl(ctx: object | null, url: string, options: { background?: boolean } = {}): 'deny' | 'panel' | 'external' {
  const target = core.openTarget(url)
  if (target === 'external') shell.openExternal(url)
  if (target === 'panel' && ctx) (ctx as PackWindow).openInBrowser(url, options)
  return target
}

// 새 창 요청 — 팩 창 · 그 밖 화면에서 온 것은 링크와 같은 규칙(localhost 는 그 창 옆 브라우저, 그 밖 http(s) 는 기본 브라우저).
// 옆 브라우저 안에서 연 새 창은 같은 탭으로. 새 BrowserWindow 는 만들지 않는다
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    const owner = [...packWindows].find((ctx) => ctx.isBrowserContents(contents))
    if (owner) {
      if (core.isWebUrl(url)) contents.loadURL(url)
    } else {
      const fromWindow = [...packWindows].find((ctx) => ctx.win && contents === ctx.win.webContents)
      openUrl(fromWindow || frontCtx(), url)
    }
    return { action: 'deny' }
  })
  contents.on('will-attach-webview', (event) => event.preventDefault())
})

const BROWSER_PARTITION = 'persist:studio-browser'
const CONSOLE_CLOSE_MS = 1200 // [이대로 진행] 뒤 '✅ 보냄' 을 잠깐 보여 주고 그 탭을 닫는다

// 결정 콘솔이 보내기를 마치면 그 콘솔 탭만 닫는다(남은 콘솔이 없으면 서랍도 — side-browser.mts closeSentConsole). 세션은 창끼리 같이 쓰니 한 번만 건다
let consoleWatched = false
function watchConsoleSends(browserSession: Session): void {
  if (consoleWatched) return
  consoleWatched = true
  browserSession.webRequest.onCompleted((details) => {
    const contents = details.webContents
    if (!contents || contents.isDestroyed()) return
    const owner = [...packWindows].find((ctx) => ctx.isBrowserContents(contents))
    if (!owner) return
    if (!core.isConsoleSent({ method: details.method, url: details.url, statusCode: details.statusCode, pageUrl: contents.getURL() })) return
    setTimeout(() => owner.closeSentConsole(contents), CONSOLE_CLOSE_MS)
  })
}

// 보일 때만 2초마다 창마다 pane 목록 · 브랜치
let panesTimer: ReturnType<typeof setInterval> | undefined = undefined
function startPanesPolling(): void {
  clearInterval(panesTimer)
  panesTimer = setInterval(() => {
    for (const ctx of packWindows) ctx.pollPanes().catch(() => {})
  }, 2000)
}

// ── 메뉴 막대(Tray) — 앞에 있는 창의 팩만 — src/main/tray.mts ───────────────────
// 쓰는 것(화면 문구 · 앞 창 찾기 · 열린 팩 창 · 지난 창 다시 열기)은 인자로 넘긴다. tray · 패널 창은 바뀌는 값이라 hasTray() · trayPanel() 로 읽는다
const { createTray, refreshTray, sendTrayUpdate, pollTray, trayRequestsChanged, pushGate, showWindow, hasTray, trayPanel } = setupTray({
  say,
  frontCtx,
  packWindows,
  openSavedWindows,
  claudeProjects: CLAUDE_PROJECTS,
  codexSessions: CODEX_SESSIONS,
  // 폰 푸시(확인 요청 · 일 끝남) — 메뉴 막대가 읽은 pane 을 모바일 길에 넘긴다(켜졌을 때만 · src/main/mobile-dev.mts panesPolled)
  // 맥 알림과 같은 거르기([알림 끄기] · 지금 보는 pane)를 같이 넘긴다
  onPanes: (ctx, panes, gate) => {
    if (mobileDev) mobileDev.panesPolled(ctx as unknown as Parameters<NonNullable<MobileDev>['panesPolled']>[0], panes, gate)
  },
})

// ── 서버 문제 알림 — 맥 알림 · 폰 푸시(칸이 닫혀 있어도 5분마다 읽기) — src/main/server-alert.mts ──
const serverAlerts = setupServerAlerts({
  say,
  packWindows,
  gate: () => pushGate(),
  push: (events, gate) => {
    if (mobileDev) mobileDev.serverAlerts(events, gate)
  },
})

// ── 창 · 메뉴 ─────────────────────────────────────────────
// 지난번에 열려 있던 팩 창들을 다시 연다 — 첫 창만 시작 화면 규칙을 본다. 본체가 없으면 처음 화면(아테나 폴더 고르기) 창 하나.
// 첫 창은 바로 만든다(showWindow 가 곧바로 찾는다). 두 번째 창부터는 데몬 버전을 본 뒤 — 옛 데몬이면 열지 않고 남겨 둔다
function openSavedWindows(): void {
  const dirs = core.windowDirs(config, core.sameDir).filter((dir) => core.checkAthenaDir(dir).ok)
  if (!dirs.length) {
    createPackWindow(config.athenaDir || null, { welcome: true })
    return
  }
  const first = createPackWindow(dirs[0] as string, { welcome: true })
  if (dirs.length === 1) return
  heldDirs = dirs.slice(1)
  first
    .connectDaemon()
    .catch(() => null)
    .then((): unknown => {
      if (!daemonOld) return releaseHeldWindows()
      if (!heldDirs.length) return undefined
      const notice = { type: 'info' as const, message: say('pack.open.heldWindows', { count: heldDirs.length }) }
      return (first.win ? dialog.showMessageBox(first.win, notice) : dialog.showMessageBox(notice)).catch(() => null)
    })
}

// 메뉴 [보기 → 언어] — 언어 이름은 그 언어로, 검수 전 사전은 그 언어의 '검수 전' 표시를 붙인다
function languageMenu(): MenuItemConstructorOptions[] {
  return i18n.LANGUAGES.map((lang) => {
    const dictionary = DICTIONARIES[lang] as Dictionary
    const draft = dictionary['meta.status'] === 'draft' ? ` (${dictionary['meta.draftLabel']})` : ''
    return { label: `${dictionary['meta.name']}${draft}`, type: 'radio', checked: lang === language, click: () => setLanguage(lang) }
  })
}

// 배포판 Resources 의 THIRD_PARTY_NOTICES.txt 를 기본 앱(텍스트 편집기)으로 연다 — 못 열면 이유를 알림 창으로
function openThirdPartyNotices(): void {
  const file = path.join(process.resourcesPath, 'THIRD_PARTY_NOTICES.txt')
  shell.openPath(file).then((error) => {
    if (error) dialog.showMessageBox({ type: 'warning', message: say('menu.app.notices'), detail: `${file}\n${error}` }).catch(() => null)
  })
}

// Electron role 항목도 라벨을 사전에서 준다(role 기본 라벨은 영어 고정이라 앱 언어와 어긋난다)
function appMenu(): MenuItemConstructorOptions {
  const name = DISPLAY_NAME // 보이는 이름(정보 창과 같다) — app.getName() 은 데이터 폴더 이름 Athena Studio
  return {
    role: 'appMenu',
    submenu: [
      { role: 'about', label: say('menu.app.about', { name }) },
      // 제3자 고지 — 배포판에만 있다(scripts/package-mac.js 가 Resources 에 넣는다 · 약관 EULA 제10조가 가리킨다)
      ...(app.isPackaged ? [{ label: say('menu.app.notices'), click: () => openThirdPartyNotices() }] : []),
      { type: 'separator' },
      { role: 'services', label: say('menu.app.services') },
      { type: 'separator' },
      { role: 'hide', label: say('menu.app.hide', { name }) },
      { role: 'hideOthers', label: say('menu.app.hideOthers') },
      { role: 'unhide', label: say('menu.app.unhide') },
      { type: 'separator' },
      { role: 'quit', label: say('menu.app.quit', { name }) },
    ],
  }
}

function windowMenu(): MenuItemConstructorOptions {
  const items: MenuItemConstructorOptions[] = isMac
    ? [{ role: 'minimize', label: say('menu.window.minimize') }, { role: 'zoom', label: say('menu.window.zoom') }, { type: 'separator' }, { role: 'front', label: say('menu.window.front') }]
    : [{ role: 'minimize', label: say('menu.window.minimize') }, { role: 'close', label: say('menu.window.close') }]
  return { role: 'windowMenu', label: say('menu.window'), submenu: items }
}

// 메뉴는 앞에 있는 팩 창에 보낸다
const toFront = (channel: string, ...args: unknown[]) => (): void => {
  const ctx = frontCtx()
  if (ctx) ctx.send(channel, ...args)
}

// pane 이동 단축키 ⌘⇧I J K L — 메뉴 accelerator 로도 달지만 맥에서 ⌘⇧J · ⌘⇧K 는 다른 앱이 전역으로 먼저 가져가는 경우가 있어
// (실측: 앱 밖 단계에서 사라져 before-input-event 에도 안 온다) 앱 창이 포커스를 가진 동안만 globalShortcut 으로도 받는다
const PANE_FOCUS_KEYS: ReadonlyArray<{ key: string; command: string }> = [
  { key: 'J', command: 'focus-left' },
  { key: 'L', command: 'focus-right' },
  { key: 'I', command: 'focus-up' },
  { key: 'K', command: 'focus-down' },
]
const registeredPaneKeys = new Set<string>()

function syncPaneShortcuts(): void {
  const focused = BrowserWindow.getFocusedWindow()
  const wanted = isMac && !quitting && !!focused && [...packWindows].some((ctx) => ctx.win === focused)
  if (!wanted) {
    for (const accelerator of registeredPaneKeys) globalShortcut.unregister(accelerator)
    registeredPaneKeys.clear()
    return
  }
  for (const { key, command } of PANE_FOCUS_KEYS) {
    const accelerator = `${TAB_KEY}+Shift+${key}`
    if (registeredPaneKeys.has(accelerator)) continue
    try {
      // 실패해도 메뉴 accelerator 가 그대로 남는다
      if (globalShortcut.register(accelerator, () => toFront('screen:command', command)())) registeredPaneKeys.add(accelerator)
    } catch {
      // 등록하지 못해도 메뉴 단축키로 동작한다
    }
  }
}

function installPaneShortcuts(): void {
  // 창이 바뀔 때 blur 다음에 focus 가 와서 한 틱 뒤 현재 포커스 창을 보고 맞춘다
  const resync = (): void => void setImmediate(syncPaneShortcuts)
  app.on('browser-window-focus', resync)
  app.on('browser-window-blur', resync)
  app.on('will-quit', () => globalShortcut.unregisterAll())
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [appMenu()] : []),
    {
      label: say('menu.file'),
      submenu: [
        { label: say('menu.file.pack'), accelerator: `${TAB_KEY}+Shift+P`, click: toFront('pack:command', 'picker') },
        { label: say('menu.file.packImport'), click: toFront('pack:command', 'import') },
        { label: say('menu.file.packExport'), click: toFront('pack:command', 'export') },
        { type: 'separator' },
        { label: say('menu.file.pickAthena'), click: toFront('athena:pick') },
        { type: 'separator' },
        { label: say('menu.file.newTab'), accelerator: `${TAB_KEY}+T`, click: toFront('screen:command', 'new-tab') },
        { label: say('menu.file.newWorkspace'), accelerator: `${TAB_KEY}+Shift+T`, click: toFront('screen:command', 'new-workspace') },
        { label: say('menu.file.closePane'), accelerator: `${TAB_KEY}+W`, click: toFront('screen:command', 'close-pane') },
        { label: say('menu.file.closeTab'), accelerator: `${TAB_KEY}+Alt+W`, click: toFront('screen:command', 'close-tab') },
        { type: 'separator' },
        // ⌘W 는 pane 닫기라 창 닫기는 ⌘⇧W(S6)
        isMac ? { role: 'close', label: say('menu.file.closeWindow'), accelerator: 'Command+Shift+W' } : { role: 'quit', label: say('menu.file.quit') },
      ],
    },
    {
      label: say('menu.edit'),
      submenu: [
        { role: 'copy', label: say('menu.edit.copy') },
        { role: 'paste', label: say('menu.edit.paste') },
        { role: 'selectAll', label: say('menu.edit.selectAll') },
        { type: 'separator' },
        { label: say('menu.edit.addServer'), click: toFront('pack:command', 'add-server') },
      ],
    },
    {
      label: say('menu.view'),
      submenu: [
        { label: say('menu.view.work'), accelerator: `${TAB_KEY}+1`, click: toFront('tab:switch', 'work') },
        { label: say('menu.view.board'), accelerator: `${TAB_KEY}+2`, click: toFront('tab:switch', 'board') },
        { type: 'separator' },
        { label: say('menu.view.browser'), accelerator: `${TAB_KEY}+Shift+B`, click: toFront('browser:toggle') },
        { label: say('menu.view.reattach'), click: toFront('screen:resync') },
        { label: say('menu.view.restartDaemon'), click: () => restartDaemon() },
        { label: say('menu.view.resetStudio'), click: () => resetStudio() },
        { type: 'separator' },
        { label: say('menu.view.language'), submenu: languageMenu() },
        { type: 'separator' },
        { role: 'resetZoom', label: say('menu.view.resetZoom') },
        { role: 'zoomIn', label: say('menu.view.zoomIn') },
        { role: 'zoomOut', label: say('menu.view.zoomOut') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: say('menu.view.fullscreen') },
        { role: 'toggleDevTools', label: say('menu.view.devTools') },
      ],
    },
    {
      label: say('menu.pane'),
      submenu: [
        { label: say('menu.pane.splitRight'), accelerator: `${TAB_KEY}+D`, click: toFront('screen:command', 'split-right') },
        { label: say('menu.pane.splitDown'), accelerator: `${TAB_KEY}+Shift+D`, click: toFront('screen:command', 'split-down') },
        { type: 'separator' },
        { label: say('menu.pane.focusLeft'), accelerator: `${TAB_KEY}+Shift+J`, click: toFront('screen:command', 'focus-left') },
        { label: say('menu.pane.focusRight'), accelerator: `${TAB_KEY}+Shift+L`, click: toFront('screen:command', 'focus-right') },
        { label: say('menu.pane.focusUp'), accelerator: `${TAB_KEY}+Shift+I`, click: toFront('screen:command', 'focus-up') },
        { label: say('menu.pane.focusDown'), accelerator: `${TAB_KEY}+Shift+K`, click: toFront('screen:command', 'focus-down') },
        { type: 'separator' },
        { label: say('menu.pane.tabPrev'), accelerator: `${TAB_KEY}+Shift+[`, click: toFront('screen:command', 'tab-prev') },
        { label: say('menu.pane.tabNext'), accelerator: `${TAB_KEY}+Shift+]`, click: toFront('screen:command', 'tab-next') },
        { label: say('menu.pane.workspacePrev'), accelerator: `${TAB_KEY}+Shift+Up`, click: toFront('screen:command', 'workspace-prev') },
        { label: say('menu.pane.workspaceNext'), accelerator: `${TAB_KEY}+Shift+Down`, click: toFront('screen:command', 'workspace-next') },
        { type: 'separator' },
        // VSCode 와 같게 — ⌘B 왼쪽 · ⌘⌥B 오른쪽
        { label: say('menu.pane.toggleSpaces'), accelerator: `${TAB_KEY}+B`, click: toFront('screen:command', 'toggle-spaces') },
        { label: say('menu.pane.togglePanel'), accelerator: `${TAB_KEY}+Alt+B`, click: toFront('screen:command', 'toggle-panel') },
      ],
    },
    windowMenu(),
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ── IPC — 모두 보낸 창의 문맥으로 ─────────────────────────────
// 언어 사전 — preload 가 처음 한 번 동기로 받는다(화면이 첫 글자를 그리기 전에). 읽기 전용 데이터
ipcMain.on('i18n:get', (event) => (event.returnValue = i18nPayload()))

// handle(채널, (ctx, ...args) => …) — 팩 창 화면에서 온 것만. 문맥이 없으면(하위 프레임 · 닫힌 창) 거절
// 화면이 넘긴 값은 믿지 않는다 — 받는 쪽 매개변수 타입은 그 코드가 다루는 모양(문자열로 바꾸기 · 칸 검사는 그 자리에서 한다)
function handle<Args extends unknown[]>(channel: string, work: (ctx: PackWindow, ...args: Args) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    const ctx = ctxOf(event)
    if (!ctx) return { error: say('ipc.noWindow') }
    return work(ctx, ...(args as Args))
  })
}
function listen<Args extends unknown[]>(channel: string, work: (ctx: PackWindow, ...args: Args) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    const ctx = ctxOf(event)
    if (ctx) work(ctx, ...(args as Args))
  })
}

handle('athena:state', (ctx) => ctx.athenaState())
handle('athena:pick', (ctx) => ctx.pickAthenaDir())
handle('athena:install', (ctx) => ctx.installAthena())
// 회사 팩 — 본체 명령을 부르고 결과만 화면에. 문자열 · 고른 값만 받는다
handle('pack:list', (ctx) => ctx.refreshPacks())
handle('pack:open', (ctx, id: unknown, options: Loose) => ctx.packOpen(String(id), { newWindow: Boolean(options && options.newWindow) }))
handle('pack:new', (ctx) => ctx.packNew())
handle('pack:cancel', (ctx) => {
  if (ctx.packAbort) ctx.packAbort.abort()
  return { ok: true }
})
handle('pack:inspect', (ctx, kind: unknown, source: unknown) => ctx.packInspect(String(kind), typeof source === 'string' ? source : null))
handle('pack:import', (ctx, token: unknown, choice: unknown) => ctx.packImport(String(token), String(choice)))
handle('pack:export', (ctx, kind: unknown) => ctx.packExport(kind === 'backup' ? 'backup' : 'share'))
handle('pack:reveal', () => packReveal())
// 코어 업데이트 팝업의 [폴더 열기] — 팝업이 보인 백업 폴더만
handle('old-panes:close-all', async (ctx) => {
  if (!oldCodeAsking) return
  oldCodeAsking = false
  await shutdownDaemon(ctx)
})
handle('core-update:running', () => updateGate.active())
handle('core-update:reveal', (_ctx, dir: unknown) => revealCoreUpdateBackup(String(dir)))
handle('pack:icon', (ctx, id: unknown) => ctx.packIcon(String(id)))
handle('pack:set-name', (ctx, id: unknown, name: unknown) => ctx.packSetName(String(id), typeof name === 'string' ? name : null))
handle('pack:set-icon', (ctx, id: unknown, clear: unknown, usePicked: unknown) => ctx.packSetIcon(String(id), clear === true, usePicked === true))
handle('pack:pick-icon', (ctx, kind: unknown) => ctx.packPickIcon(kind === 'repo' ? 'repo' : 'pack'))
handle('repo:icon', (ctx, name: unknown) => ctx.repoIcon(String(name)))
handle('repo:set-name', (ctx, name: unknown, displayName: unknown) => ctx.repoSetName(String(name), typeof displayName === 'string' ? displayName : null))
handle('repo:set-icon', (ctx, name: unknown, clear: unknown, usePicked: unknown) => ctx.repoSetIcon(String(name), clear === true, usePicked === true))
handle('pack:context-menu', (ctx, id: unknown, point: unknown) => ctx.packContextMenu(String(id), point && typeof point === 'object' ? (point as Point) : null))
// 이 창 닫기 — 시작 화면에서 다른 팩을 열고 나면(창이 하나뿐이면 닫지 않는다)
handle('window:close', (ctx) => {
  if (packWindows.size > 1) setImmediate(() => ctx.close())
  return { closed: packWindows.size > 1 }
})
handle('screen:attach', (ctx) => ctx.attachScreen())
handle('pack:repos', (ctx) => ctx.packRepos())
handle('app-update:status', () => appUpdateView())
handle('app-update:check', () => checkAppUpdate())
handle('app-update:run', () => runAppUpdate())
handle('app-update:restart', () => restartAppUpdate())
handle('settings:merge', (ctx) => ctx.mergeSettings())
handle('settings:set-merge', setMergeFromScreen)
handle('pack:call-info', (ctx, name: unknown) => ctx.callInfo(String(name || '')))
handle('pack:call-start', (ctx, name: unknown, options: Loose) => ctx.callStart(String(name || ''), { branch: String((options && options.branch) || ''), reuse: Boolean(options && options.reuse) }))
handle('pack:restore-arm', (ctx, id: unknown) => (restoreArmedFor = typeof id === 'string' && id ? id : null))
handle('pack:restore-disarm', () => (restoreArmedFor = null))
handle('pack:restore-now', (ctx) => ctx.restoreNow())
handle('pack:restore-discard', (ctx) => ctx.packRestore({ discard: true }))
// 아테나 켜기 · 새 탭은 아테나 폴더마다 하나씩 — 데몬이 새로 뜬 뒤 다시 붙기 · 빈 창 셸 탭 · 여러 창이 겹쳐도 아테나 작업 공간 · 에이전트를 둘 만들지 않는다
const screenQueue = core.keyedQueue()
const screenKey = (ctx: PackWindow) => core.realDir(ctx.athenaDir || '')
handle('agent:open', (ctx, size: Loose, options: Loose) => screenQueue(screenKey(ctx), () => ctx.openAthenaAgent(cellSize(size), { keepView: Boolean(options && options.keepView) })))
// 이 창 아테나가 codex 면 본체 훅을 Codex 가 믿는지(athena-agent.mts codexHookTrust · 확인만)
handle('agent:hook-trust', (ctx, engine: unknown) => ctx.codexHookTrust(typeof engine === 'string' ? engine : undefined))
handle('tab:new', (ctx, size: Loose) => screenQueue(screenKey(ctx), () => ctx.newTab(cellSize(size))))
handle('tab:select', (ctx, tabId: unknown) => ctx.daemonCall('tab select', { tab: String(tabId) }))
handle('tab:close', (ctx, tabId: unknown) => ctx.closeTab(String(tabId)))
// 탭 이름 바꾸기 — 비우면 데몬이 이름을 지워 화면이 기본 이름(탭 N)을 쓴다
handle('tab:rename', (ctx, tabId: unknown, label: unknown) => ctx.daemonCall('tab rename', { tab: String(tabId), label: typeof label === 'string' ? label.trim().slice(0, 60) : '' }))
handle('workspace:select', (ctx, workspaceId: unknown) => ctx.daemonCall('workspace select', { workspace: String(workspaceId) }))
handle('workspace:new', (ctx, size: Loose) => ctx.newWorkspace(cellSize(size)))
handle('workspace:open-dir', (ctx, dir: unknown, size: Loose) => (typeof dir === 'string' && path.isAbsolute(dir) ? ctx.openWorkspaceDir(dir, cellSize(size)) : { error: 'bad dir' }))
handle('pack:delete', (ctx, id: unknown, options: Loose) => ctx.deletePack(String(id), { withWorktrees: Boolean(options && options.withWorktrees) }))
handle('pack:body-behind', (ctx) => ctx.bodyBehind())
handle('pack:remove-repo', (ctx, name: unknown) => (typeof name === 'string' && /^[\w.-]+$/.test(name) ? ctx.removeRepo(name) : { ok: false, error: 'usage' }))
handle('workspace:close', (ctx, workspaceId: unknown) => ctx.closeWorkspace(String(workspaceId || '')))
handle('space:context-menu', (ctx, target: Loose, point: unknown) => ctx.spaceContextMenu({ repo: target && typeof target.repo === 'string' ? target.repo : null, workspace: target && typeof target.workspace === 'string' ? target.workspace : null }, point && typeof point === 'object' ? (point as Point) : null))
handle('pack:add-repo', (ctx, dir: unknown, name: unknown) => (typeof dir === 'string' && path.isAbsolute(dir) ? ctx.addRepo(dir, typeof name === 'string' && name ? name : null) : { ok: false, error: 'usage' }))
// 서버(코어 server hosts · add · remove) · 서버 줄 누르기(접속 터미널) · 하단 서버 상태 칸 — 이름 · 별칭은 글자 · 숫자 · . _ - 만
const SERVER_NAME = /^[a-z0-9][a-z0-9-]*$/
handle('server:list', (ctx) => ctx.serverList())
handle('server:hosts', (ctx) => ctx.serverHosts())
handle('server:remove', (ctx, name: unknown) => (typeof name === 'string' && SERVER_NAME.test(name) ? ctx.removeServer(name) : { ok: false, error: 'usage' }))
handle('server:open', (ctx, name: unknown, size: Loose) => (typeof name === 'string' && SERVER_NAME.test(name) ? ctx.openServer(name, cellSize(size)) : { error: 'usage' }))
handle('server:context-menu', (ctx, point: unknown) => ctx.serverContextMenu(point && typeof point === 'object' ? (point as Point) : null))
handle('server:status', (ctx) => ctx.serverStatus())
// 서버 등록 팝업(main/ssh-setup.mts) — 칸 값은 글자만 받고 검사는 그쪽(lib/ssh-config.mts checkHost)
const hostInput = (value: Loose): HostInput | null => {
  if (!value || typeof value !== 'object') return null
  const fields = ['alias', 'user', 'host', 'port', 'key'] as const
  if (!fields.every((field) => typeof value[field] === 'string')) return null
  return { alias: String(value.alias), user: String(value.user), host: String(value.host), port: String(value.port), key: String(value.key) }
}
// 기존 Host(별칭 + 고쳤으면 칸 값) 또는 새로 입력(칸 값) — 그 밖의 모양은 받지 않는다
const registerSource = (value: Loose): RegisterSource | null => {
  if (!value || typeof value !== 'object') return null
  if (value.kind === 'host') {
    if (typeof value.alias !== 'string' || !SSH_ALIAS.test(value.alias)) return null
    if (value.input === undefined) return { kind: 'host', alias: value.alias }
    const edited = hostInput(value.input as Loose)
    return edited ? { kind: 'host', alias: value.alias, input: edited } : null
  }
  if (value.kind !== 'new') return null
  const input = hostInput(value.input as Loose)
  return input ? { kind: 'new', input } : null
}
handle('server:keys', (ctx) => ctx.sshKeys())
handle('server:key-browse', (ctx) => ctx.sshKeyBrowse())
handle('server:host-detail', (ctx, alias: unknown) => (typeof alias === 'string' && SSH_ALIAS.test(alias) ? ctx.serverHostDetail(alias) : { ok: false, error: 'usage' }))
handle('server:register', (ctx, value: Loose) => {
  const source = registerSource(value)
  return source ? ctx.serverRegister(source) : { ok: false, error: 'usage' }
})
// [믿고 계속] — 화면은 보고 있던 지문만 보낸다(쓰는 키 줄은 main 이 받아 둔 것 · 다르면 쓰지 않는다)
handle('server:trust-host-key', (ctx, value: Loose, fingerprints: unknown) => {
  const source = registerSource(value)
  const shown = Array.isArray(fingerprints) && fingerprints.length <= 8 && fingerprints.every((item) => typeof item === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(item)) ? (fingerprints as string[]) : null
  return source && shown ? ctx.sshTrustHostKey(source, shown) : { ok: false, error: 'usage' }
})
handle('server:key-upload', (ctx, value: Loose) => {
  const source = registerSource(value)
  return source ? ctx.sshKeyUpload(source) : { ok: false, error: 'usage' }
})
handle('server:call', (ctx, name: unknown) => (typeof name === 'string' && SERVER_NAME.test(name) ? ctx.serverCall(name) : { error: 'usage' }))
handle('server:analyze', (ctx, name: unknown, size: Loose) => (typeof name === 'string' && SERVER_NAME.test(name) ? ctx.serverAnalyze(name, cellSize(size)) : { ok: false, error: 'usage' }))
handle('pack:start-setup', (ctx, dir: unknown) => (typeof dir === 'string' && path.isAbsolute(dir) ? ctx.startSetup(dir) : { ok: false, error: 'usage' }))
listen('monitor:watch', (ctx, on: unknown) => ctx.setMonitorWatch(on === true))
handle('explorer:list', (ctx, workspaceId: unknown, relative: unknown, paneId: unknown) => guarded(() => ctx.explorerList(workspaceId, relative, paneId)))
handle('explorer:status', (ctx, workspaceId: unknown, paneId: unknown) => guarded(() => ctx.explorerStatus(workspaceId, paneId)))
handle('explorer:open', (ctx, workspaceId: unknown, relative: unknown, paneId: unknown) => guarded(() => ctx.explorerOpen(workspaceId, relative, paneId)))
handle('pane:split', (ctx, paneId: unknown, direction: unknown) => ctx.daemonCall('pane split', { target: String(paneId), direction: direction === 'down' ? 'down' : 'right' }))
handle('pane:close', (ctx, paneId: unknown) => ctx.closePane(String(paneId)))
handle('pane:context-menu', (ctx, point: unknown, title: unknown) => ctx.paneContextMenu(point && typeof point === 'object' ? (point as Point) : null, typeof title === 'string' ? title.slice(0, 200) : ''))
listen('pane:focus', (ctx, paneId: unknown) => {
  // 맥에서 포커스(누르기 · 창이 앞으로)하면 폰이 가진 pane 을 맥 크기로 되찾는다(D9 보완 · 모바일 길이 켜졌을 때만)
  if (mobileDev) mobileDev.macFocus(String(paneId))
  ctx.notifyDaemon('focus', { pane: String(paneId) })
})
listen('pane:input', (ctx, paneId: unknown, data: unknown) => {
  if (typeof data !== 'string') return
  // 폰이 제어 중인 pane 이면 맥 크기로 되돌린다(D9 · 모바일 길이 켜졌을 때만)
  if (mobileDev) mobileDev.macInput(String(paneId), data)
  ctx.notifyDaemon('input', { pane: String(paneId), data })
})
listen('pane:resize', (ctx, paneId: unknown, cols: number, rows: number) => {
  if (!(cols > 1 && rows > 1)) return
  // 폰이 제어 중이면 폰 크기를 지킨다 — 맥 크기는 기억만(맥에서 입력하면 그 크기로) · 화면에는 적용된 것처럼 답해 다시 요청하지 않게
  if (mobileDev && mobileDev.macResize(String(paneId), cols | 0, rows | 0)) return ctx.send('pane:resized', String(paneId), cols | 0, rows | 0)
  ctx.resizePane(String(paneId), cols | 0, rows | 0)
})
listen('tab:size', (ctx, tabId: unknown, size: Loose) => {
  const cells = cellSize(size)
  if (cells.cols) ctx.notifyDaemon('tab size', { tab: String(tabId), ...cells })
})
// pane 경계를 끈 결과를 데몬 탭 트리에 — 옛 데몬은 이 동작을 몰라 usage 로 답한다(그땐 화면이 임시로 기억한다)
handle('tab:ratio', async (ctx, tabId: unknown, path: unknown, ratio: unknown) => {
  if (typeof tabId !== 'string' || !Array.isArray(path) || !path.every((step) => step === 'first' || step === 'second') || typeof ratio !== 'number') {
    return { error: say('pane.badRatio') }
  }
  const reply = await ctx.daemonCall('tab ratio', { tab: tabId, path, ratio })
  if (reply.error && reply.code === 'usage' && /모르는 동작/.test(reply.error)) return { unsupported: true }
  return reply
})
// pane 머리줄을 끌어 놓은 결과 — 값 모양은 데몬이 트리에 넣기 전에 다시 본다
handle('pane:move', (ctx, paneId: unknown, target: unknown, side: unknown) => {
  if (typeof paneId !== 'string' || typeof target !== 'string' || typeof side !== 'string') return { error: '잘못된 pane 옮기기 값' }
  return ctx.daemonCall('pane move', { pane: paneId, target, side })
})
handle('board:open', (ctx) => ctx.openBoardExternal())
// [작업] 팝업 — 목록(요청 + 계획서) · 상세(계획서 id 만 받는다)
handle('work:get', (ctx) => ctx.workState())
handle('work:requests', (ctx) => ctx.refreshRequests())
handle('work:approve', (ctx, id: unknown, generation: unknown, choice: unknown) => ctx.approveRequest(String(id || ''), String(generation || ''), typeof choice === 'number' ? choice : -1))
handle('work:answer', (ctx, id: unknown, answer: Loose) => ctx.answerRequest(String(id || ''), { choice: String((answer && answer.choice) || '').slice(0, 500), text: String((answer && answer.text) || '').slice(0, 1500), rev: answer && answer.rev }))
handle('work:redeliver', (ctx, id: unknown) => ctx.redeliverRequest(String(id || '')))
handle('work:open-plan', (ctx, id: unknown, html: unknown) => ctx.openPlan(String(id || ''), html ? String(html) : null))
handle('board:section', (ctx, section: unknown) => ctx.openBoardSection(String(section || '')))
handle('board:diagrams', (ctx) => ctx.openDiagrams())
handle('board:diagrams-ready', (ctx) => ctx.diagramsReady())
handle('work:detail', (ctx, id: unknown) => ctx.workDetail(String(id || '')))
// pane [상세] — 계획서에 묶인 pane(머리 줄 아이콘) · 그 pane 의 상세
handle('pane:bound', (ctx) => ctx.paneBound())
handle('pane:tokens', (ctx) => ctx.paneTokens())
handle('pane:detail', (ctx, paneId: unknown) => ctx.paneDetail(String(paneId || '')))
handle('pane:plan-detail', (ctx, id: unknown, title: unknown) => ctx.planDetail(String(id || ''), String(title || '').slice(0, 300)))
listen('ui:tab', (ctx, tab: unknown) => (ctx.uiTab = tab === 'board' ? 'board' : 'work'))
handle('open:url', (ctx, url: unknown) => openUrl(ctx, String(url)))
// 옆 브라우저 IPC 도 그 창 앱 화면(맨 위 프레임)에서 온 것만 — 하위 프레임 · 서랍 안 페이지는 못 부른다(ctxOf 가 가린다).
// 떼어 낸 서랍 창(drawer-window.mts)의 막대 화면도 이 채널들 · 아래 시뮬레이터 채널 · drawer:mode 만 — 그 창은 팩 창 문맥(ctxOf)을 얻지 못하니 주인 창을 찾는다(맨 위 프레임만)
function drawerCtxOf(event: IpcMainEvent | IpcMainInvokeEvent): { ctx: PackWindow; fromDetached: boolean } | null {
  const ctx = ctxOf(event)
  if (ctx) return { ctx, fromDetached: false }
  if (event.senderFrame !== event.sender.mainFrame) return null
  const owner = [...packWindows].find((each) => each.isDrawerWindow?.(event.sender))
  return owner ? { ctx: owner, fromDetached: true } : null
}
// 떼어 낸 서랍 창이 보는 탭 — 그 창을 닫으면 서랍이 이 탭으로 열린다
ipcMain.on('drawer:mode', (event, mode: unknown) => {
  const from = drawerCtxOf(event)
  if (from?.fromDetached) from.ctx.setDrawerMode?.(mode === 'sim' ? 'sim' : 'web')
})
ipcMain.on('browser:place', (event, rect: unknown) => {
  const from = drawerCtxOf(event)
  if (from) from.ctx.placeBrowser(browserRect(rect), from.fromDetached)
})
ipcMain.on('browser:hide', (event) => {
  const from = drawerCtxOf(event)
  if (from) from.ctx.hideBrowser(from.fromDetached)
})
ipcMain.handle('browser:command', (event, name: unknown, value: unknown) => {
  const from = drawerCtxOf(event)
  if (!from) return { error: say('ipc.noWindow') }
  return from.ctx.browserCommand(String(name), typeof value === 'string' ? value : '')
})
// 시뮬레이터 칸 — 기기 id 는 글자만 · 좌표는 0..1 숫자만(simRatio) 넘긴다. 명령은 sim.mjs 가 셸 없이 돈다.
// 떼어 낸 서랍 창의 화면도 같은 채널을 부른다(drawerCtxOf)
function simHandle<Args extends unknown[]>(channel: string, work: (ctx: PackWindow, ...args: Args) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    const from = drawerCtxOf(event)
    if (!from) return { ok: false, error: say('ipc.noWindow') }
    return work(from.ctx, ...(args as Args))
  })
}
const simId = (value: unknown) => (typeof value === 'string' ? value.slice(0, 200) : '')
ipcMain.on('sim:place', (event, rect: unknown) => {
  const from = drawerCtxOf(event)
  if (from) from.ctx.simPlace?.(browserRect(rect), from.fromDetached)
})
ipcMain.on('sim:hide', (event) => {
  const from = drawerCtxOf(event)
  if (from) from.ctx.simHide?.(from.fromDetached)
})
ipcMain.on('sim:command', (event, name: unknown) => {
  const from = drawerCtxOf(event)
  if (from) from.ctx.simCommand?.(String(name))
})
simHandle('sim:current', (ctx) => ctx.simCurrent?.() ?? null)
simHandle('sim:list', (ctx) => ctx.simList?.())
simHandle('sim:start', (ctx, id: unknown) => ctx.simStart?.(simId(id)))
simHandle('sim:shot', (ctx, id: unknown) => ctx.simShot?.(simId(id)))
simHandle('sim:frame', (ctx, id: unknown) => ctx.simFrame?.(simId(id)))
// Android 영상 — 켠 창(서랍 · 떼어 낸 창)에 조각을 보내고, 끄기는 켠 창이 보낸 것만 받는다(simulator.mts simStream)
ipcMain.handle('sim:stream', (event, id: unknown, token: unknown) => {
  const from = drawerCtxOf(event)
  if (!from) return { ok: false, error: say('ipc.noWindow') }
  return typeof token === 'number' && Number.isSafeInteger(token) ? from.ctx.simStream?.(simId(id), token, from.fromDetached) : { ok: false, error: 'bad-token' }
})
ipcMain.on('sim:stream-stop', (event) => {
  const from = drawerCtxOf(event)
  if (from) from.ctx.simStreamStop?.(from.fromDetached)
})
simHandle('sim:tap', (ctx, id: unknown, x: unknown, y: unknown) => {
  const point = simPoint({ x, y })
  return point ? ctx.simTap?.(simId(id), point.x, point.y) : { ok: false, error: 'bad-point' }
})
simHandle('sim:swipe', (ctx, id: unknown, from: unknown, to: unknown) => {
  const start = simPoint(from)
  const end = simPoint(to)
  return start && end ? ctx.simSwipe?.(simId(id), start, end) : { ok: false, error: 'bad-point' }
})
// 끄는 손가락 한 동작(누름 · 움직임 · 뗌) — 답을 기다리지 않는다(움직임마다 오니까)
ipcMain.on('sim:touch', (event, id: unknown, phase: unknown, x: unknown, y: unknown) => {
  const from = drawerCtxOf(event)
  const point = simPoint({ x, y })
  if (from && point && (phase === 'down' || phase === 'move' || phase === 'up')) from.ctx.simTouch?.(simId(id), phase, point.x, point.y)
})

app.whenReady().then(async () => {
  // 배포판이 응용 프로그램 폴더 밖(디스크 이미지 창 · 다운로드 폴더)에서 켜졌으면 묻지 않고 옮긴다 — 그 자리에서는 업데이트를 설치하지 못한다.
  // 옮겼으면 Electron 이 앱을 끄고 옮긴 자리에서 다시 켠다(창을 열지 않는다). 못 옮기면 그대로 켜고 ⚙ 업데이트 줄이 까닭을 알린다
  if (moveToApplicationsAtLaunch()) return
  // 앱 데이터 폴더 이름(IDENTITY.name)은 맨 위에서 정했다 — 바꾸면 설정 · 데몬이 옮겨진다
  // 보이는 이름은 DISPLAY_NAME(메뉴 막대 · Dock 은 개발용 Athena Dev.app — scripts/dev-app.js)
  // 버전은 ⚙ 앱 업데이트 줄과 같은 번호(version 도 같게 — 괄호 안 Electron 번호가 붙지 않게)
  app.setAboutPanelOptions({ applicationName: DISPLAY_NAME, applicationVersion: appVersion(), version: appVersion() })
  // Dock 아이콘을 앱 아이콘으로(개발용 Athena Dev.app 번들 아이콘과 같다 — 원본 Electron 으로 켜졌을 때도)
  if (isMac && app.dock) app.dock.setIcon(APP_ICON)
  installPaneShortcuts()
  config = core.loadConfig(configFile())
  // 예전 설정(athenaDir 하나)은 창 목록 하나로(그 뒤로는 windows 가 기준)
  if (!Array.isArray(config.windows)) config = core.withWindows(config, core.windowDirs(config, core.sameDir))
  language = i18n.pickLanguage(config.language, app.getLocale())
  // 도우미 · 설치 · git 이 node · npm 을 찾도록 로그인 셸 PATH 를 먼저 받는다(Dock · Finder 로 켜면 최소 PATH 뿐)
  const loginPath = await loadLoginPath()
  if (loginPath) process.env.PATH = core.mergePath(loginPath, process.env.PATH)
  // dev-app start 를 거치지 않고 켜졌는데 끝나지 않은 업데이트(설치 · 다시 빌드)가 있으면 도우미로 다시 켠다 — 옛 화면 · 번들로 뜨지 않게
  // (도우미가 이미 돌고 있으면 창을 열지 않고 끝난다)
  if (await relaunchIfUnfinished()) return
  // 스튜디오 코어 — 처음이면 번들에서 풀고 설정을 채운다(여기까지만 창 앞에서). 있던 본체의 코어 업데이트는 창을 연 뒤 뒤에서(updateStudioCore)
  const prepared = await prepareStudioCore({ update: false })
  if (prepared.ok && !core.windowDirs(config, core.sameDir).length) {
    config = core.withWindows(config, [STUDIO.core])
    core.saveConfig(configFile(), config)
  }
  for (const dir of core.windowDirs(config, core.sameDir)) {
    if (!core.checkAthenaDir(dir).ok) continue
    try {
      core.ensureAthenaConfig(dir, athenaReposRoot(dir))
    } catch {}
  }
  buildMenu()
  openSavedWindows()
  const first = frontCtx()
  // 코어 업데이트는 창이 뜬 뒤 뒤에서 — 끝나면 표시를 지우고 결과 팝업 → 팩 목록 새로 읽기 → 업데이트가 끈 현황판 다시 띄우기
  if (prepared.ok) void runCoreUpdateInBackground()
  showAppUpdateNotice(first && first.win)
  checkAppUpdate()
  setInterval(checkAppUpdate, APP_UPDATE_CHECK_MS)
  startPanesPolling()
  serverAlerts.start()
  // 메뉴 막대는 맥에서만(다른 OS 는 숨은 패널 창이 남아 창을 닫아도 앱이 안 꺼진다)
  if (isMac) createTray()
  app.on('activate', () => showWindow())
  void startMobileDevIfAsked()
})

// 모바일 — 배포판은 늘 운영 relay 로 · 개발판은 relay 주소를 줬을 때만(src/main/mobile-dev.mts · 격리 집이든 진짜 스튜디오 집이든). 개발판에 주소가 없으면 모듈도 싣지 않는다(프로필도 숨김)
type MobileDev = Awaited<ReturnType<typeof loadMobileDev>>
let mobileDev: NonNullable<MobileDev> | null = null
const mobileLinks: unknown[] = [] // 길이 켜지기 전에 온 athena:// — 켜지면 넘긴다(그때까지 값은 로그에 남기지 않는다)
async function loadMobileDev() {
  const { mobileDevOptions, startMobileDev, MOBILE_DEV_SKIPPED } = await import('./main/mobile-dev.mts')
  const options = mobileDevOptions({ env: process.env, packaged: app.isPackaged, home: STUDIO.root })
  if (!options) {
    console.log(MOBILE_DEV_SKIPPED)
    return null
  }
  const macName = await computerName()
  return startMobileDev({
    options,
    macName: () => macName,
    daemonPaths,
    frontCtx: () => frontCtx() as unknown as ReturnType<Parameters<typeof startMobileDev>[0]['frontCtx']>,
    config: () => config as unknown as Record<string, unknown> | null,
    boardToken: async (athenaDir) => {
      const reply = (await runPack(['board-token'], { dir: athenaDir })) as { ok?: boolean; token?: unknown }
      return reply.ok && typeof reply.token === 'string' ? reply.token : null
    },
    openBrowser: (url) => shell.openExternal(url),
    fetch: (url, init) => fetch(url, init),
    onChange: () => sendMobileState(),
    onPairRequest: (request) => notifyPairRequest(request.label),
    onLoginFailed: (why) => {
      for (const ctx of packWindows) ctx.send('mobile:failed', why)
    },
    pushGate: () => pushGate(),
    // 폰이 pane 제어를 가져감 — 화면은 그 pane 을 보고 있을 때만 잠깐 알림
    onPhoneControl: (pane) => {
      for (const ctx of packWindows) ctx.send('mobile:phone-control', pane)
    },
    chatDirs: { projectsDir: CLAUDE_PROJECTS, codexSessionsDir: CODEX_SESSIONS },
    chatThumb,
  })
}
// 사용자에게 보이는 컴퓨터 이름(시스템 설정 → 일반 → 공유) — 맥에서만 · 못 읽으면 null(호스트 이름으로 대신하지 않는다)
function computerName(): Promise<string | null> {
  if (!isMac) return Promise.resolve(null)
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 3000 }, (error, stdout) => resolve(error ? null : String(stdout).trim() || null))
  })
}
// 모바일 길을 켤 차례인가 — 배포판은 늘(주소는 mobileDevOptions 가 운영 relay 로 고정) · 개발판은 relay 주소를 줬을 때
const mobileAsked = () => app.isPackaged || Boolean(process.env.ATHENA_STUDIO_MOBILE_RELAY)
async function startMobileDevIfAsked(): Promise<void> {
  if (!mobileAsked()) {
    // 짝 지은 기기가 있는데 주소가 빠졌으면 한 줄 남긴다(값은 남기지 않는다 · 모듈은 여전히 싣지 않는다)
    const note = relayMissingNote({ packaged: app.isPackaged, relay: process.env.ATHENA_STUDIO_MOBILE_RELAY, pairedFileExists: () => fs.existsSync(path.join(STUDIO.root, 'mobile', 'relay.json')) })
    if (note) mobileLog(note)
    return
  }
  mobileDev = await loadMobileDev()
  if (!mobileDev) return
  // athena:// 를 이 앱으로 — 모바일 길이 켜질 때만(주소 없이 켠 개발 앱은 등록하지 않는다)
  if (isMac) app.setAsDefaultProtocolClient('athena')
  for (const link of mobileLinks.splice(0)) mobileDev.handleLink(link)
  sendMobileState()
}
const mobileState = () => (mobileDev ? mobileDev.view() : { enabled: false })
function sendMobileState(): void {
  const view = mobileState()
  for (const ctx of packWindows) ctx.send('mobile:state', view)
}
// 새 디바이스 연결 요청 — 앞에 있는 창이 없으면 맥 알림(번호는 넣지 않는다 · 누르면 창을 앞으로)
function notifyPairRequest(label: string | null): void {
  if (BrowserWindow.getFocusedWindow() || !Notification.isSupported()) return
  const note = new Notification({ title: say('mobile.pair.notifyTitle'), body: say('mobile.pair.notifyBody', { device: label || say('mobile.device.unknown') }) })
  note.on('click', () => showWindow())
  note.show()
}
// 맥은 athena:// 를 open-url 로 준다(ready 전에도 올 수 있어 맨 위에서 건다). 값은 로그에 남기지 않는다(mobile-login describeLink)
app.on('open-url', (event, link) => {
  event.preventDefault()
  if (mobileDev) mobileDev.handleLink(link)
  else if (mobileAsked() && mobileLinks.length < 4) mobileLinks.push(link)
})

handle('mobile:state', () => mobileState())
handle('mobile:login', () => {
  if (mobileDev) mobileDev.signIn()
  return mobileState()
})
handle('mobile:cancel-login', () => {
  if (mobileDev) mobileDev.cancelSignIn()
  return mobileState()
})
handle('mobile:logout', async () => {
  if (mobileDev) await mobileDev.signOut()
  return mobileState()
})
handle('mobile:open-account', () => {
  if (mobileDev) void mobileDev.openAccount()
  return { ok: true }
})
// [허용] · [거절] — 기다리는 요청 id 만(번호는 맥이 들고 있다)
handle('mobile:answer', async (_ctx, requestId: unknown, accept: unknown) => {
  if (!mobileDev || typeof requestId !== 'string') return { ok: false }
  try {
    if (accept === true) await mobileDev.relay.accept(requestId)
    else await mobileDev.relay.reject(requestId)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: String((error as { code?: unknown }).code || 'failed') }
  } finally {
    sendMobileState()
  }
})
handle('mobile:remove-device', async (_ctx, peer: unknown) => {
  if (!mobileDev || typeof peer !== 'string' || !mobileDev.relay.peers().includes(peer)) return { ok: false }
  try {
    await mobileDev.relay.removePeer(peer)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: String((error as { code?: unknown }).code || 'failed') }
  } finally {
    sendMobileState()
  }
})
// 디바이스에서 입력 허용 — 앱 설정 mobileInput(브리지가 메시지마다 다시 읽는다 · 기본 꺼짐)
handle('mobile:set-input', (_ctx, allowed: unknown) => {
  // 개발용 길이 꺼져 있으면 바꾸지 않는다(배포판 · 보통 개발 앱에서 허용이 몰래 켜지지 않게)
  if (!mobileDev) return { ok: false, allowed: config.mobileInput === true }
  config = { ...config, mobileInput: allowed === true }
  core.saveConfig(configFile(), config)
  return { ok: true, allowed: allowed === true }
})
handle('mobile:input', () => ({ allowed: config.mobileInput === true }))

// 창을 연 뒤 코어 업데이트 — 문이 닫혀 있는 동안 팩 명령 · 현황판 · 새 에이전트 시작은 기다린다(core-runner.mts updateGate)
async function runCoreUpdateInBackground(): Promise<void> {
  const { changed } = await updateStudioCore()
  afterCoreUpdate({ changed, notice: true })
}

// 코어 업데이트가 끝난 뒤 — 켤 때 한 번 · 건너뛴 본체를 나중에 다시 올렸을 때(core-runner onCaughtUp). notice 면 알릴 것이 있으면 팝업
function afterCoreUpdate({ changed, notice }: { changed: boolean; notice: boolean }): void {
  const front = frontCtx()
  if (notice) void showCoreUpdateNotice(front && front.win)
  // 바뀐 본체가 없어도 다시 읽는다 — 업데이트 중에 보인 저장 목록을 지금 목록으로
  refreshAllPacks()
  if (!changed) return
  // 업데이트가 새 코어로 올리며 끈 현황판은 다시 띄운다
  for (const ctx of packWindows) if (ctx.ensureBoard) ctx.ensureBoard().catch(() => {})
}

let quitting = false
app.on('window-all-closed', () => {
  if (!isMac) app.quit()
})
// 앱 업데이트 설치(npm install)가 도는 중에 끄면 그 설치 트리를 끝낸 것을 확인한 뒤에 끈다 — 남은 npm 이 다음 켤 때의 재시도와 겹치지 않게
// (설치 정리가 끝나기 전의 끄기 요청은 모두 미룬다 — 정리가 끝난 뒤에만 app.quit() 로 다시. 설치가 없으면 바로)
let installStopDone = false
let installStopping = false
app.on('before-quit', (event) => {
  if (!installStopDone) {
    event.preventDefault()
    if (installStopping) return // 정리 중에 다시 끄기를 눌러도 앱이 먼저 꺼지지 않게
    installStopping = true
    stopInstallBeforeQuit()
      .catch(() => false)
      .finally(() => {
        installStopDone = true
        app.quit()
      })
    return
  }
  quitting = true
  if (mobileDev) void mobileDev.stop()
  for (const ctx of packWindows) ctx.detachScreen()
})
// 배포판 업데이트(Squirrel.Mac quitAndInstall — src/lib/release-update.mts)는 창을 먼저 다 닫고 끈다 —
// 맥 마지막 창 닫기를 숨기기로 바꾸는 가로채기(pack-window.mts 'close')에 막혀 교체가 멈추지 않게 그 전에 끄는 중으로
autoUpdater.on('before-quit-for-update', () => {
  quitting = true
  if (mobileDev) void mobileDev.stop()
  for (const ctx of packWindows) ctx.detachScreen()
})

// 화면이 준 서랍 자리 — 숫자(문자열 아님)이고 화면 크기쯤(0~100000)이 아니면 버린다
function browserRect(rect: unknown): { x: number; y: number; width: number; height: number } | null {
  if (!rect || typeof rect !== 'object') return null
  const values = ['x', 'y', 'width', 'height'].map((key) => (rect as Record<string, unknown>)[key])
  if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100000)) return null
  const [x, y, width, height] = values as [number, number, number, number]
  return { x, y, width, height }
}

// 시뮬레이터 칸 좌표 — 0..1 비율 숫자가 아니면 버린다
function simPoint(point: unknown): { x: number; y: number } | null {
  if (!point || typeof point !== 'object') return null
  const { x, y } = point as Record<string, unknown>
  const ratio = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
  return ratio(x) && ratio(y) ? { x: x as number, y: y as number } : null
}

// 화면이 준 크기(칸) — 숫자가 아니면 버린다(데몬 기본 크기를 쓴다)
function cellSize(size: Loose): { cols?: number; rows?: number } {
  // 옛 main.js 와 같은 식 — size 가 없으면 cols · rows 는 그 값(null · undefined)이고 아래 비교가 거짓
  const cols = (size && (size.cols as number) | 0) as number
  const rows = (size && (size.rows as number) | 0) as number
  return cols > 1 && rows > 1 ? { cols, rows } : {}
}
