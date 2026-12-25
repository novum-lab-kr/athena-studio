// 모바일 relay 클라이언트(src/main/mobile-relay.mts) — 진짜 로컬 relay(athena-app `relay/` 의 startRelay)와 가짜 폰으로 끝까지 한 바퀴.
// 로그인 → 연결 요청 → 맥 허용(확인 숫자) → hello → snapshot · pane.open · pane.input 왕복 → 해제 뒤 거절.
// relay 는 고치지 않고 실행만 한다 — 자리는 ATHENA_RELAY_DIR(athena-app 의 relay 폴더 · npm install 된 것). 없으면 이 파일의 relay 시험은 등록하지 않는다(skip 으로 세지 않는다 — Actions 넘기기 검사가 skip 0 을 요구한다).
//   ATHENA_RELAY_DIR=<athena-app>/relay node --test test/mobile-relay.test.js
// 데몬은 가짜(유닉스 소켓)로 — Electron · pty 없이 돈다. 출력 · 로그에 열쇠 · 토큰 · 본문을 찍지 않는다.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const net = require('net')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const protocol = require('../src/lib/protocol')
const mobileCrypto = require('../src/lib/mobile-crypto.mts')
const { BACKOFF_MS, createMobileRelay, loadMacKey, networkAddresses } = require('../src/main/mobile-relay.mts')
const { PushMissed } = require('../src/lib/push-model.mts')
const { createLoginFlow, relayWebBase } = require('../src/main/mobile-login.mts')
const { createMobileBridge } = require('../src/main/mobile-bridge.mts')

const RELAY_DIR = process.env.ATHENA_RELAY_DIR || ''
const relayReady = RELAY_DIR && fs.existsSync(path.join(RELAY_DIR, 'src', 'server.ts')) && fs.existsSync(path.join(RELAY_DIR, 'node_modules', 'ws'))
// relay 가 있을 때만 등록한다 — 없으면 왜 안 도는지 한 줄만 남긴다
const relayTest = relayReady ? test : () => {}
if (!relayReady) console.log('ℹ 로컬 relay 시험 3개는 돌지 않는다 — ATHENA_RELAY_DIR(athena-app relay · npm install 된 것)가 없다')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function waitFor(check, what, limitMs = 5000) {
  const until = Date.now() + limitMs
  while (Date.now() < until) {
    const value = await check()
    if (value) return value
    await sleep(10)
  }
  throw new Error(`${what} 를 기다리다 시간 초과`)
}

// ── 가짜 데몬 — hello · attach · state · pane list · input
function startFakeDaemon(socketPath) {
  const state = { inputs: [], snapshots: { p1: 'P1-화면' }, panes: [{ id: 'p1', label: '아테나', agent: 'claude', agent_status: 'working', cols: 120, rows: 40 }] }
  const daemonState = () => ({ panes: [{ id: 'p1', tab: 't1', cols: 120, rows: 40 }] })
  const sockets = []
  const server = net.createServer((socket) => {
    sockets.push(socket)
    socket.setEncoding('utf8')
    socket.on('data', protocol.createDecoder((message) => {
      let result = {}
      if (message.op === 'hello') result = { protocol: protocol.PROTOCOL, codeVersion: protocol.DAEMON_CODE }
      else if (message.op === 'attach') result = { state: daemonState(), snapshots: state.snapshots }
      else if (message.op === 'state') result = daemonState()
      else if (message.op === 'pane list') result = { panes: state.panes }
      else if (message.op === 'input') state.inputs.push(message.args)
      socket.write(protocol.encode({ id: message.id, ok: true, result }))
    }))
    socket.on('error', () => {})
  })
  return new Promise((resolve) => server.listen(socketPath, () => resolve({ state, close: () => new Promise((done) => { for (const socket of sockets) socket.destroy(); server.close(() => done()) }) })))
}

// ── 가짜 폰 — relay 봉투 · 연결 요청 · hello · 봉인한 안쪽 요청(앱 쪽이 할 일을 그대로)
function createFakePhone(url) {
  const socket = new WebSocket(url)
  const received = []
  const waiting = new Map()
  let nextId = 1
  let cipher = null
  let lastHandshake = null
  const inner = []
  const keys = mobileCrypto.newKeyPair()
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data))
    if (message.event === 'msg') {
      const decoded = mobileCrypto.decodeData(message.data)
      if (decoded && decoded.kind === 'handshake') lastHandshake = decoded.message
      else if (decoded && cipher) {
        const plain = cipher.open(decoded.bytes)
        if (plain !== null) inner.push(JSON.parse(plain))
      }
      return
    }
    if (message.event) return void received.push(message)
    const entry = waiting.get(message.id)
    if (entry) {
      waiting.delete(message.id)
      entry(message)
    }
  }
  const opened = new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  const call = async (op, args) => {
    await opened
    const id = nextId++
    return new Promise((resolve) => {
      waiting.set(id, resolve)
      socket.send(JSON.stringify({ id, op, args }))
    })
  }
  return {
    keys,
    received,
    inner,
    call,
    handshake: () => lastHandshake,
    clearHandshake: () => (lastHandshake = null),
    send: (to, data) => socket.send(JSON.stringify({ op: 'msg', args: { to, data } })),
    // hello 를 보내고 맥 일회 열쇠가 오면 세션 열쇠를 만든다
    async hello(mac, macStatic) {
      const ephemeral = mobileCrypto.newKeyPair()
      lastHandshake = null
      this.send(mac, mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(ephemeral.publicKey)))
      const reply = await waitFor(() => lastHandshake, '맥 hello')
      const macEphemeral = mobileCrypto.helloEphemeral(reply)
      cipher = mobileCrypto.createCipherSession(mobileCrypto.deriveSessionKeys({ role: 'app', staticKey: keys, ephemeralKey: ephemeral, peerStatic: macStatic, peerEphemeral: macEphemeral }))
    },
    // 봉인한 안쪽 요청 하나 → 같은 id 답
    async ask(mac, id, op, args = {}) {
      this.send(mac, cipher.seal(JSON.stringify({ id, op, args })))
      return waitFor(() => inner.find((message) => message.id === id), `${op} 답`)
    },
    close: () => socket.close(),
  }
}

async function startLocalRelay(dataDir) {
  const server = await import(pathToFileURL(path.join(RELAY_DIR, 'src', 'server.ts')).href)
  const { Store } = await import(pathToFileURL(path.join(RELAY_DIR, 'src', 'store.ts')).href)
  return server.startRelay({
    host: '127.0.0.1',
    port: 0,
    devLogin: true,
    verifier: null,
    store: new Store(path.join(dataDir, 'relay.json')),
    log: () => {},
    maxMessageBytes: 4 * 1024 * 1024,
    sessionDays: 30,
    pairRequestMs: 60_000,
    authTimeoutMs: 10_000,
    heartbeatMs: 30_000,
    awayKeepMs: 600_000,
    // 푸시는 이 시험에서 보내지 않는다 — 막힌 주소로
    push: { sendUrl: 'http://127.0.0.1:9/send', receiptsUrl: 'http://127.0.0.1:9/receipts', accessToken: null, perMinute: 100, retryDelaysMs: [], requestTimeoutMs: 2000, dedupMs: 60_000, receiptDelayMs: 60_000, receiptCheckMs: 60_000 },
    maxConnections: 100,
    maxMessagesPerSecond: 50,
    web: { publicUrl: 'http://127.0.0.1', termsUrl: 'https://example.com/terms', privacyUrl: null, apple: null, google: null },
    webLimits: { loginTtlMs: 60_000, codeTtlMs: 60_000, sessionTtlMs: 60_000, maxAttempts: 100, maxSessions: 100 },
  })
}

// 맥 웹 로그인 그대로 — 로그인 흐름(mobile-login)이 연 주소를 "브라우저"가 열고 개발 계정 칸으로 마친다 → 상태 조회가 done → 토큰 교환 → relay.signIn
async function webSignIn(relay, wsUrl, account) {
  const base = relayWebBase(wsUrl)
  const flow = createLoginFlow({
    base,
    fetch: (url, init) => fetch(url, init),
    openBrowser: async (url) => {
      const page = await fetch(url)
      assert.equal(page.status, 200, '로그인 페이지')
      const state = new URL(url).searchParams.get('state')
      const done = await fetch(`${base}/auth/dev/start`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ state, challenge: new URL(url).searchParams.get('challenge'), account }).toString(), redirect: 'manual' })
      assert.ok(done.status < 400, `개발 로그인 ${done.status}`)
    },
    onSignedIn: (result) => relay.signIn(result),
    onFailed: (why) => assert.fail(`로그인 실패 ${why}`),
    deviceName: () => '민창의 MacBook Pro',
    log: () => {},
    pollMs: 30,
  })
  flow.start()
  await waitFor(() => relay.status().connected, '웹 로그인 뒤 relay 붙기')
}

