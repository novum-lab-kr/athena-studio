// 동기 출력(DEC 2026) 끝에 바뀐 줄만 다시 그리는지 — 진짜 xterm 해석기(headless)에 그리기 요청만 받아 적는다
const test = require('node:test')
const assert = require('node:assert')
const { Terminal } = require('@xterm/headless')
const { redrawChangedRowsOnly } = require('../src/lib/sync-output.mts')

const ROWS = 40
const FRAME = '\x1b[?2026h\x1b[3A\r\x1b[2K작업 중\n\x1b[2K───\n\x1b[2K> \n\x1b[?2026l'

async function terminal(patch = true) {
  const term = new Terminal({ allowProposedApi: true, cols: 80, rows: ROWS })
  const write = (data) => new Promise((resolve) => term.write(data, resolve))
  const requests = []
  // 화면판 Terminal 은 이 알림을 refresh 로 넘기고 범위가 없으면 전체를 그린다(CoreBrowserTerminal)
  term._core._inputHandler.onRequestRefreshRows((range) => requests.push(range ? [range.start, range.end] : [0, ROWS - 1]))
  term.refresh = (start, end) => requests.push([start, end])
  if (patch) redrawChangedRowsOnly(term)
  await write('줄\r\n'.repeat(ROWS + 20))
  requests.length = 0
  return { term, write, requests }
}

test('동기 출력으로 세 줄을 고치면 그 줄들만 다시 그린다', async () => {
  const { term, write, requests } = await terminal()
  await write(FRAME)
  assert.equal(term.modes.synchronizedOutputMode, false)
  assert.ok(requests.length > 0)
  assert.ok(requests.every(([start]) => start >= ROWS - 4), JSON.stringify(requests))
})

test('xterm 기본은 전체를 다시 그린다 — 이 시험이 깨지면 xterm 이 고친 것이니 sync-output 을 지운다', async () => {
  const { write, requests } = await terminal(false)
  await write(FRAME)
  assert.ok(requests.some(([start, end]) => start === 0 && end === ROWS - 1))
})

test('끝 신호가 따로 와도 다시 그리기를 요청한다(모아 둔 범위가 나가게)', async () => {
  const { term, write, requests } = await terminal()
  await write('\x1b[?2026h\x1b[3A바뀜')
  assert.equal(term.modes.synchronizedOutputMode, true)
  requests.length = 0
  await write('\x1b[?2026l')
  assert.equal(term.modes.synchronizedOutputMode, false)
  assert.ok(requests.length > 0)
})

for (const erase of ['\x1b[3J', '\x1b[?3J']) {
  test(`위로 올려 본 채 지난 기록을 지우면(${erase.slice(1)}) 전체를 다시 그린다 — 보는 자리가 바뀐다`, async () => {
    const { term, write, requests } = await terminal()
    term.scrollLines(-5)
    requests.length = 0
    await write(`\x1b[?2026h${erase}\x1b[?2026l`)
    assert.equal(term.buffer.active.baseY, 0)
    assert.ok(requests.some(([start, end]) => start === 0 && end === ROWS - 1), JSON.stringify(requests))
  })
}

test('위로 올려 본 동안에는 전체를 다시 그린다 — 출력이 밀리면 줄 번호가 어긋난다', async () => {
  const { term, write, requests } = await terminal()
  term.scrollLines(-2)
  requests.length = 0
  await write(FRAME)
  assert.ok(requests.some(([start, end]) => start === 0 && end === ROWS - 1), JSON.stringify(requests))
})

test('다른 모드 끄기 · 여러 모드를 함께 끄는 신호는 xterm 그대로', async () => {
  const { term, write } = await terminal()
  await write('\x1b[?2004h\x1b[?2026h\x1b[?2004;2026l')
  assert.equal(term.modes.bracketedPasteMode, false)
  assert.equal(term.modes.synchronizedOutputMode, false)
})

test('xterm 안쪽을 못 찾으면 손대지 않는다', () => {
  let handler
  redrawChangedRowsOnly({ parser: { registerCsiHandler: (id, callback) => { if (id.final === 'l') handler = callback } }, buffer: { active: { cursorY: 0, baseY: 0, viewportY: 0 } }, refresh: () => assert.fail('부르면 안 된다') })
  assert.equal(handler([2026]), false)
})
