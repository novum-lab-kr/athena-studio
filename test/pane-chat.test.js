// 폰 채팅 보기 — 대화 기록 줄 → 말풍선 메시지(src/lib/pane-chat.mts) · 기록 파일 찾기 · 따라 읽기(src/main/pane-chat.mts)
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { tempDir } = require('./temp-dirs')
const { chatMessagesFromRecord, chatMessagesFromChunk, userText, toolCallAt, toolResultIn, chatToolDetail, CHAT_TEXT_MAX, CHAT_TOOL_RESULT_LINES } = require('../src/lib/pane-chat.mts')
const { createPaneChat, paneSession, sessionFile, readToolDetail, CHAT_SCAN_MS } = require('../src/main/pane-chat.mts')

const AT = '2026-12-01T14:00:00.000Z'
const SESSION = 'aaaaaaaa-1111-2222-3333-444444444444'
const SESSION2 = 'bbbbbbbb-1111-2222-3333-444444444444'

test('Claude — 사람 글은 줄바꿈 그대로 · 붙여넣은 알림은 풀고 · 명령 · 메타 · 도구 결과는 뺀다', () => {
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', timestamp: AT, message: { content: '고쳐 줘\n```js\nconst a = 1\n```' } }, '10'), [
    { id: '10.0', role: 'user', text: '고쳐 줘\n```js\nconst a = 1\n```', at: AT },
  ])
  assert.equal(chatMessagesFromRecord({ type: 'user', message: { content: '\n\n<pasted_content id="66f9">\n[fe → 아테나] 끝\n</pasted_content>' } }, '1')[0].text, '[fe → 아테나] 끝')
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }, '1'), [])
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', message: { content: '<task-notification>\n<task-id>x</task-id>' } }, '1'), [])
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', isMeta: true, message: { content: '숨은 글' } }, '1'), [])
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', message: { content: [{ type: 'tool_result', content: '출력' }] } }, '1'), [])
  // 그림은 바이트 없이 글 끝에 장 수만 · 그림만 붙인 줄도 표시 · 시스템 글에 붙은 그림은 같이 뺀다
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', message: { content: [{ type: 'text', text: '이 그림 봐 [Image #1]' }, { type: 'image', source: { type: 'base64', data: 'AAAA' } }] } }, '1').map((item) => item.text), ['이 그림 봐 [Image #1]\n\n🖼 그림 1장'])
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', message: { content: [{ type: 'image', source: {} }, { type: 'image', source: {} }] } }, '1').map((item) => item.text), ['🖼 그림 2장'])
  assert.deepEqual(chatMessagesFromRecord({ type: 'user', message: { content: [{ type: 'text', text: '<command-name>/x</command-name>' }, { type: 'image', source: {} }] } }, '1'), [])
  const longWithImage = chatMessagesFromRecord({ type: 'user', message: { content: [{ type: 'text', text: 'y'.repeat(CHAT_TEXT_MAX + 5) }, { type: 'image', source: {} }] } }, '1')[0]
  assert.equal(longWithImage.cut, true)
  assert.ok(longWithImage.text.endsWith('\n\n🖼 그림 1장'))
  // 대화 줄이 아닌 것(api-request-blob 등)은 같은 content 를 담아도 뺀다
  assert.deepEqual(chatMessagesFromRecord({ type: 'api-request-blob', message: { content: '글' } }, '1'), [])
})

