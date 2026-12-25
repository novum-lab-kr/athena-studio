const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const core = require('../src/lib/core.mts')
const { tempDir } = require('./temp-dirs')

const tmp = () => tempDir('athena-studio-')

test('설정: 없거나 깨진 파일은 기본값', () => {
  const dir = tmp()
  assert.deepEqual(core.loadConfig(path.join(dir, 'none.json')), core.DEFAULT_CONFIG)
  const broken = path.join(dir, 'broken.json')
  fs.writeFileSync(broken, '{oops')
  assert.deepEqual(core.loadConfig(broken), core.DEFAULT_CONFIG)
  fs.writeFileSync(broken, '[1,2]')
  assert.deepEqual(core.loadConfig(broken), core.DEFAULT_CONFIG)
})

test('설정: 저장한 값을 다시 읽고, 이상한 포트는 기본값', () => {
  const file = path.join(tmp(), 'sub', 'config.json')
  core.saveConfig(file, { athenaDir: '/a/b', boardPort: 4711 })
  assert.deepEqual(core.loadConfig(file), { athenaDir: '/a/b', boardPort: 4711 })
  // 예전 키(studioAthenaAsked · homeAthenaAsked)는 읽으면서 버린다
  core.saveConfig(file, { athenaDir: '/a/b', studioAthenaAsked: true, homeAthenaAsked: true })
  assert.equal('studioAthenaAsked' in core.loadConfig(file), false)
  assert.equal('homeAthenaAsked' in core.loadConfig(file), false)
  assert.equal(fs.existsSync(`${file}.tmp`), false)
  core.saveConfig(file, { athenaDir: 3, boardPort: 'x' })
  assert.deepEqual(core.loadConfig(file), core.DEFAULT_CONFIG)
  core.saveConfig(file, { boardPort: 70000 })
  assert.equal(core.loadConfig(file).boardPort, 4701)
  // 현황판 기본은 4701
  assert.equal(core.DEFAULT_CONFIG.boardPort, 4701)
})

test('같은 폴더: 심볼릭 링크를 풀어 본다 · reposRoot 는 스튜디오 집 안 본체면 홈, 아니면 ..', () => {
  const base = tmp()
  const real = path.join(base, 'real', 'athena')
  fs.mkdirSync(real, { recursive: true })
  fs.symlinkSync(path.join(base, 'real'), path.join(base, 'link'))
  const linked = path.join(base, 'link', 'athena')
  assert.equal(core.sameDir(linked, real), true)
  assert.equal(core.sameDir(`${real}/`, real), true)
  assert.equal(core.sameDir(real, path.join(base, 'real')), false)
  assert.equal(core.sameDir(null, real), false)
  assert.equal(core.findAthenaWorkspace([{ label: 'athena', id: 'w1', cwd: real }], linked).id, 'w1')
  // 스튜디오 집(주 본체 · 팩 본체)이면 홈, 직접 고른 폴더면 ..
  const studioRoot = path.join(base, '.athena-studio')
  fs.mkdirSync(path.join(studioRoot, 'bodies', 'acme'), { recursive: true })
  fs.symlinkSync(studioRoot, path.join(base, 'studio-link'))
  assert.equal(core.reposRootFor(path.join(studioRoot, 'core'), { studioRoot, home: '/Users/me' }), '/Users/me')
  assert.equal(core.reposRootFor(path.join(base, 'studio-link', 'bodies', 'acme'), { studioRoot, home: '/Users/me' }), '/Users/me')
  assert.equal(core.reposRootFor(real, { studioRoot, home: '/Users/me' }), '..')
  assert.equal(core.reposRootFor(`${studioRoot}-other`, { studioRoot, home: '/Users/me' }), '..')
  assert.equal(core.isInside(studioRoot, studioRoot), true)
  assert.equal(core.isInside(null, studioRoot), false)
})

test('아테나 폴더: CLAUDE.md 와 scripts/board/server.mjs 가 있어야 한다', () => {
  const dir = tmp()
  assert.deepEqual(core.checkAthenaDir(null).ok, false)
  assert.deepEqual(core.checkAthenaDir(dir).missing, ['CLAUDE.md', path.join('scripts', 'board', 'server.mjs')])
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '')
  assert.deepEqual(core.checkAthenaDir(dir), { ok: false, missing: [path.join('scripts', 'board', 'server.mjs')] })
  // 같은 이름의 폴더는 파일로 치지 않는다
  fs.mkdirSync(path.join(dir, 'scripts', 'board', 'server.mjs'), { recursive: true })
  assert.equal(core.checkAthenaDir(dir).ok, false)
  fs.rmSync(path.join(dir, 'scripts', 'board', 'server.mjs'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'scripts', 'board', 'server.mjs'), '')
  assert.deepEqual(core.checkAthenaDir(dir), { ok: true, missing: [] })
  assert.equal(core.checkAthenaDir(path.join(dir, 'nope')).ok, false)
})

