// 모바일 브리지(src/main/mobile-bridge.mts) — 폰 메시지(4-7)를 데몬 · 요청 · 결정 콘솔로 잇는다
// 가짜 데몬(유닉스 소켓)으로 실제 daemon-client 를 태우고, 폰 쪽은 메모리 전송으로 흉내 낸다 — Electron · pty 없이 돈다
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const http = require('http')
const net = require('net')
const path = require('path')
const protocol = require('../src/lib/protocol')
const bridgeModule = require('../src/main/mobile-bridge.mts')

const { normalizeRequests } = require('../src/lib/requests.mts')
const { mobileWork } = require('../src/lib/work-model.mts')
const { createMobileBridge, createMemoryTransport, macSpaces, spaceWorkspaceId, weekMerges, livePanes, paneSizes, readLeadPane, boardActionPoster, mobileInputAllowed, readPlanData, openDecisionPlans, decisionPrompt, repoOfCwd, paneWhere, otherPackCounts, mergeKey, parsePrView, parseShortstat, parsePrFull, parsePrFiles, PR_FILES_JQ, parseNumstat, mergeFlow, reviewersOf, createMergeDetails, mergeFeed, parseFirstParentLog, createGitMerges, GIT_LOG_FORMAT, GIT_LOG_MS, GIT_FETCH_MS, createPaneControl, isTerminalReply, isPointerHover, cellSize, imageType, decodeImage, imageFileName, saveImage, IMAGE_MAX_BYTES, IMAGE_KEEP_MS } = bridgeModule
const { packView, bodyPacks, serverSummary, lookSource, mergeBases, createMobileServers } = require('../src/main/mobile-dev.mts')
const { createServerPeek } = require('../src/lib/server-status.mts')
const { createIconTokens, iconToken, ATHENA_LOGO } = require('../src/main/mobile-look.mts')

// 소켓 경로 104바이트 제한 — /tmp 아래 짧게
const workDir = () => fs.mkdtempSync('/tmp/asd-mob-')

// 가짜 데몬 — hello · attach(스냅숏 · state 크기) · state · pane list · input 에 답하고, 받은 요청을 모두 적는다
function startFakeDaemon(socketPath) {
  const clients = []
  const state = {
    ops: [],
    snapshots: { p1: 'P1-화면', p2: 'P2-화면' },
    panes: [
      { id: 'p1', label: '아테나', agent: 'claude', agent_status: 'working', cwd: '/숨길/경로', cols: 120, rows: 40, workspace_id: 'w1' },
      { id: 'p2', label: 'fe', agent: 'codex', agent_status: 'idle', cols: 80, rows: 24 },
    ],
    // 데몬 state(범위 없음)의 작업 공간 — body 는 본체 실제 경로
    workspaces: [{ id: 'w1', label: 'athena', cwd: '/b/acme', activeTab: 't1', body: '/b/acme' }],
    // 데몬 state.panes 의 크기(attach · state 가 같이 준다)
    sizes: { p1: { cols: 120, rows: 40 }, p2: { cols: 80, rows: 24 } },
    failState: false, // true 면 state 요청에 실패로 답한다(크기 보기 실패)
    resizeDelayMs: 0, // 0 보다 크면 resize 답을 그만큼 늦춘다(크기 가져가는 동안 stop)
    beforeResize: null, // 문자열이면 resize 답 앞에 그 pane 출력을 같은 소켓으로 먼저 보낸다(답보다 앞선 출력)
  }
  const daemonState = () => ({ workspaces: state.workspaces, panes: Object.entries(state.sizes).map(([id, size]) => ({ id, tab: 't1', ...size })) })
  const server = net.createServer((socket) => {
    const client = { socket, attached: false }
    clients.push(client)
    socket.setEncoding('utf8')
    socket.on('data', protocol.createDecoder((message) => {
      state.ops.push({ op: message.op, args: message.args || {} })
      let result = {}
      if (message.op === 'hello') result = { protocol: protocol.PROTOCOL, codeVersion: protocol.DAEMON_CODE }
      else if (message.op === 'attach') {
        client.attached = true
        result = { state: daemonState(), snapshots: state.snapshots }
      } else if (message.op === 'state') result = daemonState()
      else if (message.op === 'pane list') result = { panes: state.panes }
      else if (message.op === 'resize') {
        // 데몬 Pane.resize 처럼 크기를 바꾼다 — 그 전에 나온 출력은 답보다 먼저(붙은 연결이면)
        if (state.beforeResize !== null && client.attached) socket.write(protocol.encode({ event: 'data', pane: message.args.pane, data: state.beforeResize }))
        state.sizes[message.args.pane] = { cols: message.args.cols, rows: message.args.rows }
      }
      if (message.op === 'state' && state.failState) return void socket.write(protocol.encode({ id: message.id, ok: false, error: { code: 'busy', message: '시험용 실패' } }))
      if (message.op === 'resize' && state.resizeDelayMs > 0) return void setTimeout(() => socket.write(protocol.encode({ id: message.id, ok: true, result })), state.resizeDelayMs)
      socket.write(protocol.encode({ id: message.id, ok: true, result }))
    }))
    socket.on('error', () => {})
  })
  return new Promise((resolve) =>
    server.listen(socketPath, () =>
      resolve({
        state,
        attached: () => clients.filter((client) => client.attached && !client.socket.destroyed),
        live: () => clients.filter((client) => !client.socket.destroyed).length,
        // 붙은 연결에만 알림(데몬 broadcast 와 같다)
        emit: (event) => {
          for (const client of clients) if (client.attached && !client.socket.destroyed) client.socket.write(protocol.encode(event))
        },
        close: () => new Promise((done) => { for (const client of clients) client.socket.destroy(); server.close(() => done()) }),
      }),
    ),
  )
}

// Codex 승인 요청(src/lib/requests.mts codexApproval 모양)
const CODEX_REQUEST = {
  id: 'codex-approval:tok1',
  pane: 'p2',
  permission: true,
  codexApproval: { token: 'tok1', generation: 'g1', thread: 't1', choices: [{ key: 'accept', label: '허용' }, { key: 'decline', label: '거절' }] },
}

// 결정 콘솔 계획서 html(plan-html.mjs 가 쓰는 모양)
function writePlanHtml(dir, rel, plan) {
  const file = path.join(dir, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file.replace(/\.md$/, '.html'), `<!-- 머리 -->\n<script id="plan-data">\nconst PLAN = ${JSON.stringify(plan)}\n</script>\n`)
  fs.writeFileSync(file, '# 계획서\n')
}
// 그 계획서 결정 콘솔의 요청 — 앱 요청 목록(src/lib/requests.mts normalizeRequests)이 내는 칸
const consoleRequest = (plan, over = {}) => ({ id: `r-${plan}`, kind: 'decision', title: plan, plan, html: plan.replace(/\.md$/, '.html'), pane: 'p1', state: 'open', rev: 1, ...over })
const SAMPLE_PLAN = {
  title: '모바일 앱',
  mdFile: 'plans/feature/a.md',
  leadPane: 'p1',
  decisions: [
    { id: 'D1', title: '로그인', desc: '방식', type: 'single', required: true, options: [{ label: 'A 웹', desc: '브라우저', recommended: true }, { label: 'B 앱' }] },
    { id: 'D2', title: '화면', type: 'multi', required: false, options: [{ label: '팩' }, { label: '결정' }, { label: '서버' }] },
    { id: 'D3', title: '저장', type: 'single', required: true, options: [{ label: '키체인' }, { label: '파일' }], decided: '키체인' },
  ],
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check, what, limitMs = 3000) {
  const until = Date.now() + limitMs
  while (Date.now() < until) {
    if (await check()) return
    await sleep(10)
  }
  throw new Error(`${what} 를 기다리다 시간 초과`)
}