test('Claude — 답 글은 마크다운 그대로 · 도구 사용은 한 줄 요약 + 이름 · 아이콘 · 긴 글은 자르고 cut', () => {
  const record = { type: 'assistant', timestamp: AT, message: { content: [
    { type: 'text', text: '먼저 봅니다.\n\n- 하나\n- 둘' },
    { type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: '시험 돌리기' } },
    { type: 'tool_use', name: 'Read', input: { file_path: '/a/b.ts' } },
    { type: 'thinking', thinking: '속생각' },
  ] } }
  assert.deepEqual(chatMessagesFromRecord(record, '77'), [
    { id: '77.0', role: 'agent', text: '먼저 봅니다.\n\n- 하나\n- 둘', at: AT },
    { id: '77.1', role: 'tool', text: '시험 돌리기', at: AT, tool: { name: 'Bash', icon: '⚙' } },
    { id: '77.2', role: 'tool', text: '/a/b.ts', at: AT, tool: { name: 'Read', icon: '📖' } },
  ])
  const long = chatMessagesFromRecord({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(CHAT_TEXT_MAX + 5) }] } }, '1')[0]
  assert.equal(long.text.length, CHAT_TEXT_MAX)
  assert.equal(long.cut, true)
})

test('도구 줄 — Task · AskUserQuestion · WebFetch 등은 JSON 원문 대신 한 줄 요약 + 아이콘 · 입력 없는 도구는 빈 요약', () => {
  const tool = (name, input) => chatMessagesFromRecord({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }, '1')[0]
  const cases = [
    ['Task', { description: '로그 찾기', subagent_type: 'Explore', prompt: '긴 지시' }, '로그 찾기', '🤖'],
    ['AskUserQuestion', { questions: [{ question: '어느 쪽으로 할까요?', header: '방식', options: [{ label: 'A' }] }, { question: '둘째' }] }, '어느 쪽으로 할까요?', '❓'],
    ['WebFetch', { url: 'https://example.com/a', prompt: '요약해' }, 'https://example.com/a', '🌐'],
    ['WebSearch', { query: 'node 24 릴리스' }, 'node 24 릴리스', '🌐'],
    ['ToolSearch', { query: 'select:Read', max_results: 5 }, 'select:Read', '•'],
    ['Skill', { skill: 'review', args: 'PR 12' }, 'review PR 12', '•'],
    ['TaskStop', { task_id: 'b1x' }, 'b1x', '•'],
    ['Monitor', { command: 'tail -f a.log', description: '로그 보기' }, '로그 보기', '•'],
    ['SendMessage', { to: 'fe', summary: '끝났어', message: '긴 글' }, '끝났어', '•'],
    ['Artifact', { file_path: '/a/b.html', label: '캡처' }, '캡처', '•'],
    ['Yield', {}, '', '•'],
  ]
  for (const [name, input, text, icon] of cases) assert.deepEqual([name, tool(name, input).text, tool(name, input).tool.icon], [name, text, icon])
  // 모르는 도구는 그대로 JSON 한 줄
  assert.equal(tool('mcp__x__y', { a: 1 }).text, '{"a":1}')
})

test('Codex — 사람 글에서 AGENTS.md 안내 · environment_context 를 빼고 · developer 는 안 보이고 · 답 · 도구는 Claude 와 같은 모양', () => {
  const user = { type: 'response_item', timestamp: AT, payload: { type: 'message', role: 'user', content: [
    { type: 'input_text', text: '# AGENTS.md instructions\n\n<INSTRUCTIONS>…' },
    { type: 'input_text', text: '<environment_context>\n  <cwd>/x</cwd>' },
    { type: 'input_text', text: '계획서 읽고\n진행해' },
  ] } }
  assert.deepEqual(chatMessagesFromRecord(user, '5'), [{ id: '5.0', role: 'user', text: '계획서 읽고\n진행해', at: AT }])
  assert.deepEqual(chatMessagesFromRecord({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '규칙' }] } }, '1'), [])
  assert.deepEqual(chatMessagesFromRecord({ type: 'response_item', timestamp: AT, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '**결론**\n수정 필요' }] } }, '9'), [
    { id: '9.0', role: 'agent', text: '**결론**\n수정 필요', at: AT },
  ])
  const call = { type: 'response_item', timestamp: AT, payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: 'git status' }) } }
  assert.deepEqual(chatMessagesFromRecord(call, '3'), [{ id: '3.0', role: 'tool', text: 'git status', at: AT, tool: { name: 'Bash', icon: '⚙' } }])
  assert.equal(userText('  '), null)
})

