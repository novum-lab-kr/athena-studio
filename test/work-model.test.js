const test = require('node:test')
const assert = require('node:assert/strict')
const work = require('../src/lib/work-model.mts')

const NOW = Date.parse('2026-10-21T06:00:00.000Z')
// 진행 칸이 없는 옛 현황판 카드를 읽은 값
const NO_PROGRESS = { waitingFor: null, actionReason: null, blockedReason: '', lastActivity: 0, stage: null, stale: false }
const plan = (id, extra = {}) => ({ kind: 'plan', id, title: id, status: 'in_progress', column: 'doing', grade: 'light', mtime: NOW - 60000, ...extra })

test('목록: 진행 중은 내 답 기다림(열린 요청 · 막힘)이 맨 위 · 나머지는 마지막 움직임 순(모르면 파일 고친 시각)', () => {
  const cards = [
    plan('plans/task/idle.md', { mtime: NOW - 1000, agents: ['p1'] }),
    plan('plans/task/work.md', { working: true, lastActivity: NOW - 500 }),
    plan('plans/task/blocked.md', { status: 'blocked', blocked: '키가 없다', agents: ['p2'], lastActivity: NOW - 9000 }),
    plan('plans/feature/wait.md', { grade: 'formal', status: 'planned', column: 'plan', lastActivity: NOW - 8000 }),
    plan('plans/task/idle-old.md', { mtime: NOW - 99999, agents: ['p3'] }),
  ]
  const result = work.workList(cards, [{ plan: 'plans/feature/wait.md' }], NOW)
  assert.deepEqual(result.doing.map((item) => item.id), ['plans/feature/wait.md', 'plans/task/blocked.md', 'plans/task/work.md', 'plans/task/idle.md', 'plans/task/idle-old.md'])
  assert.deepEqual(result.doing.map((item) => item.waitingFor), ['answer', 'answer', null, null, null])
  assert.equal(result.doing[1].line, '키가 없다')
  assert.equal(result.doing[0].grade, 'formal')
  assert.equal(result.counts.doing, 5)
})

test('목록: 진행 중 · 리뷰 대기 · 막힘 계획서는 pane 이 없어도 든다 · 끝난 것은 아무것도 안 기다린다', () => {
  const cards = [
    plan('plans/task/none.md'),
    plan('plans/task/blocked-none.md', { status: 'blocked', blocked: '키가 없다' }),
    plan('plans/task/review-none.md', { status: 'ready_for_review', column: 'review' }),
    plan('plans/task/planned.md', { status: 'planned', column: 'plan' }),
    plan('plans/task/idle-pane.md', { agents: ['p1'] }),
    plan('plans/task/asked.md'),
    plan('plans/task/done-pane.md', { status: 'done', column: 'done', agents: ['p2'], mtime: NOW - 1000, waitingFor: 'agent' }),
  ]
  const result = work.workList(cards, [{ plan: 'plans/task/asked.md' }, { plan: 'plans/task/done-pane.md' }], NOW)
  assert.deepEqual(result.doing.map((item) => item.id).sort(), ['plans/task/asked.md', 'plans/task/blocked-none.md', 'plans/task/idle-pane.md', 'plans/task/none.md', 'plans/task/review-none.md'])
  assert.equal(result.counts.doing, 5)
  assert.deepEqual(result.done.map((item) => [item.id, item.waitingFor]), [['plans/task/done-pane.md', 'none']])
})

test('목록: 멈춘 일 — 현황판 stale 인 것만 따로 · 오래된 것부터 · 내 답을 기다리면 멈춘 일로 치지 않고 맨 위에', () => {
  const days = (count) => NOW - count * 86_400_000
  const cards = [
    plan('plans/task/fresh.md', { agents: ['p1'], lastActivity: NOW - 1000, waitingFor: 'agent' }),
    plan('plans/task/stale-4.md', { lastActivity: days(4), waitingFor: 'none', stale: true }),
    plan('plans/task/stale-9.md', { status: 'ready_for_review', column: 'review', lastActivity: days(9), waitingFor: 'none', stale: true }),
    plan('plans/task/stale-asked.md', { lastActivity: days(5), waitingFor: 'none', stale: true }),
    plan('plans/task/stale-done.md', { status: 'done', column: 'done', lastActivity: days(6), stale: true, doneAt: NOW - 1000 }),
  ]
  const result = work.workList(cards, [{ plan: 'plans/task/stale-asked.md' }], NOW)
  assert.deepEqual(result.doing.map((item) => item.id), ['plans/task/stale-asked.md', 'plans/task/fresh.md'])
  assert.deepEqual(result.stale.map((item) => item.id), ['plans/task/stale-9.md', 'plans/task/stale-4.md'])
  assert.equal(result.counts.doing, 2)
  const phone = work.mobileWork(cards, [{ plan: 'plans/task/stale-asked.md' }], NOW)
  assert.deepEqual(phone.stale.map((item) => item.id), result.stale.map((item) => item.id))
})

