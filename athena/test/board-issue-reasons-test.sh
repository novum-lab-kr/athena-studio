#!/usr/bin/env bash
# 이슈 탭 Action required 줄의 사유 — 겹치는 모든 조합에서 빠지는 사유가 없는지 본다.
# 서버 진행 칸(plan-progress.mjs)의 실제 값으로 카드를 만들고 index.html 의 표시 함수를 VM 에서 부른다. 브라우저 · 서버 · 사용자 데이터는 열지 않는다.
# BOARD_HTML=<다른 index.html> 로 고치기 전 화면과 견줄 수 있다.
. "$(dirname "$0")/_lib.sh"
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
node --input-type=module - <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { planProgress } from './scripts/board/plan-progress.mjs'

const html = readFileSync(process.env.BOARD_HTML || './scripts/board/index.html', 'utf8')
const ko = readFileSync('./scripts/board/i18n/ko.json', 'utf8')
const say = JSON.parse(ko)
const line = (pattern) => { const found = html.match(pattern); assert.ok(found, `index.html 에서 못 찾음: ${pattern}`); return found[0] }
const from = html.indexOf('  const doneReady ='), until = html.indexOf('  // 맡은 pane')
assert.ok(from > 0 && until > from, '이슈 줄 표시 함수를 못 찾음')
const source = [
  `const I18N = { lang: 'ko', dict: ${ko}, fallback: ${ko} };`,
  line(/  const t = .+;/), line(/  const esc = .+;/), line(/  const CHIP_STATUS = .+;/), line(/  const isFinished = .+;/), line(/  const WAITS = .+;/), line(/  const waitOf = .+;/),
  html.slice(from, until),
].join('\n')
const { bucketOf, leadWord } = runInNewContext(`${source}\n({ bucketOf, leadWord })`, {})
const wordsOf = (card) => [...leadWord(card).matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((found) => found[1])

let count = 0
const check = (name, test) => { test(); count++; console.log(`  ✔ ${name}`) }
const context = { requested: false, prompt: false, queued: false, reviewing: false, working: false, eventAt: 0, fresh: 0, paneAt: 0, now: 1 }
const FLAGS = ['question', 'prompt', 'blocked', 'failed', 'ready']
const cardOf = (on, extra = {}) => {
  const status = on.blocked ? 'blocked' : 'in_progress'
  const handoff = on.failed ? 'failed' : extra.handoff || ''
  const progress = planProgress({ status, mtime: 1, progress: null, handoff, flow: { mergeReview: false, review: null } }, { ...context, requested: on.question, prompt: on.prompt, ...extra.context })
  return { kind: 'issue', status: 'in_progress', severity: 'high', blocked: on.blocked ? '막힌 이유' : '', doneCheck: { ready: on.ready, checks: on.ready ? [{ ok: true }] : [] }, linkedPlan: { status, handoff, ...progress } }
}
const expectedOf = (on) => [
  on.blocked && say['issue.blocked'],
  (on.question || on.prompt) && say['issue.inputNeeded'],
  on.failed && say['issue.actionsFailed'],
  on.ready && say['issue.doneReady'],
].filter(Boolean)
const combos = Array.from({ length: 2 ** FLAGS.length }, (_, mask) => Object.fromEntries(FLAGS.map((flag, index) => [flag, Boolean(mask & (1 << index))])))
const nameOf = (on) => FLAGS.filter((flag) => on[flag]).join(' + ') || '없음'

check(`사유 ${FLAGS.length}개의 모든 조합 ${combos.length}개 — 켜진 사유가 한 번씩 다 보인다`, () => {
  const missed = combos.filter((on) => expectedOf(on).length).flatMap((on) => {
    const card = cardOf(on), shown = wordsOf(card)
    assert.equal(bucketOf(card), 'action', nameOf(on))
    return JSON.stringify(shown) === JSON.stringify(expectedOf(on)) ? [] : [`${nameOf(on)}: 기대 ${expectedOf(on).join(' · ')} / 보임 ${shown.join(' · ')}`]
  })
  assert.deepEqual(missed, [])
})
check('Actions 실패 · 완료 가능으로 든 줄도 Review · CI · Running 을 같이 보인다', () => {
  for (const [wait, extra] of [['review', { context: { reviewing: true } }], ['agent', { context: { working: true } }]]) {
    for (const on of [{ failed: true }, { ready: true }, { failed: true, ready: true }]) {
      assert.deepEqual(wordsOf(cardOf(on, extra)), [...expectedOf(on), say[`progress.short.${wait}`]], `${nameOf(on)} + ${wait}`)
    }
  }
  assert.deepEqual(wordsOf(cardOf({ ready: true }, { handoff: 'running' })), [say['issue.doneReady'], say['issue.actionsRunning']])
})
check('사유가 없으면 In progress · 확인 칸이 빈 이슈는 완료 가능이 아니다', () => {
  const card = cardOf({})
  assert.equal(bucketOf(card), 'doing')
  assert.equal(bucketOf({ ...card, doneCheck: { ready: true, checks: [] } }), 'doing')
})
check('계획서 없는 이슈도 막힘 · Actions 실패 · 완료 가능이 겹치면 다 보인다', () => {
  const card = { kind: 'issue', status: 'in_progress', blocked: '이유', handoff: 'failed', doneCheck: { ready: true, checks: [{ ok: true }] } }
  assert.deepEqual(wordsOf(card), [say['issue.blocked'], say['issue.actionsFailed'], say['issue.doneReady']])
})
console.log(`✅ ${count}개 통과`)
JS
