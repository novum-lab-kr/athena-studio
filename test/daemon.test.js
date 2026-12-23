// pty 통합 — 데몬을 실제로 띄워 CLI 로 말해 본다(맥에서만: node-pty prebuild 가 darwin·win32 뿐이다)
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const net = require('net')
const path = require('path')
const { spawn, execFile } = require('child_process')
const protocol = require('../src/lib/protocol')

const ROOT = path.join(__dirname, '..')
const CLI = path.join(ROOT, 'bin', 'athena-studio-cli')

let ptyMissing = null
try {
  require('node-pty')
} catch (error) {
  ptyMissing = `node-pty 를 불러오지 못했다(${process.platform}) — ${error.message}`
}

// 소켓 경로 104바이트 제한 — os.tmpdir() 는 길 수 있어 /tmp 아래 짧게
const workDir = () => fs.mkdtempSync('/tmp/asd-test-')

// 띄운 데몬 — 시험이 끊기면(러너가 SIGTERM · 시간 초과 뒤 종료) finally 가 돌지 않아 떼어 띄운 데몬과 그 셸이
// launchd 아래 남아 쌓였다(2026-12-08). 끝날 때 아직 사는 것을 모두 끈다 — 끝난 데몬은 목록에서 빼 다른 프로세스가 받은 pid 를 건드리지 않는다
const running = new Set()
function stopRunning() {
  for (const pid of running) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {}
  }
  running.clear()
}
process.on('exit', stopRunning)
for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]) {
  process.once(signal, () => {
    stopRunning()
    process.exit(code)
  })
}

function startDaemon(dir) {
  const socket = path.join(dir, 'd.sock')
  const endpoint = path.join(dir, 'endpoint.json')
  const log = fs.openSync(path.join(dir, 'daemon.log'), 'a')
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'daemon', 'main.mts'), '--socket', socket, '--endpoint', endpoint], {
    detached: true,
    stdio: ['ignore', log, log],
  })
  child.unref()
  running.add(child.pid)
  child.once('exit', () => running.delete(child.pid))
  fs.closeSync(log)
  return { socket, endpoint, pid: child.pid }
}

async function waitFor(check, what, limitMs = 5000) {
  const until = Date.now() + limitMs
  while (Date.now() < until) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`${what} 를 기다리다 시간 초과`)
}

// 가짜 에이전트가 뜰 때까지 — 시계 대신 신호로 끝낸다: 데몬이 그 에이전트로 알아보면 성공, 데몬이 죽었거나 시험 한도(signal)가 끝나면 실패.
// 부하에서는 CLI 한 번 · node 시작이 몇 초씩 걸려 따로 둔 5초 한도가 모자랐다(2026-12-08)
async function waitForAgent(daemon, pane, agent, what, signal) {
  while (!signal.aborted) {
    if (!alive(daemon.pid)) throw new Error(`${what} 를 기다리는데 데몬이 끝났다`)
    const got = await cli(daemon.socket, ['pane', 'get', pane])
    if (got.code === 0 && JSON.parse(got.stdout).pane.agent === agent) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`${what} 를 기다리다 시험 한도가 끝났다`)
}

// 소켓 파일은 bind 때 생긴다. listen 뒤 실제 연결이 성공할 때까지 기다린다 — waitForAgent 처럼 데몬이 죽었거나 시험 한도(signal)가 끝나면 실패
async function waitForSocket(daemon, what, signal) {
  while (!signal.aborted) {
    if (!alive(daemon.pid)) throw new Error(`${what} 를 기다리는데 데몬이 끝났다`)
    const connected = await new Promise((resolve) => {
      const connection = net.connect(daemon.socket)
      connection.once('connect', () => {
        connection.destroy()
        resolve(true)
      })
      connection.once('error', () => {
        connection.destroy()
        resolve(false)
      })
    })
    if (connected) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`${what} 를 기다리다 시험 한도가 끝났다`)
}

// 앱처럼 소켓으로 직접 — 한 연결에서 요청하고 알림도 모은다
function connect(socket) {
  return new Promise((resolve, reject) => {
    const connection = net.connect(socket)
    const pending = new Map()
    const events = []
    let nextId = 1
    connection.setEncoding('utf8')
    connection.on(
      'data',
      protocol.createDecoder((message) => {
        if (message.event) events.push(message)
        else pending.get(message.id)?.(message)
      }),
    )
    connection.once('error', reject)
    connection.once('connect', () =>
      resolve({
        events,
        call(op, args = {}) {
          const id = nextId++
          return new Promise((done) => {
            pending.set(id, done)
            connection.write(protocol.encode({ id, op, args }))
          })
        },
        close: () => connection.end(),
      }),
    )
  })
}

// 바깥 환경의 ATHENA_STUDIO* 는 걷어 낸다 — 현황판이 띄운 검증(pr-auto → reuse.sh)은 ATHENA_STUDIO_BODY(그 본체)를,
// pane 안 실행은 ATHENA_STUDIO_PANE_ID 를 물려받아 CLI 가 시험 데몬에서 그 본체 · pane 것만 보게 된다(앱 core.childEnv 와 같은 규칙)
const outerEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ATHENA_STUDIO' && !key.startsWith('ATHENA_STUDIO_')))