test('목록: 이슈 여럿이 한 계획서를 가리키면 한 줄만(앞의 것) — 멈춘 일 · 진행 중 모두', () => {
  const linked = plan('plans/task/shared.md', { lastActivity: NOW - 5 * 86_400_000, waitingFor: 'none', stale: true })
  const live = plan('plans/task/live.md', { agents: ['p1'], lastActivity: NOW - 1000, waitingFor: 'agent' })
  const cards = [
    { kind: 'issue', id: 'issues/a.md', title: '이슈 A', column: 'doing', linkedPlan: linked },
    { kind: 'issue', id: 'issues/b.md', title: '이슈 B', column: 'doing', linkedPlan: linked },
    { kind: 'issue', id: 'issues/c.md', title: '이슈 C', column: 'doing', linkedPlan: live },
    live,
  ]
  const result = work.workList(cards, [], NOW)
  assert.deepEqual(result.stale.map((item) => [item.id, item.title]), [['plans/task/shared.md', '이슈 A']])
  assert.deepEqual(result.doing.map((item) => item.id), ['plans/task/live.md'])
})

test('목록: 한 줄 요약 — 상태 메모 또는 다음 + 진행률', () => {
  const [item] = work.workList([plan('plans/task/a.md', { next: 'web 맞추기', progress: { checked: 2, total: 3 }, agents: ['p1'] })], [], NOW).doing
  assert.equal(item.line, 'web 맞추기 · 2/3')
  const [noted] = work.workList([plan('plans/task/b.md', { statusNote: '리뷰 대기', next: '무시', agents: ['p1'] })], [], NOW).doing
  assert.equal(noted.line, '리뷰 대기')
})

test('목록: 최근 끝난 것은 24시간 안 · 최근 순 · 보관한 것과 계획서 없는 이슈는 뺀다', () => {
  const cards = [
    plan('plans/task/old.md', { status: 'done', column: 'done', mtime: NOW - 25 * 3600000 }),
    plan('plans/task/new.md', { status: 'done', column: 'done', mtime: NOW - 3600000 }),
    plan('plans/task/archived.md', { archived: true }),
    { kind: 'issue', id: 'issues/x.md', title: '이슈만', column: 'issue' },
  ]
  const result = work.workList(cards, [], NOW)
  assert.deepEqual(result.done.map((item) => item.id), ['plans/task/new.md'])
  assert.equal(result.doing.length, 0)
  // 완료로 바뀐 시각(doneAt)이 있으면 그것으로 — 끝난 뒤 계획서를 고쳐 mtime 이 지금이어도 다시 "방금 완료" 가 아니다
  const edited = work.workList([
    plan('plans/task/edited.md', { status: 'done', column: 'done', mtime: NOW - 1000, doneAt: NOW - 30 * 3600000 }),
    plan('plans/task/fresh.md', { status: 'done', column: 'done', mtime: NOW - 26 * 3600000, doneAt: NOW - 3600000 }),
  ], [], NOW)
  assert.deepEqual(edited.done.map((item) => item.id), ['plans/task/fresh.md'])
})

test('목록: 이슈에 붙은 계획서는 이슈 제목 · 계획서 id 로', () => {
  const cards = [{ kind: 'issue', id: 'issues/i.md', title: '이슈 제목', column: 'doing', linkedPlan: { id: 'plans/task/p.md', status: 'in_progress', working: true, mtime: NOW } }]
  const [item] = work.workList(cards, [], NOW).doing
  assert.equal(item.id, 'plans/task/p.md')
  assert.equal(item.title, '이슈 제목')
  assert.equal(item.state, 'work')
})