async function setup(overrides = {}) {
  const dir = workDir()
  const socket = path.join(dir, 'd.sock')
  const daemon = await startFakeDaemon(socket)
  const { bridge: transport, phone } = createMemoryTransport()
  const logged = []
  const answered = []
  const posted = []
  const flags = { input: true }
  const approved = []
  const repoSets = []
  const opened = []
  const staled = []
  const daemonPaths = () => ({ socket, log: path.join(dir, 'daemon.log'), endpoint: path.join(dir, 'endpoint.json') })
  const bridge = createMobileBridge({
    daemonPaths,
    transport,
    inputAllowed: () => flags.input,
    requests: () => [{ id: 'r-20261111-090000-abcd', title: '질문' }],
    servers: () => [{ name: 'novum', ok: true }],
    events: () => [],
    answerRequest: async (id, answer) => {
      answered.push({ id, answer })
      return { ok: true, delivered: true }
    },
    approveRequest: async (id, generation, choice) => {
      approved.push({ id, generation, choice })
      return { ok: true }
    },
    athenaDir: () => null,
    leadPaneOf: (plan) => (plan === 'plans/feature/a.md' ? 'p1' : null),
    postDecision: async (body) => {
      posted.push(body)
      return { status: 200, body: { ok: true } }
    },
    packs: () => ({ current: 'acme', packs: [{ id: 'acme', name: 'acme', displayName: null }, { id: 'globex', name: 'globex', displayName: '글로벡스' }] }),
    repoSettings: async () => ({ ok: true, repos: [{ name: 'web', autoMerge: true, autoPr: true, review: true, mergeMode: 'auto', releaseOnMerge: false, prBase: 'main' }] }),
    setRepo: async (repo, changes) => {
      repoSets.push({ repo, changes })
      return { ok: true }
    },
    openPack: async (id) => {
      opened.push(id)
      return { ok: true, id, switched: true }
    },
    staleApply: async (choices) => {
      staled.push(choices)
      return { ok: true, results: choices.map(({ id }) => ({ id, ok: true })) }
    },
    logEvent: (type, fields) => logged.push({ type, fields }),
    flushMs: 40,
    ...overrides,
  })
  let nextId = 1
  // 폰 → 맥 요청 하나 보내고 그 답을 기다린다
  const ask = async (op, args = {}) => {
    const id = nextId++
    phone.send({ id, op, args })
    await waitFor(() => phone.received.some((message) => message.id === id), `${op} 답`)
    return phone.received.find((message) => message.id === id)
  }
  const events = (name) => phone.received.filter((message) => message.event === name)
  const cleanup = async () => {
    await bridge.stop()
    await daemon.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return { daemon, daemonPaths, phone, bridge, ask, events, logged, answered, posted, approved, repoSets, opened, staled, flags, cleanup }
}

test('push.key — 폰 푸시 공개 열쇠를 그 기기 기록에 넘긴다 · 못 받으면(모양 틀림 · 받을 곳 없음) usage', async () => {
  const got = []
  const env = await setup({ pushKey: (publicKey) => (got.push(publicKey), typeof publicKey === 'string' && publicKey.length === 44) })
  const bare = await setup()
  try {
    const key = Buffer.alloc(32, 7).toString('base64')
    assert.deepEqual(await env.ask('push.key', { publicKey: key }), { id: 1, ok: true, result: {} })
    assert.deepEqual(got, [key])
    assert.equal((await env.ask('push.key', { publicKey: 'short' })).error.code, 'usage')
    assert.equal((await env.ask('push.key', {})).error.code, 'usage')
    assert.equal((await bare.ask('push.key', { publicKey: key })).error.code, 'usage')
  } finally {
    await env.cleanup()
    await bare.cleanup()
  }
})

test('snapshot — 확인 요청 · 살아 있는 pane 전부(쉬는 것도 · 필요한 칸 · PC 크기) · 서버 · 7일 머지를 한 번에, attach 하지 않는다', async () => {
  const env = await setup()
  try {
    const reply = await env.ask('snapshot')
    assert.equal(reply.ok, true)
    assert.deepEqual(reply.result.requests, [{ id: 'r-20261111-090000-abcd', title: '질문' }])
    assert.deepEqual(reply.result.panes, [
      { id: 'p1', label: '아테나', name: null, title: null, agent: 'claude', status: 'working', running: true, cols: 120, rows: 40, repo: null, workspace: 'athena', pack: null },
      { id: 'p2', label: 'fe', name: null, title: null, agent: 'codex', status: 'idle', running: false, cols: 80, rows: 24, repo: null, workspace: null, pack: null },
    ])
    assert.deepEqual(reply.result.servers, [{ name: 'novum', ok: true }])
    assert.deepEqual(reply.result.merges, [])
    // 새 칸을 안 넘긴 부르는 쪽 — 지어내지 않고 빈 값
    assert.equal(reply.result.todayTop, null)
    assert.deepEqual(reply.result.mac, { name: null })
    assert.deepEqual(reply.result.devices, [])
    assert.deepEqual(reply.result.work, { boardUp: false, boardError: null, doing: [], done: [], stale: [] }, '작업 목록을 안 넘기면 빈 값')
    assert.deepEqual(reply.result.usage, { boardUp: false, tools: [] }, '사용량을 안 넘기면(옛 부르는 쪽) 현황판 꺼짐과 같은 빈 값')
    assert.equal(reply.result.battery, null, '배터리를 안 넘기면 배터리 없는 맥과 같은 null')
    assert.deepEqual(reply.result.otherPacks, [{ id: 'globex', name: 'globex', displayName: '글로벡스', icon: null, working: 0, question: 0 }])
    assert.deepEqual(reply.result.spaces, [], '이름 · 이미지 원천(look)을 안 넘기면 빈 목록')
    assert.equal(env.daemon.attached().length, 0, '묻기만 해서는 붙은 앱이 되지 않는다(fitTab · open-url 에 섞이지 않게)')
  } finally {
    await env.cleanup()
  }
})

test('snapshot.usage — 맥 메뉴 막대와 같은 사용량을 작업 목록을 읽은 다음에 싣는다 · 실패해도 snapshot 은 간다', async () => {
  const claude = { toolId: 'claude', tool: 'Claude', windows: [{ minutes: 300, label: '5시간', percent: 42, resetAt: 1763199000000 }] }
  let usage = { boardUp: true, tools: [claude] }
  const order = []
  const env = await setup({
    work: async () => {
      order.push('work')
      await new Promise((resolve) => setTimeout(resolve, 20))
      order.push('work done')
      return { boardUp: true, boardError: null, doing: [], done: [] }
    },
    usage: async () => {
      order.push('usage')
      if (!usage) throw new Error('boom')
      return usage
    },
  })
  try {
    const first = await env.ask('snapshot')
    assert.deepEqual(first.result.usage, { boardUp: true, tools: [claude] })
    assert.deepEqual(order, ['work', 'work done', 'usage'], '작업 목록(현황판 띄우기)이 끝난 뒤 읽는다')
    usage = { boardUp: false, tools: [] }
    assert.deepEqual((await env.ask('snapshot')).result.usage, { boardUp: false, tools: [] })
    usage = null
    const third = await env.ask('snapshot')
    assert.equal(third.ok, true)
    assert.deepEqual(third.result.usage, { boardUp: false, tools: [] })
    assert.deepEqual(third.result.work, { boardUp: true, boardError: null, doing: [], done: [] })
  } finally {
    await env.cleanup()
  }
})

test('snapshot.battery — 맥 배터리를 넘긴 그대로 싣는다 · 배터리 없는 맥은 null · 읽기에 실패해도 나머지는 간다', async () => {
  const charging = { percent: 98, charging: true, plugged: true, minutesLeft: 17 }
  let read = async () => charging
  const env = await setup({ battery: () => read() })
  try {
    assert.deepEqual((await env.ask('snapshot')).result.battery, charging)
    read = async () => null
    assert.equal((await env.ask('snapshot')).result.battery, null)
    read = async () => {
      throw new Error('boom')
    }
    const failed = await env.ask('snapshot')
    assert.equal(failed.ok, true)
    assert.equal(failed.result.battery, null)
    assert.equal(failed.result.panes.length, 2)
  } finally {
    await env.cleanup()
  }
})

test('snapshot — 현황판을 띄우는 중으로 먼저 답한 작업 목록은 다 뜨면 changed work · usage 로 알린다', async () => {
  let ready = null
  const env = await setup({
    work: (onReady) => {
      ready = onReady
      return { boardUp: false, boardError: '띄우는 중', doing: [], done: [], stale: [] }
    },
  })
  try {
    assert.equal((await env.ask('snapshot')).result.work.boardError, '띄우는 중')
    const told = () => env.phone.received.filter((message) => message.event === 'changed' && message.parts.includes('work'))
    assert.equal(told().length, 0)
    ready()
    await waitFor(() => told().length > 0, 'changed work')
    assert.deepEqual(told().map((message) => message.parts), [['work', 'usage']])
  } finally {
    await env.cleanup()
  }
})

test('snapshot.work — 맥 [작업] 과 같은 작업 목록(doing · done)을 넘긴 그대로 싣는다 · 부를 때마다 새로 읽는다', async () => {
  const item = { id: 'plans/task/a.md', title: '폰 작업 목록', line: '시험 추가 · 1/4', state: 'work', grade: 'light', maintenance: false, agents: ['p1'], mtime: 1000, doneAt: 1000 }
  let work = { boardUp: true, boardError: null, doing: [item], done: [] }
  let reads = 0
  const env = await setup({
    work: async () => {
      reads += 1
      if (!work) throw new Error('boom')
      return work
    },
  })
  try {
    const first = await env.ask('snapshot')
    assert.deepEqual(first.result.work, { boardUp: true, boardError: null, doing: [item], done: [] })
    // 현황판을 못 띄웠으면 — 빈 목록 + boardUp:false + 이유 한 줄
    work = { boardUp: false, boardError: '현황판을 띄우지 못했어요', doing: [], done: [] }
    const second = await env.ask('snapshot')
    assert.deepEqual(second.result.work, { boardUp: false, boardError: '현황판을 띄우지 못했어요', doing: [], done: [] })
    assert.equal(reads, 2)
    // 읽다 던져도 snapshot 은 간다
    work = null
    const third = await env.ask('snapshot')
    assert.equal(third.ok, true)
    assert.deepEqual(third.result.work, { boardUp: false, boardError: null, doing: [], done: [], stale: [] })
    assert.deepEqual(third.result.requests, [{ id: 'r-20261111-090000-abcd', title: '질문' }])
  } finally {
    await env.cleanup()
  }
})

test('pane.open — 스냅숏을 답으로, 그 뒤 출력은 연 pane 만(조용하다 첫 조각은 바로 · 뒤따르는 것은 묶음) · 다 닫으면 attach 연결을 끊는다', async () => {
  // 묶음 창을 길게 — 느린 러너가 잠깐 멈춰도 첫 조각만 온 때를 볼 수 있다
  const env = await setup({ flushMs: 600 })
  try {
    const opened = await env.ask('pane.open', { pane: 'p1' })
    assert.deepEqual(opened.result, { pane: 'p1', snapshot: 'P1-화면', cols: 120, rows: 40, owner: 'mac', mine: false })
    assert.equal(env.daemon.attached().length, 1)
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    env.daemon.emit({ event: 'data', pane: 'p2', data: '안 연 pane' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'b' })
    await waitFor(() => env.events('pane.data').length > 0, '첫 조각')
    assert.deepEqual(env.events('pane.data'), [{ event: 'pane.data', panes: { p1: 'a' } }], '첫 조각은 바로 · 뒤따르는 것은 아직')
    await waitFor(() => env.events('pane.data').length > 1, '묶인 출력')
    assert.deepEqual(env.events('pane.data')[1], { event: 'pane.data', panes: { p1: 'b' } })

    const closed = await env.ask('pane.close', { pane: 'p1' })
    assert.equal(closed.ok, true)
    await waitFor(() => env.daemon.attached().length === 0, 'attach 연결 끊김')
    assert.ok(!env.daemon.state.ops.some((entry) => entry.op === 'resize'), '크기를 안 보낸 폰(옛 앱)이면 데몬에 resize 를 보내지 않는다')
  } finally {
    await env.cleanup()
  }
})

test('pane.open — 없는 pane 은 not_found 이고 붙은 채로 남지 않는다', async () => {
  const env = await setup()
  try {
    const reply = await env.ask('pane.open', { pane: 'p9' })
    assert.equal(reply.ok, false)
    assert.equal(reply.error.code, 'not_found')
    await waitFor(() => env.daemon.attached().length === 0, 'attach 연결 끊김')
  } finally {
    await env.cleanup()
  }
})

test('pane.data — 조용하다 첫 조각은 바로 · 뒤따르는 100ms 안 여러 pane 출력은 기기당 메시지 하나 {panes:{…}} · 다시 조용해지면 다음 첫 조각도 바로', async () => {
  // 묶음 창을 길게(600ms) — '바로'와 '묶음 끝까지 기다림'을 벽시계로 가를 때 부하에 흔들리지 않게(40ms 창 · 30ms 단정은 전체 검증 부하에서 한 번 넘었다 2026-11-19).
  // 아래 sleep 은 창 닫기 타이머보다 뒤에 걸려 늘 그 뒤에 돈다(타이머 순서) — 시간 창에 기대는 것은 '바로' 단정 하나뿐
  const windowMs = 600
  const env = await setup({ flushMs: windowMs })
  try {
    await env.ask('pane.open', { pane: 'p1' })
    await env.ask('pane.open', { pane: 'p2' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    env.daemon.emit({ event: 'data', pane: 'p2', data: 'b' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'c' })
    await waitFor(() => env.events('pane.data').length > 1, '묶인 출력')
    // 다음 창이 끝나고(쌓인 것 없음 → 닫힘) 조용해질 때까지
    await sleep(windowMs + 100)
    assert.deepEqual(env.events('pane.data'), [{ event: 'pane.data', panes: { p1: 'a' } }, { event: 'pane.data', panes: { p2: 'b', p1: 'c' } }])
    // 조용하면 다음 첫 조각도 바로 — 묶였다면 창 끝(600ms)까지 기다린다. 절반 넘게 걸렸으면 묶인 것
    const before = env.events('pane.data').length
    const sentAt = Date.now()
    env.daemon.emit({ event: 'data', pane: 'p2', data: 'd' })
    await waitFor(() => env.events('pane.data').length > before, '다음 첫 조각')
    assert.ok(Date.now() - sentAt < windowMs / 2, `묶음 시간(${windowMs}ms)을 기다리지 않는다`)
    assert.deepEqual(env.events('pane.data').at(-1), { event: 'pane.data', panes: { p2: 'd' } })
  } finally {
    await env.cleanup()
  }
})

test('resyncPane — 그 pane 하나만 다시 attach 스냅숏으로 · 안 연 pane 은 하지 않는다', async () => {
  const env = await setup()
  try {
    await env.ask('pane.open', { pane: 'p1' })
    await env.ask('pane.open', { pane: 'p2' })
    env.daemon.state.snapshots = { p1: 'P1-다시', p2: 'P2-다시' }
    await env.bridge.resyncPane('p1')
    await env.bridge.resyncPane('p9')
    assert.deepEqual(env.events('pane.resync'), [{ event: 'pane.resync', pane: 'p1', snapshot: 'P1-다시', cols: 120, rows: 40 }])
    // 다시 맞춘 뒤 출력은 그대로 흐른다
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'x' })
    await waitFor(() => env.events('pane.data').length > 0, '다시 맞춘 뒤 출력')
    assert.deepEqual(env.events('pane.data')[0].panes, { p1: 'x' })
  } finally {
    await env.cleanup()
  }
})

test('resync — 데몬이 따라오지 못한 연결을 끊으면 다시 attach 해서 열린 pane 마다 새 스냅숏', async () => {
  const env = await setup()
  try {
    await env.ask('pane.open', { pane: 'p1' })
    env.daemon.state.snapshots = { p1: 'P1-새화면', p2: 'P2' }
    env.daemon.emit({ event: 'resync' })
    await waitFor(() => env.events('pane.resync').length > 0, 'pane.resync')
    assert.deepEqual(env.events('pane.resync'), [{ event: 'pane.resync', pane: 'p1', snapshot: 'P1-새화면', cols: 120, rows: 40 }])
    assert.equal(env.daemon.state.ops.filter((entry) => entry.op === 'attach').length, 2)
  } finally {
    await env.cleanup()
  }
})

test('exit · state — 폰에 changed {parts:[panes]}', async () => {
  const env = await setup()
  try {
    await env.ask('pane.open', { pane: 'p1' })
    env.daemon.emit({ event: 'state', state: {} })
    await waitFor(() => env.events('changed').length > 0, 'changed')
    assert.deepEqual(env.events('changed')[0], { event: 'changed', parts: ['panes'] })
    env.bridge.changed(['requests'])
    await waitFor(() => env.events('changed').some((message) => message.parts[0] === 'requests'), '맥 쪽 changed')
  } finally {
    await env.cleanup()
  }
})

test('PC pane 크기가 바뀌면 changed {parts:[panes]} — 데몬 state 를 1초(시험은 짧게)마다 본다 · 멈추면 그만 본다', async () => {
  const env = await setup({ sizePollMs: 30 })
  try {
    await env.ask('snapshot')
    await waitFor(() => env.daemon.state.ops.filter((entry) => entry.op === 'state').length >= 2, '크기 보기 두 번')
    assert.equal(env.events('changed').length, 0, '처음 본 크기는 기준일 뿐')
    env.daemon.state.sizes.p1 = { cols: 100, rows: 30 }
    await waitFor(() => env.events('changed').length > 0, '크기 바뀜 changed')
    assert.deepEqual(env.events('changed')[0], { event: 'changed', parts: ['panes'] })
    await sleep(100)
    assert.equal(env.events('changed').length, 1, '같은 크기면 다시 알리지 않는다')
    await env.bridge.stop()
    const polled = env.daemon.state.ops.filter((entry) => entry.op === 'state').length
    await sleep(100)
    assert.equal(env.daemon.state.ops.filter((entry) => entry.op === 'state').length, polled)
  } finally {
    await env.cleanup()
  }
})

test('크기 보기는 기기마다 한 번만 — 첫 state 가 진행 중이거나 실패해도 snapshot 을 거듭 불러 늘지 않는다', async () => {
  // 다음 차례가 시험 안에 오지 않게 길게 — 늘어난 state 는 모두 snapshot 이 새로 켠 것
  const env = await setup({ sizePollMs: 60_000 })
  const stateCalls = () => env.daemon.state.ops.filter((entry) => entry.op === 'state').length
  try {
    env.daemon.state.failState = true
    await Promise.all([env.ask('snapshot'), env.ask('snapshot'), env.ask('snapshot')])
    await waitFor(() => stateCalls() >= 1, '첫 크기 보기')
    for (let round = 0; round < 3; round++) await env.ask('snapshot')
    await waitFor(() => stateCalls() >= 7, '작업 공간 보기 6번 + 크기 보기 1번')
    await sleep(50)
    // snapshot 은 작업 공간(본체)을 보려고 state 를 한 번씩 부른다(실패해도 답은 간다) — 그 6번 + 크기 보기 처음 한 번
    assert.equal(stateCalls(), 6 + 1, '진행 중 · 실패 뒤에도 크기 보기는 처음 한 번만')
  } finally {
    await env.cleanup()
  }
})

test('pane.input — 키 그대로 데몬 input · 기록은 by mobile 과 바이트 수만(내용 없음)', async () => {
  const env = await setup()
  try {
    const reply = await env.ask('pane.input', { pane: 'p1', data: '비밀\r' })
    assert.equal(reply.ok, true)
    const input = env.daemon.state.ops.find((entry) => entry.op === 'input')
    assert.deepEqual(input.args, { pane: 'p1', data: '비밀\r' })
    assert.deepEqual(env.logged, [{ type: 'mobile.input', fields: { by: 'mobile', pane: 'p1', bytes: Buffer.byteLength('비밀\r') } }])
    assert.ok(!JSON.stringify(env.logged).includes('비밀'))
  } finally {
    await env.cleanup()
  }
})

// 데몬이 받은 input 들(차례대로)
const inputs = (env) => env.daemon.state.ops.filter((entry) => entry.op === 'input').map((entry) => entry.args.data)

test('pane.input 휠 묶음 — 첫 번은 바로 · 나머지는 간격(wheelSpreadMs) 안에 고르게 하나씩 · 답은 첫 번 뒤 · 기록은 한 줄', async () => {
  const env = await setup({ wheelSpreadMs: 600 })
  const wheel = '\x1b[<64;40;15M'
  try {
    const started = Date.now()
    const reply = await env.ask('pane.input', { pane: 'p1', data: wheel.repeat(8) })
    assert.equal(reply.ok, true)
    assert.ok(inputs(env).length < 8, '답은 다 쓰기 전에 온다')
    await waitFor(() => inputs(env).length >= 4, '절반')
    assert.ok(Date.now() - started >= 200, '고르게 — 절반은 간격의 3/8(225ms) 뒤')
    await waitFor(() => inputs(env).length === 8, '모두')
    const took = Date.now() - started
    assert.ok(took >= 500 && took < 1500, `간격 안에 퍼진다(${took}ms)`)
    assert.deepEqual(inputs(env), Array(8).fill(wheel))
    assert.deepEqual(env.logged, [{ type: 'mobile.input', fields: { by: 'mobile', pane: 'p1', bytes: wheel.length * 8 } }])
  } finally {
    await env.cleanup()
  }
})

test('pane.input 휠 묶음 — 다른 입력이 오면 남은 휠을 바로 다 쓰고(한 번에) 그 입력을 지연 없이 · 다른 pane 휠은 따로', async () => {
  const env = await setup({ wheelSpreadMs: 2000 })
  const up = '\x1b[<64;1;1M'
  const arrow = '\x1bOB'
  try {
    await env.ask('pane.input', { pane: 'p1', data: up.repeat(4) })
    await env.ask('pane.input', { pane: 'p2', data: arrow.repeat(2) })
    const started = Date.now()
    await env.ask('pane.input', { pane: 'p1', data: 'q' })
    assert.ok(Date.now() - started < 750, '휠이 아닌 입력은 기다리지 않는다')
    assert.deepEqual(inputs(env), [up, arrow, up.repeat(3), 'q'])
    // 새 휠 묶음이 남은 휠 뒤에 오면 남은 것 먼저
    await env.ask('pane.input', { pane: 'p1', data: up.repeat(2) })
    await env.ask('pane.input', { pane: 'p1', data: '\x1b[A'.repeat(2) })
    assert.deepEqual(inputs(env).slice(4), [up, up, '\x1b[A'])
    // 남은 것 — p2 화살표 하나 · p1 화살표 하나(pane 마다 따로 간격 안에)
    await waitFor(() => inputs(env).length === 9, '남은 것')
    assert.deepEqual(inputs(env).slice(7).sort(), [arrow, '\x1b[A'].sort())
  } finally {
    await env.cleanup()
  }
})

test('pane.input 휠 묶음 — 연결이 끊기면(stop) 남은 휠을 마저 쓴다 · 한 번 · 섞인 입력은 나누지 않는다', async () => {
  const env = await setup({ wheelSpreadMs: 5000 })
  const down = '\x1b[<65;2;3M'
  try {
    await env.ask('pane.input', { pane: 'p1', data: `${down}${down}x` })
    assert.deepEqual(inputs(env), [`${down}${down}x`])
    await env.ask('pane.input', { pane: 'p1', data: down.repeat(5) })
    assert.deepEqual(inputs(env).slice(1), [down])
    await env.bridge.stop()
    assert.deepEqual(inputs(env).slice(1), [down, down.repeat(4)])
  } finally {
    await env.cleanup()
  }
})

test('pane.input 휠 묶음 — 첫 번을 쓰는 중(크기 가져가기 대기)에 stop 해도 나머지를 버리지 않는다 · stop 뒤 새 입력은 거절', async () => {
  const env = await setup({ wheelSpreadMs: 5000 })
  const up = '\x1b[<64;5;5M'
  try {
    env.daemon.state.resizeDelayMs = 150
    const asked = env.ask('pane.input', { pane: 'p1', data: up.repeat(8), cols: 40, rows: 20 })
    await waitFor(() => env.daemon.state.ops.some((entry) => entry.op === 'resize'), '크기 가져가기 시작')
    const stopping = env.bridge.stop()
    assert.equal((await env.ask('pane.input', { pane: 'p1', data: 'late' })).error.code, 'stopped')
    await stopping
    assert.equal((await asked).ok, true)
    assert.deepEqual(inputs(env), [up, up.repeat(7)], '받은 휠 8번이 모두 들어간다')
  } finally {
    await env.cleanup()
  }
})

test('pane.input 직후 — 열린 묶음 창 안의 그 pane 출력은 짧은 묶음(창 끝을 당긴다) · 입력 없는 pane 은 원래 묶음 · 유지 시간이 지나면 다시 원래 묶음', async () => {
  // 짧은 묶음과 긴 묶음의 차이를 크게 — 느린 러너가 몇백 ms 멈춰도 어느 쪽인지 갈린다
  const env = await setup({ flushMs: 900, fastFlushMs: 20, fastHoldMs: 1200 })
  const count = () => env.events('pane.data').length
  const arrived = async (want) => {
    const started = Date.now()
    await waitFor(() => count() >= want, '묶인 출력')
    return Date.now() - started
  }
  try {
    await env.ask('pane.open', { pane: 'p1' })
    await env.ask('pane.open', { pane: 'p2' })

    // 다른 pane(p2)에 입력해도 p1 은 원래 묶음 — 조용하다 첫 조각은 바로, 뒤따르는 것은 900ms
    await env.ask('pane.input', { pane: 'p2', data: 'x' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'b' })
    await arrived(1)
    await sleep(120)
    assert.equal(count(), 1, '입력 없는 pane 은 원래 묶음 시간 전에 보내지 않는다')
    await arrived(2)
    await sleep(950) // 창이 닫히고 p2 유지 시간도 지난다

    // p1 에 입력 → 첫 조각은 바로 · 뒤따르는 것은 짧은 묶음
    await env.ask('pane.input', { pane: 'p1', data: '\x1b[<64;1;1M' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'c' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'd' })
    assert.ok((await arrived(4)) < 450, '입력 직후 뒤따르는 출력은 짧은 묶음으로 온다')
    await sleep(60) // 짧은 창이 닫힌다

    // 원래 묶음으로 걸린 p2 출력 뒤에 p1 출력이 오면 창 끝을 당겨 같이 보낸다
    env.daemon.emit({ event: 'data', pane: 'p2', data: 'e' })
    await arrived(5)
    env.daemon.emit({ event: 'data', pane: 'p2', data: 'f' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'g' })
    assert.ok((await arrived(6)) < 450, '이미 걸린 긴 묶음을 당긴다')
    assert.deepEqual(env.events('pane.data'), [
      { event: 'pane.data', panes: { p1: 'a' } },
      { event: 'pane.data', panes: { p1: 'b' } },
      { event: 'pane.data', panes: { p1: 'c' } },
      { event: 'pane.data', panes: { p1: 'd' } },
      { event: 'pane.data', panes: { p2: 'e' } },
      { event: 'pane.data', panes: { p2: 'f', p1: 'g' } },
    ])

    // 유지 시간이 지나면 원래 묶음
    await sleep(1250)
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'h' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'i' })
    await arrived(7)
    await sleep(120)
    assert.equal(count(), 7, '유지 시간 뒤에는 원래 묶음 시간 전에 보내지 않는다')
    await arrived(8)
  } finally {
    await env.cleanup()
  }
})

test('pane.input 쓸기(휠 · 화살표만) 직후 — 그 pane 출력은 쓸기 묶음으로 더 짧게 · 글자 입력은 짧은 묶음 그대로 · 쓸기 유지 시간이 지나면 짧은 묶음', async () => {
  // 짧은 묶음과 긴 묶음의 차이를 크게 — 느린 러너가 몇백 ms 멈춰도 어느 쪽인지 갈린다
  const env = await setup({ flushMs: 1800, fastFlushMs: 900, fastHoldMs: 10_000, wheelFlushMs: 20, wheelHoldMs: 1000 })
  const count = () => env.events('pane.data').length
  // 묶인(둘째) 조각이 오기까지 — 첫 조각은 조용하던 참이라 바로 간다
  const second = async (want) => {
    const started = Date.now()
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'b' })
    await waitFor(() => count() >= want, '묶인 출력')
    return Date.now() - started
  }
  try {
    await env.ask('pane.open', { pane: 'p1' })

    await env.ask('pane.input', { pane: 'p1', data: 'x' })
    assert.ok((await second(2)) >= 850, '글자 입력 뒤에는 짧은 묶음(900ms)')
    await sleep(950) // 창이 닫힌다

    await env.ask('pane.input', { pane: 'p1', data: '\x1b[<64;1;1M' })
    assert.ok((await second(4)) < 450, '휠 한 번 뒤에는 쓸기 묶음(20ms)')
    await sleep(60)

    await env.ask('pane.input', { pane: 'p1', data: '\x1b[A'.repeat(3) })
    assert.ok((await second(6)) < 450, '화살표 쓸기 뒤에도 쓸기 묶음')

    await sleep(1050) // 쓸기 유지 시간이 지난다 · 짧은 묶음(10초)은 남는다
    assert.ok((await second(8)) >= 850, '쓸기 유지 시간 뒤에는 짧은 묶음으로 돌아간다')
  } finally {
    await env.cleanup()
  }
})

test('pane.input 쓸기 직후 — 쓸기 묶음은 길의 짧은 묶음보다 길어지지 않는다(직접 길)', async () => {
  const env = await setup({ flushMs: 40, wheelFlushMs: 1200 })
  try {
    await env.ask('pane.open', { pane: 'p1' })
    await env.ask('pane.input', { pane: 'p1', data: '\x1b[<65;1;1M' })
    const started = Date.now()
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'b' })
    await waitFor(() => env.events('pane.data').length > 1, '묶인 출력')
    assert.ok(Date.now() - started < 600, '쓸기 뒤에도 길의 묶음(40ms)으로 온다')
  } finally {
    await env.cleanup()
  }
})

test('pane.input 직후 — 입력 전에 원래 묶음으로 기다리던 그 pane 출력도 앞당긴다(입력 뒤 새 출력 없음)', async () => {
  const env = await setup({ flushMs: 1200, fastFlushMs: 20, fastHoldMs: 1000 })
  try {
    await env.ask('pane.open', { pane: 'p1' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    await waitFor(() => env.events('pane.data').length > 0, '첫 조각')
    const started = Date.now()
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'b' })
    await sleep(10)
    await env.ask('pane.input', { pane: 'p1', data: 'x' })
    await waitFor(() => env.events('pane.data').length > 1, '묶인 출력')
    assert.ok(Date.now() - started < 600, '원래 묶음(1200ms)을 다 기다리지 않는다')
    assert.deepEqual(env.events('pane.data'), [
      { event: 'pane.data', panes: { p1: 'a' } },
      { event: 'pane.data', panes: { p1: 'b' } },
    ])
  } finally {
    await env.cleanup()
  }
})

test('pane.input 직후 — 길의 묶음이 짧은 값보다 짧으면(직접 길) 그 묶음 그대로, 늘리지 않는다', async () => {
  const env = await setup({ flushMs: 40, fastFlushMs: 1200 })
  try {
    await env.ask('pane.open', { pane: 'p1' })
    await env.ask('pane.input', { pane: 'p1', data: 'x' })
    const started = Date.now()
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'a' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'b' })
    await waitFor(() => env.events('pane.data').length > 1, '묶인 출력')
    assert.ok(Date.now() - started < 600, '입력 뒤에도 길의 묶음(40ms)으로 온다')
  } finally {
    await env.cleanup()
  }
})

test('폰 입력 허용이 꺼지면 pane.input · request.answer(권한 요청 포함) · decision.answer · plan.stale · repo.set · pack.open 을 input-off 로 거절하고 아무것도 하지 않는다', async () => {
  const env = await setup({ requests: () => [CODEX_REQUEST] })
  env.flags.input = false
  try {
    for (const [op, args] of [
      ['pane.input', { pane: 'p1', data: 'y' }],
      ['request.answer', { id: 'r-20261111-090000-abcd', choice: '예' }],
      ['request.answer', { id: CODEX_REQUEST.id, choice: 'accept', generation: 'g1' }],
      ['decision.answer', { plan: 'plans/feature/a.md', decisions: ['D1'], text: '진행' }],
      ['plan.stale', { choices: [{ id: 'plans/feature/a.md', choice: 'close' }] }],
      ['repo.set', { repo: 'web', review: false }],
      ['pack.open', { id: 'globex' }],
    ]) {
      const reply = await env.ask(op, args)
      assert.equal(reply.ok, false, op)
      assert.equal(reply.error.code, 'input-off', op)
    }
    assert.ok(!env.daemon.state.ops.some((entry) => entry.op === 'input'))
    assert.equal(env.answered.length, 0)
    assert.equal(env.posted.length, 0)
    assert.equal(env.approved.length, 0)
    assert.equal(env.repoSets.length, 0)
    assert.equal(env.opened.length, 0)
    assert.equal(env.staled.length, 0)
    // 보기는 그대로 된다(결정 목록 · 팩 목록도)
    assert.equal((await env.ask('decision.list')).ok, true)
    assert.equal((await env.ask('pack.list')).ok, true)
    assert.equal((await env.ask('snapshot')).ok, true)
    assert.equal((await env.ask('pane.open', { pane: 'p1' })).ok, true)
  } finally {
    await env.cleanup()
  }
})

