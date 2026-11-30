// @ts-check
// serve-sim 서버 수명(src/lib/sim-servers.mts) — 두 창이 같은 iOS 기기를 열고 닫는 순서가 엇갈려도 쓰는 창이 있는 서버를 끄지 않는다
const test = require('node:test')
const assert = require('node:assert/strict')
const { createSimServers } = require('../src/lib/sim-servers.mts')

// 손으로 끝내는 약속
function deferred() {
  /** @type {(value: any) => void} */
  let resolve = () => {}
  const promise = new Promise((done) => (resolve = done))
  return { promise, resolve }
}
const tick = () => new Promise((done) => setImmediate(done))

test('B 가 serve 응답을 기다리는 사이 A 가 닫아도 서버를 끄지 않는다 · B 가 닫으면 끈다', async () => {
  /** @type {Set<string>} */
  const running = new Set()
  const servers = createSimServers((udid) => running.has(udid))
  const winA = {}
  const winB = {}
  /** @type {string[]} */
  const unserved = []
  const unserve = (/** @type {string} */ udid) => () => {
    unserved.push(udid)
    running.delete(udid)
    return Promise.resolve()
  }
  // A 가 처음 켠다(앱이 켠 서버)
  servers.use(winA, 'X')
  await servers.serve('X', async () => {
    running.add('X')
    return { ok: true, url: 'http://127.0.0.1:3100' }
  })
  // B 가 열기 시작 — 예약하고 serve 응답 전
  servers.use(winB, 'X')
  const reply = deferred()
  const pending = servers.serve('X', () => reply.promise)
  await tick()
  // 그 사이 A 가 닫는다
  servers.release(winA, 'X', unserve('X'))
  await tick()
  assert.equal(unserved.length, 0, 'B 가 쓰는 중이라 끄지 않는다')
  reply.resolve({ ok: true, url: 'http://127.0.0.1:3100' })
  await pending
  assert.equal(servers.userCount('X'), 1)
  // B 가 닫으면 끈다 — 앱이 켠 서버
  servers.release(winB, 'X', unserve('X'))
  await tick()
  await tick()
  assert.deepEqual(unserved, ['X'])
})

test('A 의 끄기가 도는 중에 B 가 열면 serve 는 끄기가 끝난 뒤에 돈다 · B 가 다시 켠 서버도 B 가 닫으면 끈다', async () => {
  const running = new Set(['X'])
  const servers = createSimServers((udid) => running.has(udid))
  const winA = {}
  const winB = {}
  /** @type {string[]} */
  const order = []
  servers.use(winA, 'X')
  running.delete('X')
  await servers.serve('X', async () => {
    running.add('X')
    return { ok: true, url: 'u' }
  })
  const stopping = deferred()
  servers.release(winA, 'X', async () => {
    order.push('unserve-start')
    await stopping.promise
    running.delete('X')
    order.push('unserve-end')
  })
  await tick()
  servers.use(winB, 'X')
  const served = servers.serve('X', async () => {
    order.push('serve')
    running.add('X')
    return { ok: true, url: 'u' }
  })
  await tick()
  assert.deepEqual(order, ['unserve-start'], 'serve 는 끄기를 기다린다')
  stopping.resolve(undefined)
  await served
  assert.deepEqual(order, ['unserve-start', 'unserve-end', 'serve'])
  servers.release(winB, 'X', async () => {
    order.push('unserve-b')
  })
  await tick()
  await tick()
  assert.deepEqual(order.at(-1), 'unserve-b')
})

test('끄기 차례를 기다리는 사이 다른 창이 다시 잡으면 끄지 않고, 그 창이 놓을 때 끈다', async () => {
  /** @type {Set<string>} */
  const running = new Set()
  const servers = createSimServers((udid) => running.has(udid))
  const winA = {}
  const winB = {}
  /** @type {string[]} */
  const unserved = []
  servers.use(winA, 'X')
  await servers.serve('X', async () => {
    running.add('X')
    return { ok: true, url: 'u' }
  })
  // 앞에 걸린 serve 가 차례를 쥐고 있다
  const slow = deferred()
  const blocking = servers.serve('X', () => slow.promise)
  servers.release(winA, 'X', async () => {
    unserved.push('A')
  })
  servers.use(winB, 'X')
  slow.resolve({ ok: true, url: 'u' })
  await blocking
  await tick()
  assert.equal(unserved.length, 0, 'B 가 다시 잡아 끄지 않는다')
  servers.release(winB, 'X', async () => {
    unserved.push('B')
  })
  await tick()
  await tick()
  assert.deepEqual(unserved, ['B'])
})

test('밖에서 켠 서버(serve 전에 있었음)는 마지막 창이 놓아도 끄지 않는다 · 실패한 serve 는 앱 서버로 적지 않는다', async () => {
  const servers = createSimServers(() => true)
  const win = {}
  /** @type {string[]} */
  const unserved = []
  servers.use(win, 'Y')
  await servers.serve('Y', async () => ({ ok: true, url: 'u' }))
  servers.release(win, 'Y', async () => {
    unserved.push('Y')
  })
  const fresh = createSimServers(() => false)
  fresh.use(win, 'Z')
  await fresh.serve('Z', async () => ({ ok: false }))
  fresh.release(win, 'Z', async () => {
    unserved.push('Z')
  })
  await tick()
  assert.deepEqual(unserved, [])
})