const PLAN_MD = `# 쿠폰 적용 순서 바꾸기

## Checkpoint
- Updated: 2026-10-21 / 아테나
- Status: in_progress
- PR: https://github.com/acme/acme-api/pull/97 (머지)

### Progress
- [x] api 수정 — 머지
- [ ] web 할인 표시 순서 맞추기
- [ ] 리뷰

### Next
1. web 할인 표시 순서 맞추기

### Blocked
- 없음

### Validation
- api: lint · tsc · test(118) 통과
- web: 아직

### Decisions
- D1 쿠폰 먼저 계산
- D2 이미 발급한 쿠폰은 그대로

## 1. 개요
- 작업 유형: feature
- 요청 사항: 할인이 쿠폰보다 먼저 계산돼 결제 금액이 화면과 다르다
`

test('상세: 왜 · 정한 것 · 진행 · 검증 · 결과 · 다음', () => {
  const detail = work.planDetail(PLAN_MD)
  assert.equal(detail.why, '할인이 쿠폰보다 먼저 계산돼 결제 금액이 화면과 다르다')
  assert.deepEqual(detail.decided, ['D1 쿠폰 먼저 계산', 'D2 이미 발급한 쿠폰은 그대로'])
  assert.deepEqual(detail.progress, { checked: 1, total: 3, now: 'web 할인 표시 순서 맞추기' })
  assert.equal(detail.validation, 'api: lint · tsc · test(118) 통과')
  assert.deepEqual(detail.results, ['https://github.com/acme/acme-api/pull/97'])
  assert.equal(detail.next, 'web 할인 표시 순서 맞추기')
  assert.equal(detail.blocked, '')
})

test('상세: 요청 사항이 없으면 제목 아래 첫 문단 · 비어 있어도 깨지지 않는다', () => {
  assert.equal(work.planDetail('# 일\n\n로그인 오류 고치기\n\n## Checkpoint\n- Status: planned\n').why, '로그인 오류 고치기')
  // 사람용 앞부분이 있는 계획서 — 제목 아래 문단이 없으면 "한눈에 보기" 첫 문단(표 · 틀 안내 글은 건너뛴다)
  assert.equal(work.planDetail('# 일\n\n## 한눈에 보기\n지도에 혼잡도를 색으로 보여 준다.\n\n| 항목 | 내용 |\n|---|---|\n| 상태 | 진행 중 |\n\n## 목표\n- 색\n\n---\n\n## Checkpoint\n- Status: planned\n').why, '지도에 혼잡도를 색으로 보여 준다.')
  assert.equal(work.planDetail('# 일\n\n## 한눈에 보기\n(무엇을 왜 하는지 두세 문장)\n\n| 항목 | 내용 |\n|---|---|\n\n## Checkpoint\n- Status: planned\n').why, '')
  const empty = work.planDetail('')
  assert.equal(empty.why, '')
  assert.deepEqual(empty.progress, { checked: 0, total: 0, now: '' })
  assert.deepEqual(empty.decided, [])
})

test('상세: 고치지 않은 템플릿 자리 줄은 진행 칸으로 세지 않는다(코어가 알려 준 줄)', () => {
  const placeholder = '- [ ] (작업) → 확인: (방법) → 성공 조건: (기대 결과)'
  const text = `# 일\n\n## Checkpoint\n- Status: done\n\n### Progress\n- [x] 구현\n${placeholder}\n\n### Next\n1. 없음\n`
  assert.deepEqual(work.planDetail(text).progress, { checked: 1, total: 2, now: '(작업) → 확인: (방법) → 성공 조건: (기대 결과)' })
  assert.deepEqual(work.planDetail(text, [placeholder]).progress, { checked: 1, total: 1, now: '' })
})

test('다이어그램 목록: 앱 언어 목록이 있으면 그것 · 없거나 한국어면 index.html', () => {
  const files = new Set(['index.html', 'index.en.html', 'index.ja.html'])
  const exists = (file) => files.has(file)
  assert.equal(work.diagramIndexFile('ko', exists), 'index.html')
  assert.equal(work.diagramIndexFile('en', exists), 'index.en.html')
  assert.equal(work.diagramIndexFile('ja', exists), 'index.ja.html')
  // 언어별 목록을 만들지 않는 옛 코어 · 이상한 값은 한국어 목록
  assert.equal(work.diagramIndexFile('zh', exists), 'index.html')
  assert.equal(work.diagramIndexFile('../x', () => true), 'index.html')
})