test('아테나 설정: 없으면 팩 없는 최소 설정을 만들고, 있으면 건드리지 않는다', () => {
  const dir = tmp()
  const file = path.join(dir, 'athena.config.json')
  assert.equal(core.ensureAthenaConfig(dir), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { reposRoot: '..', screen: 'studio' })
  // 스튜디오 레포의 athena/ 는 reposRoot 를 홈 절대 경로로
  const other = tmp()
  core.ensureAthenaConfig(other, '/Users/me')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(other, 'athena.config.json'), 'utf8')), { reposRoot: '/Users/me', screen: 'studio' })
  fs.writeFileSync(file, '{"pack":"packs/acme"}')
  assert.equal(core.ensureAthenaConfig(dir), false)
  assert.equal(fs.readFileSync(file, 'utf8'), '{"pack":"packs/acme"}')
})

test('로그인 셸 PATH: rc 가 찍은 글자를 버리고 표시 사이만', () => {
  const M = core.PATH_MARK
  assert.equal(core.parseMarkedPath(`welcome!\n${M}/opt/homebrew/bin:/usr/bin${M}bye`), '/opt/homebrew/bin:/usr/bin')
  assert.equal(core.parseMarkedPath('no marks'), null)
  assert.equal(core.parseMarkedPath(`${M}half`), null)
  assert.equal(core.parseMarkedPath(`${M}${M}`), null)
})

test('PATH 합치기: 로그인 PATH 가 앞, 겹치면 한 번', () => {
  assert.equal(core.mergePath('/opt/homebrew/bin:/usr/bin', '/usr/bin:/bin'), '/opt/homebrew/bin:/usr/bin:/bin')
  assert.equal(core.mergePath(null, '/usr/bin'), '/usr/bin')
})

test('실행 파일 찾기: PATH 앞쪽부터', () => {
  const seen = new Set(['/b/tool', '/c/tool'])
  assert.equal(core.findExecutable('tool', '/a:/b:/c', (f) => seen.has(f)), '/b/tool')
  assert.equal(core.findExecutable('tool', '/a', (f) => seen.has(f)), null)
  assert.equal(core.findExecutable('tool', '', () => true), null)
})

test('실행 파일 찾기: 실제 파일 시스템', () => {
  const dir = tmp()
  const exe = path.join(dir, 'tool')
  fs.writeFileSync(exe, '#!/bin/sh\n')
  assert.equal(core.findExecutable('tool', dir), null) // 실행 권한 없음
  fs.chmodSync(exe, 0o755)
  assert.equal(core.findExecutable('tool', dir), exe)
})

test('자식 환경: HOME 은 그대로(pane 의 claude 가 진짜 홈의 로그인 · 키체인을 쓴다) · 격리용 ATHENA_STUDIO_HOME 은 넘기지 않는다', () => {
  const base = { HOME: '/Users/me', ATHENA_STUDIO_HOME: '/tmp/iso', PATH: '/usr/bin' }
  for (const env of [core.childEnv(base), core.terminalEnv(base)]) {
    assert.equal(env.HOME, '/Users/me')
    assert.equal('ATHENA_STUDIO_HOME' in env, false)
  }
})

test('자식 환경: ELECTRON_RUN_AS_NODE 는 물려주지 않는다', () => {
  const env = core.childEnv({ PATH: '/x', ELECTRON_RUN_AS_NODE: '1', HOME: '/h' }, { A: 'b' })
  assert.deepEqual(env, { PATH: '/x', HOME: '/h', A: 'b' })
})

test('터미널 환경: TERM · COLORTERM', () => {
  const env = core.terminalEnv({ PATH: '/x', TERM: 'dumb' })
  assert.equal(env.TERM, 'xterm-256color')
  assert.equal(env.COLORTERM, 'truecolor')
  assert.equal(env.LANG, 'ko_KR.UTF-8')
  assert.equal(core.terminalEnv({ LANG: 'en_US.UTF-8' }).LANG, 'en_US.UTF-8')
})

test('자식 환경: 앱을 에이전트 세션 안에서 켜도 세션 표시는 넘기지 않는다', () => {
  const env = core.childEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ATHENA_AGENT: 'x', ATHENA_CODEX_CONTEXT: '/other-session/context.json', CLAUDE_CONFIG_DIR: '/c' })
  assert.deepEqual(env, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/c' })
})