// 앱 쪽 미리 약속(4-7 "인증번호 미리 약속 v1") — pair.key · 약속을 받고 난수를 보낸 뒤 열기를 받아 약속을 확인하고 번호를 만든다
async function phonePair(phone, macId, label) {
  const asked = await phone.call('pair.request', { to: macId, publicKey: mobileCrypto.toBase64Url(phone.keys.publicKey), label })
  assert.equal(asked.ok, true)
  const requestId = asked.result.requestId
  const keyEvent = await waitFor(() => phone.received.find((event) => event.event === 'pair.key' && event.requestId === requestId), 'pair.key')
  const macPublic = mobileCrypto.keyFrom(keyEvent.publicKey)
  const commitEvent = await waitFor(() => phone.received.find((event) => event.event === 'pair.data' && mobileCrypto.decodePairData(event.data)?.kind === 'commit'), '약속')
  const commit = mobileCrypto.decodePairData(commitEvent.data).value
  const appNonce = mobileCrypto.newPairNonce()
  const sent = await phone.call('pair.data', { requestId, data: mobileCrypto.encodePairData({ pc: 'nonce', v: 1, n: mobileCrypto.toBase64(appNonce) }) })
  assert.equal(sent.ok, true)
  const revealEvent = await waitFor(() => phone.received.find((event) => event.event === 'pair.data' && mobileCrypto.decodePairData(event.data)?.kind === 'reveal'), '열기')
  const macNonce = mobileCrypto.decodePairData(revealEvent.data).value
  assert.deepEqual(Buffer.from(mobileCrypto.pairCommit(macPublic, phone.keys.publicKey, macNonce)), Buffer.from(commit), '약속과 열린 난수가 맞다')
  return { requestId, code: mobileCrypto.pairCode(macPublic, phone.keys.publicKey, appNonce, macNonce) }
}

test('맥 열쇠 파일 — 0600 으로 만들고 다시 켜도 같은 열쇠 · 틀린 파일이면 새로', async () => {
  await mobileCrypto.ready()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asd-mobkey-'))
  try {
    const first = loadMacKey(path.join(dir, 'mobile'))
    const file = path.join(dir, 'mobile', 'mac-key.json')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    assert.equal(fs.statSync(path.join(dir, 'mobile')).mode & 0o777, 0o700)
    assert.deepEqual(loadMacKey(path.join(dir, 'mobile')).publicKey, first.publicKey)
    fs.writeFileSync(file, '{"v":1,"privateKey":"AAAA"}')
    assert.notDeepEqual(loadMacKey(path.join(dir, 'mobile')).publicKey, first.publicKey)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

relayTest('로컬 relay — 웹 로그인 → 연결 요청 · 미리 약속 → 허용 → hello → snapshot · pane.open · pane.input → 해제 뒤 거절', { timeout: 30_000 }, async () => {
  const work = fs.mkdtempSync('/tmp/asd-mrel-')
  const stateDir = path.join(work, 'mobile')
  const daemon = await startFakeDaemon(path.join(work, 'd.sock'))
  const relayServer = await startLocalRelay(work)
  const url = `ws://127.0.0.1:${relayServer.port}/ws`
  const lines = []
  const bridges = []
  const asked = []
  const relay = createMobileRelay({
    url,
    dir: stateDir,
    log: (line) => lines.push(line),
    onPairRequest: (request) => asked.push(request),
    createBridge: (transport) => {
      const bridge = createMobileBridge({
        daemonPaths: () => ({ socket: path.join(work, 'd.sock'), log: path.join(work, 'daemon.log'), endpoint: path.join(work, 'endpoint.json') }),
        transport,
        inputAllowed: () => true,
        requests: () => [],
        servers: () => [],
        events: () => [],
        answerRequest: async () => ({ ok: true }),
        leadPaneOf: () => null,
        postDecision: async () => ({ status: 200, body: {} }),
        packs: () => ({ current: null, packs: [] }),
        repoSettings: async () => ({ ok: true, repos: [] }),
        setRepo: async () => ({ ok: true }),
        openPack: async () => ({ ok: true }),
        logEvent: () => {},
        flushMs: 20,
        sizePollMs: 60_000,
      })
      bridges.push(bridge)
      return bridge
    },
  })
  const phone = createFakePhone(url)
  const stranger = createFakePhone(url)
  try {
    await relay.start()
    assert.equal(relay.status().signedIn, false, '토큰이 없으면 붙지 않는다')
    await webSignIn(relay, url, 'tester')
    assert.equal(relay.status().account, 'dev:tester')
    const macId = relay.status().deviceId
    const macStatic = loadMacKey(stateDir).publicKey
    for (const name of ['relay.json', 'mac-key.json']) assert.equal(fs.statSync(path.join(stateDir, name)).mode & 0o777, 0o600, name)

    const login = await phone.call('auth.login', { provider: 'dev', account: 'tester', kind: 'app' })
    assert.equal(login.ok, true)
    const phoneId = login.result.deviceId
    const paired = await phonePair(phone, macId, '시험 폰')
    // 맥은 앱 난수를 받은 뒤에만 번호를 보인다 — 폰과 같은 번호 · 알림 한 번 · 로그에는 번호가 없다
    const pending = await waitFor(() => relay.pending()[0], '맥 쪽 기다리는 요청')
    assert.equal(pending.requestId, paired.requestId)
    assert.equal(pending.code, paired.code)
    assert.equal(pending.label, '시험 폰')
    assert.equal(asked.length, 1)
    assert.ok(!lines.some((line) => line.includes(paired.code)), '맥 로그에 번호가 없다')
    await relay.accept(pending.requestId)
    await waitFor(() => phone.received.find((event) => event.event === 'pair.accepted'), 'pair.accepted')
    assert.deepEqual(relay.peers(), [phoneId])
    assert.deepEqual(relay.devices().map((device) => [device.peer, device.label]), [[phoneId, '시험 폰']])

    await phone.hello(macId, macStatic)
    await waitFor(() => relay.status().sessions.includes(phoneId), '맥 세션')
    const snapshot = await phone.ask(macId, 1, 'snapshot')
    assert.equal(snapshot.ok, true)
    assert.deepEqual(snapshot.result.panes.map((pane) => [pane.id, pane.cols, pane.rows]), [['p1', 120, 40]])
    const opened = await phone.ask(macId, 2, 'pane.open', { pane: 'p1' })
    assert.deepEqual(opened.result, { pane: 'p1', snapshot: 'P1-화면', cols: 120, rows: 40, owner: 'mac', mine: false })
    const typed = await phone.ask(macId, 3, 'pane.input', { pane: 'p1', data: 'ls\r' })
    assert.equal(typed.ok, true)
    await waitFor(() => daemon.state.inputs.length, '데몬 input')
    assert.deepEqual(daemon.state.inputs[0], { pane: 'p1', data: 'ls\r' })

    // 앱이 뒤로 감 → relay 가 연결을 두고(맥이 features 로 알렸다) 맥은 답을 모아 둔다 → 돌아오면 같은 세션으로 이어진다
    assert.deepEqual((await phone.call('app.away', {})).result, { keep: true })
    await waitFor(() => relay.devices().some((device) => device.peer === phoneId && !device.online), '맥이 뒤로 감을 앎')
    assert.deepEqual(relay.status().sessions, [phoneId], '세션은 그대로')
    const late = phone.ask(macId, 30, 'pane.input', { pane: 'p1', data: 'pwd\r' })
    await waitFor(() => daemon.state.inputs.length === 2, '뒤에 있는 동안 닿은 입력')
    await sleep(50)
    assert.ok(!phone.inner.some((message) => message.id === 30), '답은 돌아온 뒤에')
    assert.deepEqual((await phone.call('app.back', {})).result, {})
    assert.equal((await late).ok, true)
    assert.equal((await phone.ask(macId, 31, 'snapshot')).ok, true, '다시 hello 하지 않고 이어진다')
    assert.ok(phone.inner.some((message) => message.event === 'pane.resync' && message.pane === 'p1'), '연 pane 은 최신 화면으로')

    // 망가진 암호문 → 맥이 세션을 버리고 reset · 다시 hello 하면 이어진다
    phone.clearHandshake()
    phone.send(macId, Buffer.alloc(40, 1).toString('base64'))
    assert.deepEqual(await waitFor(() => phone.handshake(), 'reset'), { hs: 'reset', v: 1 })
    await phone.hello(macId, macStatic)
    assert.equal((await phone.ask(macId, 4, 'snapshot')).ok, true)

    // 짝이 아닌 같은 계정 기기 — relay 가 넘기지 않는다(not_paired)
    await stranger.call('auth.login', { provider: 'dev', account: 'tester', kind: 'app' })
    stranger.send(macId, mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(mobileCrypto.newKeyPair().publicKey)))
    const strangerDrop = await waitFor(() => stranger.received.find((event) => event.event === 'msg.dropped'), '짝 아님 msg.dropped')
    assert.equal(strangerDrop.code, 'not_paired')

    // 폰에서 해제 → 맥은 그 기기 세션 · 브리지를 멈추고 열쇠를 버린다 → 그 뒤 메시지는 relay 가 거절
    const removed = await phone.call('pair.remove', { peer: macId })
    assert.equal(removed.ok, true)
    await waitFor(() => relay.peers().length === 0, '맥 쪽 해제')
    assert.deepEqual(relay.status().sessions, [])
    const saved = JSON.parse(fs.readFileSync(path.join(stateDir, 'relay.json'), 'utf8'))
    assert.deepEqual(saved.peers, {})
    phone.send(macId, mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(mobileCrypto.newKeyPair().publicKey)))
    const dropped = await waitFor(() => phone.received.find((event) => event.event === 'msg.dropped'), '해제 뒤 msg.dropped')
    assert.equal(dropped.code, 'not_paired')

    // 로그에 열쇠 · 토큰이 없다(기기 id 만)
    const keyFile = JSON.parse(fs.readFileSync(path.join(stateDir, 'mac-key.json'), 'utf8'))
    for (const secret of [JSON.parse(fs.readFileSync(path.join(stateDir, 'relay.json'), 'utf8')).token, keyFile.privateKey]) assert.ok(!lines.some((line) => line.includes(secret)), '로그에 비밀이 섞이지 않는다')
  } finally {
    phone.close()
    stranger.close()
    await relay.stop()
    for (const bridge of bridges) await bridge.stop()
    await relayServer.close()
    await daemon.close()
    fs.rmSync(work, { recursive: true, force: true })
  }
})

relayTest('로컬 relay — 연결 요청 거두기: 폰이 pair.cancel 하면 허용 창이 닫히고 · 약속 단계를 어기면 맥이 pair.cancel', { timeout: 20_000 }, async () => {
  const work = fs.mkdtempSync('/tmp/asd-mcan-')
  const relayServer = await startLocalRelay(work)
  const url = `ws://127.0.0.1:${relayServer.port}/ws`
  const lines = []
  const relay = createMobileRelay({ url, dir: path.join(work, 'mobile'), log: (line) => lines.push(line), createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }) })
  const phone = createFakePhone(url)
  try {
    await relay.start()
    await webSignIn(relay, url, 'cancel')
    const macId = relay.status().deviceId
    assert.equal((await phone.call('auth.login', { provider: 'dev', account: 'cancel', kind: 'app' })).ok, true)

    // ① 번호가 뜬 뒤 폰이 거둠 → 맥은 pair.cancelled 를 받고 기다리는 요청을 지운다 · 그 뒤 허용은 안 된다
    const first = await phonePair(phone, macId, '폰')
    await waitFor(() => relay.pending()[0], '맥 쪽 요청')
    assert.equal((await phone.call('pair.cancel', { requestId: first.requestId })).ok, true)
    await waitFor(() => relay.pending().length === 0, '폰이 거둔 뒤 맥 창 닫힘')
    await assert.rejects(relay.accept(first.requestId), (error) => error.code === 'not_found')

    // ② 약속을 받은 폰이 난수 대신 다른 것을 보냄 → 맥이 거두고 폰은 pair.cancelled(cancelled) 를 받는다 · 번호는 뜨지 않는다
    const asked = await phone.call('pair.request', { to: macId, publicKey: mobileCrypto.toBase64Url(phone.keys.publicKey), label: '폰' })
    const requestId = asked.result.requestId
    await waitFor(() => phone.received.find((event) => event.event === 'pair.data' && event.requestId === requestId && mobileCrypto.decodePairData(event.data)?.kind === 'commit'), '두 번째 약속')
    assert.equal((await phone.call('pair.data', { requestId, data: mobileCrypto.encodePairData({ pc: 'reveal', v: 1, n: mobileCrypto.toBase64(mobileCrypto.newPairNonce()) }) })).ok, true)
    const cancelled = await waitFor(() => phone.received.find((event) => event.event === 'pair.cancelled' && event.requestId === requestId), '맥이 거둠')
    assert.equal(cancelled.reason, 'cancelled')
    assert.equal(relay.pending().length, 0)
    assert.ok(lines.some((line) => line.includes('bad_pair_data')))
    // 한 요청에 맥이 보낸 pair.data 는 약속 · 열기 2개뿐(relay 한도 4)
    assert.equal(phone.received.filter((event) => event.event === 'pair.data' && event.requestId === first.requestId).length, 2)
  } finally {
    phone.close()
    await relay.stop()
    await relayServer.close()
    fs.rmSync(work, { recursive: true, force: true })
  }
})