function cli(socket, args, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(CLI, args, { env: { ...outerEnv, ATHENA_STUDIO_SOCKET: socket, ATHENA_STUDIO_NODE: process.execPath, ...extraEnv } }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr })
    })
  })
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// 한도 60초 — 지금 Claude 큐 화면을 보내기 길 3개로 따로 띄워 보는 단계가 붙어 부하에서 30초를 넘었다(2026-12-08 머지 앞 검증)
test('send-text --enter: 실제 pty 의 첫 Enter 무시 재시도 · 실패 종료 코드', { skip: ptyMissing || false, timeout: 60000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  const fakeAgent = path.join(dir, 'codex')
  fs.writeFileSync(fakeAgent, `
    process.stdin.setRawMode(true)
    let text = '', enters = 0
    function draw() { process.stdout.write('\\x1b[2J\\x1b[H› ' + text + '\\r\\n\\r\\n footer\\r\\n') }
    draw()
    process.stdin.on('data', data => {
      for (const char of data.toString()) {
        if (char === '\\r') {
          enters++
          if (text !== 'never' && enters >= 2) text = ''
        } else text += char
      }
      text = text.replace(/\\x1b\\[20[01]~/g, '')
      draw()
    })
  `)
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const app = await connect(daemon.socket)
    const pane = (await app.call('tab new', { cwd: dir, cols: 100, rows: 30 })).result.pane
    await cli(daemon.socket, ['pane', 'run', pane, `'${process.execPath}' '${fakeAgent}'`])
    await waitForAgent(daemon, pane, 'codex', '가짜 Codex 시작', t.signal)
    const send = (text) => new Promise((resolve) => {
      execFile(path.join(ROOT, 'athena', 'scripts', 'screen'), ['pane', 'send-text', pane, text, '--enter'], {
        env: { ...outerEnv, ATHENA_SCREEN: 'studio', ATHENA_STUDIO_SOCKET: daemon.socket, ATHENA_STUDIO_CLI: CLI, ATHENA_STUDIO_NODE: process.execPath },
      }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
    })
    assert.equal((await send('retry')).code, 0)
    assert.match((await cli(daemon.socket, ['pane', 'read', pane, '--source', 'visible'])).stdout, /^›\s*$/m)
    const failed = await send('never')
    assert.equal(failed.code, 1)
    assert.equal(JSON.parse(failed.stderr).error, 'timeout')
    assert.match(failed.stderr, /입력 전송을 확인하지 못했다/)
    // 실제 Claude working 수신 화면을 pty 에 재현한다. 큐 본문과 입력칸 안내가 함께 남는다.
    const fakeClaude = path.join(dir, 'claude')
    fs.writeFileSync(fakeClaude, `
      process.stdin.setRawMode(true)
      let text = ''
      const draw = (screen) => process.stdout.write('\\x1b[2J\\x1b[H' + screen)
      draw('────────\\r\\n❯ \\r\\n────────\\r\\n')
      process.stdin.on('data', data => {
        for (const char of data.toString()) {
          if (char === '\\r') {
            // 큐 안내 줄 — 옛 모양(2026-11-08) · 'now' 면 지금 모양(2026-12-08 실측 · 도구 실행 중)
            const hint = process.argv[2] === 'now' ? '  ⎿  Queued · ctrl+x ctrl+s to send now' : '  ctrl+x ctrl+s to send now'
            draw('❯ ' + text + '\\r\\n' + hint + '\\r\\n· Cogitating…\\r\\n────────\\r\\n❯ Press up to edit queued messages\\r\\n────────\\r\\n')
            return
          }
          text += char
        }
        text = text.replace(/\\x1b\\[20[01]~/g, '')
        draw('────────\\r\\n❯ ' + text + '\\r\\n────────\\r\\n')
      })
    `)
    const claudePane = (await app.call('tab new', { cwd: dir, cols: 100, rows: 30 })).result.pane
    await cli(daemon.socket, ['pane', 'run', claudePane, `'${process.execPath}' '${fakeClaude}'`])
    await waitForAgent(daemon, claudePane, 'claude', '가짜 Claude 시작', t.signal)
    const queued = await new Promise((resolve) => execFile(path.join(ROOT, 'athena', 'scripts', 'screen'), ['pane', 'send-text', claudePane, 'working 전송', '--enter'], {
      env: { ...outerEnv, ATHENA_SCREEN: 'studio', ATHENA_STUDIO_SOCKET: daemon.socket, ATHENA_STUDIO_CLI: CLI, ATHENA_STUDIO_NODE: process.execPath },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stderr })))
    assert.equal(queued.code, 0, queued.stderr)
    assert.match((await cli(daemon.socket, ['pane', 'read', claudePane, '--source', 'visible'])).stdout, /Press up to edit queued messages/)
    // 지금 Claude 큐 화면('⎿  Queued · …') — 보내기 길마다 같은 데몬 판정(pane run)이라 셋 다 성공이어야 한다(2026-12-08 거짓 '입력 전송을 확인하지 못했다')
    //   send-text --enter: 결정 콘솔 확정 · 현황판 · 코어 답 넣기 / --enter --wait-start: role-send · 아테나 지시 / CLI pane run: 앱 [작업] 답 · lead-send · 끝 알림
    const routes = [['send-text', '--enter'], ['send-text', '--enter', '--wait-start'], ['run']]
    for (const route of routes) {
      const nowPane = (await app.call('tab new', { cwd: dir, cols: 100, rows: 30 })).result.pane
      await cli(daemon.socket, ['pane', 'run', nowPane, `'${process.execPath}' '${fakeClaude}' now`])
      await waitForAgent(daemon, nowPane, 'claude', '가짜 Claude(지금 화면) 시작', t.signal)
      const sent = route[0] === 'run'
        ? await cli(daemon.socket, ['pane', 'run', nowPane, 'working 전송'])
        : await new Promise((resolve) => execFile(path.join(ROOT, 'athena', 'scripts', 'screen'), ['pane', 'send-text', nowPane, 'working 전송', ...route.slice(1)], {
          env: { ...outerEnv, ATHENA_SCREEN: 'studio', ATHENA_STUDIO_SOCKET: daemon.socket, ATHENA_STUDIO_CLI: CLI, ATHENA_STUDIO_NODE: process.execPath },
        }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stderr })))
      assert.equal(sent.code, 0, `${route.join(' ')}: ${sent.stderr}`)
      assert.match((await cli(daemon.socket, ['pane', 'read', nowPane, '--source', 'visible'])).stdout, /⎿ {2}Queued · ctrl\+x ctrl\+s to send now/)
    }
    await app.call('shutdown')
    app.close()
    await waitFor(() => !alive(daemon.pid), '데몬 종료')
  } finally {
    if (alive(daemon.pid)) process.kill(daemon.pid, 'SIGTERM')
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('데몬 + CLI: 탭 · 분할 · 쓰기 · 기다리기 · 읽기 · 목록 · 다시 붙기 · 닫기', { skip: ptyMissing || false, timeout: 30000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const app = await connect(daemon.socket)

    const hello = await app.call('hello', { protocol: protocol.PROTOCOL })
    assert.equal(protocol.checkHello(hello), 'ok')
    // 접속 파일(S4) — pane 밖에서 찾는 자리
    const endpoint = JSON.parse(fs.readFileSync(daemon.endpoint, 'utf8'))
    assert.equal(endpoint.socket, daemon.socket)
    assert.equal(endpoint.protocol, protocol.PROTOCOL)

    const tab = await app.call('tab new', { label: 'athena', cwd: dir, cols: 100, rows: 30 })
    assert.deepEqual(tab.result, { workspace: 'w1', tab: 't1', pane: 'p1' }) // 작업 공간이 없으면 cwd 이름으로 하나

    // self 를 나누면 부른 pane(caller) 옆에 — 원래 pane 몫 0.25
    const split = await cli(daemon.socket, ['pane', 'split', '--target', 'self', '--direction', 'right', '--ratio', '0.25', '--no-focus'], { ATHENA_STUDIO_PANE_ID: 'p1' })
    assert.equal(split.code, 0, split.stderr)
    const created = JSON.parse(split.stdout).pane
    assert.equal(created.id, 'p2')
    assert.equal(created.cwd, dir)

    // pane 셸 환경 변수 · run · wait-output(정규식은 출력 줄에만 맞게)
    assert.equal((await cli(daemon.socket, ['pane', 'run', 'p2', 'echo', 'studio=$ATHENA_STUDIO:$ATHENA_STUDIO_PANE_ID:$((6*7))'])).code, 0)
    const waited = await cli(daemon.socket, ['pane', 'wait-output', 'p2', '--regex', '^studio=1:p2:42$', '--timeout', '8000'])
    assert.equal(waited.code, 0, waited.stderr)
    assert.equal(waited.stdout, 'studio=1:p2:42\n')
    assert.match((await cli(daemon.socket, ['pane', 'read', 'p2', '--lines', '20'])).stdout, /^studio=1:p2:42$/m)

    // 납작한 Pane 16키 · 포커스는 그대로 p1(--no-focus) · 이름표 · 크기(탭 100×30 을 0.25 : 0.75 로 — 높이는 그대로)
    assert.equal((await cli(daemon.socket, ['pane', 'rename', 'p2', '🤖 test · branch'])).code, 0)
    const list = JSON.parse((await cli(daemon.socket, ['pane', 'list'])).stdout).panes
    assert.deepEqual(list.map((pane) => [pane.id, pane.focused, pane.label]), [['p1', true, null], ['p2', false, '🤖 test · branch']])
    assert.equal(Object.keys(list[0]).length, 16)
    assert.deepEqual(list.map((pane) => pane.rows), [30, 30])
    assert.ok(list[1].cols > list[0].cols * 2 && list[0].cols + list[1].cols <= 100, JSON.stringify(list.map((pane) => pane.cols)))
    // 프로세스 목록은 1초 캐시라 이전 echo가 끝난 상태가 반영될 때까지 기다린다.
    await waitFor(async () => (await cli(daemon.socket, ['pane', 'is-shell', 'p2'])).code === 0, 'p2 셸 대기 상태')
    assert.equal(JSON.parse((await cli(daemon.socket, ['pane', 'current'])).stdout).pane.id, 'p1')

    // 앱이 떨어졌다 다시 붙으면 화면이 되살아난다(직렬화에 출력이 들어 있다)
    app.close()
    const again = await connect(daemon.socket)
    const attached = await again.call('attach')
    assert.match(attached.result.snapshots.p2, /studio=1:p2:42/)
    assert.deepEqual(attached.result.state.tabs[0].tree, { split: 'right', ratio: 0.25, first: { pane: 'p1' }, second: { pane: 'p2' } })

    // 작업 공간 — delegate 처럼: 만들면 셸 탭 하나가 딸려 오고(--no-focus 면 보던 곳 그대로) 그 탭 이름을 바꾼다
    const created2 = JSON.parse((await cli(daemon.socket, ['workspace', 'create', '--label', 'web', '--cwd', dir, '--no-focus'])).stdout)
    assert.deepEqual(created2.workspace, { id: 'w2', label: 'web', active_tab_id: 't2', focused: false })
    assert.equal(created2.root_pane.workspace_id, 'w2')
    assert.equal(created2.root_pane.foreground_status, 'unknown')
    assert.equal(created2.root_pane.background_shells, 0)
    assert.equal((await cli(daemon.socket, ['tab', 'rename', 't2', 'web'])).code, 0)
    assert.deepEqual(JSON.parse((await cli(daemon.socket, ['tab', 'list', '--workspace', 'w2'])).stdout).tabs, [{ id: 't2', workspace_id: 'w2', label: 'web' }])
    // 작업 공간 이름 바꾸기(역할 에이전트의 임시 칸 → 아이템 이름) · 빈 이름은 usage
    assert.equal((await cli(daemon.socket, ['workspace', 'rename', 'w2', 'tea-club'])).code, 0)
    assert.equal(JSON.parse((await cli(daemon.socket, ['workspace', 'get', 'w2'])).stdout).workspace.label, 'tea-club')
    assert.notEqual((await cli(daemon.socket, ['workspace', 'rename', 'w2', ' '])).code, 0)
    assert.equal(JSON.parse((await cli(daemon.socket, ['workspace', 'get', 'w2'])).stdout).workspace.label, 'tea-club')
    assert.deepEqual(
      JSON.parse((await cli(daemon.socket, ['workspace', 'list'])).stdout).workspaces.map((workspace) => [workspace.id, workspace.focused]),
      [['w1', true], ['w2', false]],
    )
    // 그 작업 공간 셸은 자기 작업 공간 id 를 안다
    const root = created2.root_pane.id
    await cli(daemon.socket, ['pane', 'run', root, 'echo', 'ws=$ATHENA_STUDIO_WORKSPACE_ID'])
    assert.equal((await cli(daemon.socket, ['pane', 'wait-output', root, '--regex', '^ws=w2$', '--timeout', '8000'])).code, 0)
    // 탭을 닫으면 마지막 탭이라 작업 공간도 빠진다
    assert.equal((await cli(daemon.socket, ['tab', 'close', 't2'])).code, 0)
    await waitFor(async () => JSON.parse((await cli(daemon.socket, ['workspace', 'list'])).stdout).workspaces.length === 1, '작업 공간 w2 정리')

    // 오류: 없는 pane · 모르는 키 · 시간 초과
    const missing = await cli(daemon.socket, ['pane', 'get', 'p9'])
    assert.equal(missing.code, 1)
    assert.deepEqual(JSON.parse(missing.stderr), { error: 'not_found', message: '없는 pane: p9' })
    assert.equal(JSON.parse((await cli(daemon.socket, ['pane', 'send-keys', 'p2', 'Nope'])).stderr).error, 'usage')
    assert.equal(JSON.parse((await cli(daemon.socket, ['pane', 'wait-output', 'p2', '--match', 'never-printed-xyz', '--timeout', '300'])).stderr).error, 'timeout')

    // 앱에서 경계를 끈 결과 — 탭 트리 비율이 바뀌고, 잎이나 없는 경계는 usage
    assert.equal((await again.call('tab ratio', { tab: 't1', path: [], ratio: 0.6 })).ok, true)
    assert.equal((await again.call('attach')).result.state.tabs[0].tree.ratio, 0.6)
    assert.equal((await again.call('tab ratio', { tab: 't1', path: ['first'], ratio: 0.5 })).error.code, 'usage')

    // 앱에서 pane 을 끌어 옮긴 결과 — 트리가 바뀌고 pty 는 그대로 · 잘못된 값은 트리를 건드리지 않는다
    const pidsBefore = (await again.call('pane pids')).result.pids
    const treeBefore = (await again.call('attach')).result.state.tabs[0].tree
    assert.equal((await again.call('pane move', { pane: 'p2', target: 'p1', side: 'left' })).ok, true)
    assert.deepEqual((await again.call('attach')).result.state.tabs[0].tree, { split: 'right', ratio: 0.5, first: { pane: 'p2' }, second: { pane: 'p1' } })
    assert.deepEqual((await again.call('pane pids')).result.pids, pidsBefore)
    await waitFor(() => again.events.some((event) => event.event === 'state' && event.state.tabs[0]?.tree?.first?.pane === 'p2'), '옮긴 트리 상태 알림')
    assert.equal((await again.call('pane move', { pane: 'p2', target: 'p2', side: 'left' })).error.code, 'usage')
    assert.equal((await again.call('pane move', { pane: 'p2', target: 'p1', side: 'center' })).error.code, 'usage')
    assert.equal((await again.call('pane move', { pane: 'p2', target: 'p9', side: 'left' })).error.code, 'not_found')
    const otherTab = (await again.call('tab new', { cols: 80, rows: 24 })).result
    assert.equal((await again.call('pane move', { pane: 'p2', target: otherTab.pane, side: 'left' })).error.code, 'usage')
    await again.call('tab close', { tab: otherTab.tab })
    await waitFor(async () => (await again.call('state')).result.tabs.length === 1, '다른 탭 닫힘')
    assert.equal((await again.call('pane move', { pane: 'p2', target: 'p1', side: 'right' })).ok, true)
    assert.deepEqual((await again.call('attach')).result.state.tabs[0].tree.first, treeBefore.first)

    // 닫으면 트리에서 빠지고 형제가 자리를 차지 · 앱에 exit 알림
    assert.equal((await cli(daemon.socket, ['pane', 'close', 'p2'])).code, 0)
    await waitFor(() => again.events.some((event) => event.event === 'exit' && event.pane === 'p2'), 'p2 exit 알림')
    const after = await again.call('attach')
    assert.deepEqual(after.result.state.tabs[0].tree, { pane: 'p1' })

    // 고정 칸(dock) — 탭 밖 · 이름마다 하나(다시 불러도 같은 pane) · 그 셸에서 명령 실행 · 탭 목록·배치에는 안 들어간다
    const dock = await again.call('dock ensure', { name: 'monitor', cwd: dir, command: 'echo dock=$ATHENA_STUDIO_PANE_ID' })
    assert.equal(dock.result.created, true)
    assert.equal((await again.call('dock ensure', { name: 'monitor', cwd: dir })).result.pane, dock.result.pane)
    assert.equal((await cli(daemon.socket, ['pane', 'wait-output', dock.result.pane, '--regex', `^dock=${dock.result.pane}$`, '--timeout', '8000'])).code, 0)
    const docked = (await again.call('attach')).result.state
    assert.equal(docked.panes.find((pane) => pane.id === dock.result.pane).dock, 'monitor')
    assert.equal(docked.tabs.some((tab) => JSON.stringify(tab.tree).includes(dock.result.pane)), false)
    assert.equal((await again.call('focus', { pane: dock.result.pane })).ok, true) // 탭이 없어도 포커스는 된다
    // 고정 칸은 나눌 수 없다 — 탭이 없어서(분명한 usage 오류로)
    const splitDock = await cli(daemon.socket, ['pane', 'split', '--target', dock.result.pane, '--direction', 'right'])
    assert.equal(JSON.parse(splitDock.stderr).error, 'usage')

    await again.call('shutdown')
    again.close()
    await waitFor(() => !alive(daemon.pid), '데몬 종료')
    assert.equal(fs.existsSync(daemon.endpoint), false)
  } finally {
    if (alive(daemon.pid)) process.kill(daemon.pid, 'SIGTERM')
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('데몬을 다시 띄워도 id 를 처음부터 다시 매기지 않는다(접속 파일 옆 -ids.json)', { skip: ptyMissing || false, timeout: 30000 }, async (t) => {
  const dir = workDir()
  let daemon = startDaemon(dir)
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const first = await connect(daemon.socket)
    await first.call('hello', { protocol: protocol.PROTOCOL })
    assert.deepEqual((await first.call('tab new', { label: 'athena', cwd: dir, cols: 100, rows: 30 })).result, { workspace: 'w1', tab: 't1', pane: 'p1' })
    await first.call('shutdown')
    first.close()
    await waitFor(() => !alive(daemon.pid), '데몬 종료')

    daemon = startDaemon(dir)
    await waitForSocket(daemon, '다시 띄운 데몬 소켓', t.signal)
    const second = await connect(daemon.socket)
    await second.call('hello', { protocol: protocol.PROTOCOL })
    assert.deepEqual((await second.call('tab new', { label: 'athena', cwd: dir, cols: 100, rows: 30 })).result, { workspace: 'w2', tab: 't2', pane: 'p2' })
    await second.call('shutdown')
    second.close()
    await waitFor(() => !alive(daemon.pid), '데몬 종료')
  } finally {
    if (alive(daemon.pid)) process.kill(daemon.pid, 'SIGTERM')
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('데몬 창-본체 묶음(protocol 5): 연결마다 자기 본체 작업 공간 · 출력 · 포커스 · 고정 칸 · CLI 는 부른 pane 의 본체만', { skip: ptyMissing || false, timeout: 30000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  const bodyA = path.join(dir, 'athena-a')
  const bodyB = path.join(dir, 'athena-b')
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const appA = await connect(daemon.socket)
    const appB = await connect(daemon.socket)
    await appA.call('attach', { body: bodyA })
    await appB.call('attach', { body: bodyB })
    const tabA = (await appA.call('tab new', { cwd: dir })).result
    const tabB = (await appB.call('tab new', { cwd: dir })).result
    assert.notEqual(tabA.workspace, tabB.workspace) // B 의 '지금 작업 공간'은 A 것이 아니다 — 새로 만든다

    // 상태는 자기 본체 것만
    const stateA = (await appA.call('state')).result
    const stateB = (await appB.call('state')).result
    assert.deepEqual(stateA.workspaces.map((workspace) => [workspace.id, workspace.body]), [[tabA.workspace, bodyA]])
    assert.deepEqual(stateB.panes.map((pane) => pane.id), [tabB.pane])
    assert.equal(stateA.focused, tabA.pane)
    assert.equal(stateB.focused, tabB.pane) // 포커스는 본체마다

    // 다른 본체 pane 은 없는 것처럼
    assert.equal((await appB.call('input', { pane: tabA.pane, data: 'x' })).error.code, 'not_found')
    // 크기 · 닫기 · 포커스 · 탭/작업 공간 고르기도 — 다른 본체 것은 건드리지 못한다(리뷰 제안 4)
    const tabIdA = (await appA.call('state')).result.tabs[0].id
    const otherBody = [
      ['resize', { pane: tabA.pane, cols: 40, rows: 10 }],
      ['pane close', { pane: tabA.pane }],
      ['tab close', { tab: tabIdA }],
      ['focus', { pane: tabA.pane }],
      ['tab select', { tab: tabIdA }],
      ['workspace select', { workspace: tabA.workspace }],
    ]
    for (const [op, args] of otherBody) assert.equal((await appB.call(op, args)).error?.code, 'not_found', op)
    assert.ok((await appA.call('state')).result.panes.some((pane) => pane.id === tabA.pane)) // A 의 pane 은 그대로 살아 있다

    // 묶이지 않은 연결이 B 의 탭 · pane 을 골라도 A 창의 보는 자리는 그대로 — lastKey(마지막으로 움직인 A)를 덮지 않는다(리뷰 제안 1)
    await appA.call('focus', { pane: tabA.pane })
    const unbound = await connect(daemon.socket)
    const tabIdB = (await appB.call('state')).result.tabs[0].id
    assert.equal((await unbound.call('tab select', { tab: tabIdB })).ok, true)
    assert.equal((await unbound.call('focus', { pane: tabB.pane })).ok, true)
    assert.equal((await unbound.call('workspace select', { workspace: tabB.workspace })).ok, true)
    const afterA = (await appA.call('state')).result
    assert.equal(afterA.activeWorkspace, tabA.workspace)
    assert.equal(afterA.focused, tabA.pane)
    const afterB = (await appB.call('state')).result
    assert.equal(afterB.activeWorkspace, tabB.workspace)
    assert.equal(afterB.focused, tabB.pane)
    unbound.close()

    // 출력은 그 본체 연결에만
    await cli(daemon.socket, ['pane', 'run', tabB.pane, 'echo', 'only-b'])
    await waitFor(() => appB.events.some((event) => event.event === 'data' && event.pane === tabB.pane && event.data.includes('only-b')), 'B 출력')
    assert.equal(appA.events.some((event) => event.event === 'data' && event.pane === tabB.pane), false)

    // 묶이지 않은 CLI 는 전부 · 부른 pane 이 있으면 그 본체만 — delegate 가 다른 팩 작업 공간을 이름으로 찾지 않게
    assert.equal(JSON.parse((await cli(daemon.socket, ['workspace', 'list'])).stdout).workspaces.length, 2)
    const fromA = { ATHENA_STUDIO_PANE_ID: tabA.pane }
    assert.deepEqual(JSON.parse((await cli(daemon.socket, ['workspace', 'list'], fromA)).stdout).workspaces.map((workspace) => workspace.id), [tabA.workspace])
    assert.equal(JSON.parse((await cli(daemon.socket, ['pane', 'read', tabB.pane], fromA)).stderr).error, 'not_found')
    // 부른 pane 의 본체에 새 작업 공간 — A 창에만 보인다
    const made = JSON.parse((await cli(daemon.socket, ['workspace', 'create', '--label', 'web', '--cwd', dir, '--no-focus'], fromA)).stdout)
    assert.ok((await appA.call('state')).result.workspaces.some((workspace) => workspace.id === made.workspace.id && workspace.body === bodyA))
    assert.equal((await appB.call('state')).result.workspaces.some((workspace) => workspace.id === made.workspace.id), false)
    assert.equal((await appA.call('state')).result.focused, tabA.pane) // --no-focus 면 A 의 보던 곳 그대로

    // pane 밖(현황판)에서 부른 CLI 는 ATHENA_STUDIO_BODY 의 본체 — 만든 작업 공간이 그 창에만
    const fromBoard = JSON.parse((await cli(daemon.socket, ['workspace', 'create', '--label', 'qa', '--cwd', dir, '--no-focus'], { ATHENA_STUDIO_BODY: bodyB })).stdout)
    assert.ok((await appB.call('state')).result.workspaces.some((workspace) => workspace.id === fromBoard.workspace.id))
    assert.equal((await appA.call('state')).result.workspaces.some((workspace) => workspace.id === fromBoard.workspace.id), false)

    // 고정 칸도 본체마다 하나
    const dockA = (await appA.call('dock ensure', { name: 'monitor', cwd: dir })).result
    const dockB = (await appB.call('dock ensure', { name: 'monitor', cwd: dir })).result
    assert.notEqual(dockA.pane, dockB.pane)
    assert.equal((await appA.call('state')).result.panes.some((pane) => pane.id === dockB.pane), false)

    // 다시 붙을 때 되살릴 화면도 자기 본체 pane 만
    const again = await connect(daemon.socket)
    const attached = (await again.call('attach', { body: bodyA })).result
    assert.equal(Object.keys(attached.snapshots).includes(tabB.pane), false)
    assert.ok(Object.keys(attached.snapshots).includes(tabA.pane))

    await appA.call('shutdown')
    for (const connection of [appA, appB, again]) connection.close()
    await waitFor(() => !alive(daemon.pid), '데몬 종료')
  } finally {
    if (alive(daemon.pid)) process.kill(daemon.pid, 'SIGTERM')
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('데몬 open-url: 그 본체에 붙은 앱 창 하나에만 알리고 {ok, target} · 못 고르면 not_found · http(s) 아니면 usage', { skip: ptyMissing || false, timeout: 20000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  const bodyA = path.join(dir, 'athena-a')
  const bodyB = path.join(dir, 'athena-b')
  const url = 'http://localhost:4802/plans/setup/pick.html'
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const appA = await connect(daemon.socket)
    await appA.call('attach', { body: bodyA })
    // 창이 하나면 본체를 모르는 호출(일반 터미널)도 그 창으로
    assert.deepEqual(JSON.parse((await cli(daemon.socket, ['open-url', url])).stdout), { ok: true, target: 'panel' })
    await waitFor(() => appA.events.some((event) => event.event === 'open-url' && event.url === url), 'A 알림')
    const appB = await connect(daemon.socket)
    await appB.call('attach', { body: bodyB })
    // 현황판(pane 밖)은 ATHENA_STUDIO_BODY 의 본체 창만
    const before = appA.events.length
    assert.deepEqual(JSON.parse((await cli(daemon.socket, ['open-url', url], { ATHENA_STUDIO_BODY: bodyB })).stdout), { ok: true, target: 'panel' })
    await waitFor(() => appB.events.some((event) => event.event === 'open-url'), 'B 알림')
    assert.equal(appA.events.slice(before).some((event) => event.event === 'open-url'), false)
    // 부른 pane 의 본체
    const tabA = (await appA.call('tab new', { cwd: dir })).result
    const fromA = await cli(daemon.socket, ['open-url', 'https://example.com/x'], { ATHENA_STUDIO_PANE_ID: tabA.pane })
    assert.deepEqual(JSON.parse(fromA.stdout), { ok: true, target: 'external' })
    await waitFor(() => appA.events.some((event) => event.event === 'open-url' && event.url === 'https://example.com/x'), 'A 의 pane 에서')
    // 창이 여럿인데 본체를 모르면 · 붙은 창이 없는 본체면 not_found(화면 계층이 기본 브라우저로)
    assert.equal(JSON.parse((await cli(daemon.socket, ['open-url', url])).stderr).error, 'not_found')
    assert.equal(JSON.parse((await cli(daemon.socket, ['open-url', url], { ATHENA_STUDIO_BODY: path.join(dir, 'none') })).stderr).error, 'not_found')
    assert.equal(JSON.parse((await cli(daemon.socket, ['open-url', 'file:///etc/hosts'], { ATHENA_STUDIO_BODY: bodyA })).stderr).error, 'usage')
    await appA.call('shutdown')
    for (const connection of [appA, appB]) connection.close()
    await waitFor(() => !alive(daemon.pid), '데몬 종료')
  } finally {
    if (alive(daemon.pid)) process.kill(daemon.pid, 'SIGTERM')
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('데몬에 못 붙으면 CLI 는 종료 3 · unavailable', async () => {
  const result = await cli('/tmp/asd-no-such-daemon.sock', ['pane', 'list'])
  assert.equal(result.code, 3)
  assert.equal(JSON.parse(result.stderr).error, 'unavailable')
})

test('떼어 띄운 데몬은 띄운 쪽이 끝나도 셸과 함께 산다', { skip: ptyMissing || false, timeout: 20000 }, async (t) => {
  const dir = workDir()
  // 중간 프로세스가 데몬을 떼어 띄우고 바로 끝난다(앱을 닫는 것과 같다)
  const launcher = `
    const { spawn } = require('child_process')
    const child = spawn(process.execPath, [${JSON.stringify(path.join(ROOT, 'src', 'daemon', 'main.mts'))}, '--socket', ${JSON.stringify(path.join(dir, 'd.sock'))}, '--endpoint', ${JSON.stringify(path.join(dir, 'e.json'))}], { detached: true, stdio: 'ignore' })
    child.unref()
    console.log(child.pid)`
  const daemonPid = await new Promise((resolve, reject) => execFile(process.execPath, ['-e', launcher], (error, stdout) => (error ? reject(error) : resolve(Number(stdout.trim())))))
  running.add(daemonPid) // 내 자식이 아니라 끝남을 못 듣는다 — finally 에서 뺀다
  try {
    await waitForSocket({ socket: path.join(dir, 'd.sock'), pid: daemonPid }, '데몬 소켓', t.signal)
    const app = await connect(path.join(dir, 'd.sock'))
    await app.call('tab new', { cwd: dir })
    app.close() // 앱이 떨어져도
    // 띄운 쪽(launcher)은 이미 끝났는데 데몬과 그 셸은 그대로 답한다
    assert.equal(alive(daemonPid), true)
    await waitFor(async () => (await cli(path.join(dir, 'd.sock'), ['pane', 'is-shell', 'p1'])).code === 0, '셸 프롬프트')
  } finally {
    process.kill(daemonPid, 'SIGTERM')
    running.delete(daemonPid)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


test('앱이 붙어 있으면 분할 · pane 종료가 옆 pane 의 pty 크기를 어림으로 바꾸지 않는다(앱이 실제 칸 크기로 알린다) · 앱이 없으면 트리대로 맞춘다', { skip: ptyMissing || false, timeout: 30000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const app = await connect(daemon.socket)
    await app.call('hello', { protocol: protocol.PROTOCOL })
    const tab = await app.call('tab new', { label: 'fit', cwd: dir, cols: 100, rows: 30 })
    const sizes = async () => Object.fromEntries(JSON.parse((await cli(daemon.socket, ['pane', 'list'])).stdout).panes.map((pane) => [pane.id, [pane.cols, pane.rows]]))
    await app.call('attach')

    // 앱이 붙어 있다 — 분할해도 p1 은 그대로(앱이 실제 칸 크기를 resize 로 알린다)
    const split = await cli(daemon.socket, ['pane', 'split', '--target', 'self', '--direction', 'right', '--ratio', '0.25', '--no-focus'], { ATHENA_STUDIO_PANE_ID: tab.result.pane })
    assert.equal(split.code, 0, split.stderr)
    assert.deepEqual(await sizes(), { p1: [100, 30], p2: [100, 30] })

    // 앱이 p1 을 실제 크기로 줄인 뒤 p2 를 닫으면 — 앱이 붙어 있으니 p1 은 앱이 다시 알릴 때까지 그대로
    await app.call('resize', { pane: 'p1', cols: 40, rows: 28 })
    await cli(daemon.socket, ['pane', 'close', 'p2'])
    await waitFor(async () => Object.keys(await sizes()).length === 1, 'p2 종료')
    assert.deepEqual(await sizes(), { p1: [40, 28] })

    // 앱이 없으면 트리대로 맞춘다
    app.close()
    await waitFor(async () => JSON.parse((await cli(daemon.socket, ['pane', 'list'])).stdout).panes.length === 1, '연결 끊김 뒤 목록')
    await new Promise((resolve) => setTimeout(resolve, 200))
    const split2 = await cli(daemon.socket, ['pane', 'split', '--target', 'p1', '--direction', 'right', '--ratio', '0.25', '--no-focus'])
    assert.equal(split2.code, 0, split2.stderr)
    const fitted = await sizes()
    assert.ok(fitted.p1[0] < 40 && fitted.p3[0] > fitted.p1[0], JSON.stringify(fitted))
  } finally {
    try {
      process.kill(daemon.pid, 'SIGTERM')
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 2026-11-30 — 앱이 아테나 탭을 보는 동안 숨은 workspace 탭에 delegate.sh 가 pane 을 덧붙이면 크기가 갱신되지 않아(앱은 보이는 탭만 알린다 · 데몬은 앱이 붙어 있으면 건너뛰었다)
// 같은 pane 만 계속 오른쪽으로 잘려 폭 2칸 pane 이 생겼다. 숨은 탭은 데몬이 트리대로 맞추고 탭 크기는 같은 본체 탭에 같이 둔다 — 고르기는 delegate.sh 와 같은 모듈
test('숨은 탭에 delegate 고르기로 8번 덧붙여도 데몬 크기가 실제 칸과 같고 모두 폭 40칸 이상(바둑판) · 보이는 탭은 그대로', { skip: ptyMissing || false, timeout: 30000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  try {
    const { pickSplit } = await import(path.join(ROOT, 'athena', 'scripts', 'pane-split-pick.mjs'))
    const layout = await import(path.join(ROOT, 'src', 'lib', 'layout.mts'))
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const app = await connect(daemon.socket)
    await app.call('hello', { protocol: protocol.PROTOCOL })
    const athena = (await app.call('tab new', { label: 'athena', cwd: dir, cols: 181, rows: 67 })).result
    await app.call('attach')
    await app.call('tab size', { tab: athena.tab, cols: 181, rows: 67 })
    const created = await cli(daemon.socket, ['workspace', 'create', '--label', 'syung', '--cwd', dir, '--no-focus'])
    assert.equal(created.code, 0, created.stderr)
    const tab = JSON.parse((await cli(daemon.socket, ['tab', 'list', '--workspace', JSON.parse(created.stdout).workspace.id])).stdout).tabs[0].id
    const listed = async () => JSON.parse((await cli(daemon.socket, ['pane', 'list'])).stdout).panes
    for (let count = 0; count < 8; count++) {
      const picked = pickSplit((await listed()).filter((pane) => pane.tab_id === tab))
      assert.ok(picked, `${count + 2}번째에 나눌 자리가 없다`)
      const split = await cli(daemon.socket, ['pane', 'split', '--target', picked.pane, '--direction', picked.direction, '--ratio', '0.5', '--no-focus'])
      assert.equal(split.code, 0, split.stderr)
    }
    const panes = (await listed()).filter((pane) => pane.tab_id === tab)
    const tree = (await app.call('attach')).result.state.tabs.find((entry) => entry.id === tab).tree
    const rects = layout.computeRects(tree, { x: 0, y: 0, width: 181, height: 67 }, 1)
    assert.equal(panes.length, 9)
    for (const pane of panes) {
      assert.deepEqual([pane.cols, pane.rows], [rects[pane.id].width, rects[pane.id].height], `${pane.id} 데몬 크기 ≠ 실제 칸`)
      assert.ok(pane.cols >= 40, `${pane.id} 폭 ${pane.cols}`)
    }
    // 앱이 그리는 탭은 건드리지 않는다(앱이 실제 칸 크기를 알린다)
    const shown = (await listed()).find((pane) => pane.id === athena.pane)
    assert.deepEqual([shown.cols, shown.rows], [181, 67])
    // 창이 줄어 보이는 탭 크기를 알리면 숨은 탭 pane 목록도 바로 그 폭으로 — 목록에 옛 폭이 남으면 고르기가 실제로는 좁은 pane 을 자른다
    // 창 크기가 여러 번 바뀌어도(전체 화면 전환 · 2026-12-08) 숨은 탭 pty 는 그대로다 — 바꾸면 숨은 에이전트가 모두 화면을 다시 그려 데몬 · 앱이 멈췄다
    const actual = async () => Object.fromEntries((await app.call('state')).result.panes.filter((pane) => pane.tab === tab).map((pane) => [pane.id, [pane.cols, pane.rows]]))
    const before = await actual()
    for (const cols of [120, 100, 90, 80]) await app.call('tab size', { tab: athena.tab, cols, rows: 67 })
    const narrow = layout.computeRects(tree, { x: 0, y: 0, width: 80, height: 67 }, 1)
    const narrowSize = (paneId) => [Math.max(2, narrow[paneId].width), Math.max(2, narrow[paneId].height)]
    for (const pane of (await listed()).filter((entry) => entry.tab_id === tab)) {
      assert.deepEqual([pane.cols, pane.rows], narrowSize(pane.id), `${pane.id} 창이 준 뒤 크기`)
    }
    assert.deepEqual(await actual(), before, '숨은 탭 pty 는 창 크기를 따라 바로 바뀌지 않는다')
    assert.equal(pickSplit((await listed()).filter((pane) => pane.tab_id === tab)), null, '폭 40칸 미만이 되는 자르기는 없다')
    // 숨은 채 나누면 그 탭 pty 를 탭 크기로 한 번에 맞춘다(보이게 되면 앱이 실제 칸 크기를 알린다)
    const extra = await cli(daemon.socket, ['pane', 'split', '--target', Object.keys(before)[0], '--direction', 'down', '--no-focus'])
    assert.equal(extra.code, 0, extra.stderr)
    const splitTree = (await app.call('state')).result.tabs.find((entry) => entry.id === tab).tree
    const splitRects = layout.computeRects(splitTree, { x: 0, y: 0, width: 80, height: 67 }, 1)
    const expected = Object.fromEntries(Object.keys(splitRects).map((paneId) => [paneId, [Math.max(2, splitRects[paneId].width), Math.max(2, splitRects[paneId].height)]]))
    // 화면 버퍼 크기는 앞 출력을 다 읽은 뒤 따라온다(Pane.resize)
    const same = async () => {
      const now = await actual()
      return Object.keys(expected).every((paneId) => JSON.stringify(now[paneId]) === JSON.stringify(expected[paneId])) && Object.keys(now).length === Object.keys(expected).length
    }
    await waitFor(same, '숨은 채 나눈 뒤 pty 크기')
    app.close()
  } finally {
    try {
      process.kill(daemon.pid, 'SIGTERM')
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 보이던 탭을 닫아 숨은 탭이 activate 없이 보이게 되면 pane 목록은 어림(fitPending) 대신 지금 pty 크기 — 앱이 실제 칸 크기를 알린다(2026-12-08 리뷰)
test('보이던 탭을 닫아 보이게 된 숨은 탭은 pane 목록이 지금 pty 크기', { skip: ptyMissing || false, timeout: 30000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const app = await connect(daemon.socket)
    await app.call('hello', { protocol: protocol.PROTOCOL })
    const first = (await app.call('tab new', { cwd: dir, cols: 100, rows: 30 })).result
    const second = (await app.call('tab new', { workspace: first.workspace, cwd: dir, cols: 100, rows: 30 })).result
    await app.call('attach')
    await app.call('tab size', { tab: second.tab, cols: 150, rows: 40 })
    const listed = async () => JSON.parse((await cli(daemon.socket, ['pane', 'list'])).stdout).panes.find((pane) => pane.id === first.pane)
    const hidden = await listed()
    assert.deepEqual([hidden.cols, hidden.rows], [150, 40], '숨은 동안은 탭 크기로 어림')
    await app.call('tab close', { tab: second.tab })
    await waitFor(async () => !(await app.call('state')).result.tabs.some((tab) => tab.id === second.tab), '보이던 탭 닫힘')
    const shown = await listed()
    assert.deepEqual([shown.cols, shown.rows], [100, 30], '보이게 된 탭은 지금 pty 크기')
    app.close()
  } finally {
    try {
      process.kill(daemon.pid, 'SIGTERM')
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 맥 pty 는 시스템 전체 한도(kern.tty.ptmx_max)가 있다 — 닫은 pane 의 /dev/ptmx 를 데몬이 쥐고 있으면 쌓여 posix_spawnp failed(2026-11-10)
// node-pty 1.1.0 맥 pty_posix_spawn 이 pane 마다 여분 ptmx 를 하나 남겼다. 닫기 · 셸 종료 · 탭 닫기 · 코드 교체 뒤 띄우기 모두 원래 개수로 돌아오는지
test('pane 을 열고 닫으면 데몬의 /dev/ptmx 가 원래 개수로 돌아온다(pane 닫기 · exit · 탭 닫기 · 코드 교체 뒤)', { skip: ptyMissing || (process.platform !== 'darwin' && 'lsof 로 ptmx 를 세는 맥 전용') || false, timeout: 60000 }, async (t) => {
  const dir = workDir()
  const daemon = startDaemon(dir)
  const ptmxCount = () => new Promise((resolve, reject) => execFile('lsof', ['-n', '-p', String(daemon.pid)], (error, stdout) => (error ? reject(error) : resolve(stdout.split('\n').filter((line) => line.includes('/dev/ptmx')).length))))
  const paneCount = async () => JSON.parse((await cli(daemon.socket, ['pane', 'list'])).stdout).panes.length
  const split = async () => {
    const result = await cli(daemon.socket, ['pane', 'split', '--target', 'p1', '--direction', 'right', '--no-focus'])
    assert.equal(result.code, 0, result.stderr)
    const pane = JSON.parse(result.stdout).pane.id
    await waitFor(async () => (await cli(daemon.socket, ['pane', 'is-shell', pane])).code === 0, `${pane} 셸 프롬프트`, 10000)
    return pane
  }
  try {
    await waitForSocket(daemon, '데몬 소켓', t.signal)
    const app = await connect(daemon.socket)
    await app.call('hello', { protocol: protocol.PROTOCOL })
    await app.call('tab new', { cwd: dir, cols: 100, rows: 30 }) // p1 — 끝까지 둔다(다른 pane 의 master 는 닫지 않아야 한다)
    await waitFor(async () => (await cli(daemon.socket, ['pane', 'is-shell', 'p1'])).code === 0, 'p1 셸 프롬프트', 10000)
    const base = await ptmxCount()
    assert.equal(base, 1, 'pane 하나면 ptmx 도 하나(master)')

    for (let round = 0; round < 3; round++) {
      // pane 닫기
      const closing = await split()
      assert.equal(await ptmxCount(), base + 1, '띄운 pane 은 master 하나만 더')
      await cli(daemon.socket, ['pane', 'close', closing])
      await waitFor(async () => (await paneCount()) === 1, 'pane 닫기')
      // 셸 종료(exit)
      const exiting = await split()
      await app.call('pane send-text', { pane: exiting, text: 'exit\r' })
      await waitFor(async () => (await paneCount()) === 1, '셸 exit')
      // 탭 닫기
      const tab = (await app.call('tab new', { cwd: dir, cols: 80, rows: 24 })).result
      await waitFor(async () => (await cli(daemon.socket, ['pane', 'is-shell', tab.pane])).code === 0, '새 탭 셸 프롬프트', 10000)
      await app.call('tab close', { tab: tab.tab })
      await waitFor(async () => (await paneCount()) === 1, '탭 닫기')
    }
    await waitFor(async () => (await ptmxCount()) === base, `ptmx ${base}개로 돌아오기`, 10000)

    // 코드 교체 뒤에 띄운 pane 도
    assert.equal((await app.call('daemon reload')).result.ok, true)
    const reloaded = await split()
    await cli(daemon.socket, ['pane', 'close', reloaded])
    await waitFor(async () => (await paneCount()) === 1, '교체 뒤 pane 닫기')
    await waitFor(async () => (await ptmxCount()) === base, '교체 뒤 ptmx 원래대로', 10000)
    assert.equal((await cli(daemon.socket, ['pane', 'is-shell', 'p1'])).code, 0, 'p1 은 그대로 산다')
    await app.call('shutdown')
  } finally {
    try {
      process.kill(daemon.pid, 'SIGTERM')
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
