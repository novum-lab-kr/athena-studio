const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseBattery } = require('../src/lib/mac-battery.mts')

const output = (source, rest) => `Now drawing from '${source}'\n -InternalBattery-0 (id=26345571)\t${rest}\n`

test('parseBattery — 충전 중: 다 찰 때까지의 분 · 거의 다 찬 것(finishing charge)도 충전 중', () => {
  assert.deepEqual(parseBattery(output('AC Power', '98%; charging; 0:17 remaining present: true')), { percent: 98, charging: true, plugged: true, minutesLeft: 17 })
  assert.deepEqual(parseBattery(output('AC Power', '99%; finishing charge; 0:05 remaining present: true')), { percent: 99, charging: true, plugged: true, minutesLeft: 5 })
})

test('parseBattery — 배터리로 쓰는 중: 다 쓸 때까지의 분 · 아직 모르면 null', () => {
  assert.deepEqual(parseBattery(output('Battery Power', '64%; discharging; 5:12 remaining present: true')), { percent: 64, charging: false, plugged: false, minutesLeft: 312 })
  assert.deepEqual(parseBattery(output('Battery Power', '64%; discharging; (no estimate) present: true')), { percent: 64, charging: false, plugged: false, minutesLeft: null })
})

test('parseBattery — 다 찼거나 충전을 쉬면 plugged 만 true · 0:00 은 남은 시간이 아니다', () => {
  assert.deepEqual(parseBattery(output('AC Power', '100%; charged; 0:00 remaining present: true')), { percent: 100, charging: false, plugged: true, minutesLeft: null })
  assert.deepEqual(parseBattery(output('AC Power', '80%; AC attached; not charging present: true')), { percent: 80, charging: false, plugged: true, minutesLeft: null })
})

test('parseBattery — 상태 글 뒤에 ; 가 없어도 읽는다', () => {
  assert.deepEqual(parseBattery(output('Battery Power', '64%; discharging present: true')), { percent: 64, charging: false, plugged: false, minutesLeft: null })
})

test('parseBattery — 배터리 없는 맥 · UPS 만 있는 맥 · 알 수 없는 글은 null', () => {
  assert.equal(parseBattery("Now drawing from 'AC Power'\n"), null)
  assert.equal(parseBattery("Now drawing from 'AC Power'\n -UPS CP1500 (id=1)\t100%; charging; 0:10 remaining present: true\n"), null)
  assert.equal(parseBattery(output('AC Power', '0%; charging; (no estimate) present: false')), null)
  assert.equal(parseBattery(''), null)
})