relayTest('로컬 relay — 다시 켜면 저장한 토큰으로 resume · 같은 기기 id · 로그아웃은 relay 에서도 토큰을 지운다(auth.logout)', { timeout: 20_000 }, async () => {
  const work = fs.mkdtempSync('/tmp/asd-mres-')
  const relayServer = await startLocalRelay(work)
  const url = `ws://127.0.0.1:${relayServer.port}/ws`
  const options = { url, dir: path.join(work, 'mobile'), log: () => {}, createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }) }
  try {
    const first = createMobileRelay(options)
    await first.start()
    await webSignIn(first, url, 'resume')
    const deviceId = first.status().deviceId
    await first.stop()
    const lines = []
    const second = createMobileRelay({ ...options, log: (line) => lines.push(line), remoteLogout: (call) => call('auth.logout', {}) })
    await second.start()
    await waitFor(() => second.status().connected, 'resume')
    assert.equal(second.status().deviceId, deviceId)
    const oldToken = JSON.parse(fs.readFileSync(path.join(options.dir, 'relay.json'), 'utf8')).token
    // 맥에서 로그아웃 — relay 에 auth.logout(답 뒤 4004) → 토큰을 버리고 다시 켜도 붙지 않는다
    await second.signOut()
    assert.equal(second.status().signedIn, false)
    assert.ok(lines.includes('[mobile-relay] relay 로그아웃 ok'), lines.join(' / '))
    // relay 에서도 지워졌다 — 옛 토큰으로 resume 하면 invalid_token
    const probe = new WebSocket(url)
    await new Promise((resolve, reject) => { probe.onopen = resolve; probe.onerror = reject })
    const answer = new Promise((resolve) => { probe.onmessage = (event) => resolve(JSON.parse(String(event.data))) })
    probe.send(JSON.stringify({ id: 1, op: 'auth.resume', args: { token: oldToken } }))
    assert.equal((await answer).error?.code, 'invalid_token')
    probe.close()
    await second.stop()
    const third = createMobileRelay(options)
    await third.start()
    await sleep(200)
    assert.equal(third.status().connected, false)
    await third.stop()
  } finally {
    await relayServer.close()
    fs.rmSync(work, { recursive: true, force: true })
  }
})

// ── 가짜 relay 소켓 — 맥 로그아웃(remoteLogout · relay 계약 auth.logout {} → {} · 답 뒤 close 4004)만 본다. 로그인 말고는 답하지 않고 받은 op 를 적는다
//   logoutReply: 답(없으면 null) · closeAfter: 답 뒤(또는 답 없이) relay 가 4004 로 끊는지
function fakeRelaySocket({ logoutReply, closeAfter = false }) {
  const seen = { ops: [], closed: [] }
  class FakeSocket {
    constructor() {
      this.readyState = 0
      this.onopen = this.onmessage = this.onclose = this.onerror = null
      setTimeout(() => {
        this.readyState = 1
        if (this.onopen) this.onopen({})
      }, 0)
    }
    send(data) {
      const message = JSON.parse(data)
      seen.ops.push(message.op)
      const reply = (body) => setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ id: message.id, ...body }) }), 0)
      if (message.op === 'auth.resume') reply({ ok: true, result: { deviceId: 'mac-1', account: 'dev:tester' } })
      else if (message.op === 'auth.logout') {
        if (logoutReply) reply(logoutReply)
        if (closeAfter) setTimeout(() => this.relayClose(4004), 5)
      }
    }
    relayClose(code) {
      this.readyState = 3
      if (this.onclose) this.onclose({ code })
    }
    close(code) {
      seen.closed.push(code ?? null)
      this.readyState = 3
      setTimeout(() => this.onclose && this.onclose({ code: code ?? 1000 }), 0)
    }
  }
  return { seen, FakeSocket }
}

async function signedInRelay(work, extra) {
  const dir = path.join(work, 'mobile')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ token: 'tok-시험', deviceId: 'mac-1', account: 'dev:tester', name: null, peers: {} }), { mode: 0o600 })
  const lines = []
  const relay = createMobileRelay({ url: 'ws://127.0.0.1:1/ws', dir, log: (line) => lines.push(line), createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }), heartbeatMs: 60_000, ...extra })
  await relay.start()
  await waitFor(() => relay.status().connected, '가짜 relay 에 붙음')
  return { relay, dir, lines }
}
const savedToken = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8')).token

test('맥 로그아웃 — remoteLogout 이 있으면 relay 에 먼저 보내고 · 답이 와도 실패해도 시간이 넘어도 로컬을 지운다', async () => {
  const cases = [
    { what: '성공 · 답 뒤 4004', logoutReply: { ok: true, result: {} }, closeAfter: true, outcome: 'relay 로그아웃 ok' },
    { what: '답 없이 4004', logoutReply: null, closeAfter: true, outcome: 'relay 로그아웃 ok(4004)' },
    { what: 'relay 오류', logoutReply: { ok: false, error: { code: 'unauthenticated', message: '' } }, outcome: 'relay 로그아웃 실패 code=unauthenticated' },
    { what: '답 없음', logoutReply: null, outcome: 'relay 로그아웃 timeout' },
  ]
  for (const { what, logoutReply, closeAfter, outcome } of cases) {
    const work = fs.mkdtempSync('/tmp/asd-mlo-')
    const { seen, FakeSocket } = fakeRelaySocket({ logoutReply, closeAfter })
    let signedOutEvents = 0
    let calledWhileSignedIn = null
    try {
      const { relay, dir, lines } = await signedInRelay(work, {
        WebSocketImpl: FakeSocket,
        logoutWaitMs: 100,
        onSignedOut: () => signedOutEvents++,
        remoteLogout: (call) => {
          calledWhileSignedIn = relay.status().signedIn && seen.closed.length === 0
          return call('auth.logout', {})
        },
      })
      // 겹쳐 눌러도 relay 에는 한 번
      await Promise.all([relay.signOut(), relay.signOut()])
      assert.equal(calledWhileSignedIn, true, `${what}: 로컬을 지우기 전 · 끊기 전에 불림`)
      assert.equal(seen.ops.filter((op) => op === 'auth.logout').length, 1, what)
      assert.equal(relay.status().signedIn, false, what)
      assert.equal(relay.status().connected, false, what)
      assert.equal(savedToken(dir), null, `${what}: 저장한 토큰 지움`)
      assert.ok(lines.includes(`[mobile-relay] ${outcome}`) || lines.some((line) => line.startsWith(`[mobile-relay] ${outcome} `)), `${what}: ${lines.join(' / ')}`)
      await sleep(30) // 4004 가 뒤에 와도
      assert.equal(signedOutEvents, 0, `${what}: 4004 는 오류 알림(onSignedOut)이 아니다`)
      assert.ok(!lines.some((line) => line.includes('tok-시험')), '로그에 토큰 없음')
      await sleep(30)
      assert.equal(seen.ops.filter((op) => op === 'auth.resume').length, 1, `${what}: 지운 뒤 다시 붙지 않음`)
      await relay.stop()
    } finally {
      fs.rmSync(work, { recursive: true, force: true })
    }
  }
})