test('자식 환경: delegate 실행기 값 · 스튜디오 pane 표시도 넘기지 않는다(상태줄이 엉뚱한 레포를 보지 않게)', () => {
  const env = core.childEnv({
    PATH: '/bin',
    ATHENA_REPO_DIR: '/w/athena-studio',
    ATHENA_VERIFY_DIR: '/w/athena/.worktrees/x',
    ATHENA_STUDIO: '1',
    ATHENA_STUDIO_PANE_ID: 'p3',
    ATHENA_STUDIO_SOCKET: '/s',
    ATHENA_BOARD_PORT: '4700',
    ATHENA_DIR: '/w/athena',
  })
  // 아테나 설정값(ATHENA_BOARD_PORT · ATHENA_DIR)은 남긴다 — 세션 표시만 지운다
  assert.deepEqual(env, { PATH: '/bin', ATHENA_BOARD_PORT: '4700', ATHENA_DIR: '/w/athena' })
  // 새로 넣는 값은 그대로 들어간다(main 이 현황판에 소켓을 넘길 때)
  assert.equal(core.childEnv({ ATHENA_STUDIO_SOCKET: '/old' }, { ATHENA_STUDIO_SOCKET: '/new' }).ATHENA_STUDIO_SOCKET, '/new')
})

test('claudeInstalled: PATH 나 공식 설치 자리(~/.local/bin)에 claude 가 있으면 깔린 것 — codex 만 있으면 아니다', () => {
  const seen = new Set(['/a/claude', '/b/codex', '/home/me/.local/bin/claude'])
  const has = (file) => seen.has(file)
  assert.equal(core.claudeInstalled('/a:/b', has, '/nobody'), true)
  assert.equal(core.claudeInstalled('/b', has, '/nobody'), false)
  assert.equal(core.claudeInstalled('', has, '/nobody'), false)
  // 설치 직후 — 로그인 셸 PATH 에 ~/.local/bin 이 아직 없어도
  assert.equal(core.claudeInstalled('/b', has, '/home/me'), true)
  assert.equal(core.toolSearchPath('/a:/b', '/home/me'), '/a:/b:/home/me/.local/bin')
  // 설치 명령 — 공식 설치기 뒤에 깔린 자리의 claude 를 켠다(처음 켜면 claude 가 로그인을 묻는다)
  assert.equal(core.CLAUDE_INSTALL_COMMAND, 'curl -fsSL https://claude.ai/install.sh | bash && PATH="$HOME/.local/bin:$PATH" claude')
})

test('athena 작업 공간: 이름이 athena 이고 지금 아테나 폴더인 것', () => {
  const dir = '/Users/me/Library/Application Support/Athena Studio/athena'
  assert.equal(core.findAthenaWorkspace([{ label: 'web', id: 'w1', cwd: dir }], dir), null)
  assert.equal(core.findAthenaWorkspace([{ label: '~', cwd: '/Users/me' }, { label: 'athena', id: 'w4', cwd: dir }], dir).id, 'w4')
  // 다른 아테나 폴더의 athena 작업 공간은 고르지 않는다
  assert.equal(core.findAthenaWorkspace([{ label: 'athena', id: 'w2', cwd: '/Users/me/athena' }], dir), null)
  assert.equal(core.findAthenaWorkspace(undefined, dir), null)
})

test('athena 작업 공간: athena 가 없으면 옛 버그로 아테나 폴더 이름이 붙은 것(#120 후속) · 둘 다 있으면 athena 먼저', () => {
  const dir = '/Users/me/.athena-studio/bodies/new-20261025-184407'
  const old = { label: 'new-20261025-184407', id: 'w1', cwd: dir }
  assert.equal(core.findAthenaWorkspace([old], dir).id, 'w1')
  assert.equal(core.findAthenaWorkspace([old], `${dir}/`).id, 'w1')
  assert.equal(core.findAthenaWorkspace([old, { label: 'athena', id: 'w2', cwd: dir }], dir).id, 'w2')
  // 폴더 이름이어도 다른 폴더면 아니다 · 같은 폴더여도 다른 이름이면 아니다
  assert.equal(core.findAthenaWorkspace([{ label: 'new-20261025-184407', id: 'w3', cwd: '/elsewhere/new-20261025-184407' }], dir), null)
  assert.equal(core.findAthenaWorkspace([{ label: 'web', id: 'w4', cwd: dir }], dir), null)
  // 새 탭도 그 작업 공간에 붙는다(athena 를 또 만들지 않는다)
  assert.deepEqual(core.newTabRequest({ workspaces: [old], activeWorkspace: null }, dir), { op: 'tab new', args: { workspace: 'w1' } })
})

