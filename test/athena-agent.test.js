// 아테나 켜기(src/main/athena-agent.mts openAthenaAgent) — 데몬이 새로 뜬 뒤 다시 붙기 · 빈 창 셸 탭 · 여러 창이 겹쳐 불러도
// main 의 아테나 폴더별 줄(core.keyedQueue)을 거치면 아테나 작업 공간 · 에이전트가 한 번만 생긴다(사용자 결정 R1 · 2026-10-29)
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const core = require('../src/lib/core.mts')
const ORIGINAL_PATH = process.env.PATH
const { installAthenaAgent } = require('../src/main/athena-agent.mts')

// 아테나 본체로 보이는 폴더(core.checkAthenaDir — CLAUDE.md · scripts/board/server.mjs)
function fakeBody(root, name) {
  const dir = path.join(root, name)
  fs.mkdirSync(path.join(dir, 'scripts', 'board'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '')
  fs.writeFileSync(path.join(dir, 'scripts', 'board', 'server.mjs'), '')
  return dir
}

// 빈 데몬 하나 — 작업 공간 만들기는 조금 늦게 끝난다(그 사이 다른 요청이 state 를 읽을 수 있게)
function fakeDaemon() {
  const workspaces = []
  const calls = []
  let next = 1
  const callFor = (body) => async (op, args = {}) => {
    calls.push({ body, op, args })
    if (op === 'state') {
      const mine = workspaces.filter((entry) => entry.body === body)
      return { result: { workspaces: mine, tabs: mine.map((entry) => ({ workspace: entry.id, tree: { pane: `p${entry.id}` } })) } }
    }
    if (op === 'pane split') return { result: { pane: { id: `p${next++}` } } }
    if (op === 'workspace create') {
      await new Promise((resolve) => setTimeout(resolve, 20))
      const id = `w${next++}`
      workspaces.push({ id, label: args.label, cwd: args.cwd, body })
      return { result: { workspace: { id }, root_pane: { id: `p${id}` } } }
    }
    return { result: {} }
  }
  return { workspaces, calls, callFor }
}

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-agent-'))
  // PATH 에 claude 하나 — 아테나는 claude 로 켠다. HOME 도 가짜로(진짜 ~/.local/bin/claude 를 찾지 않게 — core.toolSearchPath)
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const savedPath = process.env.PATH
  const savedHome = process.env.HOME
  process.env.PATH = bin
  process.env.HOME = path.join(root, 'home')
  t.after(() => {
    process.env.PATH = savedPath
    process.env.HOME = savedHome
    fs.rmSync(root, { recursive: true, force: true })
  })
  const daemon = fakeDaemon()
  const makeCtx = (athenaDir, waitCoreUpdate = async () => {}) => {
    const ctx = { athenaDir, daemonCall: daemon.callFor(athenaDir), packTask: (_name, work) => work(), packProgress() {}, studioEnv: () => ({}) }
    installAthenaAgent(ctx, { say: (key) => key, runPack: async () => ({ ok: true }), waitCoreUpdate, disarmRestore() {} })
    return ctx
  }
  return { root, daemon, makeCtx }
}

const started = (daemon) => daemon.calls.filter((call) => call.op === 'pane run')
// pane 셸 PATH 에 도구가 없어도 켜지게 — 앱이 찾은 절대 경로 + 그 폴더를 명령 앞 PATH 에(core.withToolPath)
const launched = (tool, rest = '') => `PATH='${process.env.PATH}':"$PATH" '${path.join(process.env.PATH, tool)}'${rest}`

test('줄 세우기: 같은 열쇠는 앞 일이 끝난 뒤(실패해도) · 다른 열쇠는 따로', async () => {
  const queue = core.keyedQueue()
  const order = []
  const slow = (name, ms, fail = false) => () => new Promise((resolve, reject) => setTimeout(() => (order.push(name), fail ? reject(new Error(name)) : resolve(name)), ms))
  const first = queue('a', slow('a1', 30, true))
  const second = queue('a', slow('a2', 1))
  const other = queue('b', slow('b1', 5))
  await assert.rejects(first)
  assert.equal(await second, 'a2')
  assert.equal(await other, 'b1')
  assert.deepEqual(order, ['b1', 'a1', 'a2'])
})