test('맥 로그아웃 — 누르지 않았는데 relay 가 4004 로 끊으면 로컬 토큰 · 허용 기기를 지우고 다시 붙지 않는다(오류 알림 없음)', async () => {
  const work = fs.mkdtempSync('/tmp/asd-mlo-')
  try {
    const { seen, FakeSocket } = fakeRelaySocket({ logoutReply: null })
    let socket = null
    class Tracked extends FakeSocket {
      constructor(url) {
        super(url)
        socket = this
      }
    }
    let signedOutEvents = 0
    const peerKey = mobileCrypto.toBase64Url(mobileCrypto.newKeyPair().publicKey)
    const { relay, dir } = await signedInRelay(work, { WebSocketImpl: Tracked, onSignedOut: () => signedOutEvents++ })
    // 허용 기기 하나를 저장해 둔 상태로 — 다시 읽게 relay.json 에 넣고 새로 붙인다
    await relay.stop()
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8'))
    fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ ...saved, peers: { 'app-1': { publicKey: peerKey, addedAt: '', label: '폰', lastSeen: null } } }), { mode: 0o600 })
    const again = createMobileRelay({ url: 'ws://127.0.0.1:1/ws', dir, log: () => {}, WebSocketImpl: Tracked, heartbeatMs: 60_000, backoffMs: [5], onSignedOut: () => signedOutEvents++, createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }) })
    await again.start()
    await waitFor(() => again.status().connected, '다시 붙음')
    assert.equal(again.devices().length, 1)
    socket.relayClose(4004)
    await sleep(50)
    assert.equal(again.status().signedIn, false)
    assert.equal(again.status().connected, false)
    assert.equal(again.devices().length, 0)
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8'))
    assert.equal(after.token, null)
    assert.deepEqual(after.peers, {})
    assert.equal(signedOutEvents, 0, '오류 알림 없음')
    assert.equal(seen.ops.filter((op) => op === 'auth.resume').length, 2, '다시 붙지 않음')
    await again.stop()
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
})

test('맥 로그아웃 — remoteLogout 이 없거나 relay 에 안 붙어 있으면 relay 에는 아무것도 보내지 않고 로컬만 지운다', async () => {
  const work = fs.mkdtempSync('/tmp/asd-mlo-')
  try {
    // 넘기지 않음
    const plain = fakeRelaySocket({ logoutReply: null })
    const { relay, dir } = await signedInRelay(work, { WebSocketImpl: plain.FakeSocket })
    await relay.signOut()
    assert.deepEqual(plain.seen.ops, ['auth.resume'])
    assert.equal(savedToken(dir), null)
    await relay.stop()
    // 붙어 있지 않음 — 시작 전(소켓 없음)
    fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ token: 'tok-시험', deviceId: 'mac-1', account: 'dev:tester', name: null, peers: {} }), { mode: 0o600 })
    let called = false
    const offline = createMobileRelay({ url: 'ws://127.0.0.1:1/ws', dir, log: () => {}, createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }), remoteLogout: async () => { called = true } })
    await offline.signOut()
    assert.equal(called, false)
    assert.equal(offline.status().signedIn, false)
    assert.equal(savedToken(dir), null)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
})

test('모바일 길 문 — 개발판은 허용 relay 주소가 있을 때만 · 배포판은 늘 운영 relay 로(격리 집 없이 진짜 스튜디오 집에서도)', async () => {
  const { mobileDevOptions } = require('../src/main/mobile-dev.mts')
  const studioHome = require('../src/lib/studio-home.js')
  const env = { ATHENA_STUDIO_MOBILE_RELAY: 'ws://127.0.0.1:3131/ws' }
  // 격리 집(ATHENA_STUDIO_HOME) — 상태 폴더는 그 집 아래
  assert.deepEqual(mobileDevOptions({ env, packaged: false, home: '/tmp/iso' }), { url: 'ws://127.0.0.1:3131/ws', base: 'http://127.0.0.1:3131', dir: path.join('/tmp/iso', 'mobile') })
  // 격리 집 없음 — main 이 진짜 스튜디오 집(STUDIO.root)을 넘긴다 · 상태 폴더는 그 아래 mobile/
  const realHome = studioHome.studioLayout({ home: '/Users/someone', override: null, identity: studioHome.appIdentity({ packaged: false }) }).root
  assert.equal(realHome, path.join('/Users/someone', '.athena-studio'))
  assert.deepEqual(mobileDevOptions({ env, packaged: false, home: realHome }), { url: 'ws://127.0.0.1:3131/ws', base: 'http://127.0.0.1:3131', dir: path.join('/Users/someone', '.athena-studio', 'mobile') })
  // 배포판 — env 의 루프백 주소는 무시하고 운영 relay 로(주소가 없어도 켠다)
  const release = (home) => ({ url: 'wss://relay.athena.novum-lab.com/ws', base: 'https://relay.athena.novum-lab.com', dir: path.join(home, 'mobile') })
  assert.deepEqual(mobileDevOptions({ env, packaged: true, home: '/tmp/iso' }), release('/tmp/iso'), '배포판 · 루프백 env 무시')
  assert.deepEqual(mobileDevOptions({ env, packaged: true, home: realHome }), release(realHome), '배포판 · 진짜 집')
  assert.deepEqual(mobileDevOptions({ env: {}, packaged: true, home: realHome }), release(realHome), '배포판 · 주소 없음')
  assert.equal(mobileDevOptions({ env: {}, packaged: true, home: '' }), null, '배포판 · 집 자리 없음')
  assert.equal(mobileDevOptions({ env: {}, packaged: false, home: '/tmp/iso' }), null, '주소 없음')
  assert.equal(mobileDevOptions({ env: {}, packaged: false, home: realHome }), null, '주소 없음 · 진짜 집')
  assert.equal(mobileDevOptions({ env, packaged: false, home: '' }), null, '집 자리 없음')
  for (const relay of ['wss://relay.example.com/ws', 'ws://10.0.0.5:3131/ws', 'http://127.0.0.1:3131/ws', '깨진 주소']) {
    assert.equal(mobileDevOptions({ env: { ...env, ATHENA_STUDIO_MOBILE_RELAY: relay }, packaged: false, home: '/tmp/iso' }), null, relay)
    assert.equal(mobileDevOptions({ env: { ...env, ATHENA_STUDIO_MOBILE_RELAY: relay }, packaged: false, home: realHome }), null, `${relay} · 진짜 집`)
    assert.deepEqual(mobileDevOptions({ env: { ...env, ATHENA_STUDIO_MOBILE_RELAY: relay }, packaged: true, home: realHome }), release(realHome), `${relay} · 배포판은 env 무시`)
  }
})