// 폰 pane.create — 맥 ＋ 와 같은 길(newTab = 앞 창 연결의 tab new)을 부르는 가짜. 부른 인자를 적고 정한 답을 돌려준다
function fakeNewTab(reply = { pane: 'p9' }) {
  const calls = []
  return { calls, newTab: async (athenaDir, workspaceId) => (calls.push({ athenaDir, workspaceId }), typeof reply === 'function' ? reply() : reply) }
}

test('pane.create — 스페이스 이름(label)으로 앞 창 본체의 작업 공간 id 를 찾아 맥 ＋ 길(newTab)로 빈 셸 탭 · 답은 새 pane id · 기록 · changed panes', async () => {
  const made = fakeNewTab()
  const env = await setup({ athenaDir: () => '/b/acme', newTab: made.newTab })
  try {
    env.daemon.state.workspaces.push({ id: 'w2', label: 'web', cwd: '/b/acme/repos/web', activeTab: 't2', body: '/b/acme' })
    const reply = await env.ask('pane.create', { workspace: 'web' })
    assert.equal(reply.ok, true)
    assert.deepEqual(reply.result, { pane: 'p9', workspace: 'web' })
    assert.deepEqual(made.calls, [{ athenaDir: '/b/acme', workspaceId: 'w2' }])
    assert.deepEqual(env.logged.filter((entry) => entry.type === 'mobile.pane-create'), [{ type: 'mobile.pane-create', fields: { by: 'mobile', workspace: 'web', pane: 'p9' } }])
    assert.ok(env.events('changed').some((event) => event.parts.includes('panes')), '폰이 pane 목록을 다시 읽게')
    // 아테나 작업 공간도 같은 길 · 크기 인자는 받지 않는다(맥 탭 크기로 — 폰은 pane.open 으로 가져간다)
    assert.equal((await env.ask('pane.create', { workspace: 'athena', cols: 40, rows: 20 })).ok, true)
    assert.deepEqual(made.calls[1], { athenaDir: '/b/acme', workspaceId: 'w1' })
    // 브리지는 데몬에 직접 tab new · workspace create 를 보내지 않는다(범위 없는 연결이라 다른 창 화면을 건드린다)
    assert.ok(!env.daemon.state.ops.some((entry) => entry.op === 'tab new' || entry.op === 'workspace create'))
  } finally {
    await env.cleanup()
  }
})

test('pane.create 거절 — 입력 허용 꺼짐 input-off · 이름 없음 usage · 다른 본체 · 모르는 이름 not_found · 작업 공간 없는 레포 no-workspace · 만들기 실패 failed · 창 없음 no-window — 모두 만들지 않는다', async () => {
  const made = fakeNewTab()
  const env = await setup({
    athenaDir: () => '/b/acme',
    newTab: made.newTab,
    look: async () => ({ repos: [{ name: 'api', displayName: null, iconPath: null }], servers: [], packIcons: {} }),
  })
  try {
    env.daemon.state.workspaces.push({ id: 'w3', label: 'globex-api', cwd: '/b/globex', activeTab: 't3', body: '/b/globex' })
    env.flags.input = false
    assert.equal((await env.ask('pane.create', { workspace: 'athena' })).error.code, 'input-off')
    env.flags.input = true
    assert.equal((await env.ask('pane.create', {})).error.code, 'usage')
    assert.equal((await env.ask('pane.create', { workspace: 7 })).error.code, 'usage')
    assert.equal((await env.ask('pane.create', { workspace: 'globex-api' })).error.code, 'not_found', '다른 본체(다른 팩) 작업 공간')
    assert.equal((await env.ask('pane.create', { workspace: 'nope' })).error.code, 'not_found')
    assert.equal((await env.ask('pane.create', { workspace: 'api' })).error.code, 'no-workspace', 'pane 없는 레포 줄 — 작업 공간까지 만들지 않는다')
    assert.deepEqual(made.calls, [])
    assert.ok(!env.logged.some((entry) => entry.type === 'mobile.pane-create'))
  } finally {
    await env.cleanup()
  }
  // 맥 ＋ 길이 실패(데몬 오류 · 그사이 앞 창이 바뀜) — 원문은 폰에 넘기지 않고 failed
  const broken = fakeNewTab({ error: '/숨길/경로 데몬 오류' })
  const failing = await setup({ athenaDir: () => '/b/acme', newTab: broken.newTab })
  try {
    const reply = await failing.ask('pane.create', { workspace: 'athena' })
    assert.equal(reply.error.code, 'failed')
    assert.ok(!JSON.stringify(reply).includes('/숨길/경로'))
    assert.equal(broken.calls.length, 1)
  } finally {
    await failing.cleanup()
  }
  // 앞 창이 없거나(athenaDir null) 옛 부르는 쪽(newTab 없음) — no-window
  for (const overrides of [{ newTab: fakeNewTab().newTab }, { athenaDir: () => '/b/acme' }]) {
    const none = await setup(overrides)
    try {
      assert.equal((await none.ask('pane.create', { workspace: 'athena' })).error.code, 'no-window')
    } finally {
      await none.cleanup()
    }
  }
})

test('spaceWorkspaceId — snapshot.spaces 와 같은 작업 공간(앞 창 본체 · 본체 없음)에서 label 로 · 같은 이름이면 데몬 순서 첫 것 · 없으면 null', () => {
  const state = {
    workspaces: [
      { id: 'w1', label: 'web', body: '/b/globex' },
      { id: 'w2', label: 'web', body: '/b/acme' },
      { id: 'w3', label: 'web', body: null },
      { id: 'w4', label: 'cli' },
    ],
  }
  assert.equal(spaceWorkspaceId(state, '/b/acme', 'web'), 'w2')
  assert.equal(spaceWorkspaceId(state, '/b/acme', 'cli'), 'w4')
  assert.equal(spaceWorkspaceId(state, '/b/globex', 'web'), 'w1')
  assert.equal(spaceWorkspaceId(state, '/b/acme', 'api'), null)
  assert.equal(spaceWorkspaceId(null, '/b/acme', 'web'), null)
})

test('request.answer — 고른 것 · 글 · rev 를 넘기고, 빈 답 · rev 없음 · 실패는 오류', async () => {
  const env = await setup()
  try {
    const reply = await env.ask('request.answer', { id: 'r-20261111-090000-abcd', choice: '예', text: '', rev: 3 })
    assert.equal(reply.ok, true)
    assert.deepEqual(env.answered, [{ id: 'r-20261111-090000-abcd', answer: { choice: '예', text: '', rev: 3 } }])
    assert.equal((await env.ask('request.answer', { id: 'r-20261111-090000-abcd', rev: 3 })).error.code, 'usage')
    // rev 가 없거나 정수가 아니면 거절 — 그사이 바뀐 요청에 답이 붙지 않게(앱 answerRevChanged 검사를 건너뛰지 않는다)
    for (const rev of [undefined, '3', 3.5, null]) {
      const reply = await env.ask('request.answer', { id: 'r-20261111-090000-abcd', choice: '예', rev })
      assert.equal(reply.error.code, 'usage', `rev ${rev}`)
    }
    assert.equal(env.answered.length, 1, 'rev 없는 답은 넘기지 않는다')
  } finally {
    await env.cleanup()
  }
  const failing = await setup({ answerRequest: async () => ({ ok: false, error: 'conflict' }) })
  try {
    assert.equal((await failing.ask('request.answer', { id: 'r-20261111-090000-abcd', choice: '예', rev: 1 })).error.code, 'conflict')
  } finally {
    await failing.cleanup()
  }
})

test('브리지가 정하지 않은 오류는 internal · 고정 문구로(원문은 폰에 안 간다)', async () => {
  const env = await setup({
    answerRequest: async () => {
      throw new Error('/Users/someone/비밀/경로 를 읽지 못함')
    },
  })
  const originalError = console.error
  const logged = []
  console.error = (...parts) => logged.push(parts.map(String).join(' '))
  try {
    const reply = await env.ask('request.answer', { id: 'r-20261111-090000-abcd', choice: '예', rev: 1 })
    assert.deepEqual(reply.error, { code: 'internal', message: '맥에서 처리하지 못했어요' })
    assert.ok(!JSON.stringify(env.phone.received).includes('비밀'))
    assert.ok(logged.some((line) => line.includes('비밀')), '원문은 맥 로그에')
  } finally {
    console.error = originalError
    await env.cleanup()
  }
})

test('plan.stale — 고른 것을 맥 staleApply 로 넘기고 계획서마다 답을 돌려준다 · 모양이 하나라도 틀리면 아무것도 보내지 않는다', async () => {
  const env = await setup()
  try {
    const choices = [{ id: 'plans/feature/a.md', choice: 'close' }, { id: 'plans/task/b.md', choice: 'resume' }, { id: 'plans/task/c.md', choice: 'keep' }]
    const reply = await env.ask('plan.stale', { choices })
    assert.equal(reply.ok, true)
    assert.deepEqual(reply.result, { ok: true, results: choices.map(({ id }) => ({ id, ok: true })) })
    assert.deepEqual(env.staled, [choices])
    for (const bad of [[], [{ id: 'plans/../x.md', choice: 'close' }], [{ id: 'issues/a.md', choice: 'close' }], [{ id: 'plans/a.md', choice: 'delete' }], [{ id: 'plans/a.md', choice: 'keep' }, null], 'plans/a.md']) {
      assert.equal((await env.ask('plan.stale', { choices: bad })).error.code, 'usage', JSON.stringify(bad))
    }
    assert.equal(env.staled.length, 1, '틀린 모양은 보내지 않았다')
  } finally {
    await env.cleanup()
  }
  // 현황판이 일부를 거절하면 그 줄만 ok false · 못 닿으면 failed
  const partial = await setup({ staleApply: async (choices) => ({ ok: false, results: choices.map(({ id }, index) => (index ? { id, ok: false, error: '지금 멈춘 일이 아니에요' } : { id, ok: true })) }) })
  try {
    const reply = await partial.ask('plan.stale', { choices: [{ id: 'plans/a.md', choice: 'keep' }, { id: 'plans/b.md', choice: 'close' }] })
    assert.deepEqual(reply.result, { ok: false, results: [{ id: 'plans/a.md', ok: true }, { id: 'plans/b.md', ok: false, error: '지금 멈춘 일이 아니에요' }] })
  } finally {
    await partial.cleanup()
  }
  const down = await setup({ staleApply: async () => ({ ok: false, error: 'board-unavailable' }) })
  try {
    assert.equal((await down.ask('plan.stale', { choices: [{ id: 'plans/a.md', choice: 'keep' }] })).error.code, 'failed')
  } finally {
    await down.cleanup()
  }
})

test('decision.answer — 계획서 html 의 leadPane 으로 by mobile 을 붙여 보내고, 409 stale · 경로 밖은 거절', async () => {
  const env = await setup()
  try {
    const reply = await env.ask('decision.answer', { plan: 'plans/feature/a.md', decisions: ['D1', 'D2'], text: '이대로 진행' })
    assert.equal(reply.ok, true)
    assert.deepEqual(env.posted, [{ pane: 'p1', plan: 'plans/feature/a.md', decisions: ['D1', 'D2'], text: '이대로 진행', by: 'mobile' }])
    assert.equal((await env.ask('decision.answer', { plan: 'plans/../x.md', decisions: [], text: 't' })).error.code, 'usage')
    assert.equal((await env.ask('decision.answer', { plan: 'plans/feature/b.md', decisions: [], text: 't' })).error.code, 'no-pane')
  } finally {
    await env.cleanup()
  }
  const stale = await setup({ postDecision: async () => ({ status: 409, body: { stale: true } }) })
  try {
    assert.equal((await stale.ask('decision.answer', { plan: 'plans/feature/a.md', decisions: [], text: 't' })).error.code, 'stale')
  } finally {
    await stale.cleanup()
  }
})

test('모르는 요청 · 데몬이 없으면 오류 답(브리지는 데몬을 띄우지 않는다)', async () => {
  const { bridge: transport, phone } = createMemoryTransport()
  const bridge = createMobileBridge({
    daemonPaths: () => ({ socket: '/tmp/asd-mob-없는.sock', log: '/dev/null', endpoint: '/dev/null' }),
    transport,
    inputAllowed: () => true,
    requests: () => [],
    servers: () => [],
    events: () => [],
    answerRequest: async () => ({ ok: true }),
    leadPaneOf: () => null,
    postDecision: async () => ({ status: 200, body: {} }),
    logEvent: () => {},
  })
  phone.send({ id: 1, op: 'resize', args: { cols: 10, rows: 5 } })
  phone.send({ id: 2, op: 'snapshot' })
  await waitFor(() => phone.received.length === 2, '두 답')
  assert.equal(phone.received.find((message) => message.id === 1).error.code, 'usage')
  assert.equal(phone.received.find((message) => message.id === 2).error.code, 'daemon-unavailable')
  await bridge.stop()
  assert.equal(phone.closed, true)
})

test('weekMerges — 성공한 auto.merge 중 지난 7일만 새것부터', () => {
  const now = Date.parse('2026-11-11T12:00:00Z')
  const rows = [
    { type: 'auto.merge', ok: true, at: '2026-11-10T00:00:00Z', repo: 'a', pr: 1 },
    { type: 'auto.merge', ok: false, at: '2026-11-10T01:00:00Z', repo: 'b' },
    { type: 'auto.merge', ok: true, at: '2026-11-01T00:00:00Z', repo: 'old' },
    { type: 'plan.check', ok: true, at: '2026-11-11T00:00:00Z' },
    { type: 'auto.merge', ok: true, at: '2026-11-11T08:00:00Z', repo: 'c', direct: true },
  ]
  assert.deepEqual(weekMerges(rows, now).map((row) => row.repo), ['c', 'a'])
  assert.equal(weekMerges(rows, now)[0].direct, true)
})

const sha40 = (head) => head.padEnd(40, '0')
test('parseFirstParentLog — squash (#N) · Merge pull request #N from <org>/<브랜치> · 그 밖은 PR 없는 직접 push · 깨진 줄은 버린다', () => {
  const text = [
    `${sha40('aaa1111')}\t${sha40('p1')}\t2026-11-19T21:12:56+09:00\tfeat(mobile): 폰 푸시 (#337)`,
    `${sha40('bbb2222')}\t${sha40('p2')} ${sha40('ccc3333')}\t2026-11-19T15:15:33+09:00\tMerge pull request #332 from novum-lab-kr/chore/merge-dev-into-main`,
    `${sha40('ddd4444')}\t${sha40('p3')}\t2026-11-19T10:00:00+09:00\tchore: 직접 push — 탭\t든 제목`,
    'abc\tx\t2026-11-19T10:00:00+09:00\t짧은 sha',
    `${sha40('eee5555')}\t\t시각아님\t제목`,
    '',
  ].join('\n')
  assert.deepEqual(parseFirstParentLog(text, 'web'), [
    { repo: 'web', at: '2026-11-19T12:12:56.000Z', full: sha40('aaa1111'), parents: [sha40('p1')], pr: 337, branch: null },
    { repo: 'web', at: '2026-11-19T06:15:33.000Z', full: sha40('bbb2222'), parents: [sha40('p2'), sha40('ccc3333')], pr: 332, branch: 'chore/merge-dev-into-main' },
    { repo: 'web', at: '2026-11-19T01:00:00.000Z', full: sha40('ddd4444'), parents: [sha40('p3')], pr: null, branch: null },
  ])
})

test('weekMerges + git 기록 — 손 머지 · 직접 push 를 더하고 사건과 같은 머지(PR · merged · 빨리 감기 sha · 머지 커밋 둘째 부모)는 한 줄로', () => {
  const now = Date.parse('2026-11-19T13:00:00Z')
  const git = (head, at, pr, parents = [sha40('f0')], repo = 'web') => ({ repo, at, full: sha40(head), parents, pr, branch: null })
  const events = [
    { type: 'auto.merge', ok: true, at: '2026-11-19T03:00:00Z', repo: 'web', plan: 'plans/a.md', pr: '330', sha: '1112222' }, // 코어가 번호를 문자열로 적기도 한다
    { type: 'auto.merge', ok: true, at: '2026-11-19T04:00:00Z', repo: 'web', plan: 'plans/b.md', direct: true, sha: '3334444', merged: 'aaa0001' },
    { type: 'auto.merge', ok: true, at: '2026-11-19T05:00:00Z', repo: 'web', plan: 'plans/c.md', direct: true, handoff: true, sha: 'bbb0002' },
    { type: 'auto.merge', ok: true, at: '2026-11-19T06:00:00Z', repo: 'web', plan: 'plans/d.md', direct: true, handoff: true, sha: 'ccc0003' },
    { type: 'auto.merge', ok: true, at: '2026-11-19T06:30:00Z', repo: 'api', plan: 'plans/e.md', pr: 9, sha: '9990009' },
  ]
  const gitRows = [
    git('ddd0330', '2026-11-19T03:00:05Z', 330), // 오토 머지 PR — 사건과 PR 번호로 겹침
    git('aaa0001', '2026-11-19T04:00:05Z', null), // 바로 머지 squash — 사건 merged 와 겹침
    git('bbb0002', '2026-11-19T05:00:05Z', null), // Actions 넘기기 빨리 감기 — 사건 sha 와 겹침
    git('eee0004', '2026-11-19T06:00:05Z', null, [sha40('f1'), sha40('ccc0003')]), // Actions 넘기기 머지 커밋 — 둘째 부모가 사건 sha
    git('fff0332', '2026-11-19T07:00:00Z', 332), // 손 머지 PR
    git('abc0005', '2026-11-19T08:00:00Z', null), // 직접 push
    git('abc0006', '2026-11-10T08:00:00Z', 300), // 7일 밖
    git('abc0007', '2026-11-19T06:30:05Z', 9, undefined, 'web'), // 같은 번호 · 다른 레포 — 겹치지 않음
  ]
  const rows = weekMerges(events, now, gitRows)
  assert.deepEqual(rows.map((row) => [row.repo, row.pr, row.plan, row.merged, row.direct]), [
    ['web', null, null, 'abc0005', true],
    ['web', 332, null, 'fff0332', false],
    ['web', 9, null, 'abc0007', false],
    ['api', 9, 'plans/e.md', null, false],
    ['web', null, 'plans/d.md', 'eee0004', true],
    ['web', null, 'plans/c.md', 'bbb0002', true],
    ['web', null, 'plans/b.md', 'aaa0001', true],
    ['web', 330, 'plans/a.md', null, false],
  ])
  assert.deepEqual(rows.map((row) => row.onBase), [true, true, true, false, true, true, true, true], 'prBase 기록에서 확인된 줄만 onBase(git 과 안 겹친 api 사건만 false)')
  assert.deepEqual(Object.keys(mergeFeed(rows, [], now).merges[0]).filter((key) => !['title', 'additions', 'deletions', 'files'].includes(key)).sort(), ['at', 'branch', 'direct', 'merged', 'plan', 'pr', 'repo', 'sha'], '폰이 받는 칸은 그대로(onBase 는 떼어 낸다)')
  assert.equal(mergeKey(rows[7]), 'web#330', '문자열 번호도 숫자로 — PR 상세를 읽는다')
  assert.equal(mergeKey(rows[0]), 'web@abc0005', '직접 push 는 git show 로 상세')
  assert.equal(mergeKey(rows[4]), 'web@eee0004', 'Actions 넘기기도 맞은 git 커밋으로 상세')
  assert.deepEqual(weekMerges(events, now).length, 5, 'git 기록이 없으면 사건만(예전 그대로)')
})

test('weekMerges — dev PR 사건(merged=D)이 main 합치기 커밋(부모 [A, D])의 둘째 부모로만 맞으면 합치기 줄을 대신하지 않는다', () => {
  const now = Date.parse('2026-11-19T13:00:00Z')
  const events = [{ type: 'auto.merge', ok: true, at: '2026-11-19T02:00:00Z', repo: 'web', plan: 'plans/dev.md', pr: '324', sha: '5fbc3db', merged: sha40('d324').slice(0, 7) }]
  const gitRows = [{ repo: 'web', at: '2026-11-19T07:00:00Z', full: sha40('aa332'), parents: [sha40('a0'), sha40('d324')], pr: 332, branch: 'dev' }]
  const rows = weekMerges(events, now, gitRows)
  assert.deepEqual(rows.map((row) => [row.pr, row.onBase]), [[332, true], [324, false]], '합치기 줄은 따로 · dev PR 사건은 onBase 아님')
  const detail = (base, additions) => ({ title: null, branch: null, additions, deletions: 0, files: 1, base })
  assert.deepEqual(mergeFeed(rows, [detail('main', 6528), detail('dev', 395)], now, { web: 'main' }).merges.map((row) => row.pr), [332], 'dev PR 은 빠지고 합치기만 센다')
})