test('새 탭 요청: 보던 작업 공간이 없으면 아테나 폴더 작업 공간을 athena 이름으로(새 데몬 · 다시 붙기)', () => {
  const dir = '/Users/me/.athena-studio/bodies/new-20261025-184407'
  const size = { cols: 80, rows: 24 }
  // 보던 작업 공간이 있으면 예전 그대로 — 데몬이 그 작업 공간에 탭을 붙인다
  assert.deepEqual(core.newTabRequest({ workspaces: [{ id: 'w1', label: 'web', cwd: '/x' }], activeWorkspace: 'w1' }, dir, size), { op: 'tab new', args: { defaultCwd: dir, ...size } })
  // 빈 데몬 — 폴더 이름이 아니라 athena 로 만든다
  assert.deepEqual(core.newTabRequest({ workspaces: [], activeWorkspace: null }, dir, size), { op: 'workspace create', args: { label: 'athena', cwd: dir, focus: true, ...size } })
  // 보던 곳은 없지만 이 아테나 폴더의 athena 작업 공간이 있으면 거기에 탭(둘을 만들지 않는다)
  assert.deepEqual(core.newTabRequest({ workspaces: [{ id: 'w2', label: 'athena', cwd: dir }], activeWorkspace: null }, dir, size), { op: 'tab new', args: { workspace: 'w2', ...size } })
  // 다른 아테나 폴더의 athena 는 고르지 않는다
  assert.equal(core.newTabRequest({ workspaces: [{ id: 'w3', label: 'athena', cwd: '/Users/me/athena' }], activeWorkspace: null }, dir).op, 'workspace create')
})

test('링크 열 곳: localhost 는 옆 브라우저, 그 밖 http(s) 는 기본 브라우저, 나머지는 막기 · 주소창', () => {
  assert.equal(core.openTarget('http://localhost:4701/plans/a/plan.html'), 'panel')
  assert.equal(core.openTarget('http://127.0.0.1:3000/'), 'panel')
  assert.equal(core.openTarget('http://[::1]:5173/'), 'panel')
  assert.equal(core.openTarget('https://github.com/novum-lab-kr'), 'external')
  assert.equal(core.openTarget('file:///etc/passwd'), 'deny')
  assert.equal(core.openTarget('javascript:alert(1)'), 'deny')
  assert.equal(core.openTarget('not a url'), 'deny')
  // 주소창
  assert.equal(core.normalizeAddress('localhost:3000/login'), 'http://localhost:3000/login')
  assert.equal(core.normalizeAddress('127.0.0.1:4701'), 'http://127.0.0.1:4701')
  assert.equal(core.normalizeAddress('example.com/a'), 'https://example.com/a')
  assert.equal(core.normalizeAddress('http://localhost:4701/'), 'http://localhost:4701/')
  assert.equal(core.normalizeAddress('file:///etc/passwd'), null)
  assert.equal(core.normalizeAddress('  '), null)
})

test('데몬 자리: 소켓은 userData, 104바이트(끝 NUL 포함)를 넘으면 tmpdir 로', () => {
  const short = core.daemonPaths({ userData: '/Users/me/Library/Application Support/Athena Studio', home: '/Users/me', tmpdir: '/tmp', uid: 501 })
  assert.deepEqual(short, {
    socket: '/Users/me/Library/Application Support/Athena Studio/daemon.sock',
    log: '/Users/me/Library/Application Support/Athena Studio/daemon.log',
    endpoint: '/Users/me/.athena-studio/daemon.json',
  })
  const longDir = `/Users/${'x'.repeat(80)}/Library/Application Support/Athena Studio`
  const long = core.daemonPaths({ userData: longDir, home: '/h', tmpdir: '/var/tmp', uid: 501 })
  assert.equal(long.socket, '/var/tmp/athena-studio-501/daemon.sock')
  assert.equal(long.log, `${longDir}/daemon.log`)
  // 경계: 103바이트까지는 그대로 — 한글처럼 여러 바이트 글자는 바이트로 센다
  const exact = '/' + 'a'.repeat(core.SOCKET_PATH_MAX - '/daemon.sock'.length - 1)
  assert.equal(core.daemonPaths({ userData: exact, home: '/h', tmpdir: '/t', uid: 1 }).socket, `${exact}/daemon.sock`)
  // 접속 파일 자리를 따로 주면(ATHENA_STUDIO_ENDPOINT) 그 자리 — 격리 실행이 사용자 앱 것을 덮지 않게
  assert.equal(core.daemonPaths({ userData: exact, home: '/h', tmpdir: '/t', uid: 1, endpoint: '/x/daemon.json' }).endpoint, '/x/daemon.json')
  assert.equal(core.daemonPaths({ userData: exact, home: '/h', tmpdir: '/t', uid: 1 }).endpoint, '/h/.athena-studio/daemon.json')
  assert.equal(core.daemonPaths({ userData: `${exact}a`, home: '/h', tmpdir: '/t', uid: 1 }).socket, '/t/athena-studio-1/daemon.sock')
  // 개발 앱은 대체 자리도 따로(배포판과 소켓을 같이 쓰지 않게)
  assert.equal(core.daemonPaths({ userData: `${exact}a`, home: '/h', tmpdir: '/t', uid: 1, socketTag: '-dev' }).socket, '/t/athena-studio-1-dev/daemon.sock')
  const korean = '/' + '가'.repeat(31) // 소켓 경로가 글자로는 44개지만 바이트로는 106
  assert.equal(core.daemonPaths({ userData: korean, home: '/h', tmpdir: '/t', uid: 1 }).socket, '/t/athena-studio-1/daemon.sock')
  // 대체 자리도 길면 분명한 오류
  assert.throws(() => core.daemonPaths({ userData: longDir, home: '/h', tmpdir: `/${'t'.repeat(100)}`, uid: 1 }), /103바이트/)
})