test('relay 허용 — 루프백 ws 또는 운영 relay 와 칸마다 정확히 같은 것만 · 배포판은 운영 주소로 켠다', () => {
  const { allowedRelay, mobileDevOptions, RELEASE_RELAY } = require('../src/main/mobile-dev.mts')
  assert.equal(RELEASE_RELAY, 'wss://relay.athena.novum-lab.com/ws')
  for (const ok of [RELEASE_RELAY, 'ws://127.0.0.1:3131/ws', 'ws://localhost:3131/ws', 'ws://[::1]:3131/ws']) {
    assert.ok(allowedRelay(ok), ok)
  }
  const rejected = [
    'wss://evil.relay.athena.novum-lab.com/ws', // 하위 도메인
    'wss://relay.athena.novum-lab.com.evil.com/ws', // 뒤에 붙인 닮은 이름
    'wss://relay-athena.novum-lab.com/ws', // 닮은 이름
    'wss://relay.athena.novum-lab.co/ws',
    'wss://relay.athena.novum-lab.com@evil.com/ws', // @ 뒤가 진짜 호스트
    'wss://user:pw@relay.athena.novum-lab.com/ws', // 계정 · 비밀번호
    'wss://relay.athena.novum-lab.com:8443/ws', // 다른 포트
    'wss://relay.athena.novum-lab.com/other', // 다른 경로
    'wss://relay.athena.novum-lab.com/ws/', // 끝 빗금
    'wss://relay.athena.novum-lab.com/', // 경로 없음
    'ws://relay.athena.novum-lab.com/ws', // 평문
    'https://relay.athena.novum-lab.com/ws',
    'wss://relay.athena.novum-lab.com/ws?x=1', // 쿼리
    'wss://relay.athena.novum-lab.com/ws#x', // 조각
    'wss://127.0.0.1:3131/ws', // 루프백은 ws 만
    'ws://10.0.0.5:3131/ws',
    '깨진 주소',
    '',
  ]
  for (const bad of rejected) assert.equal(allowedRelay(bad), null, bad)
  // 기본 포트(443)를 적은 것은 URL 이 지워 운영 주소와 같아진다 — 같은 서버라 허용
  assert.ok(allowedRelay('wss://relay.athena.novum-lab.com:443/ws'))
  const env = { ATHENA_STUDIO_MOBILE_RELAY: RELEASE_RELAY }
  assert.deepEqual(mobileDevOptions({ env, packaged: false, home: '/tmp/iso' }), { url: RELEASE_RELAY, base: 'https://relay.athena.novum-lab.com', dir: path.join('/tmp/iso', 'mobile') })
  assert.deepEqual(mobileDevOptions({ env, packaged: true, home: '/tmp/iso' }), { url: RELEASE_RELAY, base: 'https://relay.athena.novum-lab.com', dir: path.join('/tmp/iso', 'mobile') }, '배포판은 운영 주소')
  // 격리 집 없이 진짜 스튜디오 집에서도 운영 relay 로 켠다
  assert.deepEqual(mobileDevOptions({ env, packaged: false, home: '/Users/someone/.athena-studio' }), { url: RELEASE_RELAY, base: 'https://relay.athena.novum-lab.com', dir: path.join('/Users/someone/.athena-studio', 'mobile') })
  assert.deepEqual(mobileDevOptions({ env, packaged: true, home: '/Users/someone/.athena-studio' }), { url: RELEASE_RELAY, base: 'https://relay.athena.novum-lab.com', dir: path.join('/Users/someone/.athena-studio', 'mobile') }, '배포판 · 진짜 집')
})

test('화면 이름 — 공급자 이름 · 이메일 먼저, 없으면 개발 계정 이름만(apple · google sub 은 안 보인다)', () => {
  const { displayName } = require('../src/main/mobile-dev.mts')
  assert.equal(displayName('민창', 'google:123'), '민창')
  assert.equal(displayName(null, 'dev:tester'), 'tester')
  assert.equal(displayName(null, 'google:123'), null)
  assert.equal(displayName(null, null), null)
})