test('조각 읽기 — id 는 줄의 바이트 위치 · 덜 쓴 줄은 rest · 중간부터면 첫 줄 버림 · 깨진 줄은 건너뜀', () => {
  const one = JSON.stringify({ type: 'user', message: { content: '하나' } }) + '\n'
  const two = JSON.stringify({ type: 'user', message: { content: '둘' } }) + '\n'
  const chunk = Buffer.from(one + '{깨진\n' + two + '{"type":"us')
  const read = chatMessagesFromChunk(chunk, 100)
  const twoAt = 100 + Buffer.byteLength(one + '{깨진\n')
  assert.deepEqual(read.messages.map((item) => [item.id, item.text]), [['100.0', '하나'], [`${twoAt}.0`, '둘']])
  assert.equal(read.rest.toString(), '{"type":"us')
  assert.deepEqual(chatMessagesFromChunk(chunk, 100, true).messages.map((item) => item.text), ['둘'])
})

// 가짜 본체 · Claude 기록 자리
function fixture() {
  const root = tempDir('asd-chat-')
  const body = path.join(root, 'body')
  const projectsDir = path.join(root, 'projects')
  const codexSessionsDir = path.join(root, 'codex')
  fs.mkdirSync(path.join(body, '.pack-data', 'state', 'pane-sessions'), { recursive: true })
  const writeRecord = (pane, record) => fs.writeFileSync(path.join(body, '.pack-data', 'state', 'pane-sessions', `${pane}.json`), JSON.stringify(record))
  // 기록은 시작 폴더(start) 쪽에 · 훅 기록의 cwd 는 지금 폴더(다를 수 있다)
  const claudeFile = (session, start = '/work/start') => {
    const dir = path.join(projectsDir, start.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(dir, { recursive: true })
    return path.join(dir, `${session}.jsonl`)
  }
  return { root, body, dirs: { projectsDir, codexSessionsDir }, writeRecord, claudeFile }
}
const line = (record) => JSON.stringify(record) + '\n'

test('기록 찾기 — engine 이 지금 에이전트와 같을 때만 · Claude 는 cwd 폴더에 없으면 뒤진다 · Codex 는 날짜 폴더에서', async () => {
  const env = fixture()
  env.writeRecord('p1', { pane: 'p1', session: SESSION, cwd: '/work/elsewhere', engine: 'claude', at: AT })
  assert.equal(await paneSession('p1', [env.body], 'codex'), null)
  assert.equal(await paneSession('p1', [env.body], null), null)
  assert.equal(await paneSession('../x', [env.body], 'claude'), null)
  const found = await paneSession('p1', [env.body, env.body], 'claude')
  assert.deepEqual(found, { engine: 'claude', session: SESSION, cwd: '/work/elsewhere' })
  assert.equal(await sessionFile(found, env.dirs), null)
  const file = env.claudeFile(SESSION)
  fs.writeFileSync(file, '')
  assert.equal(await sessionFile(found, env.dirs), file)

  const day = path.join(env.dirs.codexSessionsDir, '2026', '12', '01')
  fs.mkdirSync(day, { recursive: true })
  const rollout = path.join(day, `rollout-2026-12-01T23-14-45-${SESSION2}.jsonl`)
  fs.writeFileSync(rollout, '')
  assert.equal(await sessionFile({ engine: 'codex', session: SESSION2, cwd: null }, env.dirs), rollout)
  assert.equal(await sessionFile({ engine: 'codex', session: SESSION2, cwd: null }, { ...env.dirs, codexSessionsDir: null }), null)
})

test('따라 읽기 — 처음은 최근 limit 개 · 그 뒤 늘어난 것만(덜 쓴 줄은 다 쓸 때까지 기다림) · 대화가 바뀌면 reset', async () => {
  const env = fixture()
  env.writeRecord('p1', { pane: 'p1', session: SESSION, cwd: '/work/start', engine: 'claude', at: AT })
  const file = env.claudeFile(SESSION)
  fs.writeFileSync(file, ['하나', '둘', '셋'].map((text) => line({ type: 'user', message: { content: text } })).join(''))
  const sent = []
  const agents = { p1: 'claude', p2: null }
  const chat = createPaneChat({ dirs: env.dirs, bodies: async () => [env.body], agent: async (pane) => agents[pane], emit: (message) => sent.push(message), pollMs: 60_000 })
  try {
    assert.equal(await chat.open('p2', 10), null)
    const opened = await chat.open('p1', 2)
    assert.equal(opened.engine, 'claude')
    assert.equal(opened.session, SESSION)
    assert.deepEqual(opened.messages.map((item) => item.text), ['둘', '셋'])

    const answer = line({ type: 'assistant', message: { content: [{ type: 'text', text: '네' }] } })
    fs.appendFileSync(file, answer.slice(0, 10))
    await chat.poll()
    assert.deepEqual(sent, [])
    fs.appendFileSync(file, answer.slice(10))
    await chat.poll()
    assert.equal(sent.length, 1)
    assert.equal(sent[0].event, 'chat.messages')
    assert.deepEqual(sent[0].messages.map((item) => [item.role, item.text]), [['agent', '네']])
    await chat.poll()
    assert.equal(sent.length, 1)

    // /clear — 훅이 새 session 을 적는다
    const next = env.claudeFile(SESSION2)
    fs.writeFileSync(next, line({ type: 'user', message: { content: '새 대화' } }))
    env.writeRecord('p1', { pane: 'p1', session: SESSION2, cwd: '/work/start', engine: 'claude', at: '2026-12-01T15:00:00Z' })
    await chat.poll()
    assert.equal(sent[1].event, 'chat.reset')
    assert.equal(sent[1].session, SESSION2)
    assert.deepEqual(sent[1].messages.map((item) => item.text), ['새 대화'])

    // 닫으면 더는 알리지 않는다
    chat.close('p1')
    fs.appendFileSync(next, line({ type: 'user', message: { content: '닫은 뒤' } }))
    await chat.poll()
    assert.equal(sent.length, 2)
  } finally {
    chat.stop()
  }
})

test('따라 읽기 — 새 세션 기록 파일이 아직 없으면 지금 파일 폴더만 보고, 폴더 전체 뒤지기는 CHAT_SCAN_MS 에 한 번', async () => {
  const env = fixture()
  // 다른 프로젝트 폴더 여럿(실제 ~/.claude/projects 는 수백 개)
  for (let index = 0; index < 50; index += 1) fs.mkdirSync(path.join(env.dirs.projectsDir, `other-${index}`), { recursive: true })
  // 훅의 cwd 는 지금 폴더라 시작 폴더(/work/start)와 다르다 — cwd 로 짐작한 자리에는 없다
  env.writeRecord('p1', { pane: 'p1', session: SESSION, cwd: '/work/elsewhere', engine: 'claude', at: AT })
  const file = env.claudeFile(SESSION)
  fs.writeFileSync(file, line({ type: 'user', message: { content: '하나' } }))
  const sent = []
  let clock = 0
  const chat = createPaneChat({ dirs: env.dirs, bodies: async () => [env.body], agent: async () => 'claude', emit: (message) => sent.push(message), pollMs: 60_000, now: () => clock })
  const readdir = fs.promises.readdir
  let scans = 0
  fs.promises.readdir = function (dir, ...rest) {
    if (path.resolve(String(dir)) === path.resolve(env.dirs.projectsDir)) scans += 1
    return readdir.call(this, dir, ...rest)
  }
  try {
    await chat.open('p1', 10)
    scans = 0
    // /clear — 훅이 새 session 을 적었지만 기록 파일은 아직 없다
    env.writeRecord('p1', { pane: 'p1', session: SESSION2, cwd: '/work/elsewhere', engine: 'claude', at: '2026-12-01T15:00:00Z' })
    for (let second = 0; second < 10; second += 1) {
      clock += 1000
      await chat.poll()
    }
    assert.ok(scans <= 1, `10초 동안 projects 폴더 전체를 ${scans}번 뒤졌다`)
    assert.deepEqual(sent, [])
    // 새 기록은 같은 시작 폴더에 생긴다 — 전체 뒤지기 없이 다음 주기에 찾는다
    fs.writeFileSync(env.claudeFile(SESSION2), line({ type: 'user', message: { content: '새 대화' } }))
    const before = scans
    clock += 1000
    await chat.poll()
    assert.equal(scans, before)
    assert.equal(sent[0]?.event, 'chat.reset')
    assert.deepEqual(sent[0].messages.map((item) => item.text), ['새 대화'])
  } finally {
    fs.promises.readdir = readdir
    chat.stop()
  }
})

test('따라 읽기 — 지금 파일 폴더에 없는 새 기록도 CHAT_SCAN_MS 뒤 전체 뒤지기로 찾는다', async () => {
  const env = fixture()
  env.writeRecord('p1', { pane: 'p1', session: SESSION, cwd: '/work/start', engine: 'claude', at: AT })
  fs.writeFileSync(env.claudeFile(SESSION), line({ type: 'user', message: { content: '하나' } }))
  const sent = []
  let clock = 0
  const chat = createPaneChat({ dirs: env.dirs, bodies: async () => [env.body], agent: async () => 'claude', emit: (message) => sent.push(message), pollMs: 60_000, now: () => clock })
  try {
    await chat.open('p1', 10)
    env.writeRecord('p1', { pane: 'p1', session: SESSION2, cwd: '/work/moved', engine: 'claude', at: '2026-12-01T15:00:00Z' })
    clock += 1000
    await chat.poll()
    // 다른 시작 폴더에 생김 — 지금 파일 폴더 · cwd 짐작 자리 둘 다 아니다
    fs.writeFileSync(env.claudeFile(SESSION2, '/work/other'), line({ type: 'user', message: { content: '딴 데' } }))
    clock += 1000
    await chat.poll()
    assert.deepEqual(sent, [])
    clock += CHAT_SCAN_MS
    await chat.poll()
    assert.equal(sent[0]?.event, 'chat.reset')
    assert.deepEqual(sent[0].messages.map((item) => item.text), ['딴 데'])
  } finally {
    chat.stop()
  }
})

// 비밀값 모양은 조립해서 쓴다 — 자동 리뷰 diff 가리기에 시험 줄이 깨져 보이지 않게
const FAKE_PAT = ['gh', 'p_', 'a1B2'.repeat(6)].join('')
const FAKE_ENV = ['DEPLOY', '_TOKEN'].join('')

test('도구 줄 펼치기 — Claude: 블록 번호의 tool_use 가 호출 · 셸은 명령 원문 · 그 밖은 입력 JSON · 결과는 tool_use_id 로 찾는다', () => {
  const record = { type: 'assistant', message: { content: [
    { type: 'text', text: '봅니다' },
    { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'gh pr view 234\n--json state', description: 'PR 234 상태보기' } },
    { type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: '/a/b.ts' } },
  ] } }
  assert.deepEqual(toolCallAt(record, 1), { callId: 'toolu_1', command: 'gh pr view 234\n--json state' })
  assert.deepEqual(toolCallAt(record, 2), { callId: 'toolu_2', command: '{\n  "file_path": "/a/b.ts"\n}' })
  assert.equal(toolCallAt(record, 0), null)
  assert.equal(toolCallAt(record, 9), null)
  assert.equal(toolCallAt({ type: 'user', message: { content: '글' } }, 0), null)
  const results = { type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'toolu_1', content: 'OPEN' },
    { type: 'tool_result', tool_use_id: 'toolu_2', is_error: true, content: [{ type: 'text', text: '없는 파일' }, { type: 'image', source: {} }, { type: 'text', text: '둘째' }] },
  ] } }
  assert.deepEqual(toolResultIn(results, 'toolu_1'), { text: 'OPEN', error: false })
  assert.deepEqual(toolResultIn(results, 'toolu_2'), { text: '없는 파일\n둘째', error: true })
  assert.equal(toolResultIn(results, 'toolu_3'), null)
  assert.equal(toolResultIn(results, ''), null)
  assert.equal(toolResultIn(record, 'toolu_1'), null)
})