test('mergeFeed — prBase 가 아닌 브랜치(dev)로 머지된 PR 은 뺀다(dev → main 합치기에서 다시 세어 두 번 잡힘) · base · prBase 를 모르면 남긴다', () => {
  const now = Date.parse('2026-11-19T13:00:00Z')
  const row = (pr, repo = 'web', onBase = false) => ({ at: '2026-11-19T05:00:00Z', repo, plan: null, pr, sha: null, merged: null, direct: false, branch: null, onBase })
  const detail = (base, additions) => ({ title: `t${additions}`, branch: null, additions, deletions: 0, files: 1, base })
  const merges = [row(324), row(332), row(5), row(6, 'api'), row(7)]
  const details = [detail('dev', 395), detail('main', 6528), null, detail('dev', 10), detail(null, 3)]
  const feed = mergeFeed(merges, details, now, { web: 'main' })
  assert.deepEqual(feed.merges.map((merge) => [merge.pr, merge.additions]), [[332, 6528], [5, null], [6, 10], [7, 3]], 'dev 로 머지된 #324 만 빠진다(상세 모름 · prBase 모르는 레포 · base 모름은 남김)')
  assert.ok(feed.merges.every((merge) => !('base' in merge) && !('onBase' in merge)), 'base · onBase 는 폰에 넘기지 않는다')
  // dev 에 squash 머지 뒤 main 을 dev 로 빨리 감기(합치기 머지 없음) — main 기록에 있는 #324 는 base 가 dev 여도 남긴다
  assert.deepEqual(mergeFeed([row(324, 'web', true)], [detail('dev', 395)], now, { web: 'main' }).merges.map((merge) => merge.pr), [324], 'prBase 기록에서 확인된 줄은 base 로 거르지 않는다')
  assert.equal(mergeFeed(merges, details, now).merges.length, 5, 'prBase 를 아직 못 읽었으면 거르지 않는다')
  assert.equal(mergeFeed([row(1, 'toString')], [detail('dev', 1)], now, { web: 'main' }).merges.length, 1, '객체 기본 이름 레포도 prBase 모름으로')
})

test('createGitMerges — 지난 값으로 바로 답하고 뒤에서 log → fetch → log, log 는 1분 · fetch 는 10분마다, 달라졌을 때만 onReady', async () => {
  let clock = Date.parse('2026-11-19T13:00:00Z')
  const runs = []
  let remote = `${sha40('aaa0001')}\t${sha40('f0')}\t2026-11-19T12:00:00Z\tfix: 하나 (#1)\n`
  const cache = createGitMerges({
    athenaDir: () => '/b/acme',
    now: () => clock,
    bases: async () => [{ repo: 'web', base: 'dev' }, { repo: '../x', base: 'main' }, { repo: 'api', base: '--upload-pack=x' }],
    run: async (command, args, cwd) => {
      runs.push([command, args[0], cwd])
      if (args[0] === 'fetch') {
        remote += `${sha40('bbb0002')}\t${sha40('aaa0001')}\t2026-11-19T12:30:00Z\tchore: 직접\n`
        return ''
      }
      assert.deepEqual(args, ['log', 'origin/dev', '--first-parent', `--since=${new Date(clock - 7 * 24 * 3600 * 1000).toISOString()}`, `--format=${GIT_LOG_FORMAT}`, '--'])
      return remote
    },
  })
  let ready = 0
  assert.deepEqual(cache.peek(() => ready++), [], '처음에는 빈 값으로 바로')
  await waitFor(() => runs.length === 3, 'log · fetch · log')
  assert.deepEqual(runs, [['git', 'log', '/b/acme/repos/web'], ['git', 'fetch', '/b/acme/repos/web'], ['git', 'log', '/b/acme/repos/web']], '이상한 레포 이름 · 브랜치는 부르지 않는다')
  await sleep(5)
  assert.equal(ready, 2)
  assert.deepEqual(cache.peek(() => ready++).map((merge) => merge.pr), [1, null])
  assert.deepEqual(cache.bases(), { web: 'dev' }, '거른 뒤 레포마다 prBase')
  await sleep(5)
  assert.equal(runs.length, 3, '1분 안에는 다시 읽지 않는다')
  clock += GIT_LOG_MS
  cache.peek(() => ready++)
  await waitFor(() => runs.length === 4, '1분 뒤 log 만')
  await sleep(5)
  assert.equal(runs[3][1], 'log')
  assert.equal(ready, 2, '같으면 onReady 없음')
  clock += GIT_FETCH_MS
  cache.peek(() => ready++)
  await waitFor(() => runs.length === 7, '10분 뒤 log · fetch · log')
  assert.deepEqual(runs.slice(4).map((run) => run[1]), ['log', 'fetch', 'log'])
})

