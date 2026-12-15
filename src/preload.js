// @ts-check
// 화면(renderer)에 열어 주는 기능 — Node 는 넘기지 않고 이 함수들만
const { contextBridge, ipcRenderer, webUtils } = require('electron')

// 화면에 넘기는 값은 main 이 받아 검사한다 — 여기서는 그대로 넘긴다(그래서 매개변수는 unknown)
/** @typedef {Record<string, (...values: unknown[]) => unknown>} Bridge */

/** @param {string} channel */
const listen = (channel) => (/** @type {(...values: unknown[]) => void} */ callback) => {
  const handler = (/** @type {import('electron').IpcRendererEvent} */ _event, /** @type {unknown[]} */ ...args) => callback(...args)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('studio', /** @type {Bridge} */ ({
  // 언어 사전 { language, dictionary, fallback } — 동기로 받는다(첫 그림 전에) · 메뉴 [보기 → 언어] 로 바꾸면 onLanguage
  i18n: () => ipcRenderer.sendSync('i18n:get'),
  onLanguage: listen('i18n:changed'),
  athenaState: () => ipcRenderer.invoke('athena:state'),
  pickAthenaDir: () => ipcRenderer.invoke('athena:pick'),
  installAthena: () => ipcRenderer.invoke('athena:install'),
  // 회사 팩 — 본체 명령 결과만(파일 · 폴더 고르기는 main 의 대화상자)
  packList: () => ipcRenderer.invoke('pack:list'),
  // 팩 열기 — 이 창을 그 팩으로 바꾼다(다른 창이 보고 있으면 그 창이 앞으로) · options.newWindow 면 새 창으로
  packOpen: (id, options) => ipcRenderer.invoke('pack:open', id, options),
  packNew: () => ipcRenderer.invoke('pack:new'),
  packCancel: () => ipcRenderer.invoke('pack:cancel'),
  packInspect: (kind, source) => ipcRenderer.invoke('pack:inspect', kind, source),
  packImport: (token, choice) => ipcRenderer.invoke('pack:import', token, choice),
  packExport: (kind) => ipcRenderer.invoke('pack:export', kind),
  packReveal: () => ipcRenderer.invoke('pack:reveal'),
  packIcon: (id) => ipcRenderer.invoke('pack:icon', id),
  packSetName: (id, name) => ipcRenderer.invoke('pack:set-name', id, name),
  packSetIcon: (id, clear, usePicked) => ipcRenderer.invoke('pack:set-icon', id, clear, usePicked),
  packPickIcon: (kind) => ipcRenderer.invoke('pack:pick-icon', kind),
  packContextMenu: (id, point) => ipcRenderer.invoke('pack:context-menu', id, point),
  // 이 창 닫기 — 시작 화면에서 다른 팩 창을 연 뒤(창이 하나뿐이면 닫지 않는다)
  closeWindow: () => ipcRenderer.invoke('window:close'),
  onPackState: listen('pack:state'),
  onPackProgress: listen('pack:progress'),
  onPackChanged: listen('pack:changed'),
  onPackCommand: listen('pack:command'),
  // 모바일(개발용 길에서만 켜짐 — src/main/mobile-dev.mts) · 꺼져 있으면 mobileState 가 { enabled: false }
  mobileState: () => ipcRenderer.invoke('mobile:state'),
  mobileLogin: () => ipcRenderer.invoke('mobile:login'),
  mobileCancelLogin: () => ipcRenderer.invoke('mobile:cancel-login'),
  mobileLogout: () => ipcRenderer.invoke('mobile:logout'),
  mobileOpenAccount: () => ipcRenderer.invoke('mobile:open-account'),
  mobileAnswer: (requestId, accept) => ipcRenderer.invoke('mobile:answer', requestId, accept),
  mobileRemoveDevice: (peer) => ipcRenderer.invoke('mobile:remove-device', peer),
  mobileInput: () => ipcRenderer.invoke('mobile:input'),
  mobileSetInput: (allowed) => ipcRenderer.invoke('mobile:set-input', allowed),
  onMobileState: listen('mobile:state'),
  onMobilePhoneControl: listen('mobile:phone-control'), // 디바이스가 pane 제어를 가져감(D9) — pane id
  onMobileFailed: listen('mobile:failed'),
  // 작업 창 — 데몬의 탭·pane(모든 함수가 pane id 를 단다)
  screenAttach: () => ipcRenderer.invoke('screen:attach'),
  openAgent: (size, options) => ipcRenderer.invoke('agent:open', size, options),
  installClaude: (size) => ipcRenderer.invoke('agent:install-claude', size),
  packRepos: () => ipcRenderer.invoke('pack:repos'),
  // 레포 표시 이름 · 이미지(사이드바만 — 코어 pack set-repo-name · set-repo-icon)
  repoIcon: (name) => ipcRenderer.invoke('repo:icon', name),
  repoSetName: (name, displayName) => ipcRenderer.invoke('repo:set-name', name, displayName),
  repoSetIcon: (name, clear, usePicked) => ipcRenderer.invoke('repo:set-icon', name, clear, usePicked),
  // ⚙ 설정 — 이 창 팩의 레포별 자동 머지(읽기 · 바꾸기 — 바꾸기는 코어 pack set-auto-merge)
  mergeSettings: () => ipcRenderer.invoke('settings:merge'),
  setAutoMerge: (repo, values) => ipcRenderer.invoke('settings:set-merge', repo, values),
  // ⚙ 설정 맨 아래 — 앱 업데이트(개발 앱 체크아웃이 origin/main 보다 뒤처졌는지 · 받기 → 다시 켜기)
  appUpdateStatus: () => ipcRenderer.invoke('app-update:status'),
  checkAppUpdate: () => ipcRenderer.invoke('app-update:check'),
  runAppUpdate: () => ipcRenderer.invoke('app-update:run'),
  restartAppUpdate: () => ipcRenderer.invoke('app-update:restart'),
  onAppUpdate: listen('app-update:status'),
  packCallInfo: (name) => ipcRenderer.invoke('pack:call-info', name),
  packCallStart: (name, options) => ipcRenderer.invoke('pack:call-start', name, options),
  packRestoreArm: (id) => ipcRenderer.invoke('pack:restore-arm', id),
  packRestoreDisarm: () => ipcRenderer.invoke('pack:restore-disarm'),
  onPackCaughtUp: listen('pack:caught-up'),
  onPackRestored: listen('pack:restored'),
  packRestoreNow: () => ipcRenderer.invoke('pack:restore-now'),
  packRestoreDiscard: () => ipcRenderer.invoke('pack:restore-discard'),
  tabNew: (size) => ipcRenderer.invoke('tab:new', size),
  tabSelect: (tabId) => ipcRenderer.invoke('tab:select', tabId),
  tabClose: (tabId) => ipcRenderer.invoke('tab:close', tabId),
  tabRename: (tabId, label) => ipcRenderer.invoke('tab:rename', tabId, label),
  workspaceSelect: (workspaceId) => ipcRenderer.invoke('workspace:select', workspaceId),
  workspaceNew: (size) => ipcRenderer.invoke('workspace:new', size),
  workspaceOpenDir: (dir, size) => ipcRenderer.invoke('workspace:open-dir', dir, size),
  packAddRepo: (dir, name) => ipcRenderer.invoke('pack:add-repo', dir, name),
  packStartSetup: (dir) => ipcRenderer.invoke('pack:start-setup', dir),
  packRemoveRepo: (name) => ipcRenderer.invoke('pack:remove-repo', name),
  packBodyBehind: () => ipcRenderer.invoke('pack:body-behind'),
  packDelete: (id, options) => ipcRenderer.invoke('pack:delete', id, options),
  workspaceClose: (id) => ipcRenderer.invoke('workspace:close', id),
  spaceContextMenu: (target, point) => ipcRenderer.invoke('space:context-menu', target, point),
  // 서버(코어 server hosts · add · remove) · 서버 줄 누르기(접속 터미널) · 하단 서버 상태 칸
  serverList: () => ipcRenderer.invoke('server:list'),
  serverHosts: () => ipcRenderer.invoke('server:hosts'),
  serverRemove: (name) => ipcRenderer.invoke('server:remove', name),
  serverOpen: (name, size) => ipcRenderer.invoke('server:open', name, size),
  serverContextMenu: (point) => ipcRenderer.invoke('server:context-menu', point),
  serverStatus: () => ipcRenderer.invoke('server:status'),
  // 뒤에서 읽은 서버 상태(src/main/server-alert.mts — 칸이 닫혀 있어도 5분마다) · 서버 알림을 눌렀다(서버 이름)
  onServerRead: listen('server:read'),
  onServerOpen: listen('server:open'),
  // 서버 등록 팝업(src/main/ssh-setup.mts) — ~/.ssh 키 파일 이름 · 찾아보기 · [등록](검사 → 접속 → 등록) · 진행 단계 · 지문 믿기 · 키 올리기 터미널 · 등록 뒤 분석(체크)
  serverKeys: () => ipcRenderer.invoke('server:keys'),
  serverKeyBrowse: () => ipcRenderer.invoke('server:key-browse'),
  serverHostDetail: (alias) => ipcRenderer.invoke('server:host-detail', alias),
  serverRegister: (source) => ipcRenderer.invoke('server:register', source),
  onServerRegisterStep: listen('server:register-step'),
  serverTrustHostKey: (source, fingerprints) => ipcRenderer.invoke('server:trust-host-key', source, fingerprints),
  serverKeyUpload: (source) => ipcRenderer.invoke('server:key-upload', source),
  serverCall: (name) => ipcRenderer.invoke('server:call', name),
  serverAnalyze: (name, size) => ipcRenderer.invoke('server:analyze', name, size),
  // 가운데 맨 아래 에이전트 모니터 — 보일 때만 main 이 Claude 기록을 따라 읽는다
  monitorWatch: (on) => ipcRenderer.send('monitor:watch', on),
  onMonitorUpdate: listen('monitor:update'),
  // 오른쪽 Explorer — 작업 공간 폴더 안만(main 이 루트를 정한다)
  explorerList: (workspaceId, relative, paneId) => ipcRenderer.invoke('explorer:list', workspaceId, relative, paneId),
  explorerStatus: (workspaceId, paneId) => ipcRenderer.invoke('explorer:status', workspaceId, paneId),
  explorerOpen: (workspaceId, relative, paneId) => ipcRenderer.invoke('explorer:open', workspaceId, relative, paneId),
  tabSize: (tabId, size) => ipcRenderer.send('tab:size', tabId, size),
  paneMove: (paneId, target, side) => ipcRenderer.invoke('pane:move', paneId, target, side),
  tabRatio: (tabId, path, ratio) => ipcRenderer.invoke('tab:ratio', tabId, path, ratio),
  paneSplit: (paneId, direction) => ipcRenderer.invoke('pane:split', paneId, direction),
  paneClose: (paneId) => ipcRenderer.invoke('pane:close', paneId),
  paneContextMenu: (point, title) => ipcRenderer.invoke('pane:context-menu', point, title),
  paneFocus: (paneId) => ipcRenderer.send('pane:focus', paneId),
  paneInput: (paneId, data) => ipcRenderer.send('pane:input', paneId, data),
  // pane 에 끌어다 놓은 파일의 경로(File.path 는 Electron 32 에서 빠졌다 — webUtils) · 디스크 파일이 아니면 ''
  pathForFile: (file) => webUtils.getPathForFile(/** @type {File} */ (file)),
  paneResize: (paneId, cols, rows) => ipcRenderer.send('pane:resize', paneId, cols, rows),
  openBoard: () => ipcRenderer.invoke('board:open'),
  // [작업] 팝업 — 목록 · 계획서 상세 · 요청이 바뀌면 { supported, requests }
  workGet: () => ipcRenderer.invoke('work:get'),
  workRequests: () => ipcRenderer.invoke('work:requests'),
  workApprove: (id, generation, choice) => ipcRenderer.invoke('work:approve', id, generation, choice),
  workAnswer: (id, answer) => ipcRenderer.invoke('work:answer', id, answer),
  workRedeliver: (id) => ipcRenderer.invoke('work:redeliver', id),
  workOpenPlan: (id, html) => ipcRenderer.invoke('work:open-plan', id, html),
  openBoardSection: (section) => ipcRenderer.invoke('board:section', section),
  openDiagrams: () => ipcRenderer.invoke('board:diagrams'),
  diagramsReady: () => ipcRenderer.invoke('board:diagrams-ready'),
  workDetail: (id) => ipcRenderer.invoke('work:detail', id),
  staleApply: (choices) => ipcRenderer.invoke('work:stale', choices),
  // pane [상세] — 계획서에 묶인 pane id → agent · lead / 그 pane 의 상세(열려 있는 동안 화면이 다시 부른다)
  paneBound: () => ipcRenderer.invoke('pane:bound'),
  paneDetail: (paneId) => ipcRenderer.invoke('pane:detail', paneId),
  // 맡긴 일 줄의 계획서(pane 이 없는 줄) — 같은 상세 칸에서 읽기 전용
  planDetail: (id, title) => ipcRenderer.invoke('pane:plan-detail', id, title),
  onPaneBound: listen('screen:pane-bound'),
  // pane 머리줄 토큰 — 에이전트 pane id → 그 대화의 세션 누적(값이 있는 pane 만 · 달라지면 다시 온다)
  paneTokens: () => ipcRenderer.invoke('pane:tokens'),
  onPaneTokens: listen('screen:pane-tokens'),
  onWorkRequests: listen('work:requests'),
  // 메뉴 막대 · 맥 알림에서 — 요청 id(없으면 [작업] 팝업만)
  onWorkOpen: listen('work:open'),
  openUrl: (url) => ipcRenderer.invoke('open:url', url),
  // 옛 버전 안내 — main 이 앱을 켜 있는 동안 한 번 보낸다 · 닫기는 사용자가 [지금 모두 닫기] 를 누를 때만
  onOldPanes: listen('old-panes:show'),
  oldPanesCloseAll: () => ipcRenderer.invoke('old-panes:close-all'),
  // 코어 업데이트 팝업 — main 이 켤 때 한 번 보낸다(core-runner showCoreUpdateNotice) · [폴더 열기] 는 팝업이 보인 백업 폴더만
  onCoreUpdate: listen('core-update:show'),
  // 창을 연 뒤 뒤에서 도는 코어 업데이트 — 탭 줄 "코어 업데이트 중" 표시(켜는 창은 running 으로 처음 값을 묻는다)
  onCoreUpdateState: listen('core-update:state'),
  coreUpdateRunning: () => ipcRenderer.invoke('core-update:running'),
  coreUpdateReveal: (dir) => ipcRenderer.invoke('core-update:reveal', dir),
  // 지금 탭(work · board) — 메뉴 막대 알림이 보고 있는 pane 을 건너뛸 때 쓴다
  reportTab: (tab) => ipcRenderer.send('ui:tab', tab),
  // 옆 브라우저 — 페이지는 main 이 그리고 화면은 서랍 자리만 알린다
  browserPlace: (rect) => ipcRenderer.send('browser:place', rect),
  browserHide: () => ipcRenderer.send('browser:hide'),
  browserCommand: (name, value) => ipcRenderer.invoke('browser:command', name, value),
  // 시뮬레이터 칸(서랍 [시뮬레이터] 탭) — main 이 본체 scripts/sim.mjs 를 부른다. iOS 화면은 main 의 뷰가 그 자리에 그린다
  simList: () => ipcRenderer.invoke('sim:list'),
  simStart: (id) => ipcRenderer.invoke('sim:start', id),
  simPlace: (rect) => ipcRenderer.send('sim:place', rect),
  simHide: () => ipcRenderer.send('sim:hide'),
  simShot: (id) => ipcRenderer.invoke('sim:shot', id),
  simFrame: (id) => ipcRenderer.invoke('sim:frame', id),
  // Android 화면 영상 — 조각은 onSimVideo(token, 바이트) · 끝나면 onSimVideoEnd(token, 이유). token 은 화면이 정한다(옛 영상 조각을 가린다)
  simStream: (id, token) => ipcRenderer.invoke('sim:stream', id, token),
  simStreamStop: () => ipcRenderer.send('sim:stream-stop'),
  onSimVideo: listen('sim:video'),
  onSimVideoEnd: listen('sim:video-end'),
  simTap: (id, x, y) => ipcRenderer.invoke('sim:tap', id, x, y),
  simSwipe: (id, from, to) => ipcRenderer.invoke('sim:swipe', id, from, to),
  simTouch: (id, phase, x, y) => ipcRenderer.send('sim:touch', id, phase, x, y),
  simCurrent: () => ipcRenderer.invoke('sim:current'),
  simCommand: (name) => ipcRenderer.send('sim:command', name),
  onBrowserOpen: listen('browser:open'),
  onBrowserReset: listen('browser:reset'),
  onBrowserToggle: listen('browser:toggle'),
  onBrowserState: listen('browser:state'),
  onBrowserError: listen('browser:error'),
  onBrowserClose: listen('browser:close'),
  onBrowserTabs: listen('browser:tabs'),
  // 떼어 낸 서랍 창(웹 · 시뮬레이터 두 탭) — (떼어 냄, 보던 탭, 돌아와 서랍을 다시 열지)
  onDrawerDetached: listen('drawer:detached'),
  onPaneData: listen('pane:data'),
  onPaneResized: listen('pane:resized'),
  onPaneExit: listen('pane:exit'),
  onScreenState: listen('screen:state'),
  onScreenBranches: listen('screen:branches'),
  onScreenPaneStatus: listen('screen:pane-status'),
  onScreenResync: listen('screen:resync'),
  onScreenDisconnected: listen('screen:disconnected'),
  onScreenCommand: listen('screen:command'),
  onTabSwitch: listen('tab:switch'),
  onPickRequest: listen('athena:pick'),
}))