test('도구 줄 펼치기 — Codex: function_call 은 arguments · custom_tool_call 은 input · 결과는 call_id 로(글 · input_text 블록)', () => {
  const item = (payload) => ({ type: 'response_item', payload })
  assert.deepEqual(toolCallAt(item({ type: 'function_call', name: 'exec_command', call_id: 'call_1', arguments: JSON.stringify({ cmd: 'git status' }) }), 0), { callId: 'call_1', command: 'git status' })
  assert.deepEqual(toolCallAt(item({ type: 'function_call', name: 'shell', call_id: 'call_2', arguments: JSON.stringify({ command: ['bash', '-lc', 'ls'] }) }), 0), { callId: 'call_2', command: 'bash -lc ls' })
  assert.deepEqual(toolCallAt(item({ type: 'function_call', name: 'update_plan', call_id: 'call_3', arguments: JSON.stringify({ plan: [] }) }), 0), { callId: 'call_3', command: '{\n  "plan": []\n}' })
  assert.deepEqual(toolCallAt(item({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'call_4', input: '*** Begin Patch\n*** End Patch' }), 0), { callId: 'call_4', command: '*** Begin Patch\n*** End Patch' })
  // 깨진 arguments 는 글 그대로 · 호출 id 가 없으면 '' · 호출이 아닌 줄과 블록 번호 0 밖은 null
  assert.deepEqual(toolCallAt(item({ type: 'function_call', name: 'shell', arguments: '{깨짐' }), 0), { callId: '', command: '{깨짐' })
  assert.equal(toolCallAt(item({ type: 'message', role: 'assistant', content: [] }), 0), null)
  assert.equal(toolCallAt(item({ type: 'function_call', name: 'shell', call_id: 'call_1', arguments: '{}' }), 1), null)
  assert.deepEqual(toolResultIn(item({ type: 'function_call_output', call_id: 'call_1', output: '깨끗함' }), 'call_1'), { text: '깨끗함', error: false })
  assert.deepEqual(toolResultIn(item({ type: 'custom_tool_call_output', call_id: 'call_4', output: [{ type: 'input_text', text: '하나' }, { type: 'input_text', text: '둘' }] }), 'call_4'), { text: '하나\n둘', error: false })
  assert.equal(toolResultIn(item({ type: 'function_call_output', call_id: 'call_9', output: 'x' }), 'call_1'), null)
  assert.equal(toolResultIn(item({ type: 'function_call', call_id: 'call_1', arguments: '{}' }), 'call_1'), null)
})