test('mergeBases — pack.json repos[] 의 prBase(없으면 branch) · 이름 · 브랜치 없는 줄은 빼고, 못 읽으면 빈 목록', async () => {
  const dir = workDir()
  try {
    fs.mkdirSync(path.join(dir, 'pack'))
    fs.writeFileSync(path.join(dir, 'pack', 'pack.json'), JSON.stringify({ repos: [{ name: 'web', branch: 'prd', prBase: 'dev' }, { name: 'api', branch: 'main' }, { name: 'x' }, null, { branch: 'main' }] }))
    assert.deepEqual(await mergeBases(dir), [{ repo: 'web', base: 'dev' }, { repo: 'api', base: 'main' }])
    assert.deepEqual(await mergeBases(path.join(dir, '없음')), [])
    assert.deepEqual(await mergeBases(null), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('livePanes · paneSizes · mobileInputAllowed — 쉬는 pane 도 넣고 running 으로 가르기, 입력 허용은 true 일 때만', () => {
  const listed = livePanes([{ id: 'p1', agent_status: 'idle' }, { id: 'p2' }, { id: 'p3', agent_status: 'question', cols: 100, rows: 0 }, { label: 'id 없음' }])
  assert.deepEqual(listed.map((pane) => [pane.id, pane.status, pane.running, pane.cols, pane.rows]), [
    ['p1', 'idle', false, null, null],
    ['p2', null, false, null, null],
    ['p3', 'question', true, 100, null],
  ])
  assert.deepEqual(paneSizes({ panes: [{ id: 'p1', cols: 80, rows: 24 }, { cols: 1 }] }), { p1: { cols: 80, rows: 24 } })
  assert.deepEqual(paneSizes(null), {})
  assert.equal(mobileInputAllowed(null), false)
  assert.equal(mobileInputAllowed({ mobileInput: 'yes' }), false)
  assert.equal(mobileInputAllowed({ mobileInput: true }), true)
})

test('readLeadPane — 계획서 html 의 PLAN 블록 leadPane · 경로 밖 · 없는 파일은 null', () => {
  const dir = workDir()
  try {
    fs.mkdirSync(path.join(dir, 'plans', 'feature'), { recursive: true })
    const plan = { leadPane: 'p1m', decisions: [] }
    fs.writeFileSync(path.join(dir, 'plans', 'feature', 'a.html'), `<!-- 머리 -->\n<script id="plan-data">\nconst PLAN = ${JSON.stringify(plan)}\n</script>\n`)
    assert.equal(readLeadPane(dir, 'plans/feature/a.md'), 'p1m')
    assert.equal(readLeadPane(dir, 'plans/feature/none.md'), null)
    assert.equal(readLeadPane(dir, 'plans/../feature/a.md'), null)
    assert.equal(readLeadPane(dir, '/etc/a.md'), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('boardActionPoster — 현황판 /api/action 에 콘솔과 같은 Origin · 토큰 · JSON 으로', async () => {
  const seen = []
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body: JSON.parse(body) })
      response.writeHead(409, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ stale: true }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    const post = boardActionPoster({ port, token: 'test-token' })
    const reply = await post({ pane: 'p1', plan: 'plans/a.md', decisions: ['D1'], text: '진행', by: 'mobile' })
    assert.deepEqual(reply, { status: 409, body: { stale: true } })
    assert.equal(seen[0].method, 'POST')
    assert.equal(seen[0].url, '/api/action')
    assert.equal(seen[0].headers.origin, `http://localhost:${port}`)
    assert.equal(seen[0].headers['x-board-token'], 'test-token')
    assert.equal(seen[0].headers['content-type'], 'application/json')
    assert.equal(seen[0].body.by, 'mobile')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
  // 현황판이 꺼져 있으면 status 0
  assert.deepEqual(await boardActionPoster({ port, token: 't' })({ pane: 'p', plan: 'plans/a.md', decisions: [], text: 't', by: 'mobile' }), { status: 0, body: null })
})

test('request.answer — Codex 승인은 choice key · generation 으로 ctx.approveRequest(선택지 번호)에, by mobile 기록 · 모르는 key 는 usage · 실패는 conflict', async () => {
  const env = await setup({ requests: () => [CODEX_REQUEST] })
  try {
    const reply = await env.ask('request.answer', { id: CODEX_REQUEST.id, choice: 'decline', generation: 'g1' })
    assert.equal(reply.ok, true)
    assert.deepEqual(env.approved, [{ id: CODEX_REQUEST.id, generation: 'g1', choice: 1 }])
    assert.equal(env.answered.length, 0, 'Codex 승인은 일반 답 길로 가지 않는다')
    assert.deepEqual(env.logged.at(-1), { type: 'mobile.approve', fields: { by: 'mobile', pane: 'p2', choice: 'decline' } })
    assert.equal((await env.ask('request.answer', { id: CODEX_REQUEST.id, choice: '없는키', generation: 'g1' })).error.code, 'usage')
    assert.equal((await env.ask('request.answer', { id: CODEX_REQUEST.id, choice: 'accept' })).error.code, 'usage', 'generation 없음')
    assert.equal(env.approved.length, 1)
  } finally {
    await env.cleanup()
  }
  const failing = await setup({ requests: () => [CODEX_REQUEST], approveRequest: async () => ({ ok: false, error: 'conflict' }) })
  try {
    assert.equal((await failing.ask('request.answer', { id: CODEX_REQUEST.id, choice: 'accept', generation: 'old' })).error.code, 'conflict')
  } finally {
    await failing.cleanup()
  }
})

test('readPlanData · openDecisionPlans — 결정 콘솔 PLAN 블록에서, 남은 결정이 있는 계획서만 · md 없는 html(그림 폴더) · 모양이 틀린 것은 뺀다', () => {
  const dir = workDir()
  try {
    writePlanHtml(dir, 'plans/feature/a.md', SAMPLE_PLAN)
    // 필수가 모두 확정 — 끝난 계획서
    writePlanHtml(dir, 'plans/task/done.md', { title: '끝', decisions: [{ id: 'D1', title: 'x', required: true, options: [{ label: 'A' }], decided: ['A'] }, { id: 'D2', title: 'y', options: [{ label: 'B' }] }] })
    // 결정이 없는 계획서
    writePlanHtml(dir, 'plans/task/empty.md', { title: '빈', decisions: [] })
    // 선택지 모양이 틀린 것
    writePlanHtml(dir, 'plans/task/bad.md', { title: '틀림', decisions: [{ id: 'D1', options: [{ desc: 'label 없음' }] }] })
    // md 가 없는 html
    fs.mkdirSync(path.join(dir, 'plans', 'artifacts'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'plans', 'artifacts', 'x.html'), '<html></html>')
    const data = readPlanData(dir, 'plans/feature/a.md')
    assert.equal(data.title, '모바일 앱')
    assert.deepEqual(data.decisions[0], { id: 'D1', title: '로그인', desc: '방식', type: 'single', required: true, options: [{ label: 'A 웹', desc: '브라우저', recommended: true, custom: false }, { label: 'B 앱', desc: '', recommended: false, custom: false }], decided: null })
    assert.deepEqual(data.decisions[2].decided, ['키체인'])
    assert.equal(readPlanData(dir, 'plans/../feature/a.md'), null)
    const requests = ['plans/feature/a.md', 'plans/task/done.md', 'plans/task/empty.md', 'plans/task/bad.md', 'plans/artifacts/x.md', 'plans/../feature/a.md'].map((plan) => consoleRequest(plan))
    assert.deepEqual(openDecisionPlans(dir, requests).map((entry) => entry.plan), ['plans/feature/a.md'])
    assert.deepEqual(openDecisionPlans(path.join(dir, '없음'), requests), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('openDecisionPlans — md Status 가 blocked · done 인 계획서는 남은 결정이 있어도 뺀다(보류 · 끝) · Status 줄이 없거나 다른 값이면 그대로', () => {
  const dir = workDir()
  try {
    const statusOf = (rel, line) => fs.writeFileSync(path.join(dir, rel), `# 계획서\n\n## Checkpoint\n${line}\n`)
    writePlanHtml(dir, 'plans/feature/blocked.md', SAMPLE_PLAN)
    statusOf('plans/feature/blocked.md', '- Status: blocked')
    writePlanHtml(dir, 'plans/feature/done.md', SAMPLE_PLAN)
    statusOf('plans/feature/done.md', '- Status: **done**')
    writePlanHtml(dir, 'plans/feature/doing.md', SAMPLE_PLAN)
    statusOf('plans/feature/doing.md', '- Status: in_progress')
    // Status 줄이 없는 것(writePlanHtml 기본 md)
    writePlanHtml(dir, 'plans/feature/none.md', SAMPLE_PLAN)
    // 본문에 같은 글이 있어도 Status 줄이 아니면 보지 않는다
    writePlanHtml(dir, 'plans/feature/mention.md', SAMPLE_PLAN)
    statusOf('plans/feature/mention.md', '- Status: planned\n- 메모: Status: blocked 로 두지 않는다')
    const requests = ['blocked', 'doing', 'done', 'mention', 'none'].map((name) => consoleRequest(`plans/feature/${name}.md`))
    assert.deepEqual(openDecisionPlans(dir, requests).map((entry) => entry.plan), ['plans/feature/doing.md', 'plans/feature/mention.md', 'plans/feature/none.md'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('decision.list — 결정 요청이 열려 있는 계획서만 · 취소 · 만료(목록에 없음) · 답함(전달 전) · 콘솔 아닌 요청이면 결정이 비어 있어도 뺀다', async () => {
  const dir = workDir()
  for (const name of ['open', 'cancelled', 'expired', 'answered', 'question', 'no-console']) writePlanHtml(dir, `plans/task/${name}.md`, SAMPLE_PLAN)
  // 닫힌 요청은 맥 [작업] 목록을 만드는 normalizeRequests 가 뺀다 — 코어 모양에서 시작해 같은 길로
  const raw = (name, state, over = {}) => ({ id: `r-${name}`, kind: 'decision', title: name, state, rev: 1, createdAt: '2026-12-17T00:00:00.000Z', links: { plan: `plans/task/${name}.md`, html: `plans/task/${name}.html` }, ...over })
  const listed = normalizeRequests({
    ok: true,
    requests: [raw('open', 'open'), raw('cancelled', 'cancelled'), raw('expired', 'expired'), raw('answered', 'answered'), raw('question', 'open', { kind: 'question' }), raw('no-console', 'open', { links: { plan: 'plans/task/no-console.md', html: null } })],
  }).requests
  const env = await setup({ athenaDir: () => dir, requests: () => listed })
  try {
    assert.deepEqual((await env.ask('decision.list')).result.plans.map((entry) => entry.plan), ['plans/task/open.md'])
    // 결정 줄로 나간 요청만 snapshot 요청 줄에서 빠진다 — 두 번 보이지도, 양쪽에서 사라지지도 않는다
    assert.deepEqual((await env.ask('snapshot')).result.requests.map((request) => request.id), ['r-answered', 'r-question', 'r-no-console'])
  } finally {
    await env.cleanup()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot.work — 결정 줄로 나가는 계획서는 작업 줄에서도 뺀다(폰 Action required 에 결정마다 한 줄) · 질문 · 취소된 결정 · 답 기다림이 아닌 줄은 그대로', async () => {
  const dir = workDir()
  const plans = Object.fromEntries(['open', 'question', 'cancelled', 'busy'].map((name) => [name, `plans/task/${name}.md`]))
  for (const plan of Object.values(plans)) writePlanHtml(dir, plan, SAMPLE_PLAN)
  const requests = [consoleRequest(plans.open), consoleRequest(plans.question, { kind: 'question', html: null })]
  const card = (id) => ({ id, title: id, status: 'in_progress', column: 'doing', kind: 'plan', agents: [], waitingFor: 'agent' })
  const work = { boardUp: true, boardError: null, ...mobileWork(Object.values(plans).map(card), requests) }
  assert.equal(work.doing.length, 4)
  const env = await setup({ athenaDir: () => dir, requests: () => requests, work: () => work })
  try {
    const snapshot = (await env.ask('snapshot')).result
    const decisions = (await env.ask('decision.list')).result.plans.map((entry) => entry.plan)
    assert.deepEqual(decisions, [plans.open])
    assert.deepEqual(snapshot.work.doing.map((item) => item.id).sort(), [plans.busy, plans.cancelled, plans.question])
    // 폰(athena-app progress.ts planRowsOf)처럼 — 결정 줄 + 요청 줄 + 요청이 가리키지 않는 답 기다림 계획서 줄
    const asked = snapshot.requests.map((request) => request.plan)
    const answerRows = snapshot.work.doing.filter((item) => item.waitingFor === 'answer' && !asked.includes(item.id)).map((item) => item.id)
    assert.deepEqual([...decisions, ...asked, ...answerRows], [plans.open, plans.question])
  } finally {
    await env.cleanup()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot — 결정 줄로 못 나가는 열린 결정 요청(계획서 blocked · 콘솔을 못 읽음 · 본체 없음)은 요청 줄에 남는다', async () => {
  const dir = workDir()
  writePlanHtml(dir, 'plans/task/blocked.md', SAMPLE_PLAN)
  fs.writeFileSync(path.join(dir, 'plans/task/blocked.md'), '# 계획서\n\n## Checkpoint\n- Status: blocked\n')
  const requests = [consoleRequest('plans/task/blocked.md'), consoleRequest('plans/task/none.md')]
  const env = await setup({ athenaDir: () => dir, requests: () => requests })
  const bare = await setup({ requests: () => requests })
  try {
    assert.deepEqual((await env.ask('decision.list')).result.plans, [])
    assert.deepEqual((await env.ask('snapshot')).result.requests, requests)
    assert.deepEqual((await bare.ask('snapshot')).result.requests, requests)
  } finally {
    await env.cleanup()
    await bare.cleanup()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('decisionPrompt — 결정 콘솔 [이대로 진행] 과 같은 글 · 확정값은 그대로 · 틀린 고르기는 usage', () => {
  const data = { title: '모바일 앱', mdFile: 'plans/feature/a.md', decisions: SAMPLE_PLAN.decisions.map((entry) => ({ desc: '', ...entry, decided: entry.decided ? [entry.decided] : null })) }
  assert.equal(
    decisionPrompt(data, { D1: 'B 앱', D2: ['팩', '서버'] }),
    ['[작업계획서 결정사항 확정] 모바일 앱', '', '아래 결정사항으로 plans/feature/a.md 계획서를 확정하고 진행해주세요.', '', '1. 로그인: B 앱', '2. 화면: 팩, 서버', '3. 저장: 키체인', '', '추가 메모: (없음)'].join('\n'),
  )
  // 필수 아닌 것은 비워도 된다 — 콘솔처럼 (미결정)
  assert.match(decisionPrompt(data, { D1: 'A 웹' }), /2\. 화면: \(미결정\)/)
  const code = (fn) => {
    try {
      fn()
    } catch (error) {
      return error.code
    }
    return 'ok'
  }
  assert.equal(code(() => decisionPrompt(data, {})), 'usage', '필수 D1 이 남음')
  assert.equal(code(() => decisionPrompt(data, { D1: '없는 것' })), 'usage')
  assert.equal(code(() => decisionPrompt(data, { D1: ['A 웹', 'B 앱'] })), 'usage', '택1 에 둘')
  assert.equal(code(() => decisionPrompt(data, { D1: 'A 웹', D3: '파일' })), 'usage', '확정된 결정')
  assert.equal(code(() => decisionPrompt(data, { D1: 'A 웹', D9: 'x' })), 'usage', '없는 결정')
})

test('decision.list · decision.answer picks — 남은 결정 목록(hasPane) · 고른 값만 보내면 맥이 콘솔 글을 만들어 by mobile 로 · 결정이 바뀌었으면 stale', async () => {
  const dir = workDir()
  writePlanHtml(dir, 'plans/feature/a.md', SAMPLE_PLAN)
  const env = await setup({ athenaDir: () => dir, requests: () => [consoleRequest('plans/feature/a.md')] })
  try {
    const list = await env.ask('decision.list')
    assert.equal(list.ok, true)
    assert.equal(list.result.plans.length, 1)
    assert.equal(list.result.plans[0].plan, 'plans/feature/a.md')
    assert.equal(list.result.plans[0].hasPane, true)
    assert.deepEqual(list.result.plans[0].decisions.map((entry) => [entry.id, entry.type, entry.required, entry.decided]), [['D1', 'single', true, null], ['D2', 'multi', false, null], ['D3', 'single', true, ['키체인']]])
    assert.equal(list.result.plans[0].decisions[0].options[0].recommended, true)
    const reply = await env.ask('decision.answer', { plan: 'plans/feature/a.md', decisions: ['D1', 'D2', 'D3'], picks: { D1: 'A 웹' } })
    assert.equal(reply.ok, true)
    assert.equal(env.posted.length, 1)
    assert.equal(env.posted[0].pane, 'p1')
    assert.equal(env.posted[0].by, 'mobile')
    assert.deepEqual(env.posted[0].decisions, ['D1', 'D2', 'D3'])
    assert.match(env.posted[0].text, /^\[작업계획서 결정사항 확정\] 모바일 앱\n/)
    assert.match(env.posted[0].text, /1\. 로그인: A 웹\n2\. 화면: \(미결정\)\n3\. 저장: 키체인/)
    // 폰이 본 결정 id 와 다르면 stale · 틀린 고르기는 usage — 둘 다 보내지 않는다
    assert.equal((await env.ask('decision.answer', { plan: 'plans/feature/a.md', decisions: ['D1', 'D2'], picks: { D1: 'A 웹' } })).error.code, 'stale')
    assert.equal((await env.ask('decision.answer', { plan: 'plans/feature/a.md', decisions: ['D1', 'D2', 'D3'], picks: { D1: '없는 것' } })).error.code, 'usage')
    assert.equal((await env.ask('decision.answer', { plan: 'plans/feature/a.md', decisions: ['D1', 'D2', 'D3'], picks: 'A' })).error.code, 'usage')
    assert.equal((await env.ask('decision.answer', { plan: 'plans/feature/none.md', decisions: [], picks: {} })).error.code, 'not_found')
    assert.equal(env.posted.length, 1)
  } finally {
    await env.cleanup()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('pack.list · repo.set · pack.open — 팩 · ⚙ 설정 줄을 보이고, 바꾸기는 같은 길(setRepo · openPack)로 by mobile 기록 · 모르는 값 · 레포 · 팩은 거절', async () => {
  const env = await setup()
  try {
    const list = await env.ask('pack.list')
    assert.equal(list.ok, true)
    assert.equal(list.result.current, 'acme')
    assert.deepEqual(list.result.packs.map((pack) => pack.id), ['acme', 'globex'])
    assert.equal(list.result.repos[0].name, 'web')
    assert.equal(list.result.repos[0].mergeMode, 'auto')

    const set = await env.ask('repo.set', { repo: 'web', review: false, merge: 'confirm' })
    assert.equal(set.ok, true)
    assert.equal(set.result.repo.name, 'web')
    assert.deepEqual(env.repoSets, [{ repo: 'web', changes: { auto: null, review: false, merge: 'confirm' } }])
    assert.deepEqual(env.logged.at(-1), { type: 'mobile.repo-set', fields: { by: 'mobile', repo: 'web', auto: null, review: false, merge: 'confirm' } })
    for (const args of [{ repo: 'web' }, { repo: 'web', auto: 'off' }, { repo: 'web', review: 'yes' }, { repo: 'web', merge: 'now' }, { repo: '../x', review: true }]) {
      assert.equal((await env.ask('repo.set', args)).error.code, 'usage', JSON.stringify(args))
    }
    assert.equal((await env.ask('repo.set', { repo: 'api', review: true })).error.code, 'not_found', '설정 줄에 없는 레포(main 직접 등)')
    assert.equal(env.repoSets.length, 1)

    const changedBefore = env.events('changed').length
    const open = await env.ask('pack.open', { id: 'globex' })
    assert.equal(open.ok, true)
    assert.deepEqual(open.result, { id: 'globex', switched: true })
    assert.deepEqual(env.opened, ['globex'])
    assert.deepEqual(env.logged.at(-1), { type: 'mobile.pack-open', fields: { by: 'mobile', pack: 'globex' } })
    await waitFor(() => env.events('changed').length > changedBefore, 'changed')
    assert.deepEqual(env.events('changed').at(-1).parts, ['requests', 'merges', 'servers', 'decisions', 'packs'])
    assert.equal((await env.ask('pack.open', { id: 'nope' })).error.code, 'not_found')
    assert.equal(env.opened.length, 1)
  } finally {
    await env.cleanup()
  }
  const failing = await setup({ setRepo: async () => ({ ok: false, error: 'busy', text: '맥 문구' }), openPack: async () => ({ ok: false, error: 'old-daemon', text: '맥 문구' }) })
  try {
    const set = await failing.ask('repo.set', { repo: 'web', auto: 'direct' })
    assert.equal(set.error.code, 'busy')
    assert.equal((await failing.ask('pack.open', { id: 'globex' })).error.code, 'old-daemon')
    assert.equal(failing.logged.filter((row) => row.type.startsWith('mobile.')).length, 0, '실패는 기록하지 않는다')
  } finally {
    await failing.cleanup()
  }
})

test('packView — 폰에 줄 칸만(id · 이름 · 표시 이름) · 모양이 틀린 줄은 뺀다', () => {
  assert.deepEqual(packView(null), { current: null, packs: [] })
  assert.deepEqual(
    packView({ current: { id: 'acme', body: '/숨길/본체' }, packs: [{ id: 'acme', name: 'acme', displayName: '', body: '/숨길' }, { id: '' }, null, { id: 'g', name: 3, displayName: '지' }] }),
    { current: 'acme', packs: [{ id: 'acme', name: 'acme', displayName: null }, { id: 'g', name: null, displayName: '지' }] },
  )
})

test('snapshot 새 칸 — pane 레포 · 작업 공간 · 팩, 다른 팩 일하는 · 질문 수, 머지 상세(뒤에서 읽고 changed merges) · 오늘 가장 큰 변경, 맥 이름 · 기기', async () => {
  const now = Date.parse('2026-11-11T15:00:00')
  const runs = []
  const details = createMergeDetails({
    athenaDir: () => '/b/acme',
    run: async (command, args, cwd) => {
      runs.push({ command, args, cwd })
      if (command === 'gh') return JSON.stringify({ title: 'feat: 로그인', headRefName: 'feat/login', additions: 120, deletions: 30, changedFiles: 7 })
      return 'fix: 길찾기\n\n 2 files changed, 10 insertions(+), 4 deletions(-)\n'
    },
  })
  const env = await setup({
    now: () => now,
    bodyPacks: () => ({ '/b/acme': 'acme', '/b/globex': 'globex' }),
    mergeDetails: details,
    mac: () => ({ name: '민창의 MacBook' }),
    devices: () => [{ peer: 'dev-1', label: 'iPhone', online: true, lastSeen: '2026-11-11T14:59:00Z' }],
    events: () => [
      { type: 'auto.merge', ok: true, at: '2026-11-11T10:00:00', repo: 'web', pr: 12, sha: 'abc1234' },
      { type: 'auto.merge', ok: true, at: '2026-11-11T11:00:00', repo: 'api', branch: 'fix/route', sha: 'aaa1111', direct: true, merged: 'bbb2222' },
      { type: 'auto.merge', ok: true, at: '2026-11-11T12:00:00', repo: 'api', branch: 'fix/x', sha: 'ccc3333', direct: true, handoff: true },
    ],
  })
  try {
    env.daemon.state.workspaces.push({ id: 'w2', label: 'globex-api', cwd: '/b/globex', activeTab: 't2', body: '/b/globex' })
    env.daemon.state.panes = [
      { id: 'p1', label: '아테나', agent: 'claude', agent_status: 'working', cwd: '/b/acme', workspace_id: 'w1' },
      { id: 'p2', label: 'fe', agent: 'claude', agent_status: 'waiting', cwd: '/h/.athena-studio/data/packs/acme/worktrees/web/feat-login', workspace_id: 'w1' },
      { id: 'p3', label: 'be', agent: 'codex', agent_status: 'working', cwd: '/b/globex/repos/globex-api', workspace_id: 'w2' },
      { id: 'p4', label: 'be2', agent: 'claude', agent_status: 'waiting', cwd: '/b/globex/repos/globex-api/src', workspace_id: 'w2' },
      { id: 'p5', label: '셸', agent: null, agent_status: 'unknown', cwd: '/tmp', workspace_id: 'w-없음' },
    ]
    const first = (await env.ask('snapshot')).result
    assert.deepEqual(first.panes.map((pane) => [pane.id, pane.repo, pane.workspace, pane.pack]), [
      ['p1', null, 'athena', 'acme'],
      ['p2', 'web', 'athena', 'acme'],
      ['p3', 'globex-api', 'globex-api', 'globex'],
      ['p4', 'globex-api', 'globex-api', 'globex'],
      ['p5', null, null, null],
    ])
    assert.ok(first.panes.every((pane) => !('cwd' in pane)), '경로는 넘기지 않는다')
    assert.deepEqual(first.otherPacks, [{ id: 'globex', name: 'globex', displayName: '글로벡스', icon: null, working: 1, question: 1 }])
    assert.deepEqual(first.mac, { name: '민창의 MacBook' })
    assert.deepEqual(first.devices, [{ peer: 'dev-1', label: 'iPhone', online: true, lastSeen: '2026-11-11T14:59:00Z' }])
    // 처음에는 모른다 — null 로 보내고 뒤에서 읽는다(Actions 로 넘긴 것은 squash 커밋이 없어 읽지 않는다)
    assert.deepEqual(first.merges.map((merge) => [merge.repo, merge.title, merge.additions]), [['api', null, null], ['api', null, null], ['web', null, null]])
    assert.equal(first.merges[1].branch, 'fix/route', '상세 전에도 사건의 브랜치는 보인다')
    assert.equal(first.todayTop, null)
    await waitFor(() => env.events('changed').some((event) => event.parts.includes('merges')), '머지 상세 changed')
    assert.deepEqual(runs.map((run) => [run.command, run.args.join(' '), run.cwd]).sort(), [
      ['gh', 'pr view 12 --json title,headRefName,baseRefName,additions,deletions,changedFiles', path.join('/b/acme', 'repos', 'web')],
      ['git', 'show --diff-merges=first-parent --shortstat --format=%s bbb2222 --', path.join('/b/acme', 'repos', 'api')],
    ])
    const second = (await env.ask('snapshot')).result
    const web = second.merges.find((merge) => merge.repo === 'web')
    assert.deepEqual([web.title, web.branch, web.additions, web.deletions, web.files], ['feat: 로그인', 'feat/login', 120, 30, 7])
    const direct = second.merges.find((merge) => merge.merged === 'bbb2222')
    assert.deepEqual([direct.title, direct.branch, direct.additions, direct.deletions, direct.files], ['fix: 길찾기', 'fix/route', 10, 4, 2])
    assert.equal(second.todayTop.repo, 'web')
    assert.equal(runs.length, 2, '읽은 상세는 다시 읽지 않는다')
  } finally {
    await env.cleanup()
  }
})

test('merge.detail 파서 — gh url · commits · files · numstat(바이너리 null) · 리뷰어 · 흐름(PR · 바로 머지)', () => {
  assert.deepEqual(parsePrFull(JSON.stringify({ url: 'https://github.com/o/web/pull/12', commits: [{}, {}], files: [{ path: 'a.ts', additions: 3, deletions: 1 }, { path: '' }, null] })), {
    url: 'https://github.com/o/web/pull/12',
    commits: 2,
    files: [{ path: 'a.ts', additions: 3, deletions: 1 }],
  })
  assert.deepEqual(parsePrFull('{"url":"javascript:x"}'), { url: null, commits: null, files: [] })
  assert.equal(parsePrFull('없음'), null)
  assert.deepEqual(parsePrFiles('{"path":"a.ts","additions":3,"deletions":1}\n\n{"path":""}\nnull\n{"path":"img.png","additions":0,"deletions":0}\n'), [
    { path: 'a.ts', additions: 3, deletions: 1 },
    { path: 'img.png', additions: 0, deletions: 0 },
  ])
  assert.deepEqual(parsePrFiles(''), [])
  assert.equal(parsePrFiles('{"path":'), null)
  assert.deepEqual(parseNumstat('10\t2\tsrc/a.ts\n-\t-\timg.png\n\n3\t0\tsrc/{a => b}.ts\n'), [
    { path: 'src/a.ts', additions: 10, deletions: 2 },
    { path: 'img.png', additions: null, deletions: null },
    { path: 'src/{a => b}.ts', additions: 3, deletions: 0 },
  ])
  assert.deepEqual(reviewersOf('claude:approve,codex:changes,claude-opus:inherited'), [
    { name: 'claude', result: 'approve' },
    { name: 'codex', result: 'changes' },
    { name: 'claude-opus', result: 'inherited' },
  ])
  assert.deepEqual(reviewersOf(undefined), [])
  const events = [
    { type: 'auto.merge', at: '2026-11-11T10:30:00', repo: 'web', pr: '12', ok: true, confirm: false },
    { type: 'pr.open', at: '2026-11-11T09:00:00', repo: 'web', pr: '12', sha: 'abc1234' },
    { type: 'review', at: '2026-11-11T09:20:00', repo: 'web', pr: 12, verdict: '수정 필요', reviewers: 'claude:changes' },
    { type: 'auto.fix', at: '2026-11-11T09:21:00', repo: 'web', pr: 12, reviewers: 'claude:changes' },
    { type: 'verify', at: '2026-11-11T09:25:00', repo: 'web', pr: 12 },
    { type: 'review', at: '2026-11-11T09:40:00', repo: 'api', pr: 12, verdict: '승인' },
    // 바로 머지 — 리뷰는 브랜치 끝(sha) · 머지는 squash 커밋(merged)
    { type: 'review', at: '2026-11-11T11:00:00', repo: 'api', sha: 'aaa1111', verdict: '승인', reviewers: 'codex:approve' },
    { type: 'auto.merge', at: '2026-11-11T11:05:00', repo: 'api', sha: 'aaa1111', merged: 'bbb2222', direct: true, ok: true, mergedAt: '2026-11-11T11:04:00Z' },
    { type: 'review', at: '2026-11-11T11:06:00', repo: 'api', sha: 'ccc3333', verdict: '승인' },
  ]
  assert.deepEqual(
    mergeFlow(events, { repo: 'web', pr: 12, sha: null }).map((step) => [step.type, step.verdict, step.reviewers.length, step.ok, step.confirm]),
    [
      ['pr.open', null, 0, null, null],
      ['review', '수정 필요', 1, null, null],
      ['auto.fix', null, 1, null, null],
      ['auto.merge', null, 0, true, false],
    ],
  )
  assert.deepEqual(mergeFlow(events, { repo: 'api', pr: null, sha: 'bbb2222' }), [
    { type: 'review', at: '2026-11-11T11:00:00', verdict: '승인', reviewers: [{ name: 'codex', result: 'approve' }], ok: null, confirm: null, mergedAt: null },
    { type: 'auto.merge', at: '2026-11-11T11:05:00', verdict: null, reviewers: [], ok: true, confirm: null, mergedAt: '2026-11-11T11:04:00Z' },
  ])
  assert.deepEqual(mergeFlow(events, { repo: 'web', pr: 99, sha: null }), [])
})

test('merge.detail — PR 은 gh · 바로 머지는 git, 한 번 읽으면 두고 실패는 10분 뒤 · 동시 3개 · 틀린 열쇠는 usage', async () => {
  let clock = 0
  const runs = []
  let active = 0
  let most = 0
  let ghOk = true
  let filesOk = true
  // PR 파일 149개(gh pr view --json files 는 100개에서 잘리던 것) — gh api --paginate 가 페이지를 이어 한 줄씩 낸다
  const many = Array.from({ length: 149 }, (unused, index) => ({ path: `f${index}.ts`, additions: index, deletions: 0 }))
  const details = createMergeDetails({
    athenaDir: () => '/b/acme',
    now: () => clock,
    run: async (command, args, cwd) => {
      runs.push({ command, args, cwd })
      active++
      most = Math.max(most, active)
      await sleep(5)
      active--
      if (command === 'gh' && args[0] === 'api') {
        if (!ghOk || !filesOk) return null
        const rows = args[2].includes('/pulls/30/') ? many : [{ path: 'a.ts', additions: 1, deletions: 0 }]
        return rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
      }
      if (command === 'gh') return ghOk ? JSON.stringify({ url: `https://github.com/o/web/pull/${args[2]}`, commits: [{}, {}, {}] }) : null
      if (args[0] === 'rev-list') return '1\n'
      return '4\t1\tsrc/b.ts\n'
    },
  })
  const env = await setup({
    mergeDetails: details,
    events: () => [
      { type: 'pr.open', at: '2026-11-11T09:00:00', repo: 'web', pr: 12 },
      { type: 'auto.merge', at: '2026-11-11T10:00:00', repo: 'web', pr: 12, ok: true },
    ],
  })
  const bare = await setup()
  try {
    const pr = (await env.ask('merge.detail', { repo: 'web', pr: 12 })).result
    assert.deepEqual(pr, {
      repo: 'web',
      pr: 12,
      sha: null,
      url: 'https://github.com/o/web/pull/12',
      commits: 3,
      files: [{ path: 'a.ts', additions: 1, deletions: 0 }],
      flow: [
        { type: 'pr.open', at: '2026-11-11T09:00:00', verdict: null, reviewers: [], ok: null, confirm: null, mergedAt: null },
        { type: 'auto.merge', at: '2026-11-11T10:00:00', verdict: null, reviewers: [], ok: true, confirm: null, mergedAt: null },
      ],
    })
    const cwd = path.join('/b/acme', 'repos', 'web')
    assert.deepEqual(runs.slice(0, 2), [
      { command: 'gh', args: ['pr', 'view', '12', '--json', 'url,commits'], cwd },
      { command: 'gh', args: ['api', '--paginate', 'repos/{owner}/{repo}/pulls/12/files?per_page=100', '--jq', PR_FILES_JQ], cwd },
    ])
    assert.equal((await env.ask('merge.detail', { repo: 'web', pr: '12' })).result.pr, 12, '글자 PR 번호도 같은 머지')
    assert.equal(runs.length, 2, '읽은 것은 다시 읽지 않는다')

    // 100개 넘는 PR 도 받은 파일 전부
    assert.deepEqual((await env.ask('merge.detail', { repo: 'web', pr: 30 })).result.files, many)
    runs.splice(2)

    const direct = (await env.ask('merge.detail', { repo: 'api', sha: 'bbb2222' })).result
    assert.deepEqual([direct.url, direct.commits, direct.files, direct.flow], [null, 1, [{ path: 'src/b.ts', additions: 4, deletions: 1 }], []])
    assert.deepEqual(
      runs.slice(2).map((run) => run.args),
      [
        ['show', '--diff-merges=first-parent', '--numstat', '--format=', 'bbb2222', '--'],
        ['rev-list', '--count', '--no-merges', 'bbb2222^1..bbb2222', '--'],
      ],
    )

    // 실패 — 파일 · 커밋 · url 만 null(흐름은 그대로) · 10분 안에는 다시 부르지 않는다
    ghOk = false
    runs.length = 0
    const failed = (await env.ask('merge.detail', { repo: 'web', pr: 13 })).result
    assert.deepEqual([failed.url, failed.commits, failed.files, failed.flow], [null, null, null, []])
    await env.ask('merge.detail', { repo: 'web', pr: 13 })
    assert.equal(runs.length, 2)
    clock = 10 * 60 * 1000
    ghOk = true
    assert.equal((await env.ask('merge.detail', { repo: 'web', pr: 13 })).result.commits, 3, '10분 뒤 다시')
    // 파일 목록만 못 읽어도 실패(잘린 목록 · 빈 목록을 내지 않는다)
    filesOk = false
    assert.deepEqual((await env.ask('merge.detail', { repo: 'web', pr: 14 })).result.files, null)
    filesOk = true

    // 동시에 여러 개 열어도 gh · git 은 한꺼번에 3개까지 · 같은 머지는 한 번만
    runs.length = 0
    most = 0
    await Promise.all([20, 21, 22, 23, 24, 24].map((number) => env.ask('merge.detail', { repo: 'web', pr: number })))
    assert.equal(runs.length, 10, '머지 하나에 gh 두 번(pr view · api 파일)')
    assert.equal(most, 3)

    for (const args of [{}, { repo: 'web' }, { repo: 'web', pr: 0 }, { repo: 'web', pr: '012' }, { repo: 'web', pr: 1.5 }, { repo: '../x', pr: 1 }, { repo: '..', pr: 1 }, { repo: '.', sha: 'bbb2222' }, { repo: 'web', sha: '--output=x' }, { repo: 'web', sha: 7 }]) {
      assert.equal((await env.ask('merge.detail', args)).error.code, 'usage', JSON.stringify(args))
    }
    // 상세를 읽는 길이 없는 부르는 쪽(옛 배선)은 흐름만
    assert.deepEqual((await bare.ask('merge.detail', { repo: 'web', pr: 12 })).result, { repo: 'web', pr: 12, sha: null, url: null, commits: null, files: null, flow: [] })
  } finally {
    await env.cleanup()
    await bare.cleanup()
  }
})

test('plan.detail — 계획서 md 전문 + 요약 칸 · 틀린 id · .. 는 bad_id(읽으러 가지 않는다) · 못 읽으면 not_found', async () => {
  const asked = []
  const summary = { why: '왜', decided: ['D1 하나로'], progress: { checked: 1, total: 3, now: '2단계' }, validation: '통과', results: ['https://github.com/a/b/pull/1'], next: '다음', blocked: '' }
  const env = await setup({
    planDetail: async (id) => {
      asked.push(id)
      return id === 'plans/feature/a.md' ? { text: '# 제목\n\n본문', ...summary, extra: '폰에 안 넘기는 칸' } : null
    },
  })
  const bare = await setup()
  try {
    const found = await env.ask('plan.detail', { id: 'plans/feature/a.md' })
    // 읽는 쪽이 templateLines 를 안 주면(옛 코어 현황판) 빈 목록
    assert.deepEqual(found.result, { id: 'plans/feature/a.md', text: '# 제목\n\n본문', ...summary, templateLines: [] })
    assert.equal((await env.ask('plan.detail', { id: 'plans/feature/없음.md' })).error.code, 'not_found')
    for (const id of ['plans/../secret.md', 'plans/feature/../../etc/passwd.md', 'issues/a.md', 'plans/feature/a.html', '/etc/passwd', 'plans/a\0.md']) {
      assert.equal((await env.ask('plan.detail', { id })).error.code, 'bad_id', id)
    }
    assert.equal((await env.ask('plan.detail', {})).error.code, 'usage')
    assert.equal((await env.ask('plan.detail', { id: 7 })).error.code, 'usage')
    assert.deepEqual(asked, ['plans/feature/a.md', 'plans/feature/없음.md'], '틀린 id 는 읽는 쪽을 부르지 않는다')
    // 읽는 길이 없는 부르는 쪽(옛 배선)은 not_found
    assert.equal((await bare.ask('plan.detail', { id: 'plans/feature/a.md' })).error.code, 'not_found')
  } finally {
    await env.cleanup()
    await bare.cleanup()
  }
})

test('plan.detail — 템플릿 자리 줄(templateLines)을 코어 plan-bind.mjs 목록 그대로 싣는다 · 글자가 아닌 칸은 뺀다', async () => {
  const { TEMPLATE_PLACEHOLDER_LINES } = await import('../athena/scripts/board/plan-bind.mjs')
  const summary = { why: '', decided: [], progress: { checked: 0, total: 0, now: '' }, validation: '', results: [], next: '', blocked: '' }
  const env = await setup({
    planDetail: async (id) => ({ text: '# 제목', ...summary, templateLines: id === 'plans/task/b.md' ? [...TEMPLATE_PLACEHOLDER_LINES, 7, null] : [...TEMPLATE_PLACEHOLDER_LINES] }),
  })
  try {
    assert.ok(TEMPLATE_PLACEHOLDER_LINES.length > 0)
    assert.deepEqual((await env.ask('plan.detail', { id: 'plans/task/a.md' })).result.templateLines, TEMPLATE_PLACEHOLDER_LINES)
    assert.deepEqual((await env.ask('plan.detail', { id: 'plans/task/b.md' })).result.templateLines, TEMPLATE_PLACEHOLDER_LINES)
  } finally {
    await env.cleanup()
  }
})

test('server.detail — 서버 하나의 읽기 · 이력 · sar 에 lastDeploy null(원천 없음) · 없는 서버 not_found', async () => {
  const env = await setup({
    serverDetail: async (name) => (name === 'novum' ? { server: { name: 'novum', status: { ok: true, cpuModel: 'EPYC' } }, history: [{ t: 1 }], sar: [] } : null),
  })
  try {
    const found = await env.ask('server.detail', { name: 'novum' })
    assert.deepEqual(found.result, { server: { name: 'novum', status: { ok: true, cpuModel: 'EPYC' } }, history: [{ t: 1 }], sar: [], lastDeploy: null })
    assert.equal((await env.ask('server.detail', { name: '없음' })).error.code, 'not_found')
    assert.equal((await env.ask('server.detail', {})).error.code, 'usage')
  } finally {
    await env.cleanup()
  }
})

test('repoOfCwd · otherPackCounts — 워크트리 · repos 아래만 레포, 지금 팩은 빼고 pane 없는 팩도 0', () => {
  assert.equal(repoOfCwd('/h/data/packs/acme/worktrees/web/feat-a'), 'web')
  assert.equal(repoOfCwd('/h/data/packs/acme/worktrees/web/feat-a/src'), 'web')
  assert.equal(repoOfCwd('/h/data/packs/acme/worktrees/web'), null, '브랜치 자리까지 와야 워크트리')
  assert.equal(repoOfCwd('/b/acme/repos/api'), 'api')
  assert.equal(repoOfCwd('/b/acme'), null)
  assert.equal(repoOfCwd(null), null)
  const panes = livePanes([{ id: 'p1', agent_status: 'working', workspace_id: 'w1' }, { id: 'p2', agent_status: 'waiting', workspace_id: 'w1' }], paneWhere({ workspaces: [{ id: 'w1', label: 'x', body: '/b/g' }] }, { '/b/g': 'globex' }))
  assert.deepEqual(otherPackCounts(panes, { current: 'acme', packs: [{ id: 'acme', name: 'acme', displayName: null }, { id: 'globex', name: 'globex', displayName: null }, { id: 'initech', name: null, displayName: null }] }), [
    { id: 'globex', name: 'globex', displayName: null, icon: null, working: 1, question: 1 },
    { id: 'initech', name: null, displayName: null, icon: null, working: 0, question: 0 },
  ])
  assert.equal(otherPackCounts(panes, { current: 'acme', packs: [{ id: 'globex', name: 'globex', displayName: null }] }, { globex: 'tok' })[0].icon, 'tok', '팩 이미지 토큰')
})

test('머지 상세 — 키(PR · squash 커밋만) · gh · shortstat 해석 · 실패는 10분 뒤 다시 · 오늘 가장 큰 변경은 상세를 아는 오늘 것만', async () => {
  assert.equal(mergeKey({ repo: 'web', pr: 3 }), 'web#3')
  assert.equal(mergeKey({ repo: 'web', direct: true, merged: 'abc1234' }), 'web@abc1234')
  assert.equal(mergeKey({ repo: 'web', direct: true, sha: 'abc1234' }), null, 'Actions 로 넘긴 것(merged 없음)')
  assert.equal(mergeKey({ repo: '../x', pr: 3 }), null)
  assert.equal(mergeKey({ repo: 'web', direct: true, merged: '--output=x' }), null)
  assert.deepEqual(parsePrView('{"title":"t","headRefName":"b","baseRefName":"dev","additions":1,"deletions":2,"changedFiles":3}'), { title: 't', branch: 'b', additions: 1, deletions: 2, files: 3, base: 'dev' })
  assert.equal(parsePrView('없음'), null)
  assert.deepEqual(parseShortstat('제목\n\n 1 file changed, 5 insertions(+)\n', 'b'), { title: '제목', branch: 'b', additions: 5, deletions: 0, files: 1, base: null })
  assert.equal(parseShortstat('', null), null)

  let clock = 0
  let calls = 0
  const details = createMergeDetails({ athenaDir: () => '/b', now: () => clock, run: async () => (calls++, null) })
  const merges = [{ at: 'x', repo: 'web', pr: 1, branch: null }]
  let ready = 0
  assert.deepEqual(details.peek(merges, () => ready++), [null])
  details.peek(merges, () => ready++)
  await sleep(10)
  assert.equal(calls, 1, '읽는 중 · 실패 직후에는 다시 부르지 않는다')
  details.peek(merges, () => ready++)
  await sleep(10)
  assert.equal(calls, 1)
  clock = 10 * 60 * 1000
  details.peek(merges, () => ready++)
  await sleep(10)
  assert.equal(calls, 2, '10분 뒤 다시')
  assert.equal(ready, 0, '새로 읽힌 것이 없으면 알리지 않는다')

  const now = Date.parse('2026-11-11T15:00:00')
  const rows = [
    { at: '2026-11-11T09:00:00', repo: 'a', branch: null },
    { at: '2026-11-11T10:00:00', repo: 'b', branch: null },
    { at: '2026-11-10T10:00:00', repo: 'c', branch: null },
  ]
  const feed = mergeFeed(rows, [{ title: 'A', branch: 'x', additions: 5, deletions: 5, files: 1 }, null, { title: 'C', branch: null, additions: 900, deletions: 0, files: 9 }], now)
  assert.equal(feed.todayTop.repo, 'a', '어제 것(c) · 상세 모르는 것(b)은 견주지 않는다')
  assert.equal(feed.merges[1].additions, null)
})

test('bodyPacks · serverSummary — 본체 경로 → 팩 id, snapshot 서버는 상세 칸을 뺀다', () => {
  assert.deepEqual(bodyPacks({ packs: [{ id: 'acme', body: '/없는/본체/acme' }, { id: 'x' }, { body: '/b' }] }), { '/없는/본체/acme': 'acme' })
  assert.deepEqual(bodyPacks(null), {})
  const reading = { name: 'novum', status: { ok: true, load1: 1, ports: [], cpuModel: 'EPYC', serviceInfo: [], timers: [], cron: [], ufw: 'active', monarx: 'active', sites: [] }, web: null, at: 1 }
  assert.deepEqual(serverSummary(reading), { name: 'novum', status: { ok: true, load1: 1 }, web: null, at: 1 })
  assert.deepEqual(serverSummary({ name: 'down', status: { ok: false, reason: 'timeout' } }), { name: 'down', status: { ok: false, reason: 'timeout' } })
})

// 폰 서버 목록 · 상세 — 같은 읽기를 나눠 쓴다(읽기마다 손으로 끝내는 가짜 serverStatus)
function fakeServerStatus() {
  const calls = []
  const read = () => new Promise((resolve, reject) => calls.push({ resolve, reject }))
  return { calls, read }
}
const serverReply = (cpu) => ({ servers: [{ name: 'web', status: { ok: true, cpu, ports: [] }, at: cpu }], history: { web: [{ t: cpu }] }, sar: { web: [{ t: cpu, cpu }] } })
const settleOnce = () => new Promise((resolve) => setImmediate(resolve))
// 끝났는지만 본다(기다리지 않는다)
function track(promise) {
  const state = { done: false, value: undefined }
  void promise.then((value) => {
    state.done = true
    state.value = value
  })
  return state
}

test('폰 서버 상세: 지난 값이 없으면 읽을 때까지 기다리고 · 목록과 겹친 읽기는 하나', async () => {
  const servers = createMobileServers(createServerPeek({ now: () => 0, reuseMs: 30000 }))
  const { calls, read } = fakeServerStatus()
  const list = track(servers.list('/body', read, () => {}))
  const detail = track(servers.detail('/body', 'web', read, () => {}))
  await settleOnce()
  assert.equal(calls.length, 1, '목록 · 상세가 같은 읽기를 쓴다')
  assert.equal(detail.done, false, '지난 값이 없으면 기다린다')
  calls[0].resolve(serverReply(1))
  await settleOnce()
  assert.deepEqual(detail.value, { server: serverReply(1).servers[0], history: [{ t: 1 }], sar: [{ t: 1, cpu: 1 }] }, '답 모양 server · history · sar 그대로')
  assert.deepEqual(list.value, [{ name: 'web', status: { ok: true, cpu: 1 }, at: 1 }])
  assert.equal(await servers.detail('/body', 'none', read, () => {}), null, '없는 서버는 null')
  assert.equal(calls.length, 1)
})

test('폰 서버 상세: 지난 값이 있으면 기다리지 않고 · 뒤에서 읽어 달라지면 알린다 · 못 읽으면 지난 값', async () => {
  let clock = 0
  const servers = createMobileServers(createServerPeek({ now: () => clock, reuseMs: 30000 }))
  const { calls, read } = fakeServerStatus()
  const first = servers.list('/body', read, () => {})
  calls[0].resolve(serverReply(1))
  await first
  clock = 30000
  const changed = []
  const stale = track(servers.detail('/body', 'web', read, () => changed.push('detail')))
  await settleOnce()
  assert.equal(stale.done, true, '읽기가 안 끝나도 바로 답한다')
  assert.deepEqual(stale.value.sar, [{ t: 1, cpu: 1 }], '지난 값')
  assert.equal(calls.length, 2, '뒤에서 한 번 다시 읽는다')
  await servers.list('/body', read, () => changed.push('list'))
  assert.equal(calls.length, 2, '읽는 중에 목록이 불러도 또 띄우지 않는다')
  calls[1].resolve(serverReply(2))
  await settleOnce()
  assert.deepEqual(changed, ['detail', 'list'], '달라졌으면 servers 를 알린다')
  assert.deepEqual((await servers.detail('/body', 'web', read, () => {})).sar, [{ t: 2, cpu: 2 }])
  clock = 60000
  const again = await servers.detail('/body', 'web', read, () => changed.push('fail'))
  assert.deepEqual(again.sar, [{ t: 2, cpu: 2 }])
  calls[2].reject(new Error('ssh'))
  await settleOnce()
  assert.deepEqual((await servers.detail('/body', 'web', read, () => {})).sar, [{ t: 2, cpu: 2 }], '못 읽었으면 지난 값을 그대로')
  assert.deepEqual(changed, ['detail', 'list'], '실패는 알리지 않는다')
})

test('폰 서버 상세: 지난 값 없이 못 읽으면 null · 목록은 빈 목록', async () => {
  const servers = createMobileServers(createServerPeek({ now: () => 0 }))
  const { calls, read } = fakeServerStatus()
  const detail = servers.detail('/body', 'web', read, () => {})
  const list = servers.list('/body', read, () => {})
  calls[0].reject(new Error('ssh'))
  assert.equal(await detail, null)
  assert.deepEqual(await list, [])
})

// ── 제어 주인(D9) — 제어하는 쪽 크기로 pane 크기를 맞춘다 ──
const resizes = (env) => env.daemon.state.ops.filter((entry) => entry.op === 'resize').map((entry) => entry.args)
// 시험마다 주인 표 하나 — 맥 → 폰으로 넘어간 pane 을 적는다(맥 Studio 알림 자리)
function sharedControl() {
  const took = []
  return { control: createPaneControl({ onPhoneTook: (pane) => took.push(pane) }), took }
}

test('cellSize · isTerminalReply — 폰 크기 검사 · 터미널 자동 답은 사람 입력이 아니다', () => {
  assert.deepEqual(cellSize(50, 30), { cols: 50, rows: 30 })
  for (const [cols, rows] of [[1, 30], [50, 1], [50.5, 30], ['50', 30], [5000, 30], [50, 900], [null, null]]) assert.equal(cellSize(cols, rows), null, `${cols}x${rows}`)
  for (const reply of ['\x1b[12;5R', '\x1b[?12;5R', '\x1b[0n', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[?2026;2$y', '\x1b[?0u', '\x1b[8;40;120t', '\x1b[I', '\x1b[O', '\x1b]11;rgb:0000/0000/0000\x07', '\x1b]10;rgb:ffff/ffff/ffff\x1b\\', '\x1bP>|xterm.js(6.0)\x1b\\', '\x1b[I\x1b[12;5R']) assert.equal(isTerminalReply(reply), true, JSON.stringify(reply))
  for (const hover of ['\x1b[<35;26;11M', '\x1b[<39;1;1M', '\x1b[<63;200;50M', '\x1b[<35;26;11M\x1b[<35;27;11M']) assert.equal(isPointerHover(hover), true, JSON.stringify(hover))
  // 누르기 · 떼기 · 끌기(32) · 휠(64 · 65) · 친 글자는 지나가기가 아니다
  for (const used of ['\x1b[<0;26;11M', '\x1b[<0;26;11m', '\x1b[<32;26;11M', '\x1b[<64;26;11M', '\x1b[<65;26;11M', '\x1b[<35;26;11m', 'a', '\x1b[<35;26;11Ma']) assert.equal(isPointerHover(used), false, JSON.stringify(used))
  for (const typed of ['a', 'ls\r', '\x1b[A', '\x1bOA', '\x1b[15~', '\x1b[<0;10;5M', '\x03', '\x1b[200~붙여\x1b[201~', '\x1b[Ia']) assert.equal(isTerminalReply(typed), false, JSON.stringify(typed))
})

test('pane.open + 크기 — 답(지금 크기 스냅숏) 뒤에 폰 크기로 resize · pane.owner(phone) · 맥 알림 한 번 · 앞선 출력이 pane.owner 보다 먼저', async () => {
  const { control, took } = sharedControl()
  const env = await setup({ control })
  try {
    env.daemon.state.beforeResize = '크기 전 출력'
    const opened = await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    assert.deepEqual(opened.result, { pane: 'p1', snapshot: 'P1-화면', cols: 120, rows: 40, owner: 'mac', mine: false })
    await waitFor(() => env.events('pane.owner').length === 1, 'pane.owner')
    assert.deepEqual(env.events('pane.owner'), [{ event: 'pane.owner', pane: 'p1', owner: 'phone', mine: true, cols: 50, rows: 30 }])
    assert.deepEqual(resizes(env), [{ pane: 'p1', cols: 50, rows: 30 }])
    assert.deepEqual(took, ['p1'])
    // 받은 순서: 답 → 크기 전 출력 → pane.owner(폰은 앞 출력을 다 쓴 뒤 크기를 바꾼다)
    const order = env.phone.received.map((message) => (message.id ? 'reply' : message.event))
    assert.deepEqual(order.filter((name) => name !== 'changed'), ['reply', 'pane.data', 'pane.owner'])
    assert.deepEqual(env.events('pane.data'), [{ event: 'pane.data', panes: { p1: '크기 전 출력' } }])
    // 같은 크기로 또 열어도 다시 resize · 알림하지 않는다
    await env.ask('pane.input', { pane: 'p1', data: 'x' })
    assert.equal(resizes(env).length, 1)
    assert.deepEqual(took, ['p1'])
  } finally {
    await env.cleanup()
  }
})

test('맥에서 입력 — 터미널 자동 답은 그대로 · 사람 입력이면 맥 크기(가져갈 때 크기 · 그 뒤 맥 화면 요청)로 되돌리고 pane.owner(mac)', async () => {
  const { control } = sharedControl()
  const env = await setup({ control })
  try {
    await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    await waitFor(() => env.events('pane.owner').length === 1, '폰이 가져감')
    assert.equal(control.macResize('p2', { cols: 90, rows: 20 }), false, '맥이 주인인 pane 은 그대로 데몬에')
    assert.equal(control.macResize('p1', { cols: 130, rows: 44 }), true, '폰이 가진 pane 은 기억만')
    assert.deepEqual(resizes(env), [{ pane: 'p1', cols: 50, rows: 30 }])
    control.macInput('p1', '\x1b[I')
    control.macInput('p1', '\x1b[3;1R')
    // 맥 포인터가 pane 위를 지나가기만 함 — Claude Code 는 움직임 추적(1003 · 1006)을 켜서 xterm 이 누르지 않은 움직임도 입력으로 보낸다(2026-11-12 실측 \x1b[<35;26;11M)
    control.macInput('p1', '\x1b[<35;26;11M')
    control.macInput('p1', '\x1b[<35;27;11M\x1b[<39;28;12M')
    await sleep(30)
    assert.equal(control.ownerOf('p1').owner, 'phone', '자동 답 · 포인터 지나가기는 주인을 바꾸지 않는다')
    control.macInput('p1', 'l')
    await waitFor(() => env.events('pane.owner').length === 2, '맥으로')
    assert.deepEqual(env.events('pane.owner')[1], { event: 'pane.owner', pane: 'p1', owner: 'mac', mine: false, cols: 130, rows: 44 })
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 130, rows: 44 })
    assert.equal(control.macResize('p1', { cols: 131, rows: 44 }), false)
    // 폰이 다시 입력하면 다시 폰 크기(열 때 보낸 크기를 기억)
    await env.ask('pane.input', { pane: 'p1', data: 'y' })
    await waitFor(() => env.events('pane.owner').length === 3, '다시 폰')
    assert.deepEqual(env.events('pane.owner')[2], { event: 'pane.owner', pane: 'p1', owner: 'phone', mine: true, cols: 50, rows: 30 })
    // 폰 쪽 자동 답은 가져가지 않는다
    control.macInput('p1', 'z')
    await waitFor(() => env.events('pane.owner').length === 4, '맥으로 한 번 더')
    await env.ask('pane.input', { pane: 'p1', data: '\x1b[1;1R' })
    assert.equal(control.ownerOf('p1').owner, 'mac')
  } finally {
    await env.cleanup()
  }
})

test('pane.close · 연결 끊김(stop) — 가진 pane 을 맥 크기로 되돌린다(이 폰에 알리지 않음) · pane.input 크기로도 가져간다', async () => {
  const { control, took } = sharedControl()
  const env = await setup({ control })
  try {
    await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    await waitFor(() => env.events('pane.owner').length === 1, '가져감')
    await env.ask('pane.close', { pane: 'p1' })
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 120, rows: 40 })
    assert.equal(control.ownerOf('p1').owner, 'mac')
    assert.equal(env.events('pane.owner').length, 1, '닫은 폰에는 알리지 않는다')
    // 열지 않고 입력만 크기와 함께 — 지금 크기(state)를 돌려줄 크기로
    await env.ask('pane.input', { pane: 'p2', data: 'a', cols: 40, rows: 20 })
    assert.deepEqual(resizes(env).at(-1), { pane: 'p2', cols: 40, rows: 20 })
    assert.deepEqual(took, ['p1', 'p2'])
    await env.bridge.stop()
    assert.deepEqual(resizes(env).at(-1), { pane: 'p2', cols: 80, rows: 24 })
    assert.equal(control.ownerOf('p2').owner, 'mac')
  } finally {
    await env.cleanup()
  }
})

const heldPanes = (control) => ['p1', 'p2'].filter((pane) => control.ownerOf(pane).owner === 'phone')
// 폰 앱이 뒤로 감 · 돌아옴(setAway) — 연결과 암호 세션은 그대로 두고 보내기만 멈춘다
test('setAway — 뒤에 있는 동안 아무것도 안 보내고 맥 크기로 · 돌아오면 모아 둔 답 → changed 한 번 → pane.resync → pane.owner(다시 폰 크기)', async () => {
  const { control } = sharedControl()
  const env = await setup({ control })
  try {
    await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    await env.ask('pane.open', { pane: 'p2' })
    await waitFor(() => control.ownerOf('p1').owner === 'phone' && env.events('pane.owner').length === 1, '폰이 가져감')
    env.bridge.setAway(true)
    await waitFor(() => control.ownerOf('p1').owner === 'mac', '맥 크기로')
    await waitFor(() => env.daemon.state.sizes.p1.cols === 120, '데몬 크기')
    const before = env.phone.received.length
    env.daemon.emit({ event: 'data', pane: 'p1', data: '뒤에서 나온 출력' })
    env.bridge.changed(['work'])
    env.bridge.changed(['usage', 'work'])
    env.phone.send({ id: 'late', op: 'pane.size', args: { pane: 'p1', cols: 52, rows: 31, take: true } })
    await sleep(150)
    assert.equal(env.phone.received.length, before, '뒤에 있는 폰에는 보내지 않는다')
    assert.equal(control.ownerOf('p1').owner, 'mac', '뒤에 있는 폰은 크기를 가져가지 않는다')
    env.daemon.state.snapshots.p1 = 'P1-새 화면'
    env.bridge.setAway(false)
    await waitFor(() => control.ownerOf('p1').owner === 'phone' && env.phone.received.slice(before).filter((message) => message.event === 'pane.owner').length === 2, '돌아옴')
    const after = env.phone.received.slice(before)
    assert.deepEqual(after.map((message) => message.event || message.id), ['late', 'changed', 'pane.resync', 'pane.resync', 'pane.owner', 'pane.owner'])
    assert.deepEqual(after[1].parts, ['work', 'usage'])
    assert.deepEqual(after[2], { event: 'pane.resync', pane: 'p1', snapshot: 'P1-새 화면', cols: 120, rows: 40 })
    const owners = after.slice(4).sort((left, right) => left.pane.localeCompare(right.pane))
    assert.deepEqual(owners[0], { event: 'pane.owner', pane: 'p1', owner: 'phone', mine: true, cols: 52, rows: 31 })
    assert.deepEqual(owners[1], { event: 'pane.owner', pane: 'p2', owner: 'mac', mine: false, cols: 80, rows: 24 })
    // 출력은 다시 흐른다
    env.daemon.emit({ event: 'data', pane: 'p1', data: '이어서' })
    await waitFor(() => env.events('pane.data').some((message) => message.panes.p1 === '이어서'), '다시 흐름')
    assert.equal(env.events('pane.data').some((message) => JSON.stringify(message).includes('뒤에서 나온 출력')), false)
  } finally {
    await env.cleanup()
  }
})

test('setAway — 뒤에 있을 때 끝난 pane · 입력 허용이 꺼진 pane 은 다시 가져가지 않는다 · 빠르게 오가도 마지막 상태로 · 뒤에서 stop 해도 맥 크기', async () => {
  const { control } = sharedControl()
  const env = await setup({ control })
  try {
    await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    await env.ask('pane.open', { pane: 'p2', cols: 40, rows: 20 })
    await waitFor(() => heldPanes(control).length === 2, '둘 다 폰')
    env.bridge.setAway(true)
    await waitFor(() => heldPanes(control).length === 0, '둘 다 맥')
    env.daemon.emit({ event: 'exit', pane: 'p2' })
    await waitFor(() => !env.bridge.openPanes().includes('p2'), 'p2 끝남')
    env.flags.input = false
    env.bridge.setAway(false)
    await waitFor(() => env.events('pane.resync').length === 1, '새 스냅숏')
    await sleep(50)
    assert.deepEqual(heldPanes(control), [])
    env.flags.input = true
    await env.ask('pane.size', { pane: 'p1', cols: 50, rows: 30, take: true })
    for (const away of [true, false, true, false, true]) env.bridge.setAway(away)
    await sleep(80)
    assert.deepEqual(heldPanes(control), [], '마지막은 뒤')
    env.bridge.setAway(false)
    await waitFor(() => heldPanes(control).length === 1, '다시 폰')
    env.bridge.setAway(true)
    await env.bridge.stop()
    assert.deepEqual(heldPanes(control), [])
    assert.deepEqual(env.daemon.state.sizes.p1, { cols: 120, rows: 40 })
  } finally {
    await env.cleanup()
  }
})

test('setAway — 돌아오기 · 되돌리기 도중에 또 오가도 폰이 믿는 주인이 실제와 같다', async () => {
  const { control } = sharedControl()
  const env = await setup({ control })
  try {
    await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    await env.ask('pane.open', { pane: 'p2', cols: 40, rows: 20 })
    await waitFor(() => env.events('pane.owner').length === 2, '둘 다 폰')
    env.bridge.setAway(true)
    await waitFor(() => env.daemon.state.sizes.p1.cols === 120 && env.daemon.state.sizes.p2.cols === 80, '둘 다 맥 크기')
    await sleep(30)
    env.daemon.state.resizeDelayMs = 80
    env.bridge.setAway(false)
    await waitFor(() => heldPanes(control).length === 2, 'p2 를 가져가는 중')
    env.bridge.setAway(true) // p2 의 pane.owner 는 뒤에 있는 동안 나와 버려진다
    await waitFor(() => heldPanes(control).length === 1, 'p1 을 되돌리는 중')
    assert.deepEqual(heldPanes(control), ['p2'])
    const before = env.phone.received.length
    env.bridge.setAway(false) // p2 를 되돌리기 전에 돌아온다
    const lastOwner = (pane) => env.phone.received.slice(before).filter((message) => message.event === 'pane.owner' && message.pane === pane).at(-1)
    await waitFor(() => lastOwner('p1')?.mine && lastOwner('p2')?.mine, '두 pane 의 주인 알림')
    assert.deepEqual(heldPanes(control), ['p1', 'p2'])
    assert.deepEqual(lastOwner('p2'), { event: 'pane.owner', pane: 'p2', owner: 'phone', mine: true, cols: 40, rows: 20 })
  } finally {
    await env.cleanup()
  }
})

test('입력 허용이 꺼져 있으면 열어도 크기를 바꾸지 않는다 · 잘못된 크기는 usage', async () => {
  const env = await setup()
  try {
    env.flags.input = false
    const opened = await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    assert.equal(opened.ok, true)
    await sleep(30)
    assert.deepEqual(resizes(env), [])
    assert.equal(env.events('pane.owner').length, 0)
    assert.equal((await env.ask('pane.size', { pane: 'p1', cols: 60, rows: 30 })).result.owner, 'mac')
    assert.deepEqual(resizes(env), [])
    env.flags.input = true
    assert.equal((await env.ask('pane.open', { pane: 'p2', cols: 1, rows: 30 })).error.code, 'usage')
    assert.equal((await env.ask('pane.input', { pane: 'p1', data: 'a', cols: 50 })).error.code, 'usage')
    assert.equal((await env.ask('pane.size', { pane: 'p1' })).error.code, 'usage')
  } finally {
    await env.cleanup()
  }
})

test('pane.size — 가진 폰이면 바로 그 크기로 · 아니면 기억만(입력할 때 그 크기로 가져간다)', async () => {
  const env = await setup()
  try {
    await env.ask('pane.open', { pane: 'p1' })
    const kept = await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22 })
    assert.deepEqual(kept.result, { pane: 'p1', owner: 'mac', mine: false })
    assert.deepEqual(resizes(env), [])
    await env.ask('pane.input', { pane: 'p1', data: 'a' })
    assert.deepEqual(resizes(env), [{ pane: 'p1', cols: 44, rows: 22 }])
    const resized = await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 18 })
    assert.deepEqual(resized.result, { pane: 'p1', owner: 'phone', mine: true })
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 44, rows: 18 })
    await waitFor(() => env.events('pane.owner').length === 2, '두 번 알림')
    assert.deepEqual(env.events('pane.owner')[1], { event: 'pane.owner', pane: 'p1', owner: 'phone', mine: true, cols: 44, rows: 18 })
  } finally {
    await env.cleanup()
  }
})

test('포커스로 제어 바꾸기(D9 보완) — pane.size take 는 맥이 가졌어도 바로 폰 크기 · 맥 포커스(macFocus)는 폰이 가진 pane 을 맥 크기로 · 입력 허용 꺼짐 · 틀린 take 는 가져가지 않는다', async () => {
  const { control, took } = sharedControl()
  const env = await setup({ control })
  try {
    await env.ask('pane.open', { pane: 'p1' })
    control.macFocus('p1')
    await sleep(30)
    assert.deepEqual(resizes(env), [], '맥이 가진 pane 의 포커스는 아무것도 안 한다')
    assert.equal((await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22, take: 'yes' })).error.code, 'usage')
    env.flags.input = false
    assert.equal((await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22, take: true })).result.owner, 'mac')
    assert.deepEqual(resizes(env), [])
    env.flags.input = true
    const taken = await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22, take: true })
    assert.deepEqual(taken.result, { pane: 'p1', owner: 'phone', mine: true })
    assert.deepEqual(resizes(env), [{ pane: 'p1', cols: 44, rows: 22 }])
    await waitFor(() => env.events('pane.owner').length === 1, '폰으로')
    assert.deepEqual(took, ['p1'])
    // 맥에서 그 pane 을 누르거나 창이 앞으로 오면 맥 크기로 되찾는다
    control.macFocus('p1')
    await waitFor(() => env.events('pane.owner').length === 2, '맥으로')
    assert.deepEqual(env.events('pane.owner')[1], { event: 'pane.owner', pane: 'p1', owner: 'mac', mine: false, cols: 120, rows: 40 })
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 120, rows: 40 })
    // take 없이 크기만이면 다시 가져가지 않는다 · take 면 다시 가져간다
    assert.equal((await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 20 })).result.owner, 'mac')
    assert.equal((await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 20, take: true })).result.owner, 'phone')
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 44, rows: 20 })
  } finally {
    await env.cleanup()
  }
})

test('가져갈 때 돌려줄 맥 크기는 아는 크기로 — attach · 맥 화면 resize 를 쓰고 데몬 state 를 다시 묻지 않는다', async () => {
  const { control } = sharedControl()
  const env = await setup({ control })
  const states = () => env.daemon.state.ops.filter((entry) => entry.op === 'state').length
  try {
    await env.ask('pane.open', { pane: 'p1' })
    const before = states()
    await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22, take: true })
    assert.equal(states(), before, 'attach 로 안 크기(120×40) — state 안 물음')
    control.macFocus('p1')
    await waitFor(() => resizes(env).length === 2, '맥으로')
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 120, rows: 40 })
    // 맥 화면이 크기를 바꾼 뒤(폰이 안 가졌을 때 데몬에 간 것) 가져가면 그 크기로 돌려준다
    assert.equal(control.macResize('p1', { cols: 100, rows: 30 }), false)
    await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22, take: true })
    control.macFocus('p1')
    await waitFor(() => resizes(env).length === 4, '다시 맥으로')
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 100, rows: 30 })
    assert.equal(states(), before)
  } finally {
    await env.cleanup()
  }
})

