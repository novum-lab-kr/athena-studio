// delegate.sh 가 workspace 탭에 pane 을 덧붙일 자리 — athena/scripts/pane-split-pick.mjs pickSplit
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const load = () => import(path.join(__dirname, '..', 'athena', 'scripts', 'pane-split-pick.mjs'))
const pane = (id, cols, rows) => ({ id, tab_id: 't1', cols, rows })

test('가장 큰 pane 을 긴 쪽으로 반 — 넓으면 좌우 · 높으면 위아래', async () => {
  const { pickSplit } = await load()
  assert.deepEqual(pickSplit([pane('p1', 181, 67)]), { pane: 'p1', direction: 'right' })
  assert.deepEqual(pickSplit([pane('p1', 90, 67), pane('p2', 90, 67)]), { pane: 'p1', direction: 'down' })
  assert.deepEqual(pickSplit([pane('p1', 90, 33), pane('p2', 90, 33), pane('p3', 90, 67)]), { pane: 'p3', direction: 'down' })
})

test('폭 40칸 · 높이 10줄보다 작아지는 자르기는 하지 않는다 — 긴 쪽이 안 되면 다른 쪽 · 그것도 안 되면 다음 pane · 없으면 null', async () => {
  const { pickSplit, MIN_COLS } = await load()
  assert.equal(MIN_COLS, 40)
  // 넓지만 좌우로 자르면 40칸 미만(79 → 39) — 위아래로
  assert.deepEqual(pickSplit([pane('p1', 79, 30)]), { pane: 'p1', direction: 'down' })
  assert.deepEqual(pickSplit([pane('p1', 81, 30)]), { pane: 'p1', direction: 'right' })
  // 가장 큰 것이 어느 쪽도 안 되면 다음 pane
  assert.deepEqual(pickSplit([pane('p1', 79, 20), pane('p2', 60, 25)]), { pane: 'p2', direction: 'down' })
  assert.equal(pickSplit([pane('p1', 79, 20), pane('p2', 45, 16)]), null)
  // 2026-11-30 슝 탭 실측 크기 — 2칸 pane 은 고르지 않고 나눈 결과가 40칸 미만이 되지 않는다
  const syung = [pane('p1p3', 2, 67), pane('p1p8', 181, 67), pane('p1pa', 89, 67), pane('p1pm', 43, 67), pane('p1pp', 20, 67), pane('p1pq', 8, 67), pane('p1pw', 2, 67)]
  const picked = pickSplit(syung)
  const base = syung.find((entry) => entry.id === picked.pane)
  assert.ok(picked.direction === 'right' ? Math.floor((base.cols - 1) / 2) >= 40 : base.cols >= 40, JSON.stringify(picked))
  assert.equal(pickSplit([pane('p1', 2, 67), pane('p2', 8, 67)]), null)
})

test('방향을 정해 주면 그 방향만 · 이상한 크기는 건너뛴다 · 크기 칸이 없으면(옛 데몬) 첫 pane', async () => {
  const { pickSplit } = await load()
  assert.deepEqual(pickSplit([pane('p1', 181, 67)], 'down'), { pane: 'p1', direction: 'down' })
  assert.equal(pickSplit([pane('p1', 181, 15)], 'down'), null)
  assert.deepEqual(pickSplit([pane('p1', 0, 67), pane('p2', 'x', 67), pane('p3', 100, 30)]), { pane: 'p3', direction: 'right' })
  assert.deepEqual(pickSplit([{ id: 'p1' }, { id: 'p2' }]), { pane: 'p1', direction: null })
  assert.equal(pickSplit([]), null)
})