// relay 서버 없이 — 가짜 relay 소켓(WebSocketImpl)으로 공통 세션(mobile-session.mts)을 쓰는 relay 길과 직접 길용 훅을 본다
test('relay 세션 — hello 답 · 봉인 그대로 · onSessionOpen(lan.info) · broadcast · peerOfKey · pauseSession · 해제 때 onPeersChanged', { timeout: 10_000 }, async () => {
  await mobileCrypto.ready()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asd-mrhook-'))
  const phoneKeys = mobileCrypto.newKeyPair()
  // 로그인한 상태(저장한 토큰)와 허용 기기를 relay.json 저장 형식 그대로 미리 적어 둔다 — 맥은 저장한 토큰으로만 붙는다(auth.resume)
  fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ token: 'fake-token', deviceId: 'dev-mac', account: 'dev:tester', name: null, peers: { 'dev-phone': { publicKey: mobileCrypto.toBase64(phoneKeys.publicKey), addedAt: '2026-11-14T00:00:00.000Z', label: '폰', lastSeen: null } } }))
  const sockets = []
  class FakeRelaySocket {
    constructor() {
      this.readyState = 0
      this.sent = []
      sockets.push(this)
      setTimeout(() => {
        this.readyState = 1
        if (this.onopen) this.onopen({})
      })
    }
    send(data) {
      const message = JSON.parse(data)
      this.sent.push(message)
      if (message.op === 'auth.resume') setTimeout(() => this.onmessage({ data: JSON.stringify({ id: message.id, ok: true, result: { deviceId: 'dev-mac', account: 'dev:tester' } }) }))
    }
    close() {
      this.readyState = 3
    }
  }
  const opened = []
  const stopped = []
  let peersChanged = 0
  const relay = createMobileRelay({
    url: 'ws://127.0.0.1:1/ws',
    dir,
    log: () => {},
    WebSocketImpl: FakeRelaySocket,
    heartbeatMs: 60_000,
    createBridge: (transport, peer) => ({ stop: async () => void stopped.push(peer), openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }),
    onSessionOpen: (peer, send) => {
      opened.push(peer)
      send({ event: 'lan.info', addrs: ['192.168.0.2'], port: 47390, macId: 'dev-mac' })
    },
    onPeersChanged: () => (peersChanged += 1),
  })
  try {
    await relay.start()
    await waitFor(() => relay.status().connected, '가짜 relay 로그인')
    const socket = sockets[0]
    assert.equal(relay.peerOfKey(phoneKeys.publicKey), 'dev-phone')
    assert.equal(relay.peerOfKey(mobileCrypto.newKeyPair().publicKey), null)

    const ephemeral = mobileCrypto.newKeyPair()
    socket.onmessage({ data: JSON.stringify({ event: 'msg', from: 'dev-phone', data: mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(ephemeral.publicKey)) }) })
    relay.broadcast({ event: 'lan.info', addrs: [], port: 47390, macId: 'dev-mac' })
    const toPhone = socket.sent.filter((message) => message.op === 'msg' && message.args.to === 'dev-phone').map((message) => mobileCrypto.decodeData(message.args.data))
    assert.equal(toPhone[0].kind, 'handshake', '첫 글은 맥 hello 답')
    const macStatic = loadMacKey(dir).publicKey
    const cipher = mobileCrypto.createCipherSession(mobileCrypto.deriveSessionKeys({ role: 'app', staticKey: phoneKeys, ephemeralKey: ephemeral, peerStatic: macStatic, peerEphemeral: mobileCrypto.helloEphemeral(toPhone[0].message) }))
    const plain = toPhone.slice(1).map((entry) => JSON.parse(cipher.open(entry.bytes)))
    assert.deepEqual(plain, [
      { event: 'lan.info', addrs: ['192.168.0.2'], port: 47390, macId: 'dev-mac' },
      { event: 'lan.info', addrs: [], port: 47390, macId: 'dev-mac' },
    ])
    assert.deepEqual(opened, ['dev-phone'])
    assert.deepEqual(relay.status().sessions, ['dev-phone'])

    // 직접 길이 붙었다 — relay 세션은 쉬고 그 브리지를 멈춘다. 그 뒤 relay 로 온 암호문에는 reset(앱이 hello 부터)
    relay.pauseSession('dev-phone')
    assert.deepEqual(relay.status().sessions, [])
    assert.deepEqual(stopped, ['dev-phone'])
    // 기기 목록 — relay 세션은 쉬어도 직접 길로 붙은 기기는 online(athena-studio#309)
    assert.equal(relay.devices().find((device) => device.peer === 'dev-phone')?.online, false)
    assert.equal(relay.devices(['dev-phone']).find((device) => device.peer === 'dev-phone')?.online, true)
    socket.sent.length = 0
    socket.onmessage({ data: JSON.stringify({ event: 'msg', from: 'dev-phone', data: Buffer.alloc(40, 1).toString('base64') }) })
    const reset = socket.sent.map((message) => mobileCrypto.decodeData(message.args.data))
    assert.deepEqual(reset.map((entry) => entry.message), [{ hs: 'reset', v: 1 }])

    socket.onmessage({ data: JSON.stringify({ event: 'pair.removed', peer: 'dev-phone' }) })
    assert.equal(peersChanged, 1)
    assert.deepEqual(relay.peers(), [])
  } finally {
    await relay.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 폰 푸시(protocol.md "푸시") — 붙어 있지 않은 허용 기기에만 push.send {to, kind, id, enc?} · 실패는 다시 보내지 않는다 · relay 에 안 붙었으면 안 보낸다
// 푸시 열쇠(push.key)를 받은 기기는 글을 봉인해 enc 에(athena-push v1) · 없는 기기는 enc 없이(relay 고정 문구)
test('relay 푸시 — 세션 · 직접 길로 붙은 기기는 빼고 push.send · 푸시 열쇠가 있으면 enc · 실패 코드만 로그 · 다시 보내지 않음', { timeout: 10_000 }, async () => {
  await mobileCrypto.ready()
  const nodeCrypto = require('node:crypto')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asd-mrpush-'))
  const keyOf = () => mobileCrypto.toBase64(mobileCrypto.newKeyPair().publicKey)
  const phone = mobileCrypto.newKeyPair()
  const peer = (publicKey) => ({ publicKey, addedAt: '2026-11-19T00:00:00.000Z', label: null, lastSeen: null })
  // phone-a 의 푸시 열쇠 쌍(앱이 따로 만든 것 — 세션 열쇠와 다르다)
  const pushPair = nodeCrypto.generateKeyPairSync('x25519')
  const pushPublic = Buffer.from(pushPair.publicKey.export({ format: 'jwk' }).x, 'base64url')
  const openEnc = (enc) => {
    const bytes = Buffer.from(enc, 'base64url')
    const ephemeralPublic = bytes.subarray(1, 33)
    const shared = nodeCrypto.diffieHellman({ privateKey: pushPair.privateKey, publicKey: nodeCrypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: ephemeralPublic.toString('base64url') }, format: 'jwk' }) })
    const key = Buffer.from(nodeCrypto.hkdfSync('sha256', shared, Buffer.concat([ephemeralPublic, pushPublic]), 'athena-push v1', 32))
    const decipher = nodeCrypto.createDecipheriv('chacha20-poly1305', key, bytes.subarray(33, 45), { authTagLength: 16 })
    decipher.setAAD(Buffer.from('athena-push v1'))
    decipher.setAuthTag(bytes.subarray(bytes.length - 16))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(45, bytes.length - 16)), decipher.final()]).toString('utf8'))
  }
  fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ token: 'fake-token', deviceId: 'dev-mac', account: 'dev:tester', name: null, peers: { 'phone-a': peer(mobileCrypto.toBase64(phone.publicKey)), 'phone-b': peer(keyOf()), 'phone-c': peer(keyOf()) } }))
  const sockets = []
  class FakeRelaySocket {
    constructor() {
      this.readyState = 0
      this.sent = []
      sockets.push(this)
      setTimeout(() => {
        this.readyState = 1
        if (this.onopen) this.onopen({})
      })
    }
    send(data) {
      const message = JSON.parse(data)
      this.sent.push(message)
      const reply = (body) => setTimeout(() => this.onmessage({ data: JSON.stringify({ id: message.id, ...body }) }))
      if (message.op === 'auth.resume') reply({ ok: true, result: { deviceId: 'dev-mac', account: 'dev:tester' } })
      if (message.op === 'push.send') reply(message.args.to === 'phone-c' ? { ok: false, error: { code: 'no_push_token', message: '' } } : { ok: true, result: {} })
    }
    close() {
      this.readyState = 3
    }
  }
  const lines = []
  const options = { url: 'ws://127.0.0.1:1/ws', dir, WebSocketImpl: FakeRelaySocket, heartbeatMs: 60_000, backoffMs: [60_000], createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }) }
  const relay = createMobileRelay({ ...options, log: (line) => lines.push(line) })
  const asked = { kind: 'request', id: 'evt-request-0000000001', title: 'athena-studio-fe · 확인 요청', body: '배포해도 될까요? 비밀-본문' }
  const done = { kind: 'done', id: 'evt-done-00000000000001', title: 'athena-studio-fe · 일 끝남', body: 'athena-studio-fe · feat/x', pane: 'p7' }
  let again = null
  try {
    // relay 에 안 붙었으면 보내지 않는다(쌓아 두지도 않는다)
    await relay.push(done)
    assert.ok(lines.some((line) => line.includes('푸시 안 보냄 kind=done 까닭=offline')))
    await relay.start()
    await waitFor(() => relay.status().connected, '가짜 relay 로그인')
    const socket = sockets[0]
    // phone-a 는 relay 세션이 열렸다(hello) — 붙어 있다
    socket.onmessage({ data: JSON.stringify({ event: 'msg', from: 'phone-a', data: mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(mobileCrypto.newKeyPair().publicKey)) }) })
    assert.deepEqual(relay.status().sessions, ['phone-a'])
    // 푸시 열쇠 — 허용한 기기 · 32B 만 받는다(모르는 기기 · 틀린 모양은 버린다) · relay.json 에 남는다
    assert.equal(relay.setPushKey('phone-x', pushPublic.toString('base64')), false)
    assert.equal(relay.setPushKey('phone-a', 'AAAA'), false)
    assert.equal(relay.setPushKey('phone-a', undefined), false)
    assert.equal(relay.setPushKey('phone-a', pushPublic.toString('base64')), true)
    assert.equal(relay.setPushKey('phone-a', pushPublic.toString('base64url')), true, '같은 열쇠를 다시 — base64url 도 받는다')
    assert.equal(lines.filter((line) => line === '[mobile-relay] 푸시 열쇠 받음 peer=phone-a').length, 1, '바뀌었을 때만 쓴다')
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8')).peers['phone-a'].pushKey, pushPublic.toString('base64'))
    // phone-b 는 직접 길로 붙었다(busy) → phone-c 에만 · 푸시 열쇠가 없는 기기는 enc 없이
    await relay.push(asked, ['phone-b'])
    const pushes = () => socket.sent.filter((message) => message.op === 'push.send').map((message) => message.args)
    assert.deepEqual(pushes(), [{ to: 'phone-c', kind: 'request', id: asked.id }])
    assert.ok(lines.some((line) => line === `[mobile-relay] 푸시 실패 peer=phone-c kind=request id=${asked.id} plain:no_key code=no_push_token`))
    // 빠짐 → 끊김 → 그 기기에만 한 번: phone-b 의 직접 길이 닫혔다 — 빠졌던 것을 phone-b 에만 다시 보낸다(mobile-dev 가 PushMissed 로 고른 것)
    const missed = new PushMissed()
    missed.note(['phone-b'], asked, 1000)
    for (const event of missed.take('phone-b', 2000, null)) await relay.resend('phone-b', event)
    for (const event of missed.take('phone-b', 3000, null)) await relay.resend('phone-b', event)
    assert.deepEqual(pushes().slice(1), [{ to: 'phone-b', kind: 'request', id: asked.id }])
    assert.ok(lines.includes(`[mobile-relay] 푸시 다시 보냄 peer=phone-b kind=request id=${asked.id} plain:no_key`))
    // relay 세션으로 붙어 있는 기기(phone-a) · 허용 목록에 없는 기기에는 다시 보내지 않는다 · 실패는 코드만
    await relay.resend('phone-a', asked)
    await relay.resend('phone-x', asked)
    assert.equal(pushes().length, 2)
    await relay.resend('phone-c', asked)
    assert.ok(lines.includes(`[mobile-relay] 푸시 다시 보냄 실패 peer=phone-c kind=request id=${asked.id} plain:no_key code=no_push_token`))
    // 폰이 꺼지면(peer.offline) 맥 relay 연결은 그대로 — 그 기기에도 보낸다 · 실패한 것을 다시 보내지 않는다
    socket.onmessage({ data: JSON.stringify({ event: 'peer.offline', peer: 'phone-a' }) })
    assert.equal(relay.status().connected, true)
    await relay.push(done)
    const [toA, toB, toC] = pushes().slice(3)
    assert.deepEqual([toB, toC], [{ to: 'phone-b', kind: 'done', id: done.id }, { to: 'phone-c', kind: 'done', id: done.id }])
    // 푸시 열쇠가 있는 phone-a 는 enc — relay 계약 모양(base64url · 2048자 안) · 폰 열쇠로 풀면 글
    assert.deepEqual(Object.keys(toA).sort(), ['enc', 'id', 'kind', 'to'])
    assert.deepEqual([toA.to, toA.kind, toA.id], ['phone-a', 'done', done.id])
    assert.match(toA.enc, /^[A-Za-z0-9_-]{1,2048}$/)
    assert.deepEqual(openEnc(toA.enc), { t: done.title, b: done.body, k: 'done', p: 'p7' })
    assert.ok(lines.includes(`[mobile-relay] 푸시 보냄 peer=phone-a kind=done id=${done.id} enc`))
    // 로그에 토큰 · 알림 글 · enc · 푸시 열쇠가 없다
    await relay.push(asked)
    const text = lines.join('\n')
    for (const secret of ['fake-token', '비밀-본문', asked.title, done.body, toA.enc, pushPublic.toString('base64')]) assert.ok(!text.includes(secret))
    // 다시 켜도 푸시 열쇠가 남는다 — 모양이 틀린 것은 읽을 때 버린다
    await relay.stop()
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'relay.json'), 'utf8'))
    saved.peers['phone-b'].pushKey = 'not-a-key'
    // phone-c 는 모양(32B)은 맞지만 봉인할 수 없는 열쇠(낮은 차수 점) — enc 없이 보내고 로그에 까닭을 가른다
    saved.peers['phone-c'].pushKey = Buffer.alloc(32).toString('base64')
    fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify(saved))
    const againLines = []
    again = createMobileRelay({ ...options, log: (line) => againLines.push(line) })
    await again.start()
    await waitFor(() => again.status().connected, '다시 켠 relay 로그인')
    await again.push(done)
    const later = sockets[sockets.length - 1].sent.filter((message) => message.op === 'push.send').map((message) => message.args)
    assert.deepEqual(later.map((args) => [args.to, typeof args.enc]), [['phone-a', 'string'], ['phone-b', 'undefined'], ['phone-c', 'undefined']])
    assert.deepEqual(openEnc(later[0].enc), { t: done.title, b: done.body, k: 'done', p: 'p7' })
    assert.ok(againLines.includes(`[mobile-relay] 푸시 보냄 peer=phone-b kind=done id=${done.id} plain:no_key`))
    assert.ok(againLines.includes(`[mobile-relay] 푸시 실패 peer=phone-c kind=done id=${done.id} plain:seal_failed code=no_push_token`))
  } finally {
    await relay.stop()
    if (again) await again.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 뒤로 간 폰(protocol.md "뒤로 간 앱") — relay 가 연결을 두고 peer.away · peer.back 으로 알린다. 세션 · 브리지는 그대로 두고 푸시 대상으로 친다
test('relay 뒤로 간 폰 — features · 세션 유지 · 기기별 기억 · 푸시 대상 · lan.info 는 돌아온 뒤 마지막 것만 · 끊기면 지움', { timeout: 10_000 }, async () => {
  await mobileCrypto.ready()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asd-mraway-'))
  const phoneKeys = mobileCrypto.newKeyPair()
  fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ token: 'fake-token', deviceId: 'dev-mac', account: 'dev:tester', name: null, peers: { 'dev-phone': { publicKey: mobileCrypto.toBase64(phoneKeys.publicKey), addedAt: '2026-12-24T00:00:00.000Z', label: null, lastSeen: null } } }))
  const sockets = []
  class FakeRelaySocket {
    constructor() {
      this.readyState = 0
      this.sent = []
      sockets.push(this)
      setTimeout(() => {
        this.readyState = 1
        if (this.onopen) this.onopen({})
      })
    }
    send(data) {
      const message = JSON.parse(data)
      this.sent.push(message)
      if (message.id !== undefined) setTimeout(() => this.onmessage({ data: JSON.stringify({ id: message.id, ok: true, result: { deviceId: 'dev-mac', account: 'dev:tester' } }) }))
    }
    close() {
      this.readyState = 3
    }
  }
  const calls = []
  const lanInfo = (address) => ({ event: 'lan.info', addrs: [address], port: 47390, macId: 'dev-mac' })
  const relay = createMobileRelay({
    url: 'ws://127.0.0.1:1/ws',
    dir,
    log: () => {},
    WebSocketImpl: FakeRelaySocket,
    heartbeatMs: 60_000,
    backoffMs: [5],
    createBridge: () => ({ stop: async () => void calls.push('stop'), openPanes: () => [], resyncPane: async () => {}, setAway: (away) => void calls.push(away) }),
    onSessionOpen: (peer, send) => send(lanInfo('192.168.0.1')),
  })
  const push = { kind: 'done', id: 'push-1', title: '제목', body: '본문' }
  const macStatic = () => loadMacKey(dir).publicKey
  const event = (socket, message) => socket.onmessage({ data: JSON.stringify(message) })
  const pushes = (socket) => socket.sent.filter((message) => message.op === 'push.send').map((message) => message.args.to)
  const toPhone = (socket) => socket.sent.filter((message) => message.op === 'msg').map((message) => mobileCrypto.decodeData(message.args.data))
  // hello 를 보내고, 그 뒤 온 알림을 순서대로 여는 함수를 준다
  const hello = (socket) => {
    const ephemeral = mobileCrypto.newKeyPair()
    socket.sent.length = 0
    event(socket, { event: 'msg', from: 'dev-phone', data: mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(ephemeral.publicKey)) })
    const cipher = mobileCrypto.createCipherSession(mobileCrypto.deriveSessionKeys({ role: 'app', staticKey: phoneKeys, ephemeralKey: ephemeral, peerStatic: macStatic(), peerEphemeral: mobileCrypto.helloEphemeral(toPhone(socket)[0].message) }))
    let read = 1
    return () => {
      const fresh = toPhone(socket).slice(read)
      read += fresh.length
      return fresh.map((entry) => JSON.parse(cipher.open(entry.bytes)))
    }
  }
  try {
    await relay.start()
    await waitFor(() => relay.status().connected, '가짜 relay 로그인')
    const socket = sockets[0]
    assert.deepEqual(socket.sent[0].args, { token: 'fake-token', features: ['peer.away'] })

    const news = hello(socket)
    assert.deepEqual(news(), [lanInfo('192.168.0.1')])
    await relay.push(push)
    assert.deepEqual(pushes(socket), [], '앞에 있는 폰에는 푸시하지 않는다')

    event(socket, { event: 'peer.away', peer: 'dev-phone' })
    event(socket, { event: 'peer.away', peer: 'dev-phone' })
    assert.deepEqual(calls, [true], '세션을 닫지 않고 브리지만 멈춘다 · 겹친 알림은 한 번')
    assert.deepEqual(relay.status().sessions, ['dev-phone'])
    assert.equal(relay.devices()[0].online, false, '뒤로 간 폰은 지금처럼 꺼짐으로 보인다')
    assert.ok(relay.devices()[0].lastSeen, '마지막 접속은 뒤로 간 때')
    relay.broadcast(lanInfo('192.168.0.2'))
    relay.broadcast(lanInfo('192.168.0.3'))
    assert.deepEqual(news(), [], '뒤에 있는 동안은 보내지 않는다')
    await relay.push(push)
    await relay.resend('dev-phone', push)
    assert.deepEqual(pushes(socket), ['dev-phone', 'dev-phone'])
    await relay.push(push, ['dev-phone'])
    assert.equal(pushes(socket).length, 2, '직접 길로 앞에 있으면 보내지 않는다')

    event(socket, { event: 'peer.back', peer: 'dev-phone' })
    assert.deepEqual(calls, [true, false])
    assert.deepEqual(news(), [lanInfo('192.168.0.3')], '같은 암호 세션으로 마지막 것만')
    assert.equal(relay.devices()[0].online, true)
    await relay.push(push)
    assert.equal(pushes(socket).length, 2)

    // 세션이 없을 때 온 뒤로 감도 기기별로 기억한다 — 뒤에서 hello 가 오면 새 브리지도 멈춘 채 시작
    event(socket, { event: 'peer.offline', peer: 'dev-phone' })
    event(socket, { event: 'peer.away', peer: 'dev-phone' })
    calls.length = 0
    const hidden = hello(socket)
    assert.deepEqual(calls, [true])
    assert.deepEqual(hidden(), [])
    event(socket, { event: 'peer.back', peer: 'dev-phone' })
    assert.deepEqual(hidden(), [lanInfo('192.168.0.1')])

    // 끊기면(peer.offline) 뒤로 감도 지운다 — 새 연결은 앞에 있는 것으로 시작
    event(socket, { event: 'peer.away', peer: 'dev-phone' })
    event(socket, { event: 'peer.offline', peer: 'dev-phone' })
    calls.length = 0
    assert.deepEqual(hello(socket)(), [lanInfo('192.168.0.1')])
    assert.deepEqual(calls, [])

    // 맥의 relay 연결이 끊겨도 지운다
    event(socket, { event: 'peer.away', peer: 'dev-phone' })
    socket.readyState = 3
    socket.onclose({ code: 1006 })
    await waitFor(() => sockets.length === 2 && relay.status().connected, '다시 붙음')
    calls.length = 0
    assert.deepEqual(hello(sockets[1])(), [lanInfo('192.168.0.1')])
    assert.deepEqual(calls, [])
  } finally {
    await relay.stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// ── 다시 붙기 — 깨어남 · 네트워크 복귀 · 답 없는 소켓. 가짜 소켓은 서버가 답하지 않는 연결처럼 close() 를 불러도 onclose 를 내지 않는다
//   mode: ok(로그인 · 물음에 답) · silent(열리지만 답 없음) · stuck(열리지 않음) · refused(바로 끊김)
async function reconnectWorld(extra = {}, peers = {}) {
  await mobileCrypto.ready()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asd-mrwake-'))
  fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ token: 'fake-token', deviceId: 'dev-mac', account: 'dev:tester', name: null, peers }))
  const world = { mode: 'ok', address: '192.168.0.10', sockets: [] }
  class QuietSocket {
    constructor() {
      this.readyState = 0
      this.messages = []
      this.closes = 0
      this.mode = world.mode
      world.sockets.push(this)
      setTimeout(() => {
        if (this.mode === 'refused') {
          this.readyState = 3
          if (this.onclose) this.onclose({ code: 1006 })
        } else if (this.mode !== 'stuck') {
          this.readyState = 1
          if (this.onopen) this.onopen({})
        }
      })
    }
    send(data) {
      const message = JSON.parse(data)
      this.messages.push(message)
      if (message.id === undefined) return
      if (this.mode === 'ok') this.answer({ id: message.id, ok: true, result: { deviceId: 'dev-mac', account: 'dev:tester' } })
      if (this.mode === 'error') this.answer({ id: message.id, ok: false, error: { code: 'failed' } })
    }
    answer(message) {
      setTimeout(() => this.onmessage({ data: JSON.stringify(message) }))
    }
    close() {
      this.closes += 1
      this.readyState = 2
    }
  }
  const relay = createMobileRelay({
    url: 'ws://127.0.0.1:1/ws', dir, log: () => {}, WebSocketImpl: QuietSocket,
    heartbeatMs: 60_000, backoffMs: [60_000], probeMs: 40, replyTimeoutMs: 150, networkPollMs: 5, networkKey: () => world.address,
    createBridge: () => ({ stop: async () => {}, openPanes: () => [], resyncPane: async () => {}, setAway: () => {} }),
    ...extra,
  })
  const connected = (count) => waitFor(() => world.sockets.length === count && relay.status().connected, `소켓 ${count}개째로 붙기`, 2000)
  return Object.assign(world, { relay, connected, done: async () => { await relay.stop(); fs.rmSync(dir, { recursive: true, force: true }) } })
}

