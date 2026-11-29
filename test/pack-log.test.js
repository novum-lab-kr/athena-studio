// @ts-check
// pack.log — 앱이 부른 팩 명령은 성공해도 한 줄(시각 · 명령 이름 · 팩 id · 종료 코드 · 걸린 시간) · 인자 값은 적지 않는다
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const pack = require('../src/lib/pack.mts')
const { createCoreRunner } = require('../src/main/core-runner.mts')

// 가짜 본체 — 인자 끝(--json 앞)이 fail 이면 stderr · 종료 1 · not-found, 아니면 ok
const FAKE_CORE = `const args = process.argv.slice(2)
if (args.includes('fail')) { process.stderr.write('원문 오류\\n'); console.log(JSON.stringify({ ok: false, error: 'not-found' })); process.exit(1) }
console.log(JSON.stringify({ ok: true }))
`

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'athena-pack-log-'))
  const body = path.join(root, 'body')
  fs.mkdirSync(path.join(body, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(body, 'scripts', 'athena.mjs'), FAKE_CORE)
  fs.mkdirSync(path.join(root, 'packs', 'acme'), { recursive: true })
  fs.symlinkSync(path.join(root, 'packs', 'acme'), path.join(body, '.pack-data'))
  const logFile = path.join(root, 'app', 'pack.log')
  const runner = createCoreRunner({
    app: { getPath: () => root },
    shell: { openPath: async () => '' },
    changelog: '',
    changelogVersions: '',
    say: (key) => key,
    language: () => 'ko',
    studio: { root, core: path.join(root, 'core'), bodies: path.join(root, 'bodies'), data: path.join(root, 'data'), endpoint: path.join(root, 'endpoint.json') },
    coreBundle: '',
    daemonPaths: () => ({ socket: '', log: '', endpoint: '' }),
    packLogFile: () => logFile,
  })
  return { root, body, logFile, runner }
}

// 로그 쓰기는 기다리지 않는 appendFile — 줄이 나올 때까지 잠깐 본다
/** @param {string} file @param {number} count */
async function readLog(file, count) {
  for (let tries = 0; tries < 50; tries += 1) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    if ((text.match(/^── /gm) || []).length >= count) return text
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

test('pack.log — 성공한 팩 명령도 한 줄 · 실패는 줄 + 원문 · 인자 값은 빠진다', async () => {
  const { root, body, logFile, runner } = setup()
  try {
    const ok = await runner.runPack(['set-auto-merge', 'api', '--auto', 'off'], { dir: body })
    assert.equal(ok.ok, true)
    const failed = await runner.runPack(['set-auto-merge', 'fail', '--auto', 'off'], { dir: body })
    assert.equal(failed.ok, false)
    // 비밀값이 섞일 수 있는 인자(주소 · 경로)는 이름만
    await runner.runCore(['repo', 'add', 'https://user:s3cret@example.com/x.git'], { dir: body })
    const text = await readLog(logFile, 4)
    assert.match(text, /^── \S+Z pack set-auto-merge acme exit=0 ok \d+ms$/m)
    assert.match(text, /^── \S+Z pack set-auto-merge acme exit=1 error=not-found \d+ms$/m)
    assert.match(text, /원문 오류/)
    assert.match(text, /^── \S+Z repo add acme exit=0 ok \d+ms$/m)
    assert.doesNotMatch(text, /s3cret|example\.com|--auto|\bapi\b/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('pack.log — 자주 도는 읽기 명령은 성공 줄을 적지 않는다(로그가 불지 않게)', async () => {
  const { root, body, logFile, runner } = setup()
  try {
    await runner.runPack(['status'], { dir: body })
    await runner.runCore(['request', 'list'], { dir: body })
    await runner.runPack(['open', 'globex'], { dir: body })
    // 읽기 명령도 실패하면 줄을 남긴다(원문 stderr 이 없어도 — 시간 초과 등)
    await runner.runCore(['request', 'list', 'fail'], { dir: body })
    const text = await readLog(logFile, 3)
    assert.doesNotMatch(text, /pack status|request list acme exit=0/)
    assert.match(text, /^── \S+Z request list acme exit=1 error=not-found \d+ms$/m)
    // open · delete 는 인자의 팩 id(주 본체에서 부를 때 본체 링크가 그 팩이 아니다)
    assert.match(text, /^── \S+Z pack open globex exit=0 ok \d+ms$/m)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('packLogLine — 이름 같지 않은 인자 · 팩 id 는 적지 않는다', () => {
  assert.equal(pack.packLogCommand(['pack', 'set-name', '새 이름', '--id', 'acme']), 'pack set-name')
  assert.equal(pack.packLogCommand(['update', '--from', '/a/b']), 'update')
  assert.equal(pack.packLogCommand(['pack', '/etc/passwd']), 'pack')
  // 묶음(pack · repo · server · request)이 아닌 명령은 첫 낱말만 — 둘째는 값일 수 있다
  assert.equal(pack.packLogCommand(['update', 'hunter2']), 'update')
  assert.equal(pack.packLogCommand(['request', 'cancel', 'r1', '--reason', '닫음']), 'request cancel')
  assert.equal(pack.packLogPackId(['pack', 'set-name', 'x', '--id', 'acme']), 'acme')
  assert.equal(pack.packLogPackId(['pack', 'delete', 'globex', '--with-worktrees']), 'globex')
  assert.equal(pack.packLogPackId(['pack', 'set-icon', '/a b/c.png', '--id', '../x']), null)
  assert.equal(pack.packLogPackId(['repo', 'remove', 'api']), null)
  assert.equal(pack.packLogged(['pack', 'restore-work', '--dry-run']), false)
  assert.equal(pack.packLogged(['pack', 'restore-work']), true)
  assert.equal(
    pack.packLogLine({ at: '2026-11-29T00:00:00.000Z', argv: ['pack', 'list'], packId: null, exit: 'SIGTERM', result: { ok: false, error: 'timeout' }, ms: 5 }),
    '── 2026-11-29T00:00:00.000Z pack list - exit=SIGTERM error=timeout 5ms',
  )
})