test('resize · 주인 바뀜 뒤 잠깐(liveMs)은 묶지 않고 조각마다 바로 · 지나면 다시 묶음(첫 조각만 바로)', async () => {
  const env = await setup({ liveMs: 400, flushMs: 600 })
  try {
    await env.ask('pane.open', { pane: 'p1' })
    await env.ask('pane.size', { pane: 'p1', cols: 44, rows: 22, take: true })
    await waitFor(() => env.events('pane.owner').length === 1, '가져감')
    env.daemon.emit({ event: 'data', pane: 'p1', data: '머리' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: '본 그림' })
    await waitFor(() => env.events('pane.data').length === 2, '둘 다 바로')
    assert.deepEqual(env.events('pane.data').map((message) => message.panes.p1), ['머리', '본 그림'])
    await sleep(450)
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'x' })
    env.daemon.emit({ event: 'data', pane: 'p1', data: 'y' })
    await waitFor(() => env.events('pane.data').length === 3, '첫 조각 바로')
    await sleep(15)
    assert.equal(env.events('pane.data').length, 3, '뒤따르는 것은 묶음')
    await waitFor(() => env.events('pane.data').length === 4, '묶음')
    assert.deepEqual(env.events('pane.data').map((message) => message.panes.p1).slice(2), ['x', 'y'])
  } finally {
    await env.cleanup()
  }
})

