const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const core = require('../src/lib/core.mts')
const { toolDecision } = require('../athena/scripts/lib/main-tool.mjs')

test('가짜 PATH: Claude만 · Codex만 · 둘 다 · 없음, 인증 실패와 출력 폐기', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'main-tool-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  for (const installed of [[], ['claude'], ['codex'], ['claude', 'codex']]) {
    const bin = fs.mkdtempSync(path.join(root, 'bin-'))
    const log = path.join(bin, 'calls')
    for (const tool of installed) fs.writeFileSync(path.join(bin, tool),
      `#!/bin/sh
printf '%s %s\\n' "$1" "$2" >> '${log}'
echo SECRET_AUTH_OUTPUT
echo SECRET_AUTH_OUTPUT >&2
exit 0
`, { mode: 0o755 })
    const env = { ...process.env, PATH: bin }
    assert.deepEqual(await core.authenticatedAgents(env), installed)
    const d = core.agentDecision(installed)
    assert.deepEqual(d, installed.length === 2 ? { choose: true } : installed.length ? { agent: installed[0] } : { none: true })
    if (installed.length) {
      // authenticatedAgents 는 두 도구를 동시에 확인한다 — 기록 줄 순서는 정해지지 않으니 정렬해 비교한다
      const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).sort()
      assert.deepEqual(calls, installed.map((tool) => tool === 'claude' ? 'auth status' : 'login status').sort())
      for (const tool of installed) fs.writeFileSync(path.join(bin, tool), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      assert.deepEqual(await core.authenticatedAgents(env), [])
    }
  }
})

test('주 도구 기억 · 사용할 수 없는 기억 무시 · 부 도구는 인증된 다른 하나만', () => {
  assert.deepEqual(toolDecision(['claude', 'codex'], 'codex'), { main: 'codex', secondary: 'claude', choose: false })
  assert.deepEqual(toolDecision(['codex'], 'claude'), { main: 'codex', secondary: null, choose: false })
  assert.deepEqual(toolDecision([], 'claude'), { main: null, secondary: null, choose: false })
})

test('양쪽 SessionStart가 리드만 기록하고 재개도 갱신한다', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'main-hook-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.cpSync(path.resolve('athena/scripts/hooks/setup-check.py'), path.join(root, 'scripts/hooks/setup-check.py'), { recursive: true })
  fs.mkdirSync(path.join(root, 'scripts/lib'), { recursive: true })
  fs.writeFileSync(path.join(root, 'scripts/lib/athena_config.py'), 'def needs_first_run(root): return False\ndef load(root): return {"repos": []}\n')
  // 기록은 Studio pane 안의 아테나 세션만 — 화면 계층(screen.py)으로 pane 안인지 본다
  fs.copyFileSync(path.resolve('athena/scripts/lib/screen.py'), path.join(root, 'scripts/lib/screen.py'))
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ATHENA_') && !key.startsWith('CLAUDE_CODE_')))
  const pane = { ATHENA_SCREEN: 'studio', ATHENA_STUDIO: '1', ATHENA_STUDIO_PANE_ID: 'p9' }
  const run = (tool, payload = {}, extra = {}, inPane = true) => {
    const result = spawnSync('python3', [path.join(root, 'scripts/hooks/setup-check.py'), '--tool', tool], {
      input: JSON.stringify({ cwd: root, source: 'resume', ...payload }), encoding: 'utf8',
      env: { ...base, ...(inPane ? pane : {}), ...extra },
    })
    assert.equal(result.status, 0)
  }
  assert.equal(core.readMainTool(root), null)
  for (const tool of ['claude', 'codex']) {
    run(tool)
    assert.equal(core.readMainTool(root), tool)
  }
  run('claude', { agent_type: 'worker' })
  run('claude', { cwd: os.tmpdir() })
  run('claude', {}, { ATHENA_AGENT: 'worker' })
  // 바깥 터미널 · pane 이 띄운 headless claude · 앱이 이번만 대체로 켠 실행은 기억을 바꾸지 않는다
  run('claude', {}, {}, false)
  run('claude', {}, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })
  run('claude', {}, { ATHENA_MAIN_TOOL_KEEP: '1' })
  assert.equal(core.readMainTool(root), 'codex')
  core.writeMainTool(root, 'claude')
  assert.equal(core.readMainTool(root), 'claude')
  fs.writeFileSync(path.join(root, '.athena-main-tool.json'), '{broken')
  assert.equal(core.readMainTool(root), null)
})

test('기억한 도구가 로그아웃이면 남은 도구는 이번 실행만 — 기억을 바꾸지 않는 대체로 본다', () => {
  // 기억한 claude 가 로그아웃 · codex 만 로그인
  const decision = core.agentDecision(['codex'], 'claude')
  assert.deepEqual(decision, { agent: 'codex' })
  assert.equal(core.isFallbackAgent('claude', 'codex'), true)
  // 기억이 없거나 같은 도구 · 정해진 도구가 없으면 대체가 아니다
  assert.equal(core.isFallbackAgent(null, 'codex'), false)
  assert.equal(core.isFallbackAgent('codex', 'codex'), false)
  assert.equal(core.isFallbackAgent('claude', undefined), false)
  // 대체 실행 표시는 그 명령 프로세스에만 붙는 환경 값(setup-check.py 가 보고 기록을 건너뛴다)
  const command = core.keepMainTool(core.withToolPath('codex --no-daemon', 'codex', ''))
  assert.equal(command, 'ATHENA_MAIN_TOOL_KEEP=1 codex --no-daemon')
  const shell = spawnSync('/bin/sh', ['-c', 'ATHENA_MAIN_TOOL_KEEP=1 printenv ATHENA_MAIN_TOOL_KEEP; printenv ATHENA_MAIN_TOOL_KEEP || echo none'], { encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(shell.stdout, '1\nnone\n')
})

test('Codex 훅 믿음 점검 종료 코드 — 0 믿음 · 1 믿음 표시 필요 · 그 밖은 점검 못 함', () => {
  assert.equal(core.hookTrustFromExit(0), 'trusted')
  assert.equal(core.hookTrustFromExit(1), 'untrusted')
  for (const code of [2, null, undefined, 127]) assert.equal(core.hookTrustFromExit(code), 'unknown')
})