test('현황판 포트: 저장된 포트부터 20개 · lsof 경로 · 스튜디오 아테나 설정에만 적는다', () => {
  assert.deepEqual(core.boardPortCandidates(4701).slice(0, 3), [4701, 4702, 4703])
  assert.equal(core.boardPortCandidates(4701).length, 20)
  assert.equal(core.boardPortCandidates(65530).length, 6)
  assert.equal(core.boardPortCandidates(undefined)[0], 4701)
  assert.equal(core.parseLsofPath('p123\nfcwd\nn/Users/me/Library/Application Support/Athena Studio/athena\n'), '/Users/me/Library/Application Support/Athena Studio/athena')
  assert.equal(core.parseLsofPath(''), null)
  const studioDir = tmp()
  core.ensureAthenaConfig(studioDir, '/Users/me')
  assert.equal(core.setAthenaBoardPort(studioDir, 4702), true)
  assert.equal(core.setAthenaBoardPort(studioDir, 4702), false)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(studioDir, 'athena.config.json'), 'utf8')), { reposRoot: '/Users/me', screen: 'studio', boardPort: 4702 })
  // 스튜디오가 만들지 않은 설정(screen 없음)과 설정이 없는 폴더는 건드리지 않는다
  const foreignDir = tmp()
  fs.writeFileSync(path.join(foreignDir, 'athena.config.json'), '{"pack":"packs/acme"}')
  assert.equal(core.setAthenaBoardPort(foreignDir, 4702), false)
  assert.equal(fs.readFileSync(path.join(foreignDir, 'athena.config.json'), 'utf8'), '{"pack":"packs/acme"}')
  assert.equal(core.setAthenaBoardPort(tmp(), 4702), false)
  // 깨진 설정은 숨기지 않는다(앱 설정만 바뀌어 포트가 어긋나지 않게)
  const broken = tmp()
  fs.writeFileSync(path.join(broken, 'athena.config.json'), '{ 깨짐')
  assert.throws(() => core.setAthenaBoardPort(broken, 4702))
})

test('창마다 팩: 켤 때 열 본체 목록 · 예전 설정(athenaDir 하나) · 중복 빼기 · 저장', () => {
  assert.deepEqual(core.windowDirs({ athenaDir: '/a' }), ['/a'])
  assert.deepEqual(core.windowDirs({ athenaDir: null }), [])
  assert.deepEqual(core.windowDirs({ athenaDir: '/a', windows: [{ athenaDir: '/b' }, { athenaDir: '/c' }, { athenaDir: '/b' }, null, { athenaDir: 3 }] }), ['/b', '/c'])
  assert.deepEqual(core.windowDirs({ athenaDir: '/a', windows: [] }), ['/a']) // 빈 목록이면 예전 값
  assert.deepEqual(core.windowDirs({ windows: [{ athenaDir: '/x/' }, { athenaDir: '/x' }] }, (left, right) => left.replace(/\/$/, '') === right.replace(/\/$/, '')), ['/x/'])
  assert.deepEqual(core.withWindows({ language: 'ko', athenaDir: '/old' }, ['/b', '/c']), { language: 'ko', athenaDir: '/b', windows: [{ athenaDir: '/b' }, { athenaDir: '/c' }] })
  assert.deepEqual(core.withWindows({ athenaDir: '/old' }, []), { athenaDir: '/old', windows: [] })
})


test('isConsoleSent: 옆 브라우저의 결정 콘솔이 같은 현황판 /api/action 에 POST 200 일 때만', () => {
  const page = 'http://localhost:4804/plans/setup/20261019-a.html?token=x'
  const sent = { method: 'POST', url: 'http://localhost:4804/api/action', statusCode: 200, pageUrl: page }
  assert.equal(core.isConsoleSent(sent), true)
  assert.equal(core.isConsoleSent({ ...sent, statusCode: 400 }), false) // 못 보냄 — [프롬프트로 복사] 를 봐야 한다
  assert.equal(core.isConsoleSent({ ...sent, method: 'GET' }), false)
  assert.equal(core.isConsoleSent({ ...sent, url: 'http://localhost:4804/api/move' }), false)
  assert.equal(core.isConsoleSent({ ...sent, url: 'http://localhost:4700/api/action' }), false) // 다른 현황판
  assert.equal(core.isConsoleSent({ ...sent, pageUrl: 'http://localhost:4804/' }), false) // 현황판 화면 자체
  assert.equal(core.isConsoleSent({ ...sent, url: 'https://example.com/api/action', pageUrl: 'https://example.com/plans/a.html' }), false)
  assert.equal(core.isConsoleSent({ ...sent, pageUrl: 'not a url' }), false)
})