test('겹친 아테나 켜기: 줄 없이도(창 문맥 직렬화) 하나만 만들고, 줄을 거쳐도 한 번만 켜고 둘째는 그 작업 공간으로 옮긴다', async (t) => {
  // 바깥 줄 없이
  {
    const { root, daemon, makeCtx } = setup(t)
    const ctx = makeCtx(fakeBody(root, 'body'))
    await Promise.all([ctx.openAthenaAgent({}), ctx.openAthenaAgent({})])
    assert.equal(daemon.workspaces.length, 1) // 창 문맥 안에서 직렬화 — 바깥 줄 없이도 하나
  }
  const { root, daemon, makeCtx } = setup(t)
  const ctx = makeCtx(fakeBody(root, 'body'))
  const queue = core.keyedQueue()
  const key = core.realDir(ctx.athenaDir)
  const results = await Promise.all([queue(key, () => ctx.openAthenaAgent({})), queue(key, () => ctx.openAthenaAgent({ cols: 80 }))])
  assert.deepEqual(daemon.workspaces.map((entry) => entry.label), ['athena'])
  assert.equal(started(daemon).length, 1)
  assert.equal(started(daemon)[0].args.text, launched('claude'))
  assert.equal(results[0].started, 'claude')
  assert.equal(results[1].focused, true)
})

test('두 창(다른 본체): 본체마다 아테나 하나씩 — 같은 본체를 두 창이 불러도 하나', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  const acme = fakeBody(root, 'acme')
  const globex = fakeBody(root, 'globex')
  const windows = [makeCtx(acme), makeCtx(globex), makeCtx(acme)]
  const queue = core.keyedQueue()
  await Promise.all(windows.map((ctx) => queue(core.realDir(ctx.athenaDir), () => ctx.openAthenaAgent({}, { keepView: true }))))
  assert.deepEqual(daemon.workspaces.map((entry) => path.basename(entry.cwd)).sort(), ['acme', 'globex'])
  assert.ok(daemon.workspaces.every((entry) => entry.label === 'athena'))
  assert.equal(started(daemon).length, 2)
})

test('아테나 켜기 뒤 새 탭(빈 창 셸 탭)은 그 athena 작업 공간에 붙는다', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  const ctx = makeCtx(fakeBody(root, 'body'))
  const queue = core.keyedQueue()
  const key = core.realDir(ctx.athenaDir)
  const [, tab] = await Promise.all([
    queue(key, () => ctx.openAthenaAgent({})),
    queue(key, async () => core.newTabRequest((await ctx.daemonCall('state')).result, ctx.athenaDir)),
  ])
  assert.deepEqual(tab, { op: 'tab new', args: { workspace: daemon.workspaces[0].id } })
})

test('옛 버그로 폴더 이름이 붙은 아테나 작업 공간이 있으면 새로 만들지 않고 그리로 옮긴다(#120 후속)', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  const body = fakeBody(root, 'new-20261025-184407')
  daemon.workspaces.push({ id: 'w9', label: 'new-20261025-184407', cwd: body, body })
  const ctx = makeCtx(body)
  const result = await ctx.openAthenaAgent({})
  assert.equal(result.focused, true)
  assert.deepEqual(daemon.workspaces.map((entry) => entry.id), ['w9'])
  assert.equal(started(daemon).length, 0)
  assert.deepEqual(daemon.calls.filter((call) => call.op === 'workspace select').map((call) => call.args.workspace), ['w9'])
})

test('코어 업데이트를 기다리는 사이 다른 호출이 아테나 작업 공간을 만들었으면 새로 만들지 않고 그리로 옮긴다', async (t) => {
  for (const keepView of [false, true]) {
    const { root, daemon, makeCtx } = setup(t)
    const body = fakeBody(root, `body-${keepView}`)
    // 기다리는 동안 다른 호출이 만든 작업 공간
    const ctx = makeCtx(body, async () => {
      daemon.workspaces.push({ id: 'w9', label: 'athena', cwd: body, body })
    })
    const result = await ctx.openAthenaAgent({}, { keepView })
    assert.deepEqual(daemon.workspaces.map((entry) => entry.id), ['w9'])
    assert.equal(started(daemon).length, 0)
    if (keepView) {
      assert.equal(result.existing, true)
    } else {
      assert.equal(result.focused, true)
      assert.deepEqual(daemon.calls.filter((call) => call.op === 'workspace select').map((call) => call.args.workspace), ['w9'])
    }
  }
})