test('폰 목록(mobileWork): 맥 [작업] 과 같은 묶음 · 순서 · 칸 — html 경로만 빼고 agents 는 pane id 문자열만', () => {
  const cards = [
    plan('plans/task/work.md', { working: true, html: '/abs/plans/task/work.html', agents: ['p1', { id: 'p9' }, 7], next: '시험 추가', progress: { checked: 1, total: 4 } }),
    plan('plans/feature/wait.md', { grade: 'formal', scope: 'hermes' }),
    plan('plans/task/planned.md', { status: 'planned', column: 'plan' }),
    plan('plans/task/done.md', { status: 'done', column: 'done', doneAt: NOW - 5000, html: '/abs/plans/task/done.html' }),
  ]
  const requests = [{ plan: 'plans/feature/wait.md', state: 'answered' }]
  const mac = work.workList(cards, requests, NOW)
  const phone = work.mobileWork(cards, requests, NOW)
  assert.deepEqual(phone.doing.map((item) => item.id), mac.doing.map((item) => item.id))
  assert.deepEqual(phone.done.map((item) => item.id), mac.done.map((item) => item.id))
  assert.deepEqual(phone.doing, [
    { id: 'plans/feature/wait.md', title: 'plans/feature/wait.md', line: '', state: 'wait', grade: 'formal', maintenance: true, agents: [], mtime: NOW - 60000, doneAt: NOW - 60000, ...NO_PROGRESS, waitingFor: 'answer', actionReason: 'question' },
    { id: 'plans/task/work.md', title: 'plans/task/work.md', line: '시험 추가 · 1/4', state: 'work', grade: 'light', maintenance: false, agents: ['p1'], mtime: NOW - 60000, doneAt: NOW - 60000, ...NO_PROGRESS },
  ])
  assert.deepEqual(phone.done, [{ id: 'plans/task/done.md', title: 'plans/task/done.md', line: '', state: 'done', grade: 'light', maintenance: false, agents: [], mtime: NOW - 60000, doneAt: NOW - 5000, ...NO_PROGRESS, waitingFor: 'none' }])
  assert.equal(JSON.stringify(phone).includes('/abs/'), false, 'html 절대 경로는 싣지 않는다')
  assert.deepEqual(work.mobileWork(null, null, NOW), { doing: [], done: [], stale: [] })
})

test('진행 칸: 현황판 값을 그대로 옮긴다 · 이슈에 붙은 계획서도 · 열린 요청은 앱 목록이 먼저 · 옛 현황판(칸 없음 · 틀린 모양)은 빈 값', () => {
  const stage = { steps: { checked: 2, total: 5 }, review: { round: 1, max: 3 }, fresh: 2 }
  const progress = { waitingFor: 'review', lastActivity: NOW - 5000, stage, stale: false }
  const cards = [
    plan('plans/task/review.md', { ...progress, agents: ['p1'] }),
    { kind: 'issue', id: 'issues/a.md', title: '이슈 A', column: 'doing', linkedPlan: plan('plans/task/linked.md', { ...progress, agents: ['p2'], waitingFor: 'none', stale: true, lastActivity: NOW - 4 * 86_400_000 }) },
    plan('plans/task/asked.md', { ...progress, waitingFor: 'agent' }),
    plan('plans/task/old.md', { agents: ['p3'], waitingFor: 'later', stage: { steps: 'x', review: { round: 1 }, fresh: 'a' }, stale: 'yes', lastActivity: 'x' }),
  ]
  const list = work.workList(cards, [{ plan: 'plans/task/asked.md' }], NOW)
  const byId = new Map([...list.doing, ...list.stale].map((item) => [item.id, item]))
  assert.deepEqual(['waitingFor', 'lastActivity', 'stage', 'stale'].map((key) => byId.get('plans/task/review.md')[key]), ['review', NOW - 5000, stage, false])
  assert.deepEqual([byId.get('plans/task/linked.md').waitingFor, byId.get('plans/task/linked.md').stale], ['none', true])
  assert.equal(byId.get('plans/task/asked.md').waitingFor, 'answer')
  assert.deepEqual(['waitingFor', 'lastActivity', 'stage', 'stale'].map((key) => byId.get('plans/task/old.md')[key]), [null, 0, { steps: null, review: null, fresh: 0 }, false])
  const phone = new Map(work.mobileWork(cards, [], NOW).doing.map((item) => [item.id, item]))
  assert.deepEqual(phone.get('plans/task/review.md').stage, stage)
})