test('폰 둘 — 다른 폰이 가져가면 앞 폰에 pane.owner(mine false) · 맥 알림은 맥 → 폰 때만 · 앞 폰이 나가도 그대로', async () => {
  const { control, took } = sharedControl()
  const env = await setup({ control })
  const other = createMemoryTransport()
  const second = createMobileBridge({
    daemonPaths: env.daemonPaths,
    transport: other.bridge,
    control,
    inputAllowed: () => true,
    requests: () => [],
    servers: () => [],
    events: () => [],
    answerRequest: async () => ({ ok: true }),
    approveRequest: async () => ({ ok: true }),
    athenaDir: () => null,
    leadPaneOf: () => null,
    postDecision: async () => ({ status: 200, body: {} }),
    packs: () => ({ current: null, packs: [] }),
    repoSettings: async () => ({ ok: true, repos: [] }),
    setRepo: async () => ({ ok: true }),
    openPack: async () => ({ ok: true }),
    logEvent: () => {},
    flushMs: 40,
  })
  const otherOwner = () => other.phone.received.filter((message) => message.event === 'pane.owner')
  try {
    await env.ask('pane.open', { pane: 'p1', cols: 50, rows: 30 })
    await waitFor(() => env.events('pane.owner').length === 1, '첫 폰')
    other.phone.send({ id: 1, op: 'pane.open', args: { pane: 'p1', cols: 40, rows: 60 } })
    await waitFor(() => otherOwner().length === 1, '둘째 폰')
    assert.deepEqual(otherOwner()[0], { event: 'pane.owner', pane: 'p1', owner: 'phone', mine: true, cols: 40, rows: 60 })
    await waitFor(() => env.events('pane.owner').length === 2, '첫 폰에 알림')
    assert.deepEqual(env.events('pane.owner')[1], { event: 'pane.owner', pane: 'p1', owner: 'phone', mine: false, cols: 40, rows: 60 })
    assert.deepEqual(took, ['p1'], '폰 → 폰은 맥 알림 없음')
    // 가지지 않은 첫 폰이 닫아도 크기는 그대로
    await env.ask('pane.close', { pane: 'p1' })
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 40, rows: 60 })
    // 둘째 폰이 끊기면 맥이 가져갈 때 크기(첫 폰이 가져가기 전)로
    await second.stop()
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 120, rows: 40 })
    assert.equal(control.ownerOf('p1').owner, 'mac')
  } finally {
    await second.stop()
    await env.cleanup()
  }
})

// ── 폰 이미지(pane.image) ──
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-png')])
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jfif')])