test('claude 화면이 비어 있나 — 질문 · 고르기 창 · 쓰다 만 글이면 아니다', () => {
  const rule = '─'.repeat(40)
  const status = '  📁 core  🌿 HEAD\n  ⏵⏵ auto mode on (shift+tab to cycle)'
  assert.equal(core.claudeAtEmptyPrompt(`⏺ 네\n${rule}\n❯ \n${rule}\n${status}`), true)
  assert.equal(core.claudeAtEmptyPrompt(`${rule}\n❯ Try "fix typecheck errors"\n${rule}\n${status}`), true)
  assert.equal(core.claudeAtEmptyPrompt(`${rule}\n❯ 새 브랜치로 만들어줘\n${rule}\n${status}`), false)
  assert.equal(core.claudeAtEmptyPrompt(`☐ 다이어그램\n❯ 1. 나중에\n  2. 지금 그린다\n  3. Type something.\nEnter to select · ↑/↓ to navigate · Esc to cancel`), false)
  assert.equal(core.claudeAtEmptyPrompt('➜  demo git:(main)'), false)
  // auto mode 「Run anyway?」 상자 — 입력칸이 비어도 떠 있으면 아니다 · 답에 옮겨 적은 글이면 빈 입력칸
  const box = '╭ Run anyway? Auto mode blocked it: x\n│ ls\n╰ ctrl+x y always · ctrl+x o once · ctrl+x d deny'
  assert.equal(core.claudeAtEmptyPrompt(`${box}\n\n${rule}\n❯ \n${rule}\n${status}`), false)
  assert.equal(core.claudeAtEmptyPrompt(`${box}\n설명\n${rule}\n❯ \n${rule}\n${status}`), true)
  assert.equal(core.claudeAtEmptyPrompt(`${rule}\n❯ \n${rule}\n${status}\n  ⏺ main\n  ◯ general-purpose  지식 채우기 재개   4s · ↓ 85.7k tokens`), false)
})

test('다시 켜기 환경: childEnv 로 걷어 내고 켤 때 읽는 값(스튜디오 집 · 접속 파일 · 가짜 팩)만 다시 싣는다', () => {
  const base = { PATH: '/bin', HOME: '/h', CLAUDECODE: '1', ATHENA_AGENT: 'x', ATHENA_CODEX_CONTEXT: '/other-session/context.json', ELECTRON_RUN_AS_NODE: '1', ATHENA_STUDIO: '1', ATHENA_STUDIO_SOCKET: '/s', ATHENA_STUDIO_PANE_ID: 'p1', ATHENA_STUDIO_APP_UPDATE: 'install-failed', ATHENA_STUDIO_HOME: '/tmp/iso', ATHENA_STUDIO_ENDPOINT: '/tmp/iso/d.json', ATHENA_STUDIO_FAKE_PACK: '1' }
  const env = core.relaunchEnv(base)
  assert.deepEqual(
    Object.keys(env).sort(),
    ['ATHENA_STUDIO_ENDPOINT', 'ATHENA_STUDIO_FAKE_PACK', 'ATHENA_STUDIO_HOME', 'HOME', 'PATH'],
  )
  assert.equal(env.ATHENA_STUDIO_HOME, '/tmp/iso')
  assert.equal(core.relaunchEnv({ PATH: '/bin' }, { electronAsNode: true }).ELECTRON_RUN_AS_NODE, '1')
  assert.equal('ATHENA_STUDIO_HOME' in core.relaunchEnv({ PATH: '/bin', ATHENA_STUDIO_HOME: '' }), false)
})

test('다시 켜기 환경: 모바일 relay 주소를 싣는다 — 빠지면 개발판 모바일 길이 안 켜져 짝 기기가 모두 끊긴다', () => {
  const relay = 'wss://relay.example.test/ws'
  assert.equal(core.relaunchEnv({ PATH: '/bin', ATHENA_STUDIO_MOBILE_RELAY: relay }).ATHENA_STUDIO_MOBILE_RELAY, relay)
  assert.equal('ATHENA_STUDIO_MOBILE_RELAY' in core.relaunchEnv({ PATH: '/bin' }), false)
})