test('업데이트 대기에서 함께 풀린 두 호출도 작업 공간 · 에이전트가 하나만 생긴다', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  let open
  const gate = new Promise((resolve) => (open = resolve))
  const ctx = makeCtx(fakeBody(root, 'body'), () => gate)
  const first = ctx.openAthenaAgent({})
  const second = ctx.openAthenaAgent({ cols: 80 })
  await new Promise((resolve) => setTimeout(resolve, 10))
  open() // 문이 열려 대기하던 호출이 동시에 풀린다
  const results = await Promise.all([first, second])
  assert.deepEqual(daemon.workspaces.map((entry) => entry.label), ['athena'])
  assert.equal(started(daemon).length, 1)
  assert.equal(results[0].started, 'claude')
  assert.equal(results[1].focused, true)
})


test('Codex 가 있어도 고르지 않고 claude 로 켠다 · 로그아웃이어도 claude(로그인은 claude 가 묻는다)', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  fs.writeFileSync(path.join(process.env.PATH, 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  fs.writeFileSync(path.join(process.env.PATH, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const ctx = makeCtx(fakeBody(root, 'claude-only'))
  assert.equal((await ctx.openAthenaAgent({})).started, 'claude')
  assert.equal(started(daemon)[0].args.text, launched('claude'))
})

test('claude 가 없으면(Codex 만 있어도) 켜지 않고 needClaude · 작업 공간을 남기지 않음', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  fs.unlinkSync(path.join(process.env.PATH, 'claude'))
  fs.writeFileSync(path.join(process.env.PATH, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const ctx = makeCtx(fakeBody(root, 'no-claude'))
  assert.equal((await ctx.openAthenaAgent({})).needClaude, true)
  assert.equal(daemon.workspaces.length, 0)
  assert.equal(started(daemon).length, 0)
  // 공식 설치 자리(~/.local/bin)에 깔리면 PATH 에 없어도 찾아 켠다
  const local = path.join(process.env.HOME, '.local', 'bin')
  fs.mkdirSync(local, { recursive: true })
  fs.writeFileSync(path.join(local, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  assert.equal((await ctx.openAthenaAgent({})).started, 'claude')
  assert.match(started(daemon)[0].args.text, new RegExp(`'${path.join(local, 'claude').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'$`))
})

test('[Claude Code 설치] — 아테나 작업 공간 pane 에서 공식 설치 명령 · 이미 있으면 그리로만', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  fs.unlinkSync(path.join(process.env.PATH, 'claude'))
  const ctx = makeCtx(fakeBody(root, 'install'))
  assert.equal((await ctx.installClaude({ cols: 80 })).installing, true)
  assert.deepEqual(daemon.workspaces.map((entry) => entry.label), ['athena'])
  assert.deepEqual(started(daemon).map((call) => call.args.text), [core.CLAUDE_INSTALL_COMMAND])
  // 깔리면 그 pane 이 아테나가 됐으니 다시 눌러도 · 다시 켜도 그 작업 공간으로 옮기기만
  fs.writeFileSync(path.join(process.env.PATH, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  assert.equal((await ctx.installClaude({ cols: 80 })).focused, true)
  assert.equal(started(daemon).length, 1)
  assert.equal((await ctx.openAthenaAgent({})).focused, true)
})

test('작업 공간은 있는데 claude 가 없으면(옛 Codex 아테나 · 설치하다 멈춤) 설치 띠 · 설치는 첫 pane 옆에서', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  const ctx = makeCtx(fakeBody(root, 'old-codex'))
  assert.equal((await ctx.openAthenaAgent({})).started, 'claude')
  fs.unlinkSync(path.join(process.env.PATH, 'claude'))
  assert.equal((await ctx.openAthenaAgent({})).needClaude, true)
  assert.equal(started(daemon).length, 1)
  assert.equal((await ctx.installClaude({ cols: 80 })).installing, true)
  assert.equal(daemon.workspaces.length, 1)
  const split = daemon.calls.find((call) => call.op === 'pane split')
  assert.equal(split.args.target, `p${daemon.workspaces[0].id}`)
  assert.equal(started(daemon)[1].args.text, core.CLAUDE_INSTALL_COMMAND)
  // 다시 눌러도 설치 pane 을 또 만들지 않는다
  assert.equal((await ctx.installClaude({ cols: 80 })).focused, true)
  assert.equal(daemon.calls.filter((call) => call.op === 'pane split').length, 1)
})

test('백업의 Codex 아테나 대화는 잇지 않고 claude 새 대화로', async (t) => {
  const { root, daemon, makeCtx } = setup(t)
  fs.writeFileSync(path.join(process.env.PATH, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const body = fakeBody(root, 'restore-codex')
  const ctx = makeCtx(body)
  const session = '12345678-abcd-1234-abcd-123456789abc'
  // 옛 코어가 넘길 수 있는 Codex 대화 정보
  ctx.restoreForPack = 'demo'
  ctx.packRestore = async () => ({ ok: true, athena: [{ session, engine: 'codex' }] })
  assert.equal((await ctx.openAthenaAgent({})).started, 'claude')
  assert.equal(started(daemon)[0].args.text, launched('claude'))
})

test('본체 따라잡기: 빈 입력·같은 엔진 기록일 때만 종료 · 다시 켜기는 Claude 대화만(옛 Codex 아테나는 셸로 둔다)', async (t) => {
  const savedPath = process.env.PATH
  process.env.PATH = ORIGINAL_PATH
  t.after(() => { process.env.PATH = savedPath })
  const { installCatchUp } = require('../src/main/catch-up.mts')
  const { execFileSync } = require('node:child_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catch-up-parity-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const base = path.join(root, 'core'), body = path.join(root, 'body'), pack = path.join(root, 'pack'), data = path.join(root, 'data')
  const git = (...args) => execFileSync('git', ['-c','user.name=test','-c','user.email=test@example.invalid', ...args], { encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trim()
  git('init', base)
  git('-C', base, 'commit', '--allow-empty', '-m', 'base')
  git('clone', base, body)
  git('-C', base, 'commit', '--allow-empty', '-m', 'next')
  const target = git('-C', base, 'rev-parse', 'HEAD')
  fs.mkdirSync(path.join(pack,'state','pane-sessions'), {recursive:true})
  fs.mkdirSync(data)
  fs.symlinkSync(pack,path.join(body,'.pack-data'))
  fs.writeFileSync(path.join(data,'config.json'), JSON.stringify({deploy:{commit:target}}))
  const session = '12345678-abcd-1234-abcd-123456789abc'
  for (const engine of ['claude','codex']) {
    const prompt = engine === 'claude' ? '❯ ' : '› Ask Codex to do anything\n\n  GPT-6.1-Sol medium'
    for (const scenario of ['typed','wrong-engine','ready']) {
      const commands = []
      let reads = 0
      const recordEngine = scenario === 'wrong-engine' ? (engine === 'claude' ? 'codex' : 'claude') : engine
      fs.writeFileSync(path.join(pack,'state','pane-sessions','p1.json'), JSON.stringify({session,engine:recordEngine}))
      const ctx = { athenaDir:body, packState:{current:{id:'demo'}}, packBusy:false, send() {},
        daemonCall: async (op,args) => {
          if (op === 'pane read') return {result:{text: scenario === 'typed' ? (engine === 'claude' ? '❯ 보내지 않은 글' : '› 보내지 않은 글') : prompt}}
          if (op === 'pane run') commands.push(args.text)
          return {result:{}}
        } }
      installCatchUp(ctx, {studio:{core:base,data}, updating:()=>false,packLogFile:()=>path.join(root,'pack.log'),runPack:async(args)=>{
        if (args[0] === 'busy') return {ok:true,busy:reads++ ? [] : [{kind:'athena'}]}
        return {ok:true,updated:true}
      }})
      const result = await ctx.catchUpBody([{id:'p1',cwd:body,agent:engine,agent_status:'idle'}], {force:false})
      if (scenario === 'ready') {
        assert.equal(result.ok,true)
        // Codex 는 보호 훅(.codex/hooks.json)을 지워 그대로 잇지 않는다 — 끄기만(Codex 는 PR 자동 리뷰만 · 2026-12-10)
        assert.deepEqual(commands, engine === 'claude' ? ['/exit',core.withToolPath(core.resumeCommand(session,'claude'),'claude')] : ['/exit'])
      } else {
        assert.equal(result.ok,false)
        assert.deepEqual(commands,[])
      }
    }
  }
})