test('도구 줄 펼치기 — 명령 전체 + 결과 앞 40줄(넘으면 resultCut) · 글 상한 · 비밀값은 가린 뒤 보낸다 · 결과가 없으면 null', () => {
  assert.deepEqual(chatToolDetail({ callId: 'c', command: 'npm test' }, null), { command: 'npm test', result: null })
  assert.deepEqual(chatToolDetail({ callId: 'c', command: 'npm test' }, { text: '통과 3\n\n', error: false }), { command: 'npm test', result: '통과 3' })
  assert.deepEqual(chatToolDetail({ callId: 'c', command: 'false' }, { text: '', error: true }), { command: 'false', result: '', resultError: true })
  // 꼭 40줄이면 안 자르고 · 41줄이면 앞 40줄 + resultCut
  const lines = (count) => Array.from({ length: count }, (_, index) => `줄 ${index + 1}`).join('\n')
  assert.deepEqual(chatToolDetail({ callId: 'c', command: 'x' }, { text: lines(CHAT_TOOL_RESULT_LINES), error: false }), { command: 'x', result: lines(CHAT_TOOL_RESULT_LINES) })
  assert.deepEqual(chatToolDetail({ callId: 'c', command: 'x' }, { text: lines(CHAT_TOOL_RESULT_LINES + 1), error: false }), { command: 'x', result: lines(CHAT_TOOL_RESULT_LINES), resultCut: true })
  // 한 줄이 아주 길면 글 상한으로 · 명령도 같은 상한
  const long = chatToolDetail({ callId: 'c', command: 'y'.repeat(CHAT_TEXT_MAX + 5) }, { text: 'z'.repeat(CHAT_TEXT_MAX * 5), error: false })
  assert.equal(long.command.length, CHAT_TEXT_MAX)
  assert.equal(long.commandCut, true)
  assert.equal(long.result.length, CHAT_TEXT_MAX)
  assert.equal(long.resultCut, true)
  // 가리기 — 명령 안 토큰 · 결과 안 환경 값 · 상한에 걸려 잘리는 자리의 토큰도 남지 않는다
  const masked = chatToolDetail({ callId: 'c', command: `curl -H "Authorization: Bearer ${FAKE_PAT}" https://example.com` }, { text: `${FAKE_ENV}=${FAKE_PAT}\nok`, error: false })
  assert.ok(!masked.command.includes(FAKE_PAT))
  assert.ok(masked.command.startsWith('curl -H "Authorization: Bearer ***'))
  assert.equal(masked.result, `${FAKE_ENV}=***\nok`)
  // 낱말 글자만 이어진 긴 한 줄(16진수 덩어리 등)도 가리기가 금방 끝난다 — 예전에는 6만 자에 6초(main 이 멈춘다)
  const started = Date.now()
  chatToolDetail({ callId: 'c', command: 'x' }, { text: 'f'.repeat(CHAT_TEXT_MAX * 4), error: false })
  assert.ok(Date.now() - started < 1500, `가리기 ${Date.now() - started}ms`)
  const edge = chatToolDetail({ callId: 'c', command: 'x' }, { text: `${'a'.repeat(CHAT_TEXT_MAX - 10)} ${FAKE_PAT}`, error: false })
  assert.ok(!edge.result.includes(FAKE_PAT.slice(0, 8)))
})