test('아테나 작업 공간 규칙(화면과 같이 쓰는 athena-workspace.mts): 글자로 폴더 맞추기 · 푼 경로의 폴더 이름도', () => {
  const rule = require('../src/lib/athena-workspace.mts')
  const dirs = ['/link/body', '/real/new-20261025-184407']
  const inFolder = (cwd) => dirs.includes(cwd.replace(/\/+$/, ''))
  assert.equal(rule.folderName('/a/b/'), 'b')
  assert.equal(rule.folderName(null), '')
  assert.equal(rule.pickAthenaWorkspace([{ id: 'w1', label: 'new-20261025-184407', cwd: '/real/new-20261025-184407' }], dirs, inFolder).id, 'w1')
  assert.equal(rule.pickAthenaWorkspace([{ id: 'w1', label: 'body', cwd: '/link/body/' }, { id: 'w2', label: 'athena', cwd: '/real/new-20261025-184407' }], dirs, inFolder).id, 'w2')
  assert.equal(rule.pickAthenaWorkspace([{ id: 'w3', label: 'athena', cwd: '/other' }], dirs, inFolder), null)
  assert.equal(rule.pickAthenaWorkspace(null, dirs, inFolder), null)
})

test('화면에 보이는 아테나 작업 공간 이름: 옛 폴더 이름 label 도 athena · 다른 작업 공간과 원본은 그대로(#122 후속)', () => {
  const dir = '/Users/me/.athena-studio/bodies/new-20261025-184407'
  const old = { label: 'new-20261025-184407', id: 'w1', cwd: dir }
  const web = { label: 'web', id: 'w2', cwd: '/Users/me/web' }
  const shown = core.displayWorkspaces([old, web], dir)
  assert.deepEqual(shown.map((workspace) => workspace.label), ['athena', 'web'])
  assert.equal(old.label, 'new-20261025-184407') // 데몬 label 원본은 건드리지 않는다
  assert.equal(shown[1], web)
  assert.deepEqual(core.displayWorkspaces(null, dir), [])
  const rule = require('../src/lib/athena-workspace.mts')
  assert.equal(rule.displayLabel('new-20261025-184407', true), 'athena')
  assert.equal(rule.displayLabel('web', false), 'web')
})

test('browserBackground — 이 창 현황판 서버만 앱 배경색 · 나머지는 흰색', () => {
  assert.equal(core.browserBackground('http://localhost:4701/plans/a/plan.html', '#111', 4701), '#111')
  assert.equal(core.browserBackground('http://127.0.0.1:4701/', '#111', 4701), '#111')
  assert.equal(core.browserBackground('', '#111', 4701), '#111')
  assert.equal(core.browserBackground('http://localhost:3000/', '#111', 4701), '#ffffff')
  assert.equal(core.browserBackground('https://github.com/x', '#111', 4701), '#ffffff')
})