test('폰 작업 읽기(createWorkPeek): 맥처럼 현황판을 띄워 읽는다 · 겹친 부름은 한 번 · 띄운 뒤 잠깐은 읽기만 · 꺼졌으면 다시 띄운다', async () => {
  const cards = [plan('plans/task/work.md', { working: true })]
  let clock = NOW, ensures = 0, reads = 0, up = false, release = null
  const peek = work.createWorkPeek({
    dir: () => '/body',
    ensure: async () => {
      ensures += 1
      if (release) await release
      up = true
      return { ok: true }
    },
    cards: async () => {
      reads += 1
      return up ? cards : null
    },
    requests: () => [],
    now: () => clock,
    reuseMs: 1000,
  })
  // 겹친 부름 셋 — 띄우기 한 번을 같이 기다린다
  let open
  release = new Promise((resolve) => (open = resolve))
  const together = [peek(), peek(), peek()]
  open()
  const results = await Promise.all(together)
  assert.equal(ensures, 1)
  for (const result of results) assert.deepEqual(result.doing.map((item) => item.id), ['plans/task/work.md'])
  assert.equal(results[0].boardUp, true)
  assert.equal(results[0].boardError, null)
  release = null
  // 재사용 시간 안 — 띄우기(pack status)를 다시 돌리지 않고 읽기만
  clock += 500
  await peek()
  assert.equal(ensures, 1)
  // 그 사이 현황판이 꺼졌으면 바로 다시 띄운다
  up = false
  assert.equal((await peek()).boardUp, true)
  assert.equal(ensures, 2)
  // 재사용 시간이 지나면 다시 확인한다
  clock += 1001
  await peek()
  assert.equal(ensures, 3)
  assert.ok(reads >= 4)
})

test('폰 작업 읽기(createWorkPeek): 못 띄우면 던지지 않고 boardUp:false + 이유 한 줄 · 읽는 사이 팩이 바뀌면 지난 팩 카드를 안 보낸다', async () => {
  const failed = work.createWorkPeek({ dir: () => '/body', ensure: async () => ({ ok: false, error: '포트 4814 를 다른 프로그램이 쓰고 있어요' }), cards: async () => null, requests: () => [] })
  assert.deepEqual(await failed(), { boardUp: false, boardError: '포트 4814 를 다른 프로그램이 쓰고 있어요', doing: [], done: [], stale: [] })
  const thrown = work.createWorkPeek({ dir: () => '/body', ensure: async () => { throw new Error('boom') }, cards: async () => null, requests: () => [] })
  assert.deepEqual(await thrown(), { boardUp: false, boardError: null, doing: [], done: [], stale: [] })
  // 띄웠다는데 못 읽음
  const unreadable = work.createWorkPeek({ dir: () => '/body', ensure: async () => ({ ok: true }), cards: async () => null, requests: () => [] })
  assert.deepEqual(await unreadable(), { boardUp: false, boardError: null, doing: [], done: [], stale: [] })
  let dir = '/body-a'
  const switched = work.createWorkPeek({
    dir: () => dir,
    ensure: async () => ({ ok: true }),
    cards: async () => {
      dir = '/body-b'
      return [plan('plans/task/a.md', { working: true })]
    },
    requests: () => [],
  })
  assert.deepEqual(await switched(), { boardUp: false, boardError: null, doing: [], done: [], stale: [] })
})

test('폰 작업 읽기(createWorkPeek onReady): 현황판을 띄우는 동안 붙잡지 않는다 · 다 뜨면 한 번 알린다 · 못 띄웠으면 알린 뒤 다시 읽어도 또 띄우지 않는다', { timeout: 5000 }, async () => {
  const cards = [plan('plans/task/work.md', { working: true })]
  let clock = NOW, ensures = 0, up = false, open = null, outcome = { ok: true }
  const peek = work.createWorkPeek({
    dir: () => '/body',
    ensure: () => {
      ensures += 1
      return new Promise((resolve) => (open = () => resolve(outcome)))
    },
    cards: async () => (up ? cards : null),
    requests: () => [],
    now: () => clock,
    startWaitMs: 5,
    starting: () => '띄우는 중',
  })
  const starting = { boardUp: false, boardError: '띄우는 중', doing: [], done: [], stale: [] }
  let ready = 0
  let settle
  let told = new Promise((resolve) => (settle = resolve))
  const onReady = () => {
    ready += 1
    settle()
  }
  // 띄우기가 안 끝나도 답은 온다 · 같은 폰이 여러 번 읽어도 알림은 한 번
  assert.deepEqual(await peek({ onReady }), starting)
  assert.deepEqual(await peek({ onReady }), starting)
  assert.equal(ensures, 1)
  assert.equal(ready, 0)
  up = true
  open()
  await told
  assert.equal(ready, 1)
  assert.equal((await peek({ onReady })).boardUp, true)
  assert.equal(ensures, 1, '방금 띄운 것은 읽기만')
  // 못 띄움 — 알림을 받고 바로 다시 읽으면 까닭을 그대로 주고 또 띄우지 않는다(알림 → 읽기 → 띄우기가 돌지 않게)
  up = false
  outcome = { ok: false, error: '못 띄움' }
  told = new Promise((resolve) => (settle = resolve))
  assert.deepEqual(await peek({ onReady }), starting)
  open()
  await told
  assert.equal(ready, 2)
  assert.deepEqual(await peek({ onReady }), { ...starting, boardError: '못 띄움' })
  assert.equal(ensures, 2)
  // 잠깐 지나면 다시 띄워 본다
  clock += 60_000
  assert.deepEqual(await peek({ onReady }), starting)
  assert.equal(ensures, 3)
  open()
})