test('imageType · decodeImage · imageFileName — 형식은 앞 바이트로만 · base64 만 · 크기 상한 · 이름에 사용자 입력 없음', () => {
  assert.equal(imageType(PNG), 'png')
  assert.equal(imageType(JPG), 'jpg')
  assert.equal(imageType(Buffer.from('GIF89a....')), 'gif')
  assert.equal(imageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')])), 'webp')
  // HEIC(ftypheic) · 글자는 받지 않는다
  assert.equal(imageType(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic')])), null)
  assert.equal(imageType(Buffer.from('<svg')), null)
  assert.ok(decodeImage(PNG.toString('base64')).equals(PNG))
  const code = (fn) => {
    try {
      fn()
    } catch (error) {
      return error.code
    }
    return null
  }
  assert.equal(code(() => decodeImage('')), 'usage')
  assert.equal(code(() => decodeImage('data:image/png;base64,AAAA')), 'usage')
  assert.equal(code(() => decodeImage('AAA')), 'usage')
  assert.equal(code(() => decodeImage('A'.repeat(Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 4))), 'too-large')
  assert.equal(decodeImage(Buffer.alloc(IMAGE_MAX_BYTES).toString('base64')).length, IMAGE_MAX_BYTES)
  const at = new Date(2026, 10, 12, 9, 5, 7).getTime()
  assert.match(imageFileName(at, 'png'), /^athena-img-20261112-090507-[0-9a-f]{8}\.png$/)
  assert.notEqual(imageFileName(at, 'png'), imageFileName(at, 'png'))
})

test('pane.image — 임시 폴더(0700)에 0600 으로 저장 · 경로 + 공백을 엔터 없이 입력 · 기록은 크기 · 형식만 · 하루 지난 그림은 다음 저장 때 지운다', async () => {
  const images = path.join(workDir(), 'imgs')
  const env = await setup({ imageDir: () => images })
  try {
    fs.mkdirSync(images, { recursive: true, mode: 0o755 })
    const old = path.join(images, 'athena-img-20261110-010101-0123abcd.png')
    const other = path.join(images, 'note.png')
    fs.writeFileSync(old, 'x')
    fs.writeFileSync(other, 'x')
    const past = (Date.now() - IMAGE_KEEP_MS - 60_000) / 1000
    fs.utimesSync(old, past, past)
    fs.utimesSync(other, past, past)
    const reply = await env.ask('pane.image', { pane: 'p1', data: PNG.toString('base64'), name: '../../etc/passwd' })
    assert.equal(reply.ok, true, JSON.stringify(reply))
    const saved = reply.result.path
    assert.equal(path.dirname(saved), images)
    assert.match(path.basename(saved), /^athena-img-\d{8}-\d{6}-[0-9a-f]{8}\.png$/)
    assert.deepEqual({ type: reply.result.type, bytes: reply.result.bytes }, { type: 'png', bytes: PNG.length })
    assert.ok(fs.readFileSync(saved).equals(PNG))
    assert.equal(fs.statSync(saved).mode & 0o777, 0o600)
    assert.equal(fs.statSync(images).mode & 0o777, 0o700)
    const input = env.daemon.state.ops.find((entry) => entry.op === 'input')
    assert.deepEqual(input.args, { pane: 'p1', data: `${saved} ` })
    assert.ok(!/[\r\n]/.test(input.args.data))
    assert.deepEqual(env.logged, [{ type: 'mobile.image', fields: { by: 'mobile', pane: 'p1', bytes: PNG.length, type: 'png' } }])
    assert.ok(!fs.existsSync(old), '하루 지난 우리 그림은 지운다')
    assert.ok(fs.existsSync(other), '우리 이름이 아닌 파일은 둔다')
  } finally {
    await env.cleanup()
    fs.rmSync(path.dirname(images), { recursive: true, force: true })
  }
})

test('pane.image — 입력 허용 꺼짐 · 모르는 형식 · 없는 pane 은 거절하고 파일 · 입력을 남기지 않는다 · 크기를 보내면 폰 크기로 가져간다', async () => {
  const images = path.join(workDir(), 'imgs')
  const { control, took } = sharedControl()
  const env = await setup({ imageDir: () => images, control })
  try {
    env.flags.input = false
    assert.equal((await env.ask('pane.image', { pane: 'p1', data: PNG.toString('base64') })).error.code, 'input-off')
    env.flags.input = true
    assert.equal((await env.ask('pane.image', { pane: 'p1', data: Buffer.from('heic?').toString('base64') })).error.code, 'unsupported-type')
    assert.equal((await env.ask('pane.image', { pane: 'nope', data: PNG.toString('base64') })).error.code, 'not_found')
    assert.equal((await env.ask('pane.image', { pane: 'p1', data: PNG.toString('base64'), cols: 1, rows: 5 })).error.code, 'usage')
    assert.ok(!fs.existsSync(images) || fs.readdirSync(images).length === 0)
    assert.equal(env.daemon.state.ops.filter((entry) => entry.op === 'input').length, 0)
    const reply = await env.ask('pane.image', { pane: 'p1', data: JPG.toString('base64'), cols: 50, rows: 30 })
    assert.equal(reply.result.type, 'jpg')
    assert.match(reply.result.path, /\.jpg$/)
    assert.deepEqual(resizes(env).at(-1), { pane: 'p1', cols: 50, rows: 30 })
    assert.deepEqual(took, ['p1'])
    // paste: true — 붙여넣기 표시로 감싼다(Claude Code 가 첨부로 바꾸는 길) · 공백 없음 · 틀린 값은 usage
    assert.equal((await env.ask('pane.image', { pane: 'p1', data: PNG.toString('base64'), paste: 'yes' })).error.code, 'usage')
    const pasted = await env.ask('pane.image', { pane: 'p1', data: PNG.toString('base64'), paste: true })
    const inputs = env.daemon.state.ops.filter((entry) => entry.op === 'input')
    assert.deepEqual(inputs.at(-1).args, { pane: 'p1', data: `\x1b[200~${pasted.result.path}\x1b[201~` })
  } finally {
    await env.cleanup()
    fs.rmSync(path.dirname(images), { recursive: true, force: true })
  }
})

test('saveImage — 폴더가 링크면 쓰지 않는다', async () => {
  const dir = workDir()
  try {
    const real = path.join(dir, 'real')
    fs.mkdirSync(real)
    const link = path.join(dir, 'link')
    fs.symlinkSync(real, link)
    await assert.rejects(saveImage(link, PNG, 'png', Date.now()), (error) => error.code === 'internal')
    assert.equal(fs.readdirSync(real).length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 폰 스페이스 · 팩 · 레포 이미지(계획서 20261114 5절) ──
// 진짜 그림 머리(iconMime 이 12바이트 이상을 본다)
const ICON_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png-그림-하나')])
const ICON_JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-그림-둘-길게')])

test('macSpaces — 맥 사이드바 순서(아테나 → 작업 공간 → pane 없는 레포 → 서버) · 앞 창 본체 것만 · 레포 이름이 같을 때만 이름 · 이미지', () => {
  const dir = workDir()
  try {
    const body = fs.realpathSync(dir)
    const state = {
      workspaces: [
        { id: 'w1', label: 'web', cwd: `${body}/repos/web`, body },
        { id: 'w2', label: 'novum-ops', cwd: body, body },
        { id: 'w3', label: 'athena', cwd: body, body },
        { id: 'w4', label: 'globex-api', cwd: '/b/globex', body: '/b/globex' },
        { id: 'w5', label: '셸', cwd: '/tmp', body: null },
        { id: 'w6', label: 'ssh-novum', cwd: body, body },
      ],
    }
    const repos = [
      { name: 'api', displayName: '백엔드', icon: 'tok-api' },
      { name: 'web', displayName: null, icon: 'tok-web' },
      { name: 'athena', displayName: '같은 이름', icon: 'tok-x' },
    ]
    assert.deepEqual(macSpaces(state, dir, repos, ['novum'], 'tok-athena'), [
      // 아테나 작업 공간 — 맥 사이드바처럼 이름 athena · 아테나 로고(같은 이름 레포의 이름 · 이미지는 쓰지 않는다)
      { workspace: 'athena', repo: null, displayName: 'athena', icon: 'tok-athena' },
      { workspace: 'web', repo: 'web', displayName: null, icon: 'tok-web' },
      { workspace: '셸', repo: null, displayName: null, icon: null },
      { workspace: 'api', repo: 'api', displayName: '백엔드', icon: 'tok-api' },
      { workspace: 'novum-ops', repo: null, displayName: null, icon: null },
      { workspace: 'ssh-novum', repo: null, displayName: null, icon: null },
    ])
    assert.deepEqual(macSpaces(state, null, repos, []), [], '앞 창이 없으면 빈 목록')
    assert.deepEqual(macSpaces(state, dir, repos, ['novum'])[0], { workspace: 'athena', repo: null, displayName: 'athena', icon: null }, '로고 토큰을 못 구하면 icon null')
    // 옛 버그로 폴더 이름이 붙은 아테나 작업 공간도 보이는 이름은 athena(맥 workspaceName · displayLabel)
    const old = { workspaces: [{ id: 'w1', label: path.basename(body), cwd: body, body }] }
    assert.deepEqual(macSpaces(old, dir, [], [], 'tok-athena'), [{ workspace: path.basename(body), repo: null, displayName: 'athena', icon: 'tok-athena' }])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('이미지 토큰 — 내용 해시 · 같은 내용이면 같고 바뀌면 바뀐다 · 1MiB 넘음 · 그림 아님 · 없는 파일은 null · 내준 토큰만 읽는다', async () => {
  const dir = workDir()
  try {
    const tokens = createIconTokens()
    const file = path.join(dir, 'web.png')
    fs.writeFileSync(file, ICON_PNG)
    const first = await tokens.tokenOf(file)
    assert.equal(first, iconToken(ICON_PNG))
    assert.match(first, /^[0-9a-f]{32}$/)
    assert.equal(await tokens.tokenOf(file), first, '같은 파일은 같은 토큰')
    const copy = path.join(dir, 'copy.png')
    fs.writeFileSync(copy, ICON_PNG)
    assert.equal(await tokens.tokenOf(copy), first, '경로가 달라도 같은 내용이면 같은 토큰')
    assert.deepEqual(await tokens.read(first), { token: first, mime: 'image/png', data: ICON_PNG.toString('base64') })

    fs.writeFileSync(file, ICON_JPG)
    fs.utimesSync(file, new Date(), new Date(Date.now() + 5000))
    const second = await tokens.tokenOf(file)
    assert.notEqual(second, first, '그림이 바뀌면 토큰이 바뀐다')
    assert.equal((await tokens.read(second)).mime, 'image/jpeg')

    const big = path.join(dir, 'big.png')
    fs.writeFileSync(big, Buffer.concat([ICON_PNG, Buffer.alloc(1024 * 1024)]))
    assert.equal(await tokens.tokenOf(big), null, '1MiB 넘음')
    const svg = path.join(dir, 'x.webp')
    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"/>')
    assert.equal(await tokens.tokenOf(svg), null, '그림 머리가 아님')
    assert.equal(await tokens.tokenOf(path.join(dir, 'none.png')), null)
    assert.equal(await tokens.tokenOf(null), null)
    assert.equal(await tokens.read('0'.repeat(32)), null, '내준 적 없는 토큰')
    assert.equal(await createIconTokens().read(second), null, '다른 저장소가 내준 토큰은 모른다')
    fs.rmSync(file)
    assert.equal(await tokens.read(second), null, '그사이 지운 파일')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('이미지 토큰 — 같은 내용의 두 파일 중 뒤에 본 쪽만 바뀌어도 앞 파일 그림을 토큰으로 내준다', async () => {
  const dir = workDir()
  try {
    const tokens = createIconTokens()
    const first = path.join(dir, 'a.png')
    const later = path.join(dir, 'b.png')
    fs.writeFileSync(first, ICON_PNG)
    fs.writeFileSync(later, ICON_PNG)
    const token = await tokens.tokenOf(first)
    assert.equal(await tokens.tokenOf(later), token)
    fs.writeFileSync(later, ICON_JPG)
    fs.utimesSync(later, new Date(), new Date(Date.now() + 5000))
    assert.notEqual(await tokens.tokenOf(later), token)
    assert.equal(await tokens.tokenOf(first), token, '앞 파일은 그대로')
    assert.deepEqual(await tokens.read(token), { token, mime: 'image/png', data: ICON_PNG.toString('base64') })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('snapshot.spaces · 팩 icon · look.icon — pane 없는 레포도 · 이미지는 토큰만(경로 없음) · 토큰으로 그림 · 모르는 토큰 null · 빈 토큰 usage', async () => {
  const dir = workDir()
  const body = fs.realpathSync(dir)
  const repoIcon = path.join(dir, 'web.png')
  const packIcon = path.join(dir, 'globex.jpg')
  fs.writeFileSync(repoIcon, ICON_PNG)
  fs.writeFileSync(packIcon, ICON_JPG)
  const env = await setup({
    athenaDir: () => dir,
    look: async () => ({
      repos: [{ name: 'web', displayName: '웹', iconPath: repoIcon }, { name: 'api', displayName: null, iconPath: null }],
      servers: [],
      packIcons: { acme: null, globex: packIcon },
    }),
  })
  try {
    env.daemon.state.workspaces = [{ id: 'w1', label: 'athena', cwd: body, activeTab: 't1', body }, { id: 'w2', label: 'web', cwd: `${body}/repos/web`, activeTab: 't2', body }]
    const snap = (await env.ask('snapshot')).result
    const webToken = iconToken(ICON_PNG)
    const logoToken = iconToken(fs.readFileSync(ATHENA_LOGO))
    assert.deepEqual(snap.spaces, [
      { workspace: 'athena', repo: null, displayName: 'athena', icon: logoToken },
      { workspace: 'web', repo: 'web', displayName: '웹', icon: webToken },
      { workspace: 'api', repo: 'api', displayName: null, icon: null },
    ])
    assert.deepEqual(snap.otherPacks.map((pack) => [pack.id, pack.icon]), [['globex', iconToken(ICON_JPG)]])
    assert.ok(!JSON.stringify(snap).includes(dir), '경로는 폰에 넘기지 않는다')
    const list = (await env.ask('pack.list')).result
    assert.deepEqual(list.packs.map((pack) => [pack.id, pack.icon]), [['acme', null], ['globex', iconToken(ICON_JPG)]])

    assert.deepEqual((await env.ask('look.icon', { token: webToken })).result, { token: webToken, mime: 'image/png', data: ICON_PNG.toString('base64') })
    // 아테나 로고도 같은 토큰 규칙으로 내려받는다 — 맥 사이드바가 그리는 그 파일(화이트판 180)
    assert.deepEqual((await env.ask('look.icon', { token: logoToken })).result, { token: logoToken, mime: 'image/png', data: fs.readFileSync(ATHENA_LOGO).toString('base64') })
    const unknown = await env.ask('look.icon', { token: 'f'.repeat(32) })
    assert.equal(unknown.ok, true)
    assert.equal(unknown.result, null, '모르는 토큰은 null')
    assert.equal((await env.ask('look.icon', {})).error.code, 'usage')
  } finally {
    await env.cleanup()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  // athenaDir 를 안 넘긴 옛 부르는 쪽 — spaces 는 빈 목록 · snapshot 은 그대로
  const noDir = await setup({ athenaDir: undefined })
  try {
    const reply = await noDir.ask('snapshot')
    assert.equal(reply.ok, true)
    assert.deepEqual(reply.result.spaces, [])
  } finally {
    await noDir.cleanup()
  }
  // 원천이 실패해도 snapshot 은 그대로(빈 목록 · icon null)
  const failing = await setup({ athenaDir: () => '/b/acme', look: async () => { throw new Error('읽기 실패') } })
  try {
    const snap = (await failing.ask('snapshot')).result
    assert.deepEqual(snap.spaces, [{ workspace: 'athena', repo: null, displayName: 'athena', icon: iconToken(fs.readFileSync(ATHENA_LOGO)) }], '아테나 로고는 원천과 따로')
    assert.equal(snap.otherPacks[0].icon, null)
  } finally {
    await failing.cleanup()
  }
})

test('아테나 로고 — 맥 사이드바(ui/spaces.tsx spaceImage)가 아테나 줄에 그리는 파일 · 배포판도 그 폴더를 들고 간다 · 토큰 규칙(png · 1MiB 이하) 안', () => {
  const spaces = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'spaces.tsx'), 'utf8')
  assert.match(spaces, /assets\/logo\/athena-white-\$\{size\}\.png/)
  assert.match(spaces, /spaceImage\([^)]*, 180\)/, '사이드바가 쓰는 크기 중 하나(180)')
  assert.equal(ATHENA_LOGO, path.join(__dirname, '..', 'src', 'renderer', 'assets', 'logo', 'athena-white-180.png'))
  const bytes = fs.readFileSync(ATHENA_LOGO)
  assert.ok(bytes.length <= 1024 * 1024)
  assert.equal(bytes.subarray(1, 4).toString('latin1'), 'PNG')
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'package-mac.js'), 'utf8'), /'src\/renderer\/assets\/logo\/\*\*'/, '배포판 FILES 에 로고 폴더')
})

test('lookSource — 사이드바 packRepos · serverList · 팩 이미지 경로(pack list iconPath) · 앞 창 없음 · 읽기 실패는 빈 값', async () => {
  assert.deepEqual(await lookSource(null), { repos: [], servers: [], packIcons: {} })
  const ctx = {
    packState: { current: { id: 'acme' }, packs: [{ id: 'acme', name: 'acme', iconPath: '/p/acme/icon.png' }, { id: 'globex', name: 'globex', iconPath: 'relative.png' }, { id: 'initech', iconPath: '/p/i.svg' }] },
    packRepos: async () => [{ name: 'web', displayName: '웹', iconPath: '/p/acme/assets/repos/web.png', agent: 'fe' }, { name: 'api', displayName: null, iconPath: null }],
    serverList: async () => [{ name: 'novum', host: '1.2.3.4' }],
  }
  assert.deepEqual(await lookSource(ctx), {
    repos: [{ name: 'web', displayName: '웹', iconPath: '/p/acme/assets/repos/web.png' }, { name: 'api', displayName: null, iconPath: null }],
    servers: ['novum'],
    packIcons: { acme: '/p/acme/icon.png', globex: null, initech: null },
  })
  assert.deepEqual(await lookSource({ packState: {}, packRepos: async () => { throw new Error('x') }, serverList: async () => { throw new Error('y') } }), { repos: [], servers: [], packIcons: {} })
})

test('#339 머지 캐시는 기기 여럿이 같이 본다 — 읽는 중에 들여다본 기기 모두에게 알린다', async () => {
  // 상세 캐시: A 가 읽기를 시작하고 B 가 읽는 중에 들여다봄 → 다 읽히면 둘 다
  let release = () => {}
  const gate = new Promise((resolve) => (release = () => resolve(undefined)))
  const details = createMergeDetails({ athenaDir: () => '/b', run: async () => (await gate, '{"title":"t","headRefName":"b","baseRefName":"dev","additions":1,"deletions":2,"changedFiles":3}') })
  const merges = [{ at: 'x', repo: 'web', pr: 1, branch: null }]
  const told = { a: 0, b: 0 }
  details.peek(merges, () => told.a++)
  details.peek(merges, () => told.b++)
  release()
  await waitFor(() => told.a === 1 && told.b === 1, '상세 — 두 기기 모두')
  // git 머지 캐시: 같은 방식
  let logs = 0
  let open = () => {}
  const logGate = new Promise((resolve) => (open = () => resolve(undefined)))
  const git = createGitMerges({ athenaDir: () => '/b', bases: async () => [{ repo: 'web', base: 'dev' }], run: async (_command, args) => {
    if (args[0] === 'fetch') return ''
    logs++
    await logGate
    return `${'a'.repeat(40)}\t${'b'.repeat(40)}\t2026-11-19T12:30:00Z\tMerge pull request #1 from x/y\n`
  } })
  const gitTold = { a: 0, b: 0 }
  git.peek(() => gitTold.a++)
  git.peek(() => gitTold.b++)
  open()
  await waitFor(() => gitTold.a >= 1 && gitTold.b >= 1, 'git — 두 기기 모두')
  assert.ok(logs >= 1)
})

test('chat.open · chat.close — pane 작업 공간 본체의 기록으로 최근 메시지 · 새 줄은 chat.messages · 기록 없는 pane 과 대화 자리가 없으면 no-chat', async () => {
  const root = workDir()
  const body = path.join(root, 'body')
  const projectsDir = path.join(root, 'projects')
  const session = 'cccccccc-1111-2222-3333-444444444444'
  fs.mkdirSync(path.join(body, '.pack-data', 'state', 'pane-sessions'), { recursive: true })
  fs.writeFileSync(path.join(body, '.pack-data', 'state', 'pane-sessions', 'p1.json'), JSON.stringify({ pane: 'p1', session, cwd: '/w/a', engine: 'claude', at: '2026-12-01T00:00:00Z' }))
  fs.mkdirSync(path.join(projectsDir, '-w-a'), { recursive: true })
  const file = path.join(projectsDir, '-w-a', `${session}.jsonl`)
  fs.writeFileSync(file, JSON.stringify({ type: 'user', timestamp: '2026-12-01T00:00:01Z', message: { content: '안녕\n둘째 줄' } }) + '\n')
  const env = await setup({ chatDirs: { projectsDir, codexSessionsDir: null }, chatThumb: (bytes) => ({ width: bytes.length, height: 1, jpeg: Buffer.from('작게') }) })
  const bare = await setup()
  try {
    env.daemon.state.workspaces[0].body = body
    const opened = await env.ask('chat.open', { pane: 'p1' })
    assert.equal(opened.ok, true)
    assert.deepEqual(opened.result, { pane: 'p1', engine: 'claude', session, messages: [{ id: '0.0', role: 'user', text: '안녕\n둘째 줄', at: '2026-12-01T00:00:01Z' }] })
    fs.appendFileSync(file, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '네' }] } }) + '\n')
    await waitFor(() => env.events('chat.messages').length === 1, 'chat.messages')
    assert.deepEqual(env.events('chat.messages')[0].messages.map((item) => item.text), ['네'])
    // 도구 줄 펼치기 — 연 pane 의 도구 메시지 id 로 명령 · 결과 · 다른 대화 id · 도구가 아닌 줄은 no-tool · 인자 빠지면 usage
    const toolAt = fs.statSync(file).size
    fs.appendFileSync(file, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'gh pr view 234', description: 'PR 234 상태보기' } }] } }) + '\n' + JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'OPEN' }] } }) + '\n')
    await waitFor(() => env.events('chat.messages').length === 2, 'chat.messages — 도구 줄')
    assert.deepEqual(env.events('chat.messages')[1].messages, [{ id: `${toolAt}.0`, role: 'tool', text: 'PR 234 상태보기', at: null, tool: { name: 'Bash', icon: '⚙' } }])
    assert.deepEqual((await env.ask('chat.tool', { pane: 'p1', session, id: `${toolAt}.0` })).result, { pane: 'p1', id: `${toolAt}.0`, command: 'gh pr view 234', result: 'OPEN' })
    assert.equal((await env.ask('chat.tool', { pane: 'p1', session: 'dddddddd-1111-2222-3333-444444444444', id: `${toolAt}.0` })).error.code, 'no-tool')
    assert.equal((await env.ask('chat.tool', { pane: 'p1', session, id: '0.0' })).error.code, 'no-tool')
    assert.equal((await env.ask('chat.tool', { pane: 'p1', session })).error.code, 'usage')
    // 사진 — photos: true 로 연 폰에만 images · photos(줄인 jpeg) · 아니면 글 끝에 장 수
    fs.appendFileSync(file, JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text: '사진' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('원본').toString('base64') } }] } }) + '\n')
    await waitFor(() => env.events('chat.messages').length === 3, 'chat.messages — 사진(장 수)')
    assert.equal(env.events('chat.messages')[2].messages[0].text, '사진\n\n🖼 그림 1장')
    const withPhotos = (await env.ask('chat.open', { pane: 'p1', photos: true })).result.messages.at(-1)
    assert.equal(withPhotos.text, '사진')
    assert.equal(withPhotos.images, 1)
    assert.deepEqual(withPhotos.photos, [{ type: 'jpeg', width: 6, height: 1, data: Buffer.from('작게').toString('base64') }])
    assert.deepEqual((await env.ask('chat.close', { pane: 'p1' })).result, { pane: 'p1' })
    assert.equal((await env.ask('chat.tool', { pane: 'p1', session, id: `${toolAt}.0` })).error.code, 'no-chat')
    // p2 는 codex 인데 기록이 없다 · limit 범위 밖 · 대화 자리를 안 준 브리지
    assert.equal((await env.ask('chat.open', { pane: 'p2' })).error.code, 'no-chat')
    assert.equal((await env.ask('chat.open', { pane: 'p1', limit: 0 })).error.code, 'usage')
    assert.equal((await bare.ask('chat.open', { pane: 'p1' })).error.code, 'no-chat')
  } finally {
    await env.cleanup()
    await bare.cleanup()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