test('도구별 재개 명령과 빈 입력: Codex도 쓰던 글·질문·작업 중은 막는다', () => {
  const session = '12345678-abcd-1234-abcd-123456789abc'
  assert.equal(core.agentCommand('codex'), 'codex --no-daemon')
  assert.equal(core.agentCommand('claude'), 'claude')
  assert.throws(() => core.agentCommand('other'))
  assert.equal(core.resumeCommand(session), `claude --resume ${session}`)
  assert.equal(core.resumeCommand(session, 'codex'), `codex --no-daemon resume ${session}`)
  assert.throws(() => core.resumeCommand(session, 'other'))
  assert.throws(() => core.resumeCommand('$(bad)', 'codex'))
  assert.equal(core.agentAtEmptyPrompt('› \n\n  gpt-6 medium · 90% left', 'codex'), true)
  assert.equal(core.agentAtEmptyPrompt('› Ask Codex to do anything\n\n  GPT-6.1-Sol medium · /tmp', 'codex'), true)
  assert.equal(core.agentAtEmptyPrompt('› 수정해줘\n\n  gpt-6 medium', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('› \n  두 번째 줄\n\n  gpt-6 medium', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('› 1. 허락\nPress enter to confirm or esc to cancel', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('• Working (esc to interrupt)\n› ', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('셸', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('› ', 'unknown'), false)
})

test('Codex 여러 줄 초안에 상태줄 같은 문장이 있어도 맨 아래 footer만 제외한다', () => {
  for (const draft of ['gpt-6 작업을 이어줘', '90% left 아직 보내지 않은 글', '? for shortcuts 아직 보내지 않은 글', 'GPT-6.1-Sol medium · 입력 중인 글']) {
    assert.equal(core.agentAtEmptyPrompt(`› \n  ${draft}\n\n  GPT-6.1-Sol medium · /tmp/demo\n  ? for shortcuts`, 'codex'), false, draft)
  }
  assert.equal(core.agentAtEmptyPrompt('› \n\n  GPT-6.1-Sol medium · /tmp/demo\n  ? for shortcuts', 'codex'), true)
  assert.equal(core.agentAtEmptyPrompt('› \n  모르는 상태줄', 'codex'), false)
  // 검수 묶음 5 #23 — 2026-11-04 실제 Codex 0.166 빈 입력창(-c model_reasoning_effort=none → "default" · 이름에 공백인 GPT-6.1 Terra)
  for (const status of ['GPT-6.1-Sol default · /private/tmp/demo…', 'GPT-6.1 Terra low · /private/tmp/demo…', 'gpt-6 none', 'GPT-6-Astra xhigh · 90% left']) {
    assert.equal(core.agentAtEmptyPrompt(`› Ask Codex to do anything\n\n  ${status}\n  ? for shortcuts                                                        ⚠ 1 warning · f2 to view`, 'codex'), true, status)
  }
  assert.equal(core.agentAtEmptyPrompt('› Ask Codex to do anything\n\n  GPT-6.1-Sol default · /private/tmp/demo…\n  ← for agents · ? for shortcuts', 'codex'), true, 'remote TUI footer')
  assert.equal(core.agentAtEmptyPrompt('› \n  모르는 상태줄 low', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('› \n  고쳐 줘 GPT-6 low\n\n  GPT-6.1 Terra low · /tmp', 'codex'), false)
  assert.equal(core.agentAtEmptyPrompt('› 초안\n  › \n\n  GPT-6.1-Sol medium · /tmp/demo', 'codex'), false)
})

test('fileErrorKind: 쓰기 실패 code → 권한 · 디스크 가득 · 그 밖', () => {
  for (const code of ['EACCES', 'EPERM', 'EROFS']) assert.equal(core.fileErrorKind(code), 'permission')
  assert.equal(core.fileErrorKind('ENOSPC'), 'diskFull')
  assert.equal(core.fileErrorKind('ENOENT'), 'other')
  assert.equal(core.fileErrorKind(undefined), 'other')
})

test('withToolPath: 앱이 찾은 도구 절대 경로로 켜고 도구 · node 폴더를 명령 앞 PATH 에 — pane 셸 PATH 에 없어도 켜지게', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-path-'))
  try {
    // 폴더 이름에 작은따옴표 · 띄어쓰기 — 셸 인용이 깨지지 않게
    const tools = path.join(root, "it's local", 'bin')
    const nodeDir = path.join(root, 'node bin')
    fs.mkdirSync(tools, { recursive: true })
    fs.mkdirSync(nodeDir)
    for (const file of [path.join(tools, 'claude'), path.join(tools, 'codex'), path.join(nodeDir, 'node')]) fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 })
    const pathValue = `${tools}:${nodeDir}:/usr/bin`
    const quote = (value) => `'${value.replace(/'/g, `'\\''`)}'`
    const prefix = `PATH=${quote(`${tools}:${nodeDir}`)}:"$PATH" `
    // 집은 빈 임시 폴더 — 이 맥의 ~/.local/bin 에 깔린 claude 를 찾지 않게
    const home = path.join(root, 'home')
    assert.equal(core.withToolPath('claude', 'claude', pathValue, home), `${prefix}${quote(path.join(tools, 'claude'))}`)
    assert.equal(core.withToolPath('codex --no-daemon resume abc', 'codex', pathValue, home), `${prefix}${quote(path.join(tools, 'codex'))} --no-daemon resume abc`)
    // 도구 이름으로 시작하지 않으면 앞 낱말은 그대로 — PATH 만 붙인다
    assert.equal(core.withToolPath("python3 '/b/run.py' --no-daemon", 'codex', pathValue, home), `${prefix}python3 '/b/run.py' --no-daemon`)
    // claude-x 같은 다른 이름은 바꾸지 않는다 · 도구를 못 찾으면 명령 그대로 · node 가 없으면 도구 폴더만
    assert.equal(core.withToolPath('claudex', 'claude', pathValue, home), `${prefix}claudex`)
    assert.equal(core.withToolPath('claude', 'claude', '/usr/bin', home), 'claude')
    assert.equal(core.withToolPath('claude', 'claude', tools, home), `PATH=${quote(tools)}:"$PATH" ${quote(path.join(tools, 'claude'))}`)
    // PATH 에 없어도 공식 설치 자리(<집>/.local/bin)에 있으면 그것으로
    const installed = path.join(home, '.local', 'bin')
    fs.mkdirSync(installed, { recursive: true })
    fs.writeFileSync(path.join(installed, 'claude'), '#!/bin/sh\n', { mode: 0o755 })
    assert.equal(core.withToolPath('claude', 'claude', '/usr/bin', home), `PATH=${quote(installed)}:"$PATH" ${quote(path.join(installed, 'claude'))}`)
    // 실제 셸이 그대로 실행한다(따옴표 든 경로)
    fs.writeFileSync(path.join(tools, 'claude'), '#!/bin/sh\necho ran "$@"\n', { mode: 0o755 })
    const out = require('node:child_process').execFileSync('/bin/sh', ['-c', `${core.withToolPath('claude --resume x', 'claude', pathValue, home)}`], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } })
    assert.equal(out.trim(), 'ran --resume x')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