test('폰 작업 읽기(createWorkPeek onReady): 카드 읽기가 제한 시간을 넘긴 뒤 띄우기로 넘어가면 바로 띄우는 중으로 답하고 다 뜨면 알린다', { timeout: 5000 }, async () => {
  const cards = [plan('plans/task/work.md', { working: true })]
  let ensures = 0, open = null, readCards = async () => cards
  const peek = work.createWorkPeek({
    dir: () => '/body',
    ensure: () => {
      ensures += 1
      return ensures === 1 ? Promise.resolve({ ok: true }) : new Promise((resolve) => (open = () => resolve({ ok: true })))
    },
    cards: () => readCards(),
    requests: () => [],
    now: () => NOW,
    startWaitMs: 5,
    starting: () => '띄우는 중',
  })
  assert.equal((await peek()).boardUp, true)
  // 재사용 기간 안 — 떠 있던 현황판이 제한 시간(5ms)을 넘겨서야 못 읽음으로 끝나고, 다시 띄우기는 계속 걸린다
  readCards = () => new Promise((resolve) => setTimeout(() => resolve(null), 40))
  let settle
  const told = new Promise((resolve) => (settle = resolve))
  assert.deepEqual(await peek({ onReady: () => settle() }), { boardUp: false, boardError: '띄우는 중', doing: [], done: [], stale: [] })
  assert.equal(ensures, 2)
  readCards = async () => cards
  open()
  await told
  assert.equal((await peek()).boardUp, true)
  // 늦어도 카드가 읽히면 띄우는 중이라고 하지 않는다
  readCards = () => new Promise((resolve) => setTimeout(() => resolve(cards), 40))
  assert.equal((await peek({ onReady: () => assert.fail('띄우지 않았는데 알림') })).boardUp, true)
  assert.equal(ensures, 2)
})

test('폰 작업 읽기(createWorkPeek launch:false): 띄우지 않고 떠 있는 것만 읽는다', async () => {
  let ensures = 0, up = false
  const peek = work.createWorkPeek({
    dir: () => '/body',
    ensure: async () => {
      ensures += 1
      up = true
      return { ok: true }
    },
    cards: async () => (up ? [plan('plans/task/work.md', { working: true })] : null),
    requests: () => [],
    now: () => NOW,
  })
  assert.deepEqual(await peek({ launch: false }), { boardUp: false, boardError: null, doing: [], done: [], stale: [] })
  assert.equal(ensures, 0)
  up = true
  assert.deepEqual((await peek({ launch: false })).doing.map((item) => item.id), ['plans/task/work.md'])
  assert.equal(ensures, 0)
})