test('relay 다시 붙기 — 기다리던 중 깨어나거나 네트워크가 돌아오면 대기를 건너뛴다', { timeout: 10_000 }, async () => {
  const world = await reconnectWorld()
  try {
    world.mode = 'refused'
    await world.relay.start()
    await waitFor(() => world.sockets[0].readyState === 3, '첫 연결 거절')
    await sleep(30)
    assert.equal(world.sockets.length, 1, '60초 대기 중')
    world.relay.wake('resume')
    await waitFor(() => world.sockets.length === 2 && world.sockets[1].readyState === 3, '깨어나면 바로')
    world.address = ''
    await sleep(30)
    assert.equal(world.sockets.length, 2, '네트워크가 없어진 것만으로는 붙지 않는다')
    world.mode = 'ok'
    world.address = '192.168.0.10'
    await world.connected(3)
  } finally {
    await world.done()
  }
})

test('relay 다시 붙기 — 깨어났을 때 소켓이 죽었으면 onclose 없이도 새로 붙고, 멀쩡하면 끊지 않는다', { timeout: 10_000 }, async () => {
  const world = await reconnectWorld()
  try {
    await world.relay.start()
    await world.connected(1)
    const [first] = world.sockets
    world.relay.wake('resume')
    world.address = '10.0.0.2'
    await sleep(250)
    assert.deepEqual([world.sockets.length, first.closes], [1, 0], '답하는 소켓은 그대로')
    first.mode = 'error'
    world.relay.wake('resume')
    await sleep(250)
    assert.deepEqual([world.sockets.length, first.closes], [1, 0], '오류 답도 살아 있다는 뜻')

    // 물음의 답은 늦지만 다른 글은 온다 — 짧은 한도로는 끊지 않는다
    first.mode = 'silent'
    world.relay.wake('resume')
    first.answer({ event: 'peer.online', peer: 'dev-phone' })
    await sleep(80)
    assert.deepEqual([world.sockets.length, first.closes], [1, 0], '느릴 뿐인 소켓은 그대로')
    await world.connected(2) // 끝내 답이 없으면(replyTimeoutMs) 새로

    world.sockets[1].mode = 'silent'
    world.relay.wake('resume')
    world.relay.wake('resume')
    await world.connected(3)
    assert.equal(world.sockets[1].closes, 1)
  } finally {
    await world.done()
  }
})

