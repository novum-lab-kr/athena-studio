// preload(src/preload.js)의 studio 전역 타입 한 곳 — 화면 .ts · .tsx 가 부르는 것.
// 새로 부르는 메서드는 여기에 더한다. 응답 모양은 main 쪽 코드(src/main.mts handle · src/main/*.mts)에서 확인해 적는다
declare global {
  // 언어 사전(main.mts i18nPayload) — i18n:get 동기 · i18n:changed
  type I18nPayload = { language: string; dictionary: Record<string, unknown>; fallback: Record<string, unknown> }
  // 아테나 폴더 상태(main.mts ctx.athenaState) — 폴더를 고르거나 받은 결과(applyAthenaResult)에는 changed 가 더 붙는다
  type AthenaState = {
    athenaDir: string | null
    valid: boolean
    missing: string[]
    boardUrl: string
    installDir: string
    tabKey: string
    platform: string
    athenaWorkspace: string
    athenaRealDir: string | null
    changed?: boolean
  }
  // 폴더 고르기 · 코어 받기(src/main/athena-dir.mts pickAthenaDir · installAthena) — 상태 + 그만두면 canceled · 못 쓰면 error(고른 폴더 picked)
  type AthenaResult = AthenaState & { canceled?: boolean; error?: string; picked?: string }

  // 데몬이 앱 화면에 주는 상태(src/daemon/main.mts Daemon.state) — 작업 공간 · 탭(분할 트리) · pane 메타
  type CellSize = { cols: number; rows: number }
  type ScreenWorkspace = { id: string; label: string; cwd: string; activeTab: string | null; body: string | null }
  type ScreenTab = { id: string; workspace: string; label: string | null; tree: import('../lib/layout.mts').Tree | null }
  type ScreenPane = { id: string; tab: string | null; dock: string | null; label: string | null; title: string | null; cols: number; rows: number }
  type ScreenState = { workspaces: ScreenWorkspace[]; activeWorkspace: string | null; tabs: ScreenTab[]; focused: string | null; panes: ScreenPane[] }
  // 데몬 명령 답(src/main/daemon-link.mts daemonCall) · 창이 없을 때(main.mts handle)는 { error }
  type DaemonReply = { result?: unknown; error?: string; code?: unknown }
  // 묻고 닫기(src/main/workspaces.mts closePane · closeTab) — 취소하면 { canceled }
  type CloseReply = DaemonReply & { canceled?: boolean }
  // 새 작업 공간(workspaces.mts newWorkspace) — 팩에 없는 git 레포면 { askAdd, dir, name }(화면이 "팩에 더할까요?")
  type WorkspaceNewReply = DaemonReply & { canceled?: boolean; askAdd?: boolean; dir?: string; name?: string }
  // 데몬에 붙기(src/main/daemon-link.mts attachScreen) — 상태 + pane 마다 되살릴 화면. 못 붙으면 { error } 만 온다(부르는 쪽이 error 를 먼저 본다)
  type AttachReply = { state: ScreenState; snapshots: Record<string, string>; error?: string }
  // 아테나 에이전트 켜기(src/main/athena-agent.mts openAthenaAgent)
  type OpenAgentResult = { error?: string; skipped?: boolean; existing?: boolean; focused?: boolean; needClaude?: boolean; started?: string; restore?: import('./ui/notices.tsx').RestoreResult | null }

  type MergeMode = 'auto' | 'confirm' | 'manual'
  type MergeRepo = { name: string; autoMerge: boolean; autoPr: boolean; review: boolean; mergeMode: MergeMode; prBase: string }
  type AutoFlow = 'on' | 'off' | 'direct'
  // main 의 appUpdateView(src/main/app-updater.mts) — 개발판 src/lib/app-update.mts UpdateStatus · 배포판 src/lib/release-update.mts ReleaseStatus + running. 그 파일들은 Node 모듈이라 화면 타입 검사로 가져오지 않는다
  type AppUpdateView = { state: 'behind' | 'current' | 'unavailable'; behind: number; branch: string | null; reason: string | null; version: string | null; latest: string | null; running: boolean; phase?: 'waiting' | 'installing' | 'ready' | null; installFailure?: 'install-failed' | 'install-gave-up' | 'install-killed' | null; installPending?: boolean; outsideApplications?: boolean }

  // main 의 ctx.paneDetail(src/main/pane-watch.mts) — 계획서 기록은 src/lib/pane-detail.mts planRecord · 맡긴 일 줄은 leadRows
  type PaneDetailTokens = { io: number; cache: number; ioText: string; cacheText: string }
  // pane 머리줄 토큰(paneTokens) — 상세와 같은 모양
  type PaneTokens = PaneDetailTokens
  type PaneDetailLeadRow = { id: string | undefined; title: string; paneId: string | null; who: string | undefined; what: string; sinceMs: number; state: 'wait' | 'now' | 'done'; archived?: boolean }
  type PaneDetailPlan = {
    id: string
    html: string | null
    title: string
    created: number
    readable: boolean
    request: string[]
    progress: { done: boolean; text: string }[]
    next: string[]
    blocked: string[]
    validation: string[]
    prs: string[]
    autoReview: string[]
    reviewResult: string
  }
  type PaneDetailAgent = {
    ok: true
    mode: 'agent'
    paneId: string
    label: string
    now: { state: 'gone' | 'stop' | 'work' | 'idle'; reason: 'question' | 'request' | 'heavy' | 'blocked' | null; sinceMs: number; line: string }
    report: string[]
    todo: { id: string; kind: string; title: string }[]
    tokens: PaneDetailTokens | null
    plan: PaneDetailPlan
  }
  type PaneDetailLead = { ok: true; mode: 'lead'; paneId: string; label: string; rows: PaneDetailLeadRow[]; tokens: PaneDetailTokens | null }
  type PaneDetailView = PaneDetailAgent | PaneDetailLead | { ok: false; error?: string }

  // main 의 explorerList · explorerStatus(src/main/explorer-panel.mts — 실패는 guarded 가 { error }) · 아이콘 이름은 src/lib/file-icons.js iconFor(없으면 null)
  type ExplorerEntry = { name: string; dir: boolean; icon: string | null; iconOpen?: string | null }
  type ExplorerChange = { path: string; code: string; icon: string | null; iconOpen?: string | null }
  // main 의 explorerOpen(explorer-panel.mts — 실패는 guarded 가 { error }) · 줄은 src/lib/viewer.mts ColoredRow(Node 모듈이라 가져오지 않는다) · 색은 files.mts colorRows
  type ViewerRow = { kind: 'context' | 'add' | 'del' | 'hunk'; oldNo?: number; newNo?: number; code: string; tokens?: [string, string | null, number][] }
  type ExplorerPreview = { error?: string; kind?: 'binary' | 'image' | 'diff' | 'file'; path?: string; size?: number; src?: string; rows?: ViewerRow[]; lang?: string; fg?: string; bg?: string; truncated?: boolean; untracked?: boolean }

  // 레포 이름 · 이미지(src/main/packs.mts repoSetName · repoSetIcon — 코어 pack 결과 · 실패면 text) · 이미지를 안 골랐으면 { canceled }
  type RepoLookReply = { ok?: boolean; canceled?: boolean; error?: string; text?: string; message?: string }
  // 팩에 레포 더하기 · 빼기(src/main/workspaces.mts addRepo · removeRepo — 코어 repo add · remove 결과 · 실패면 text)
  type RepoAddReply = { ok: true; already?: boolean; repo: { name: string }; path: string } | { ok: false; error?: string; text?: string; message?: string }
  type RepoRemoveReply = { ok: boolean; removed?: string; error?: string; text?: string; message?: string }
  // 팩 서버(src/main/workspaces.mts serverHosts · addServer · removeServer — 코어 server 결과 · 실패면 text) · 상태 칸(src/main/server-status.mts)
  type ServerEntry = import('../lib/server-status.mts').ServerEntry
  type ServerHostsReply = { ok: true; hosts: { host: string; registered: boolean }[] } | { ok: false; error?: string; text?: string; message?: string }
  type ServerAddReply = { ok: true; already: boolean; server: ServerEntry } | { ok: false; error?: string; text?: string; message?: string }
  // 서버 등록 팝업(src/main/ssh-setup.mts) — 칸 문제(problems)는 칸 아래 한 줄 · 접속 실패는 이유 이름만
  // 칸 · 문제 이름은 src/lib/ssh-config.mts 와 같다(그 파일은 node 모듈을 불러 화면 타입 검사에 넣지 않는다)
  type HostInput = { alias: string; user: string; host: string; port: string; key: string }
  type HostProblems = Partial<Record<keyof HostInput, 'empty' | 'bad' | 'taken' | 'range' | 'path' | 'missing'>>
  // hostKey — 처음 보는 호스트 키(종류 · SHA256 지문만 · 키 글자는 main 이 가진다)
  type HostKeyView = { keys: { type: string; sha256: string }[] }
  // 무엇을 등록하나 — 기존 Host 별칭 · 새로 입력한 칸
  // 기존 Host 를 고쳤으면 input(별칭은 그 Host 이름으로 고정) — main 이 지금 값과 다른 키만 그 Host 블록에 다시 쓴다
  type RegisterSource = { kind: 'host'; alias: string; input?: HostInput } | { kind: 'new'; input: HostInput }
  // 기존 Host 를 고칠 수 없는 이유 — include(다른 파일) · match(앞에 Match) · multi(별칭 여럿) · override(다른 설정이 먼저 적용)
  type HostLock = 'include' | 'match' | 'multi' | 'override'
  type HostDetailReply = { ok: true; values: HostInput; lock: HostLock | null } | { ok: false; error: string }
  // [등록] 이 지금 하는 단계 — 검사 → 접속 확인 → 등록(server:register-step)
  type RegisterStep = 'check' | 'connect' | 'save'
  // 실패는 멈춘 단계와 이유 — check 는 칸 문제(problems) 나 코어 글(text) · connect 는 접속 이유(reason · 처음 보는 호스트 키면 hostKey) · save 는 코어 글
  type ServerRegisterReply =
    | { ok: true; already: boolean; server: ServerEntry }
    | { ok: false; step: RegisterStep; problems?: HostProblems; lock?: HostLock; text?: string; reason?: import('../lib/server-status.mts').ServerFailReason; hostKey?: HostKeyView; written?: boolean; error?: string }
  type KeyUploadReply = { ok: true; pane: string } | { ok: false; step?: RegisterStep; problems?: HostProblems; error?: string }
  type TrustHostKeyReply = { ok: true; created: boolean } | { ok: false; error?: 'changed' | 'failed' | 'untested' | 'mismatch' | 'usage'; problems?: HostProblems }
  type ServerStatusReply = { servers: import('../lib/server-status.mts').ServerReading[]; history: Record<string, import('../lib/server-status.mts').HistoryPoint[]>; sar: Record<string, import('../lib/server-status.mts').SarPoint[]> }
  // 레포 에이전트 부르기(src/main/pack-repos.mts callInfo · callStart — 브랜치 정보는 src/lib/pack.mts parseCallInfo)
  type CallCandidate = { branch: string; place: 'both' | 'local' | 'remote'; date: string; subject: string; noCommits: boolean; worktree: string | null }
  type CallMain = { status: string; dirty: number; branch: string; upstream: string | null; ahead: number; behind: number; gone?: boolean }
  // 실패면 { error } 만 온다(부르는 쪽이 error 를 먼저 본다) · 본체 스크립트 실패면 원문 detail(비밀값 가림 — src/lib/pack.mts scriptDetail)도
  type CallInfo = { error?: string; detail?: string; agent: string; repo: string; target: string; main: CallMain | null; candidates: CallCandidate[]; direct: string | null }
  type CallStartReply = { error?: string; detail?: string; exists?: boolean; message?: string; ok?: boolean; agent?: string; pane?: string | null; worktree?: string; branch?: string | null }

  // 이 창 팩 상태(src/main/packs.mts ctx.refreshPacks — pack list 를 다듬은 것 + 시작 화면 칸 + 열린 팩 openIds). 지원하지 않으면 { supported: false } 만
  type PackState = {
    supported: boolean
    current?: import('./ui/pack-rail.tsx').PackItem | null
    packs?: import('./ui/pack-rail.tsx').PackItem[]
    welcome?: boolean
    launchWelcome?: boolean
    recent?: import('./ui/pack-welcome.tsx').WelcomePack[]
    openIds?: string[]
    error?: string
  }
  // 팩 명령 답(packs.mts — 실패는 { ok: false, error, text }(packFailure) · 고르기를 그만두면 { canceled } · 그 밖의 칸은 코어 결과 그대로)
  type PackReply = { [key: string]: unknown; ok?: boolean; error?: string; text?: string; message?: string; canceled?: boolean }
  // 팩 열기 · 바꾸기(packs.mts ctx.packOpen) — 이 창에서 바꿨으면 switched + 새 상태(athena-dir.mts rebindBody) · 다른 창이 보던 팩이면 existing
  type PackOpenReply = PackReply & { id?: string; same?: boolean; existing?: boolean; switched?: boolean; state?: AthenaState; unlinkedRepos?: string[]; repair?: boolean; created?: boolean }
  // 팩 지우기(packs.mts ctx.deletePack) — 워크트리가 있으면 { error: 'has-worktrees', worktrees }(코어 bodies.mjs — dirty 는 바뀐 파일 수) · 끝나면 백업 파일 backup
  type PackDeleteReply = PackReply & { worktrees?: { name: string; dirty: number }[]; backup?: string }
  // 새 팩(packs.mts ctx.packNew) — 이 창을 새 본체로 바꿨으면 switched + 새 상태
  type PackNewReply = PackReply & { id?: string; body?: string; switched?: boolean; state?: AthenaState }
  // 가져오기 검사(packs.mts ctx.packInspect — 코어 athena/scripts/lib/packs.mjs inspect 결과 + source · summary · current). git 주소가 틀리면 { error: 'invalid-url' }
  type PackInspectReply = PackReply & {
    token?: string
    pack?: { name?: string | null; repos?: number } | null
    conflict?: { id?: string; reason?: 'packId' | 'name' } | null
    work?: { plans?: number; issues?: number; archive?: number; worktrees?: { dirty?: boolean }[] } | null
    restore?: Record<string, unknown> | null
    gitRemoved?: boolean
    source?: string
    summary?: { incoming: string; existing: string }
    current?: boolean
  }
  // 가져오기 등록(packs.mts ctx.packImport — 코어 import 결과) — 교체면 기존 팩 백업 파일 backup
  type PackImportReply = PackReply & { imported?: { id: string; name?: string } | null; backup?: string }
  // 내보내기 · 내 백업(packs.mts ctx.packExport — 코어 export · backup 결과) — 백업이면 되살리기 정보 restore · 뺀 것 warnings
  type PackExportReply = PackReply & { file?: string; files?: number; bytes?: number; restore?: { sessions?: number; worktrees?: number; missing?: unknown[] }; warnings?: string[] }
  // 이미지 미리 고르기(packs.mts ctx.packPickIcon) — 미리보기 dataUrl 만(파일은 main 이 들고 있다)
  type PackPickIconReply = { ok?: boolean; canceled?: boolean; dataUrl?: string; text?: string }

  // 사람에게 묻는 요청(src/lib/requests.mts StudioRequest — main work.mts requestsState) · [작업] 목록으로 읽으면 waited(기다린 시간 글)가 더 붙는다.
  // plan · html · pane · answer 는 코어 출력을 모양 검사 없이 옮긴 칸이라 unknown(answer 는 work.mts deliveryLine 이 읽는 모양)
  type WorkRequestView = {
    id: string
    kind: string
    title: string
    body: string
    permission?: boolean
    permissionKind?: 'browser' | 'trust' | 'permission'
    codexApproval?: { token: string; generation: string; thread: string; choices: { key: string; label?: string; description?: string; detail?: unknown }[] }
    options: { label: string; desc: string; recommended: boolean }[]
    plan: unknown
    html: unknown
    pane: unknown
    state: string
    rev: number
    createdAt: string
    answer: { choice?: unknown; text?: unknown } | null
    waited?: string
  }
  // error — 요청 목록을 못 읽은 까닭(없으면 null). 비어 보여도 "요청 없음" 이 아니라 "읽지 못함"
  type WorkRequestsState = { supported: boolean; requests: WorkRequestView[]; error?: string | null }
  // [작업] 목록의 작업 하나(src/lib/work-model.mts WorkItem)
  type WorkItemView = {
    id: string | undefined
    title: string
    line: string
    state: 'wait' | 'work' | 'blocked' | 'idle' | 'done'
    grade: 'formal' | 'light'
    maintenance: boolean
    html: string | null
    agents: unknown[]
    mtime: number
    doneAt: number
    // 진행 칸(work-model.mts — 옛 현황판이면 null · 0 · null · false)
    waitingFor: 'answer' | 'review' | 'actions' | 'agent' | 'none' | null
    actionReason: 'question' | 'prompt' | 'blocked' | null
    // 현황판이 이유 칸을 실었나 — 옛 현황판은 false(Blocked ✕ 닫기 없음)
    reasonSent: boolean
    blockedReason: string
    lastActivity: number
    stage: { steps: { checked: number; total: number } | null; review: { round: number; max: number } | null; fresh: number } | null
    stale: boolean
  }
  // [작업] 팝업 목록(src/main/work.mts ctx.workState — 요청 + work-model.mts workList)
  type WorkView = { supported: boolean; requestsError: string | null; requests: WorkRequestView[]; boardUp: boolean; boardError: string | null; doing: WorkItemView[]; done: WorkItemView[]; stale: WorkItemView[]; counts: { doing: number } }
  // 작업 상세(work.mts ctx.workDetail — 계획서 md 전문 text · 진행 칸 steps(lib/plan-doc.mts planSteps) · 요약 칸(work-model.mts planDetail))
  type WorkDetailReply =
    | { ok: false; error: string }
    | { ok: true; id: string; text: string; steps: { done: boolean; text: string }[]; why: string; decided: string[]; progress: { checked: number; total: number; now: string }; validation: string; results: string[]; next: string; blocked: string }
  // 멈춘 일 고르기(work.mts staleApply → 현황판 POST /api/stale) — 계획서마다 성공 · 실패(현황판 글)
  type StaleChoiceView = { id: string; choice: 'close' | 'resume' | 'keep' }
  type StaleApplyReply = { ok: boolean; error?: string; results?: { id: string; ok: boolean; error?: string }[] }
  // 앱에서 답하기 · 다시 보내기(work.mts answerRequest · redeliverRequest) — delivered: 그 pane 에 넣었는지(못 넣으면 답만 저장 · reason 이 이유 — src/lib/answer-delivery.mts)
  type WorkAnswerReply = { ok: boolean; error?: string; message?: string; delivered?: boolean; reason?: 'no-pane' | 'prompt-open' | 'unconfirmed' }

  // 모바일(src/main/mobile-dev.mts MobileView — 토큰 · 열쇠 · 계정 id 는 오지 않는다)
  type MobileDevice = { peer: string; label: string | null; online: boolean; lastSeen: string | null }
  type MobilePending = { requestId: string; from: string; label: string | null; code: string; at: string; expiresAt: string }
  type MobileState =
    | { enabled: false }
    | { enabled: true; signedIn: boolean; signingIn: boolean; signingUntil: string | null; connected: boolean; name: string | null; devices: MobileDevice[]; pending: MobilePending[]; accountUrl: string }
  type MobileFailure = 'expired' | 'invalid_grant' | 'device_limit' | 'busy' | 'network' | 'bad_reply' | 'expired_session' | 'account_deleted'
  type MobileReply = { ok: boolean; error?: string }

  interface StudioApi {
    // 화면 · 언어 — preload 가 sendSync · send 로 부르는 것은 값이 없다
    i18n(): I18nPayload
    screenAttach(): Promise<AttachReply>
    openAgent(size: CellSize | null, options?: { keepView?: boolean }): Promise<OpenAgentResult>
    // claude 가 없을 때 아테나 작업 공간 pane 에서 공식 설치 명령 → claude(src/main/athena-agent.mts installClaude)
    installClaude(size: CellSize | null): Promise<{ error?: string; skipped?: boolean; focused?: boolean; installing?: boolean }>
    tabNew(size: CellSize | null): Promise<DaemonReply>
    tabSelect(tabId: string): Promise<DaemonReply>
    tabClose(tabId: string): Promise<CloseReply>
    // 탭 이름(main.mts tab:rename → 데몬 tab rename) · 탭 전체 크기 알리기(tab:size — 답 없음)
    tabRename(tabId: string, label: string): Promise<DaemonReply>
    tabSize(tabId: string, size: CellSize): void
    // pane 을 같은 탭 다른 pane 의 그 쪽에 끼워 넣기(main.mts pane:move)
    paneMove(paneId: string, target: string, side: import('../lib/layout.mts').DropSide): Promise<DaemonReply>
    // pane 경계 비율(main.mts tab:ratio) — 옛 데몬이 동작을 모르면 { unsupported: true } · 값이 잘못되면 { error }
    tabRatio(tabId: string, path: string[], ratio: number): Promise<DaemonReply & { unsupported?: boolean }>
    workspaceSelect(workspaceId: string): Promise<DaemonReply>
    workspaceNew(size: CellSize | null): Promise<WorkspaceNewReply>
    paneSplit(paneId: string, direction: 'right' | 'down'): Promise<DaemonReply>
    paneClose(paneId: string): Promise<CloseReply>
    // 우클릭 메뉴(workspaces.mts paneContextMenu) — title 은 맨 위 회색 제목(pane 번호 · 이름) · 고른 항목 이름 · 안 고르면 null
    paneContextMenu(point: { x: number; y: number }, title: string): Promise<string | null | { error: string }>
    paneFocus(paneId: string): void
    paneInput(paneId: string, data: string): void
    // 끌어다 놓은 파일 → 경로(preload webUtils.getPathForFile) · 디스크 파일이 아니면 ''
    pathForFile(file: File): string
    // 크기 요청(main.mts pane:resize — 답은 pane:resized 알림으로 온다)
    paneResize(paneId: string, cols: number, rows: number): void
    // 에이전트 모니터 — 보일 때만 main 이 따라 읽는다(src/main/agent-monitor.mts setMonitorWatch · monitor:update). 돌려준 함수는 듣기 그만
    monitorWatch(on: boolean): void
    onMonitorUpdate(callback: (update: import('./ui/monitor.tsx').MonitorUpdate) => void): () => void
    // 현황판을 기본 브라우저로(src/main/work.mts openBoardExternal) · 지금 탭 알리기(ui:tab — 답 없음)
    openBoard(): Promise<{ ok: boolean }>
    reportTab(tab: string): void

    explorerList(workspaceId: string | null, relative: string, paneId?: string | null): Promise<{ entries: ExplorerEntry[] } | { error: string }>
    explorerStatus(workspaceId: string, paneId?: string | null): Promise<{ git: boolean; changes: ExplorerChange[]; root: string; branch: string | null } | { error: string }>
    mergeSettings(): Promise<{ ok: boolean; repos: MergeRepo[] } | undefined>
    setAutoMerge(repo: string, values: { auto?: AutoFlow; review?: boolean; merge?: MergeMode }): Promise<{ ok: boolean; text?: string } | undefined>
    checkAppUpdate(): Promise<unknown>
    runAppUpdate(): Promise<{ ok: boolean; reason?: string } | undefined>
    restartAppUpdate(): Promise<{ ok: boolean; reason?: string } | undefined>
    paneDetail(paneId: string): Promise<PaneDetailView | undefined>
    // main 의 ctx.planDetail(src/main/pane-watch.mts) — 맡긴 일 줄의 계획서(plans/**.md · archive/<이름>)
    planDetail(id: string, title: string): Promise<{ ok: true; plan: PaneDetailPlan } | { ok: false; error?: string } | undefined>
    workOpenPlan(id: string, html: string | null): Promise<unknown>
    openUrl(url: string): Promise<unknown>
    // 켤 때 코어 업데이트 결과(src/main/core-runner.mts showCoreUpdateNotice) · [폴더 열기] 는 팝업이 보인 백업 폴더만 열린다
    onCoreUpdate(callback: (view: import('../lib/release-notes.mts').CoreUpdateView) => void): () => void
    onCoreUpdateState(callback: (running: boolean) => void): () => void
    onOldPanes(listener: (view: import('../lib/open-panes.mts').OldPanesView) => void): void
    oldPanesCloseAll(): Promise<void>
    coreUpdateRunning(): Promise<boolean>
    coreUpdateReveal(dir: string): Promise<boolean>
    // main 의 ctx.repoIcon(src/main/packs.mts → files.mts iconDataUrl)
    repoIcon(name: string): Promise<{ dataUrl: string | null } | undefined>
    // main 의 browserCommand(src/main/side-browser.mts) — navigate 는 { url } 또는 { error }, 나머지는 {}.
    // detach · attach · focus-detached — 새 창으로 떼어 내기 · 서랍으로 되돌리기 · 떼어 낸 창 앞으로
    browserCommand(name: 'navigate' | 'back' | 'forward' | 'reload' | 'stop' | 'external' | 'tab-select' | 'tab-close' | 'detach' | 'attach' | 'focus-detached', value?: string): Promise<{ url?: string; error?: string }>
    // main 의 ctx.packIcon(src/main/packs.mts → files.mts iconDataUrl) · pack:cancel(도는 팩 명령 멈추기)
    packIcon(id: string): Promise<{ dataUrl: string | null } | undefined>
    packCancel(): Promise<unknown>
    // 회사 팩(src/main.mts handle('pack:…') → src/main/packs.mts) — 창이 없으면 { error }
    packList(): Promise<PackState>
    packOpen(id: string, options: { newWindow?: boolean }): Promise<PackOpenReply>
    packDelete(id: string, options?: { withWorktrees?: boolean }): Promise<PackDeleteReply>
    packReveal(): Promise<unknown>
    packSetName(id: string, name: string | null): Promise<PackReply>
    packSetIcon(id: string, clear: boolean, usePicked?: boolean): Promise<PackReply>
    packPickIcon(kind: 'pack' | 'repo'): Promise<PackPickIconReply | undefined>
    // 우클릭 메뉴(packs.mts packContextMenu) — 고른 동작 이름 · 안 고르면 null
    packContextMenu(id: string, point: { x: number; y: number }): Promise<string | null | { error: string }>
    // 이 창 닫기(main.mts window:close — 창이 하나뿐이면 닫지 않는다)
    closeWindow(): Promise<unknown>
    // 옆 브라우저 뷰를 잠깐 떼기(대화상자가 위를 덮을 때 — src/main/side-browser.mts)
    browserHide(): void
    // 시뮬레이터 칸(src/main/simulator.mts — 답은 본체 scripts/sim.mjs --json 그대로 · 옛 본체면 { ok: false, error: 'core-old' })
    simList(): Promise<import('./ui/sim-bar.tsx').SimReply>
    simStart(id: string): Promise<import('./ui/sim-bar.tsx').SimReply>
    simPlace(rect: { x: number; y: number; width: number; height: number }): void
    simHide(): void
    simShot(id: string): Promise<import('./ui/sim-bar.tsx').SimReply>
    simFrame(id: string): Promise<import('./ui/sim-bar.tsx').SimReply>
    simStream(id: string, token: number): Promise<import('./ui/sim-bar.tsx').SimReply>
    simStreamStop(): void
    onSimVideo(callback: (token: number, chunk: Uint8Array) => void): () => void
    onSimVideoEnd(callback: (token: number, reason: string) => void): () => void
    simTap(id: string, x: number, y: number): Promise<import('./ui/sim-bar.tsx').SimReply>
    simSwipe(id: string, from: { x: number; y: number }, to: { x: number; y: number }): Promise<import('./ui/sim-bar.tsx').SimReply>
    // 끄는 손가락 한 동작 — main 이 열어 둔 adb shell 로 그때그때(안 되면 뗄 때 swipe 한 번)
    simTouch(id: string, phase: 'down' | 'move' | 'up', x: number, y: number): void
    // 지금 연 기기(main 이 기억 — 떼어 낸 창 · 돌아온 서랍이 이어 본다) · 떼어 내기 detach · 되돌리기 attach · 떼어 낸 창 앞으로 focus-detached
    simCurrent(): Promise<{ platform: 'ios' | 'android'; id: string; name: string } | null>
    simCommand(name: 'detach' | 'attach' | 'focus-detached'): void
    // 왼쪽 작업 공간 목록 · Explorer 미리보기(R3c) — main.mts handle(pack:repos · repo:set-name · repo:set-icon · space:context-menu · workspace:close · pack:body-behind ·
    // pack:remove-repo · pack:add-repo · workspace:open-dir · pack:call-info · pack:call-start · explorer:open)
    packRepos(): Promise<import('./ui/spaces.tsx').SpaceRepo[]>
    repoSetName(name: string, displayName: string | null): Promise<RepoLookReply>
    repoSetIcon(name: string, clear: boolean, usePicked?: boolean): Promise<RepoLookReply>
    // 레포 줄 우클릭(workspaces.mts spaceContextMenu) — 고른 동작 이름 · 안 고르면 null
    spaceContextMenu(target: { workspace: string | null; repo: string | null }, point: { x: number; y: number }): Promise<string | null | { error: string }>
    workspaceClose(workspaceId: string): Promise<{ ok?: boolean; closed?: number; error?: string }>
    packBodyBehind(): Promise<boolean>
    packRemoveRepo(name: string): Promise<RepoRemoveReply>
    serverList(): Promise<ServerEntry[]>
    serverHosts(): Promise<ServerHostsReply>
    serverKeys(): Promise<{ path: string; kind: string }[]>
    serverKeyBrowse(): Promise<string | null>
    serverHostDetail(alias: string): Promise<HostDetailReply>
    serverRegister(source: RegisterSource): Promise<ServerRegisterReply>
    onServerRegisterStep(callback: (step: RegisterStep) => void): () => void
    serverTrustHostKey(source: RegisterSource, fingerprints: string[]): Promise<TrustHostKeyReply>
    serverKeyUpload(source: RegisterSource): Promise<KeyUploadReply>
    // 서버 에이전트 부르기(src/main/pack-repos.mts serverCall — delegate.sh <이름>-ops)
    serverCall(name: string): Promise<{ ok: true; agent: string; pane: string | null } | { ok?: false; error: string; detail?: string }>
    serverAnalyze(name: string, size: CellSize | null): Promise<{ ok: boolean; text?: string }>
    serverRemove(name: string): Promise<RepoRemoveReply>
    // 접속 터미널 — 데몬 답(실패면 error)
    serverOpen(name: string, size: CellSize | null): Promise<{ error?: string }>
    // 서버 줄 우클릭 — open-server · remove-server · null
    serverContextMenu(point: { x: number; y: number }): Promise<string | null>
    serverStatus(): Promise<ServerStatusReply>
    // 뒤에서 읽은 서버 상태(src/main/server-alert.mts) · 서버 알림을 눌렀다(서버 이름)
    onServerRead(callback: (reply: ServerStatusReply) => void): () => void
    onServerOpen(callback: (name: string) => void): () => void
    packAddRepo(dir: string, name: string | null): Promise<RepoAddReply>
    // 팩 설정 전 레포 추가 창의 [팩 설정 시작] — 아테나 pane 에 첫 실행 지시(고른 레포가 있는 폴더를 레포 폴더로) · 아테나 pane 이 없으면 ok: false
    packStartSetup(dir: string): Promise<{ ok: boolean }>
    workspaceOpenDir(dir: string, size: CellSize | null): Promise<DaemonReply>
    packCallInfo(name: string): Promise<CallInfo>
    packCallStart(name: string, options: { branch: string; reuse: boolean }): Promise<CallStartReply>
    explorerOpen(workspaceId: string | null, relative: string, paneId?: string | null): Promise<ExplorerPreview>
    // 시작 · 아테나 폴더 · 팩 만들기 · 가져오기 · 내보내기(R3f — main.ts · pack-transfer.ts) — main.mts handle(athena:state · athena:pick · athena:install ·
    // pack:new · pack:inspect · pack:import · pack:export · pack:restore-now · pack:restore-arm · pack:restore-disarm)
    athenaState(): Promise<AthenaState>
    pickAthenaDir(): Promise<AthenaResult>
    installAthena(): Promise<AthenaResult>
    packNew(): Promise<PackNewReply>
    packInspect(kind: string, source: string | null): Promise<PackInspectReply>
    packImport(token: string, choice: string): Promise<PackImportReply>
    packExport(kind: string): Promise<PackExportReply>
    packRestoreNow(): Promise<import('./ui/notices.tsx').RestoreResult>
    packRestoreArm(id: string): Promise<unknown>
    packRestoreDisarm(): Promise<unknown>
    // main 이 보내는 알림(preload listen — 돌려준 함수는 듣기 그만) · 값 모양은 보내는 곳(src/main.mts · src/main/*.mts 의 send('<이름>', …))
    onPackState(callback: (next: PackState) => void): () => void
    // 모바일(src/main.mts handle('mobile:…'))
    mobileState(): Promise<MobileState>
    mobileLogin(): Promise<MobileState>
    mobileCancelLogin(): Promise<MobileState>
    mobileLogout(): Promise<MobileState>
    mobileOpenAccount(): Promise<unknown>
    mobileAnswer(requestId: string, accept: boolean): Promise<MobileReply>
    mobileRemoveDevice(peer: string): Promise<MobileReply>
    mobileInput(): Promise<{ allowed: boolean }>
    mobileSetInput(allowed: boolean): Promise<{ ok: boolean; allowed: boolean }>
    onMobileState(callback: (next: MobileState) => void): () => void
    onMobilePhoneControl(callback: (paneId: string) => void): () => void
    onMobileFailed(callback: (why: MobileFailure) => void): () => void
    onPackProgress(callback: (step: import('./ui/pack-progress.tsx').PackProgressStep) => void): () => void
    onPackRestored(callback: (result: import('./ui/notices.tsx').RestoreResult) => void): () => void
    onPackCaughtUp(callback: (info: { pack: string }) => void): () => void
    onPackChanged(callback: (info: { ok: boolean; replaced: string }) => void): () => void
    onPackCommand(callback: (name: string) => void): () => void
    onTabSwitch(callback: (name: string) => void): () => void
    onPickRequest(callback: () => void): () => void
    onPaneData(callback: (paneId: string, data: string) => void): () => void
    onPaneResized(callback: (paneId: string, cols: number, rows: number) => void): () => void
    onPaneExit(callback: (paneId: string) => void): () => void
    onScreenState(callback: (next: ScreenState) => void): () => void
    onScreenBranches(callback: (next: Record<string, string | null>) => void): () => void
    onScreenPaneStatus(callback: (next: Record<string, { status: string | null; backgroundShells: number }>) => void): () => void
    onScreenResync(callback: () => void): () => void
    onScreenDisconnected(callback: () => void): () => void
    onScreenCommand(callback: (name: string) => void): () => void
    onLanguage(callback: (next: I18nPayload) => void): () => void
    // 옆 브라우저(src/main/side-browser.mts) — 다 나온 서랍 자리 알리기(main.mts browserRect 가 숫자를 본다) · main 알림들
    browserPlace(rect: { x: number; y: number; width: number; height: number }): void
    onBrowserOpen(callback: (url: string, background?: boolean) => void): () => void
    onBrowserReset(callback: () => void): () => void
    onBrowserToggle(callback: () => void): () => void
    onBrowserState(callback: (next: import('./ui/browser-bar.tsx').BrowserState) => void): () => void
    onBrowserError(callback: (message: string) => void): () => void
    onBrowserClose(callback: () => void): () => void
    onBrowserTabs(callback: (tabs: import('./ui/browser-bar.tsx').BrowserTabView[]) => void): () => void
    // 탭들을 새 창으로 떼어 냈다(true) · 서랍으로 돌아왔다(false) — side-browser.mts detach · backToDrawer
    // 떼어 낸 서랍 창(웹 · 시뮬레이터 두 탭 — main drawer-window.mts) — 떼어 냄 · 보던 탭 · 돌아와 서랍을 다시 열지
    onDrawerDetached(callback: (detached: boolean, mode: 'web' | 'sim', reopen: boolean) => void): () => void
    // 떼어 낸 서랍 창 화면만(preload-browser.js) — 보는 탭이 바뀌었다
    drawerMode(mode: 'web' | 'sim'): void
    // [작업] 팝업 · 요청(src/main/work.mts) — 창이 없을 때의 { error } 는 이 창에서 부르면 오지 않는다
    workGet(): Promise<WorkView>
    workRequests(): Promise<WorkRequestsState>
    onWorkRequests(callback: (next: WorkRequestsState) => void): () => void
    workApprove(id: string, generation: string, choice: number): Promise<WorkAnswerReply>
    workAnswer(id: string, answer: { choice: string; text: string; rev: number }): Promise<WorkAnswerReply>
    workRedeliver(id: string): Promise<WorkAnswerReply>
    workDetail(id: string): Promise<WorkDetailReply>
    staleApply(choices: StaleChoiceView[]): Promise<StaleApplyReply>
    // 트레이에서 요청을 누르면(src/main/tray.mts openRequestFromTray) — id 가 없으면 [작업] 팝업
    onWorkOpen(callback: (id: string | null) => void): () => void
    // 현황판 페이지 메뉴(work.mts openBoardSection · openDiagrams · diagramsReady — 다이어그램 버튼을 켤지)
    openBoardSection(section: string): Promise<unknown>
    openDiagrams(): Promise<{ ok: boolean; error?: string; message?: string }>
    diagramsReady(): Promise<boolean>
    // pane [상세] 아이콘을 달 pane(src/main/pane-watch.mts paneBound — lib/pane-detail.mts bindings)
    paneBound(): Promise<Record<string, 'agent' | 'lead'>>
    onPaneBound(callback: (next: Record<string, 'agent' | 'lead'>) => void): () => void
    // pane 머리줄 토큰(src/main/pane-watch.mts paneTokens — 에이전트 pane 의 지금 대화 세션 누적 · 값이 있는 pane 만)
    paneTokens(): Promise<Record<string, PaneTokens>>
    onPaneTokens(callback: (next: Record<string, PaneTokens>) => void): () => void
    // ⚙ 앱 업데이트 상태(src/main/app-updater.mts appUpdateView) — 창이 없으면 { error }(main.mts handle)
    appUpdateStatus(): Promise<AppUpdateView & { error?: string }>
    onAppUpdate(callback: (next: AppUpdateView) => void): () => void
  }

  const studio: StudioApi
}

export {}