test('작업 목록 알림(createWorkWatch): 폰이 붙어 있을 때만 주기로 읽고 달라졌을 때만 changed · 요청 변화는 바로', async () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const none = { boardUp: false, boardError: null, doing: [], done: [] }
  let current = none, reads = 0, tick = null, cleared = 0
  const watch = work.createWorkWatch({
    read: async () => {
      reads += 1
      return current
    },
    setTimer: (run) => {
      tick = run
      return 'timer'
    },
    clearTimer: (timer) => {
      assert.equal(timer, 'timer')
      tick = null
      cleared += 1
    },
  })
  const heard = []
  const phone = { changed: (parts) => heard.push(parts) }
  const other = { changed: () => { throw new Error('boom') } }
  // 붙은 폰이 없으면 타이머도 읽기도 없다 · 요청 변화도 보낼 곳이 없다
  assert.equal(watch.watching(), false)
  watch.requestsChanged()
  await settle()
  assert.equal(reads, 0)
  // 붙으면 기준을 한 번 읽는다(알리지 않는다)
  watch.add(other)
  watch.add(phone)
  await settle()
  assert.equal(watch.watching(), true)
  assert.equal(reads, 1)
  assert.deepEqual(heard, [])
  // 그대로면 조용 · 달라지면 한 번
  tick()
  await settle()
  assert.deepEqual(heard, [])
  current = { ...none, boardUp: true, doing: [{ id: 'plans/task/a.md' }] }
  tick()
  await settle()
  tick()
  await settle()
  assert.deepEqual(heard, [['work']])
  // 요청이 바뀌면 타이머를 기다리지 않고 바로 — 그 변화로 달라진 목록을 다음 주기에 또 알리지 않는다
  current = { ...current, doing: [{ id: 'plans/task/a.md', state: 'wait' }] }
  watch.requestsChanged()
  assert.deepEqual(heard, [['work'], ['requests', 'work']])
  await settle()
  tick()
  await settle()
  assert.equal(heard.length, 2)
  // 모두 끊기면 타이머를 끈다 · 다시 붙으면 새 기준부터
  watch.remove(phone)
  assert.equal(watch.watching(), true)
  watch.remove(other)
  assert.equal(watch.watching(), false)
  assert.equal(cleared, 1)
  current = none
  watch.add(phone)
  await settle()
  tick()
  await settle()
  assert.equal(heard.length, 2)
})

test('사용량 알림(createWorkWatch parts): 달라졌을 때 넘긴 칸으로 알린다', async () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  let current = { boardUp: false, tools: [] }, tick = null
  const watch = work.createWorkWatch({ read: async () => current, parts: ['usage'], setTimer: (run) => ((tick = run), 'timer'), clearTimer: () => {} })
  const heard = []
  watch.add({ changed: (parts) => heard.push(parts) })
  await settle()
  tick()
  await settle()
  assert.deepEqual(heard, [])
  current = { boardUp: true, tools: [{ toolId: 'claude', tool: 'Claude', windows: [{ minutes: 300, label: '5시간', percent: 10, resetAt: null }] }] }
  tick()
  await settle()
  assert.deepEqual(heard, [['usage']])
})

test('폰 카드 둘째 줄(phoneLine): "(누가 · 날짜 시각)" 머리 · 강조 표시를 빼고 공백을 한 칸으로 · 길면 잘라 …', () => {
  assert.equal(work.phoneLine('(아테나 · 2026-11-12 22:40) **리뷰** 지적   반영 `a.ts` · 1/4'), '리뷰 지적 반영 a.ts · 1/4')
  assert.equal(work.phoneLine('시험 추가 · 1/4'), '시험 추가 · 1/4')
  assert.equal(work.phoneLine('(괄호 안 설명) 그대로'), '(괄호 안 설명) 그대로')
  const long = work.phoneLine('가'.repeat(200))
  assert.equal([...long].length, work.PHONE_LINE_MAX)
  assert.ok(long.endsWith('…'))
  // 폰 목록에 실린다 — 맥 목록은 그대로
  const cards = [{ id: 'plans/task/a.md', kind: 'plan', title: 'a', status: 'in_progress', column: 'doing', working: true, next: '(아테나 · 2026-11-12 22:40) 다음 일', agents: ['p1'] }]
  assert.equal(work.workList(cards).doing[0]?.line, '(아테나 · 2026-11-12 22:40) 다음 일')
  assert.equal(work.mobileWork(cards).doing[0]?.line, '다음 일')
})

test('staleChoices — plans/…md 와 close · resume · keep 만 · 하나라도 틀리면 null', () => {
  const { staleChoices, STALE_MAX } = work
  assert.deepEqual(staleChoices([{ id: 'plans/task/a.md', choice: 'close', extra: 1 }, { id: 'plans/b.md', choice: 'keep' }]), [{ id: 'plans/task/a.md', choice: 'close' }, { id: 'plans/b.md', choice: 'keep' }])
  for (const bad of [null, 'x', [], [{ id: 'plans/../a.md', choice: 'close' }], [{ id: 'issues/a.md', choice: 'keep' }], [{ id: 'plans/a.md', choice: 'archive' }], [{ id: 'plans/a.md' }], [{ id: 'plans/a.md', choice: 'keep' }, 'plans/b.md']]) {
    assert.equal(staleChoices(bad), null, JSON.stringify(bad))
  }
  assert.equal(staleChoices(Array.from({ length: STALE_MAX + 1 }, (_, index) => ({ id: `plans/${index}.md`, choice: 'keep' }))), null)
})