test('relay 다시 붙기 — 신호가 없어도 답 없는 소켓(살아 있나 물음 · 안 열림 · 로그인 답 없음)을 버리고 다시 붙는다', { timeout: 10_000 }, async () => {
  const world = await reconnectWorld({ heartbeatMs: 20, replyTimeoutMs: 40, openTimeoutMs: 40, backoffMs: [5] })
  try {
    world.mode = 'stuck'
    await world.relay.start()
    world.mode = 'silent'
    await waitFor(() => world.sockets.length === 2, '안 열리는 소켓을 버림')
    world.mode = 'ok'
    await world.connected(3)
    world.sockets[2].mode = 'silent'
    await world.connected(4)
  } finally {
    await world.done()
  }
})

test('relay 다시 붙기 — 로그아웃 · 다른 곳에서 붙음 · 멈춤이면 깨어나도 붙지 않는다', { timeout: 10_000 }, async () => {
  for (const how of ['logout', 'logging_out', 'replaced', 'stopped']) {
    const world = await reconnectWorld(how === 'logging_out' ? { remoteLogout: () => new Promise(() => {}), logoutWaitMs: 150 } : {})
    try {
      await world.relay.start()
      await world.connected(1)
      const [first] = world.sockets
      let leaving = null
      if (how === 'logout') await world.relay.signOut()
      if (how === 'logging_out') {
        first.mode = 'silent'
        world.relay.wake('resume') // 살아 있는지 묻는 사이 로그아웃을 누름
        leaving = world.relay.signOut()
      }
      if (how === 'replaced') first.onclose({ code: 4001 })
      if (how === 'stopped') await world.relay.stop()
      world.relay.wake('resume')
      world.address = '10.0.0.3'
      await sleep(100)
      await leaving
      await sleep(60)
      assert.equal(world.sockets.length, 1, how)
    } finally {
      await world.done()
    }
  }
})

test('relay 다시 붙기 — 끊겨서 닫은 세션의 폰에만 hello 부터 다시 하라고 알린다', { timeout: 10_000 }, async () => {
  await mobileCrypto.ready()
  const phoneKeys = mobileCrypto.newKeyPair()
  const peer = { publicKey: mobileCrypto.toBase64(phoneKeys.publicKey), label: null, pairedAt: '2026-12-25T00:00:00.000Z', lastSeen: null }
  const world = await reconnectWorld({}, { 'dev-phone': peer, 'dev-idle': peer })
  const hello = (socket) => socket.answer({ event: 'msg', from: 'dev-phone', data: mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(mobileCrypto.newKeyPair().publicKey)) })
  const resets = (socket) => socket.messages.filter((message) => message.op === 'msg' && mobileCrypto.decodeData(message.args.data).message?.hs === 'reset').map((message) => message.args.to)
  try {
    await world.relay.start()
    await world.connected(1)
    assert.deepEqual(resets(world.sockets[0]), [], '처음 붙을 때는 보내지 않는다')
    hello(world.sockets[0])
    await waitFor(() => world.relay.status().sessions.length === 1, '폰 세션')
    world.sockets[0].mode = 'silent'
    world.relay.wake('resume')
    await world.connected(2)
    assert.deepEqual(resets(world.sockets[1]), ['dev-phone'], '세션이 있던 폰에만')
    // 그 RESET 이 폰에 닿기 전에 또 끊기면 — 새 세션이 설 때까지 붙을 때마다 다시 보낸다
    world.sockets[1].mode = 'silent'
    world.relay.wake('resume')
    await world.connected(3)
    assert.deepEqual(resets(world.sockets[2]), ['dev-phone'], '유실된 RESET 을 다시')
    // 폰이 새 세션을 맺은 뒤 허용을 해제하면 더 보내지 않는다
    hello(world.sockets[2])
    await waitFor(() => world.relay.status().sessions.length === 1, '새 폰 세션')
    world.sockets[2].mode = 'silent'
    world.relay.wake('resume')
    await world.connected(4)
    assert.deepEqual(resets(world.sockets[3]), ['dev-phone'])
    await world.relay.removePeer('dev-phone')
    world.sockets[3].mode = 'silent'
    world.relay.wake('resume')
    await world.connected(5)
    assert.deepEqual(resets(world.sockets[4]), [], '해제한 폰에는 보내지 않는다')
  } finally {
    await world.done()
  }
})

test('relay 다시 붙기 — 주기 물음에 relay 가 오류로 답해도 소켓과 폰 세션을 둔다', { timeout: 10_000 }, async () => {
  await mobileCrypto.ready()
  const phoneKeys = mobileCrypto.newKeyPair()
  const world = await reconnectWorld({ heartbeatMs: 20 }, { 'dev-phone': { publicKey: mobileCrypto.toBase64(phoneKeys.publicKey), label: null, pairedAt: '2026-12-25T00:00:00.000Z', lastSeen: null } })
  try {
    await world.relay.start()
    await world.connected(1)
    const [first] = world.sockets
    first.answer({ event: 'msg', from: 'dev-phone', data: mobileCrypto.encodeHandshake(mobileCrypto.helloMessage(mobileCrypto.newKeyPair().publicKey)) })
    await waitFor(() => world.relay.status().sessions.length === 1, '폰 세션')
    first.mode = 'error'
    const asked = first.messages.length
    await waitFor(() => first.messages.length >= asked + 3, '오류로 답한 물음 세 번')
    await sleep(20)
    assert.deepEqual([world.sockets.length, first.closes, world.relay.status().sessions], [1, 0, ['dev-phone']])
  } finally {
    await world.done()
  }
})

test('relay 다시 붙기 — 네트워크 주소를 못 읽어도 시작하고 · 연결을 두고 · 다음 확인을 이어 간다', { timeout: 10_000 }, async () => {
  let failing = true
  let reads = 0
  let address = '192.168.0.10'
  const networkKey = () => {
    reads += 1
    if (failing) throw new Error('uv_interface_addresses')
    return address
  }
  const world = await reconnectWorld({ networkKey })
  try {
    await world.relay.start()
    await world.connected(1)
    await waitFor(() => reads >= 4, '실패해도 계속 확인')
    assert.deepEqual([world.sockets.length, world.sockets[0].closes], [1, 0])
    failing = false
    await sleep(100)
    assert.equal(world.sockets.length, 1, '다시 읽혀도 멀쩡한 소켓은 그대로')
    world.sockets[0].mode = 'silent'
    address = '10.0.0.4'
    await world.connected(2)
  } finally {
    await world.done()
  }
})

test('relay 다시 붙기 — 대기를 흩뜨린다(정한 값의 절반부터 · 최대 10초)', { timeout: 10_000 }, async (t) => {
  assert.equal(Math.max(...BACKOFF_MS), 10_000)
  t.mock.method(Math, 'random', () => 0)
  const world = await reconnectWorld({ backoffMs: [400] })
  try {
    world.mode = 'refused'
    await world.relay.start()
    await waitFor(() => world.sockets[0].readyState === 3, '첫 연결 거절')
    const from = performance.now()
    await waitFor(() => world.sockets.length === 2, '다시 붙기')
    const waited = performance.now() - from
    assert.ok(waited >= 150 && waited < 390, `기다린 시간 ${waited}ms`)
  } finally {
    await world.done()
  }
})

test('네트워크 주소 — 루프백 · 링크 로컬은 빼고 순서와 상관없이 같은 글', () => {
  const info = (address, internal = false) => ({ address, internal })
  assert.equal(networkAddresses({ lo0: [info('127.0.0.1', true)], awdl0: [info('fe80::1')], en1: [info('169.254.3.4')] }), '')
  assert.equal(networkAddresses({ en0: [info('fe80::2'), info('192.168.0.10')], utun3: [info('100.64.0.1')] }), networkAddresses({ utun3: [info('100.64.0.1')], en0: [info('192.168.0.10')] }))
})