test('도구 줄 펼치기 — id 의 줄을 읽고 뒤 줄에서 결과를 찾는다 · 줄 시작이 아닌 위치 · 도구가 아닌 줄 · 다 쓴 끝 밖은 null', async () => {
  const root = tempDir('athena-pane-chat-tool-')
  try {
    const file = path.join(root, 'a.jsonl')
    const rows = [
      { type: 'user', message: { content: '상태 봐 줘' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: '봅니다' }, { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'gh pr view 234' } }] } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_2', name: 'Bash', input: { command: 'sleep 100' } }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'OPEN' }] } },
    ].map((row) => JSON.stringify(row) + '\n')
    fs.writeFileSync(file, rows.join(''))
    const at = (count) => Buffer.byteLength(rows.slice(0, count).join(''))
    const end = at(4)
    assert.deepEqual(await readToolDetail(file, `${at(1)}.1`, end), { command: 'gh pr view 234', result: 'OPEN' })
    // 결과가 아직 없는 호출 · 결과 줄이 다 쓴 끝 밖이면 아직 없음
    assert.deepEqual(await readToolDetail(file, `${at(2)}.0`, end), { command: 'sleep 100', result: null })
    assert.deepEqual(await readToolDetail(file, `${at(1)}.1`, at(3)), { command: 'gh pr view 234', result: null })
    assert.equal(await readToolDetail(file, `${at(1)}.0`, end), null)
    assert.equal(await readToolDetail(file, '0.0', end), null)
    assert.equal(await readToolDetail(file, `${at(1) + 3}.1`, end), null)
    assert.equal(await readToolDetail(file, `${end}.0`, end), null)
    assert.equal(await readToolDetail(file, '../x', end), null)
    assert.equal(await readToolDetail(file, `${at(1)}.1.2`, end), null)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