test('Action required 이유: 열린 요청 Question · 막힘 Blocked(+ 막힌 이유) · pane 입력 대기 Prompt · 옛 현황판은 대신 정한다 · 폰에도 싣는다', () => {
  const cards = [
    plan('plans/task/asked.md', { status: 'blocked', blocked: '키가 없다', waitingFor: 'answer', actionReason: 'question' }),
    plan('plans/task/blocked.md', { status: 'blocked', blocked: '스테이징 DB 권한이 없다', waitingFor: 'answer', actionReason: 'blocked' }),
    plan('plans/task/prompt.md', { agents: ['p1'], waitingFor: 'answer', actionReason: 'prompt' }),
    plan('plans/task/old-blocked.md', { status: 'blocked', blocked: '옛 현황판' }),
    plan('plans/task/old-prompt.md', { agents: ['p2'], waitingFor: 'answer' }),
    plan('plans/task/work.md', { agents: ['p3'], waitingFor: 'agent', actionReason: 'blocked' }),
  ]
  const list = work.workList(cards, [{ plan: 'plans/task/asked.md' }], NOW)
  const byId = new Map(list.doing.map((item) => [item.id, item]))
  const reasons = (id) => [byId.get(id).actionReason, byId.get(id).blockedReason]
  assert.deepEqual(reasons('plans/task/asked.md'), ['question', ''])
  assert.deepEqual(reasons('plans/task/blocked.md'), ['blocked', '스테이징 DB 권한이 없다'])
  assert.deepEqual(reasons('plans/task/prompt.md'), ['prompt', ''])
  assert.deepEqual(reasons('plans/task/old-blocked.md'), ['blocked', '옛 현황판'])
  assert.deepEqual(reasons('plans/task/old-prompt.md'), ['prompt', ''])
  assert.deepEqual(reasons('plans/task/work.md'), [null, ''], 'Action required 가 아니면 이유 없음')
  const phone = new Map(work.mobileWork(cards, [{ plan: 'plans/task/asked.md' }], NOW).doing.map((item) => [item.id, item]))
  assert.deepEqual([phone.get('plans/task/blocked.md').actionReason, phone.get('plans/task/blocked.md').blockedReason], ['blocked', '스테이징 DB 권한이 없다'])
  assert.equal(phone.get('plans/task/asked.md').actionReason, 'question')
  // 맥 [작업] Blocked ✕ 닫기는 현황판이 이유 칸을 실었을 때만 — 옛 현황판(칸 없음)이면 대신 정한 blocked 여도 false · 폰에는 싣지 않는다
  assert.deepEqual(['blocked', 'old-blocked'].map((name) => byId.get(`plans/task/${name}.md`).reasonSent), [true, false])
  assert.equal('reasonSent' in phone.get('plans/task/blocked.md'), false)
})

test('Action required 이유: 권한 창 알림 요청(permission)은 Question 이 아니라 Prompt · 질문이 같이 열렸으면 Question · 막힘이면 Blocked', () => {
  const cards = [
    plan('plans/task/perm.md', { agents: ['p1'] }),
    plan('plans/task/perm-asked.md', { agents: ['p2'] }),
    plan('plans/task/perm-blocked.md', { status: 'blocked', blocked: '키가 없다' }),
  ]
  const requests = [
    { plan: 'plans/task/perm.md', permission: true },
    { plan: 'plans/task/perm-asked.md', permission: true },
    { plan: 'plans/task/perm-asked.md' },
    { plan: 'plans/task/perm-blocked.md', permission: true },
  ]
  const byId = new Map(work.workList(cards, requests, NOW).doing.map((item) => [item.id, item]))
  assert.deepEqual(['perm', 'perm-asked', 'perm-blocked'].map((name) => [byId.get(`plans/task/${name}.md`).waitingFor, byId.get(`plans/task/${name}.md`).actionReason]), [
    ['answer', 'prompt'],
    ['answer', 'question'],
    ['answer', 'blocked'],
  ])
})
