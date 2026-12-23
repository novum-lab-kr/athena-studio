// 앱 화면 확인 도우미(athena/scripts/lib/sim.mjs · scripts/sim.mjs) — 명령 출력 읽기 · 기기 고르기 · 좌표 · 가짜 adb 로 CLI
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const sim = require('../athena/scripts/lib/sim.mjs')
const { createSimServers, markSimUse } = require('../src/lib/sim-servers.mts')

const CLI = path.join(__dirname, '..', 'athena', 'scripts', 'sim.mjs')

test('simctl 목록: iOS 런타임만 · 켜진 기기 먼저 · 쓸 수 없는 기기 빼기', () => {
  const text = JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-17-5': [
        { udid: 'A', name: 'iPhone 15', state: 'Shutdown', isAvailable: true },
        { udid: 'B', name: 'iPhone 15 Pro Max', state: 'Booted', isAvailable: true },
        { udid: 'C', name: 'Broken', state: 'Shutdown', isAvailable: false },
      ],
      'com.apple.CoreSimulator.SimRuntime.watchOS-10-5': [{ udid: 'W', name: 'Watch', state: 'Booted' }],
    },
  })
  assert.deepEqual(sim.parseSimctlDevices(text), [
    { id: 'B', name: 'iPhone 15 Pro Max', os: 'iOS 17.5', booted: true },
    { id: 'A', name: 'iPhone 15', os: 'iOS 17.5', booted: false },
  ])
  assert.deepEqual(sim.parseSimctlDevices('xcrun: error'), [])
})

test('adb 목록 · AVD 이름 · 켜진 기기와 꺼진 AVD 합치기', () => {
  const rows = sim.parseAdbDevices(
    'List of devices attached\nemulator-5554          device product:sdk model:sdk_gphone64_arm64 device:emu64a\nR3CN1        unauthorized usb:1\n\n',
  )
  assert.deepEqual(rows, [{ serial: 'emulator-5554', model: 'sdk gphone64 arm64' }])
  assert.equal(sim.parseAvdName('Pixel_8_API_35\r\nOK\n'), 'Pixel_8_API_35')
  assert.deepEqual(sim.parseAvdList('INFO    | 로그\nPixel_8_API_35\nTablet_API_34\n'), ['Pixel_8_API_35', 'Tablet_API_34'])
  assert.deepEqual(sim.androidDevices([{ ...rows[0], avd: 'Pixel_8_API_35' }], ['Pixel_8_API_35', 'Tablet_API_34']), [
    { id: 'emulator-5554', name: 'Pixel_8_API_35', booted: true, avd: 'Pixel_8_API_35' },
    { id: 'avd:Tablet_API_34', name: 'Tablet_API_34', booted: false, avd: 'Tablet_API_34' },
  ])
})

test('화면 크기 · 비율 좌표', () => {
  assert.deepEqual(sim.parseWmSize('Physical size: 1080x2400\n'), { width: 1080, height: 2400 })
  assert.deepEqual(sim.parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600\n'), { width: 720, height: 1600 })
  assert.equal(sim.parseWmSize('error'), null)
  // 회전 · override 를 반영한 지금 크기(dumpsys window displays 의 cur=) — 가로면 2400x1080
  assert.deepEqual(sim.parseDisplayCur('  init=1080x2400 420dpi base=1080x2400 cur=2400x1080 app=2400x1036 rng=1080x1036-2400x2356\n'), { width: 2400, height: 1080 })
  assert.equal(sim.parseDisplayCur('Display: mDisplayId=0'), null)
  assert.deepEqual(sim.parseSizeOption('2400x1080'), { width: 2400, height: 1080 })
  assert.equal(sim.parseSizeOption('0x100'), null)
  assert.equal(sim.parseSizeOption('1080x2400;id'), null)
  assert.equal(sim.parseSizeOption(''), null)
  // 기기 pid 를 첫 줄로(끊을 때 기기 안 녹화를 끄려고) · 무제한은 지원하는 기기만
  assert.equal(sim.screenrecordCommand(true), 'echo $$; exec screenrecord --output-format=h264 --time-limit 0 -')
  assert.equal(sim.screenrecordCommand(false), 'echo $$; exec screenrecord --output-format=h264 -')
  assert.equal(sim.toPixel(0.5, 1080), 540)
  assert.equal(sim.toPixel(1, 1080), 1079)
  assert.equal(sim.toPixel(-1, 1080), 0)
  assert.equal(sim.readRatio('0.25'), 0.25)
  for (const bad of ['2', '-0.1', 'abc', '', undefined]) assert.equal(sim.readRatio(bad), null)
})

test('대상 기기 고르기: --device(id · 이름 · AVD) · 기본은 켜진 iOS 먼저 · platform 으로 좁히기', () => {
  const lists = {
    ios: [
      { id: 'B', name: 'iPhone 15', os: 'iOS 17.5', booted: true },
      { id: 'A', name: 'iPhone 15', os: 'iOS 26.5', booted: false },
    ],
    android: [
      { id: 'emulator-5554', name: 'Pixel', booted: true, avd: 'Pixel' },
      { id: 'avd:Tab', name: 'Tab', booted: false, avd: 'Tab' },
    ],
  }
  assert.equal(sim.pickTarget(lists, {})?.device.id, 'B')
  assert.equal(sim.pickTarget(lists, { platform: 'android' })?.device.id, 'emulator-5554')
  assert.equal(sim.pickTarget(lists, { device: 'A' })?.device.id, 'A')
  assert.equal(sim.pickTarget(lists, { device: 'iPhone 15' })?.device.id, 'B', '같은 이름이면 켜진 것')
  assert.equal(sim.pickTarget(lists, { device: 'Tab' })?.device.id, 'avd:Tab')
  assert.equal(sim.pickTarget(lists, { device: 'B', platform: 'android' }), null)
  assert.equal(sim.pickTarget({ ios: [lists.ios[1]], android: [] }, {}), null, '켜진 기기가 없으면 null')
})

test('adb · emulator 찾기: PATH → ANDROID_HOME → ~/Library/Android/sdk', () => {
  const have = (/** @type {string[]} */ files) => (/** @type {string} */ file) => files.includes(file)
  assert.deepEqual(sim.findAndroidTools({ PATH: '/usr/bin', HOME: '/Users/me' }, have([])), { adb: '', emulator: '' })
  assert.deepEqual(
    sim.findAndroidTools({ PATH: '/usr/bin', HOME: '/Users/me' }, have(['/Users/me/Library/Android/sdk/platform-tools/adb', '/Users/me/Library/Android/sdk/emulator/emulator'])),
    { adb: '/Users/me/Library/Android/sdk/platform-tools/adb', emulator: '/Users/me/Library/Android/sdk/emulator/emulator' },
  )
  assert.equal(sim.findAndroidTools({ PATH: '/opt/bin', ANDROID_HOME: '/sdk' }, have(['/opt/bin/adb', '/sdk/platform-tools/adb'])).adb, '/opt/bin/adb')
})

test('캡처 이름 · 계획서 옆 폴더', () => {
  assert.equal(sim.shotName(new Date(2026, 10, 15, 9, 5, 7), 'ios', 'iPhone 15 Pro Max'), '20261115-090507-ios-iPhone-15-Pro-Max.png')
  assert.equal(sim.shotName(new Date(2026, 0, 1), 'android', '(!)'), '20260101-000000-android-device.png')
  assert.equal(sim.planShotsDir('/b/plans/task/20261115-x.md'), '/b/plans/task/20261115-x.shots')
})

// 가짜 adb(PATH 앞) · xcrun 은 실패하게 — 이 맥에 Xcode · SDK 가 있든 없든 같은 결과
function fakeTools(root) {
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const log = path.join(root, 'calls')
  fs.writeFileSync(path.join(bin, 'xcrun'), '#!/bin/sh\necho "xcrun: error: unable to find utility simctl" >&2\nexit 72\n', { mode: 0o755 })
  fs.writeFileSync(
    path.join(bin, 'adb'),
    `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  "-s emulator-5554 shell") exec /bin/sh ;;
  "devices -l") printf 'List of devices attached\\nemulator-5554 device model:Pixel_8\\n' ;;
  *"emu avd name"*) printf 'Pixel_8_API_35\\nOK\\n' ;;
  *"wm size"*) sleep 0.3; echo "Physical size: 1000x2000" ;;
  *"screencap -p"*) printf 'PNGDATA' ;;
esac
`,
    { mode: 0o755 },
  )
  // 기기 셸의 input — 받은 인자를 적는다(sim.mjs input 이 열어 둔 셸로 부른다)
  fs.writeFileSync(path.join(bin, 'input'), `#!/bin/sh\necho "input $*" >> '${log}'\n`, { mode: 0o755 })
  return { bin, log }
}

function runCli(/** @type {string[]} */ args, /** @type {string} */ bin, /** @type {string} */ home) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: os.tmpdir() },
  })
}

test('CLI(가짜 adb): list · tap 비율 → 픽셀 · shot --plan · Xcode 없음은 그 플랫폼만', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-cli-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin, log } = fakeTools(root)

  const listed = runCli(['list', '--json'], bin, root)
  assert.equal(listed.status, 0, listed.stderr)
  const data = JSON.parse(listed.stdout)
  assert.deepEqual(data.ios, { ok: false, reason: 'no-xcode', devices: [] })
  assert.deepEqual(data.android.devices, [{ id: 'emulator-5554', name: 'Pixel_8_API_35', booted: true, avd: 'Pixel_8_API_35' }])

  const tapped = runCli(['tap', '0.5', '0.25'], bin, root)
  assert.equal(tapped.status, 0, tapped.stderr)
  assert.match(fs.readFileSync(log, 'utf8'), /^-s emulator-5554 shell input tap 500 500$/m)

  const plan = path.join(root, 'plans', 'task', '20261115-x.md')
  const shot = runCli(['shot', '--plan', plan, '--json'], bin, root)
  assert.equal(shot.status, 0, shot.stderr)
  const file = JSON.parse(shot.stdout).file
  assert.equal(path.dirname(file), path.join(root, 'plans', 'task', '20261115-x.shots'))
  assert.equal(fs.readFileSync(file, 'utf8'), 'PNGDATA')

  // --dir — 그 폴더에 시각-플랫폼-기기 이름으로(칸 [캡처] 가 데스크톱에)
  const toDir = runCli(['shot', '--dir', path.join(root, 'Desktop'), '--json'], bin, root)
  assert.equal(toDir.status, 0, toDir.stderr)
  assert.match(path.basename(JSON.parse(toDir.stdout).file), /^\d{8}-\d{6}-android-Pixel_8_API_35\.png$/)
  assert.equal(path.dirname(JSON.parse(toDir.stdout).file), path.join(root, 'Desktop'))

  const ios = runCli(['shot', '--out', path.join(root, 'a.png'), '--platform', 'ios'], bin, root)
  assert.equal(ios.status, 3)
  assert.match(ios.stderr, /Xcode/)
  assert.equal(runCli(['tap', '3', '0'], bin, root).status, 2)
  assert.equal(runCli(['nope'], bin, root).status, 2)
})

test('CLI(가짜 adb): tap · swipe --size 면 목록 · 화면 크기 읽기 없이 그 크기로 누른다(칸 — 영상이 아는 크기)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-size-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin, log } = fakeTools(root)
  const tapped = runCli(['tap', '0.5', '0.25', '--platform', 'android', '--device', 'emulator-5554', '--size', '2400x1080', '--json'], bin, root)
  assert.equal(tapped.status, 0, tapped.stderr)
  assert.equal(JSON.parse(tapped.stdout).id, 'emulator-5554')
  const swiped = runCli(['swipe', '0', '0', '1', '1', '--platform', 'android', '--device', 'emulator-5554', '--size', '2400x1080'], bin, root)
  assert.equal(swiped.status, 0, swiped.stderr)
  // adb 는 누르기 · 쓸기 두 번만(devices · emu avd name · dumpsys · wm size 없음)
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), [
    '-s emulator-5554 shell input tap 1200 270',
    '-s emulator-5554 shell input swipe 0 0 2399 1079 250',
  ])
  // --size 모양이 틀렸거나 --platform 이 없으면 옛 길(목록 · 크기 읽기)
  fs.writeFileSync(log, '')
  assert.equal(runCli(['tap', '0.5', '0.25', '--device', 'emulator-5554', '--size', 'x'], bin, root).status, 0)
  assert.match(fs.readFileSync(log, 'utf8'), /^devices -l$/m)
  assert.match(fs.readFileSync(log, 'utf8'), /input tap 500 500$/m)
})

test('기기 셸 감싸기: URL 의 ; & | \' 가 기기 셸에서 명령이 되지 않는다(open)', (t) => {
  const url = "exp://127.0.0.1:8081/--/a?b=1&c=2;reboot|id $(id) `id` it's"
  const quoted = sim.deviceShellQuote(url)
  // 기기 셸(sh)이 다시 읽어도 원래 글자 그대로 한 인자
  const echoed = spawnSync('/bin/sh', ['-c', `printf %s ${quoted}`], { encoding: 'utf8' })
  assert.equal(echoed.stdout, url)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-open-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin, log } = fakeTools(root)
  const opened = runCli(['open', 'exp://x/a;reboot', '--platform', 'android'], bin, root)
  assert.equal(opened.status, 0, opened.stderr)
  assert.match(fs.readFileSync(log, 'utf8'), /^-s emulator-5554 shell am start -a android\.intent\.action\.VIEW -d 'exp:\/\/x\/a;reboot'$/m)
})

test('CLI: 켜진 기기가 없으면 실패 · 도구가 하나도 없어도 list 는 성공', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-cli-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin } = fakeTools(root)
  fs.rmSync(path.join(bin, 'adb'))
  const listed = runCli(['list', '--json'], bin, root)
  assert.equal(listed.status, 0, listed.stderr)
  assert.equal(JSON.parse(listed.stdout).android.reason, 'no-sdk')
  const opened = runCli(['open', 'exp://127.0.0.1:8081', '--json'], bin, root)
  assert.equal(opened.status, 1)
  assert.match(JSON.parse(opened.stdout).error, /켜진 시뮬레이터/)
})

test('CLI: boot <AVD> — 에뮬레이터가 켜지다 꺼지면 5분 기다리지 않고 로그의 FATAL 줄로 멈춘다', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-cli-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin } = fakeTools(root)
  fs.writeFileSync(
    path.join(bin, 'emulator'),
    `#!/bin/sh
case "$*" in
  "-list-avds") echo Dead_AVD ;;
  *) echo "FATAL | Cannot find AVD system path"; exit 1 ;;
esac
`,
    { mode: 0o755 },
  )
  const started = Date.now()
  const booted = spawnSync(process.execPath, [CLI, 'boot', 'Dead_AVD', '--json'], {
    encoding: 'utf8',
    // heavy.sh 자리는 이미 잡은 것으로(시험이 진짜 잠금을 건드리지 않게)
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, TMPDIR: root, ATHENA_HEAVY_HELD: '1' },
  })
  assert.equal(booted.status, 1, booted.stderr)
  assert.match(JSON.parse(booted.stdout).error, /켜지다 꺼졌다: FATAL \| Cannot find AVD system path/)
  assert.ok(Date.now() - started < 30_000)
})

test('이어 누르기 줄 읽기 · 기기 명령(정수 픽셀만)', () => {
  assert.deepEqual(sim.parseTouchLine('tap 0.5 0.25'), { kind: 'tap', x: 0.5, y: 0.25 })
  assert.deepEqual(sim.parseTouchLine(' move 1 0 '), { kind: 'move', x: 1, y: 0 })
  assert.deepEqual(sim.parseTouchLine('size 1080x2400'), { kind: 'size', width: 1080, height: 2400 })
  for (const bad of ['tap 0.5', 'tap 2 0', 'tap 0.5 0.5;reboot', 'tap 0.5 0.5 x', 'drag 0 0', 'size 1080x2400;id', '']) assert.equal(sim.parseTouchLine(bad), null, bad)
  const size = { width: 1000, height: 2000 }
  assert.equal(sim.touchCommand('tap', 0.5, 0.25, size), 'input tap 500 500')
  assert.equal(sim.touchCommand('down', 0, 1, size), 'input motionevent DOWN 0 1999')
  assert.equal(sim.touchCommand('move', 0.1, 0.1, size), 'input motionevent MOVE 100 200')
  assert.equal(sim.touchCommand('up', 0.1, 0.1, size), 'input motionevent UP 100 200')
})

// 이어 누르기 CLI 를 띄워 줄을 넣고(ready 뒤) 표준 입력을 닫는다 — 끝 코드 · 출력
function runInput(/** @type {string[]} */ args, /** @type {string[]} */ lines, /** @type {string} */ bin, /** @type {string} */ home) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [CLI, 'input', ...args], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, TMPDIR: os.tmpdir() } })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk) => {
      const first = !stdout.includes('ready')
      stdout += chunk
      if (first && stdout.includes('ready')) {
        proc.stdin.write(lines.map((line) => `${line}\n`).join(''))
        proc.stdin.end()
      }
    })
    proc.stderr.on('data', (chunk) => (stderr += chunk))
    proc.on('close', (status) => resolve({ status, stdout, stderr }))
  })
}

test('CLI(가짜 adb): input — 열어 둔 셸 하나로 누르기 · 손가락 · 끝날 때 눌린 손가락 떼기 · 틀린 줄은 버림', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-input-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin, log } = fakeTools(root)
  const args = ['--platform', 'android', '--device', 'emulator-5554', '--size', '1000x2000', '--watch-stdin']
  const done = await runInput(args, ['tap 0.5 0.25', 'down 0.5 0.5', 'move 0.5 0.4', 'move 0.5 0.3;reboot', 'up 0.5 0.3', 'size 2000x1000', 'down 0.1 0.1', 'move 0.2 0.2'], bin, root)
  assert.equal(done.status, 0, done.stderr)
  assert.match(done.stdout, /^ready$/m)
  assert.match(done.stderr, /모르는 줄: move 0\.5 0\.3;reboot/)
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n')
  // 쓰는 중 표시에 쓸 AVD 이름을 한 번 읽고 adb 는 셸 한 번만 연다 · 손가락이 눌린 채 끝나면 마지막 자리에서 뗀다(새 크기로)
  assert.deepEqual(calls, [
    '-s emulator-5554 emu avd name',
    '-s emulator-5554 shell',
    'input tap 500 500',
    'input motionevent DOWN 500 1000',
    'input motionevent MOVE 500 800',
    'input motionevent UP 500 600',
    'input motionevent DOWN 200 100',
    'input motionevent MOVE 400 200',
    'input motionevent UP 400 200',
  ])
})

test('CLI(가짜 adb): input — 크기를 읽는 동안 입력이 닫혀도 받은 순서대로 다 보내고 손가락을 뗀 뒤 닫는다', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-input-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin, log } = fakeTools(root)
  // --size 없음 — 첫 줄에서 wm size 를 읽는다(가짜는 0.3초 걸림)
  const done = await runInput(['--platform', 'android', '--device', 'emulator-5554', '--watch-stdin'], ['down 0.5 0.5', 'move 0.5 0.4'], bin, root)
  assert.equal(done.status, 0, done.stderr)
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter((line) => line.startsWith('input '))
  assert.deepEqual(calls, ['input motionevent DOWN 500 1000', 'input motionevent MOVE 500 800', 'input motionevent UP 500 800'])
})

test('CLI: input 은 Android 일련번호만 — 아니면 인자 틀림(2 · 칸은 지금 방식으로)', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-input-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin } = fakeTools(root)
  for (const device of ['-x', 'avd:Pixel', 'a b', '']) {
    assert.equal(runCli(['input', '--platform', 'android', '--device', device], bin, root).status, 2, device)
  }
  assert.equal(runCli(['input', '--device', 'emulator-5554'], bin, root).status, 2)
})

// stream — 가짜 adb: exec-out 은 pid 줄 뒤 영상 조각을 내다 기기 kill 표시가 생기면 끝난다 · 기기 kill 은 느리다(0.6초 —
// 그사이 옛 adb 가 먼저 끝나 반복이 새 adb 를 띄운다 · 끝나면 "killed <pid>") · 화면 크기는 파일에서(읽을 때마다 "size" 한 줄)
function fakeStreamAdb(root) {
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const log = path.join(root, 'calls')
  const sizeFile = path.join(root, 'size')
  const count = path.join(root, 'count')
  fs.writeFileSync(sizeFile, 'cur=1000x2000')
  fs.writeFileSync(count, '1000')
  fs.writeFileSync(
    path.join(bin, 'adb'),
    `#!/bin/sh
case "$*" in
  "devices -l") printf 'List of devices attached\\nemulator-5554 device model:Pixel_8\\n' ;;
  *"emu avd name"*) printf 'Pixel_8_API_35\\nOK\\n' ;;
  *"screenrecord --help"*) echo "Set to 0 for no limit" ;;
  *dumpsys*) echo size >> '${log}'; cat '${sizeFile}' ;;
  *"shell kill "*) touch "${root}/killed-$5"; sleep 0.6; echo "killed $5" >> '${log}' ;;
  *exec-out*)
    pid=$(($(cat '${count}') + 1)); echo $pid > '${count}'
    echo "start $pid" >> '${log}'
    trap 'echo "term $pid" >> "${log}"; exit 143' TERM
    echo $pid
    while [ ! -f "${root}/killed-$pid" ]; do printf x; sleep 0.1; done
    echo "end $pid" >> '${log}' ;;
esac
`,
    { mode: 0o755 },
  )
  return { bin, log, sizeFile }
}

test('CLI(가짜 adb): stream — 회전으로 다시 켤 때 기기 kill 을 기다리는 사이 새로 띄운 adb 를 끊지 않는다', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-stream-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { bin, log, sizeFile } = fakeStreamAdb(root)
  const proc = spawn(process.execPath, [CLI, 'stream', '--platform', 'android', '--device', 'emulator-5554'], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, TMPDIR: os.tmpdir() } })
  proc.stdout.resume()
  let stderr = ''
  proc.stderr.on('data', (chunk) => (stderr += chunk))
  const closed = new Promise((resolve) => proc.on('close', resolve))
  let video = false
  proc.stdout.once('data', () => (video = true))
  const readLog = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
  // 고정 시간 대신 일이 생길 때까지 기다린다(CLI 가 뜨는 시간은 기계 · 부하마다 다르다)
  const waitFor = async (/** @type {() => boolean} */ ready, /** @type {string} */ what) => {
    const deadline = Date.now() + 15_000
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`기다리다 시간 초과: ${what} · stderr ${JSON.stringify(stderr)} · ${readLog().join(' · ')}`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  // 첫 크기를 알리고 첫 녹화의 영상이 흐른 뒤(기기 pid 를 받은 뒤)에 돌린다
  await waitFor(() => stderr.includes('size 1000x2000\n') && video, '첫 크기 · 첫 영상')
  fs.writeFileSync(sizeFile, 'cur=2000x1000') // 회전 — 감시(1.5초)가 보고 다시 켠다
  // 다시 켜기(기기 kill)가 끝나고 새 녹화가 뜬 뒤, 감시가 한 번 더 크기를 읽을 때까지 — 그사이 새 adb 가 끊겼다면 이미 로그에 남는다
  await waitFor(() => {
    const lines = readLog()
    const killed = lines.indexOf('killed 1001')
    return killed >= 0 && lines.includes('start 1002') && lines.indexOf('size', killed) > killed
  }, '다시 켜기 뒤 감시 한 번')
  proc.kill('SIGTERM')
  await closed
  assert.match(stderr, /size 1000x2000\nsize 2000x1000/)
  const lines = readLog().filter((line) => /^(start|end|term) /.test(line))
  // 첫 녹화는 기기 kill 로 끝나고 · 두 번째 녹화는 끝낼 때까지 산다(끊겨 세 번째가 뜨지 않는다)
  assert.deepEqual(lines.slice(0, 3), ['start 1001', 'end 1001', 'start 1002'])
  assert.ok(!lines.includes('term 1002'), lines.join(' · '))
  assert.ok(!lines.includes('start 1003'), lines.join(' · '))
})

// ── 켠 쪽이 끄기(shutdown) — 가짜 simctl · pane 은 환경 변수(scripts/screen self) ──
// 기기 하나(U1). state = 켜짐 상태 · mark = 기기 launchd 의 켠 표시(꺼지면 사라진다). 화면 CLI 는 closed 에 적힌 pane 만 없다고 답한다
function fakeSimulator(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sim-off-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(root, 'state'), 'Shutdown')
  fs.writeFileSync(
    path.join(bin, 'xcrun'),
    `#!/bin/sh
echo "$*" >> '${root}/calls'
case "$*" in
  "simctl list"*) printf '{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-26-5":[{"udid":"U1","name":"Phone","state":"%s","isAvailable":true}]}}' "$(cat '${root}/state')" ;;
  "simctl boot U1") if [ "$(cat '${root}/state')" = Booted ]; then echo 'Unable to boot device in current state: Booted' >&2; exit 149; fi; printf Booted > '${root}/state' ;;
  "simctl bootstatus"*) if [ -f '${root}/while-booting' ]; then sh '${root}/while-booting' >/dev/null 2>&1; fi ;;
  "simctl shutdown U1") printf Shutdown > '${root}/state'; rm -f '${root}/mark' ;;
  *"launchctl setenv"*) [ -f '${root}/no-mark' ] && exit 1; printf '%s' "$7" > '${root}/mark' ;;
  *"launchctl getenv"*) if [ -f '${root}/while-checking' ]; then sh '${root}/while-checking' >/dev/null 2>&1; fi; cat '${root}/mark' 2>/dev/null ;;
esac
exit 0
`,
    { mode: 0o755 },
  )
  fs.writeFileSync(
    path.join(bin, 'athena-studio-cli'),
    `#!/bin/sh
if grep -qx "$3" '${root}/closed' 2>/dev/null; then echo '{"error":"not_found","message":"없는 pane"}' >&2; exit 1; fi
echo '{"pane":{"id":"'"$3"'"}}'
`,
    { mode: 0o755 },
  )
  // 부르는 쪽마다 TMPDIR 이 다르다 — 그래도 기록은 한 자리(ATHENA_SIM_TEMP — 시험이 진짜 사용자 폴더를 쓰지 않게)
  const envOf = (caller) => {
    const temp = path.join(root, `tmp-${caller || 'outside'}`)
    fs.mkdirSync(temp, { recursive: true })
    return { PATH: `${bin}:/usr/bin:/bin`, HOME: root, TMPDIR: temp, ATHENA_SIM_TEMP: root }
  }
  const callOn = (socket, pane, ...args) => {
    const inPane = pane ? { ATHENA_STUDIO: '1', ATHENA_STUDIO_SOCKET: socket, ATHENA_STUDIO_PANE_ID: pane, ATHENA_STUDIO_CLI: path.join(bin, 'athena-studio-cli') } : {}
    const done = spawnSync(process.execPath, [CLI, ...args, '--json'], {
      encoding: 'utf8',
      env: { ...envOf(pane), ATHENA_HEAVY_HELD: '1', ...inPane },
    })
    return { code: done.status, ...JSON.parse(done.stdout.trim().split('\n').at(-1) || '{}') }
  }
  const call = (pane, ...args) => callOn('/tmp/one.sock', pane, ...args)
  return { root, call, callOn, envOf, state: () => fs.readFileSync(path.join(root, 'state'), 'utf8') }
}

test('CLI(가짜 simctl): shutdown — 켠 pane 만 끄고 다른 pane · pane 밖은 이유와 함께 거절', (t) => {
  const { call, state } = fakeSimulator(t)
  assert.equal(call('pa', 'shutdown').code, 2)
  assert.equal(call('pa', 'boot', 'U1').ok, true)
  const other = call('pb', 'shutdown', 'U1')
  assert.equal(other.code, 1)
  assert.match(other.error, /다른 pane\(pa\)이 켠/)
  assert.match(call('', 'shutdown', 'U1').error, /pane 밖/)
  assert.equal(state(), 'Booted')
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
  assert.equal(state(), 'Shutdown')
  assert.equal(call('pa', 'shutdown', 'U1').ok, true) // 이미 꺼져 있으면 그대로 성공
})

test('CLI(가짜 simctl): 부른 pane 을 확인하지 못하면 조용히 넘기지 않고 켜기 · 쓰기 전에 멈춘다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  const python = path.join(root, 'bin', 'python3') // scripts/screen 을 돌리는 python — 실패하게 가린다
  const breakScreen = () => fs.writeFileSync(python, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  breakScreen()
  assert.match(call('pa', 'boot', 'U1').error ?? '', /부른 pane 을 확인하지 못했다/)
  assert.equal(state(), 'Shutdown')
  fs.rmSync(python)
  assert.equal(call('pa', 'boot', 'U1').ok, true)
  breakScreen()
  assert.match(call('pb', 'open', 'exp://127.0.0.1:8081').error ?? '', /부른 pane 을 확인하지 못했다/)
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'calls'), 'utf8'), /openurl/)
  assert.match(call('pa', 'shutdown', 'U1').error ?? '', /부른 pane 을 확인하지 못했다/)
  assert.equal(state(), 'Booted')
  fs.rmSync(python)
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
})

test('CLI(가짜 simctl): shutdown — 원래 켜져 있던 것 · pane 밖에서 켠 것 · 그사이 다시 켠 것은 끄지 않는다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  fs.writeFileSync(path.join(root, 'state'), 'Booted')
  call('pa', 'boot', 'U1')
  assert.match(call('pa', 'shutdown', 'U1').error, /기록이 없다/)
  fs.writeFileSync(path.join(root, 'state'), 'Shutdown')
  call('', 'boot', 'U1')
  assert.match(call('pa', 'shutdown', 'U1').error, /기록이 없다/)
  fs.writeFileSync(path.join(root, 'state'), 'Shutdown')
  call('pa', 'boot', 'U1')
  fs.rmSync(path.join(root, 'mark')) // 사용자가 껐다 켬 — 기기 안 표시가 사라진다
  assert.match(call('pa', 'shutdown', 'U1').error, /계속 켜져 있던 기기인지/)
  assert.equal(state(), 'Booted')
})

test('CLI(가짜 simctl): shutdown — 다른 pane 이 쓰는 중 · serve-sim 서버가 떠 있으면 두고, 끝나면 끈다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  call('pa', 'boot', 'U1')
  assert.equal(call('pb', 'open', 'exp://127.0.0.1:8081').ok, true)
  assert.match(call('pa', 'shutdown', 'U1').error, /다른 pane\(pb\)이 쓰고/)
  call('pb', 'shutdown', 'U1') // pb 는 다 썼다고 알린다(끄지는 못한다)
  const server = path.join(root, 'serve-sim', 'server-U1.json')
  fs.mkdirSync(path.dirname(server))
  fs.writeFileSync(server, JSON.stringify({ pid: process.pid }))
  assert.match(call('pa', 'shutdown', 'U1').error, /serve-sim 서버/)
  fs.rmSync(server)
  call('pc', 'open', 'exp://127.0.0.1:8081')
  assert.equal(state(), 'Booted')
  fs.writeFileSync(path.join(root, 'closed'), 'pc\n') // 쓰던 pane 이 닫혔다
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
  assert.equal(state(), 'Shutdown')
})

test('CLI(가짜 simctl): shutdown — 켜지는 동안 다른 pane 이 쓰기 시작했으면 끄지 않는다 · 켠 표시를 못 넣으면 기록도 없다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  // bootstatus 를 기다리는 사이 pb 가 화면을 연다
  fs.writeFileSync(path.join(root, 'while-booting'), `ATHENA_STUDIO_PANE_ID=pb '${process.execPath}' '${CLI}' open exp://127.0.0.1:8081\n`)
  assert.equal(call('pa', 'boot', 'U1').ok, true)
  assert.match(call('pa', 'shutdown', 'U1').error, /다른 pane\(pb\)이 쓰고/)
  call('pb', 'shutdown', 'U1')
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
  assert.equal(state(), 'Shutdown')
  fs.rmSync(path.join(root, 'while-booting'))
  fs.writeFileSync(path.join(root, 'no-mark'), '')
  assert.equal(call('pa', 'boot', 'U1').ok, true)
  assert.match(call('pa', 'shutdown', 'U1').error, /기록이 없다/)
})

test('CLI(가짜 simctl): shutdown — pane 번호가 같아도 데몬이 다르면 다른 pane · 다른 데몬의 pane 은 닫혔다고 보지 않는다', (t) => {
  const { root, call, callOn, state } = fakeSimulator(t)
  call('pa', 'boot', 'U1')
  assert.match(callOn('/tmp/two.sock', 'pa', 'shutdown', 'U1').error, /다른 Studio 앱의 pane\(pa\)이 켠/)
  callOn('/tmp/two.sock', 'pc', 'open', 'exp://127.0.0.1:8081')
  fs.writeFileSync(path.join(root, 'closed'), 'pc\n') // 이 데몬에는 pc 가 없다 — 저쪽 데몬에서는 열려 있다
  assert.match(call('pa', 'shutdown', 'U1').error, /다른 Studio 앱의 pane\(pc\)이 쓰고/)
  assert.equal(state(), 'Booted')
  callOn('/tmp/two.sock', 'pc', 'shutdown', 'U1')
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
})

test('Studio 칸이 iOS 기기를 보는 동안(앱의 사용 표시) shutdown 이 끄지 않고, 모든 창이 놓으면 끈다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  const { ATHENA_SIM_TEMP } = process.env
  process.env.ATHENA_SIM_TEMP = root // 앱의 TMPDIR 은 pane 과 다르다
  t.after(() => {
    if (ATHENA_SIM_TEMP === undefined) delete process.env.ATHENA_SIM_TEMP
    else process.env.ATHENA_SIM_TEMP = ATHENA_SIM_TEMP
  })
  call('pa', 'boot', 'U1')
  const servers = createSimServers(() => true, markSimUse) // 서버는 에이전트가 켠 것
  const [first, second] = [{}, {}]
  const unserve = () => Promise.resolve()
  servers.use(first, 'U1')
  servers.use(second, 'U1')
  servers.release(first, 'U1', unserve)
  assert.match(call('pa', 'shutdown', 'U1').error, /Studio 시뮬레이터 칸/)
  assert.equal(state(), 'Booted')
  servers.release(second, 'U1', unserve)
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
  assert.equal(state(), 'Shutdown')
})

test('CLI(가짜 simctl): shutdown 이 확인하는 사이 다른 pane 이 열면 — 끄기가 먼저라 그쪽이 열기 전에 멈춘다', async (t) => {
  const { root, call, state } = fakeSimulator(t)
  const calls = path.join(root, 'calls')
  const result = path.join(root, 'open-result')
  call('pa', 'boot', 'U1')
  fs.writeFileSync(calls, '')
  // 끄기 직전 확인(getenv) 도중에 pb 가 켜진 기기 목록을 읽고 열려고 한다
  fs.writeFileSync(
    path.join(root, 'while-checking'),
    `ATHENA_STUDIO_PANE_ID=pb '${process.execPath}' '${CLI}' open exp://127.0.0.1:8081 --json > '${result}.tmp' 2>&1 && mv '${result}.tmp' '${result}' || mv '${result}.tmp' '${result}' &
for turn in $(seq 100); do [ "$(grep -c 'simctl list' '${calls}')" -ge 2 ] && break; sleep 0.1; done
sleep 0.5
`,
  )
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
  assert.equal(state(), 'Shutdown')
  const deadline = Date.now() + 15_000
  while (!fs.existsSync(result) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.match(fs.readFileSync(result, 'utf8'), /끄는 중이거나 방금 껐다/)
  assert.doesNotMatch(fs.readFileSync(calls, 'utf8'), /openurl/)
  // 다시 켜면 쓸 수 있다
  fs.rmSync(path.join(root, 'while-checking'))
  assert.equal(call('pb', 'boot', 'U1').ok, true)
  assert.equal(call('pa', 'open', 'exp://127.0.0.1:8081').ok, true)
})

test('CLI(가짜 simctl): serve — pane 밖에서 서버를 준비하는 동안 shutdown 이 끄지 않고, 실패해 끝나면 끈다', async (t) => {
  const { root, call, envOf, state } = fakeSimulator(t)
  call('pa', 'boot', 'U1')
  // 서버 준비가 오래 걸리다 실패한다 — 상태 파일은 아직 없다
  fs.writeFileSync(
    path.join(root, 'bin', 'npx'),
    `#!/bin/sh
: > '${root}/serving'
for turn in $(seq 300); do [ -f '${root}/finish' ] && break; sleep 0.1; done
exit 1
`,
    { mode: 0o755 },
  )
  const proc = spawn(process.execPath, [CLI, 'serve', '--device', 'U1', '--json'], {
    env: envOf(''),
    stdio: 'ignore',
  })
  t.after(() => proc.kill())
  const closed = new Promise((resolve) => proc.on('close', resolve))
  const deadline = Date.now() + 15_000
  while (!fs.existsSync(path.join(root, 'serving')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(fs.existsSync(path.join(root, 'serving')), '서버 준비가 시작되지 않았다')
  assert.match(call('pa', 'shutdown', 'U1').error ?? '껐다', /서버 켜기/)
  assert.equal(state(), 'Booted')
  fs.writeFileSync(path.join(root, 'finish'), '')
  assert.equal(await closed, 1)
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
})

test('CLI(가짜 simctl): serve · unserve — TMPDIR 이 다른 pane 이 켠 서버도 shutdown 이 알아보고, 끄면 끈다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  call('pa', 'boot', 'U1')
  // serve-sim 은 상태 파일을 $TMPDIR/serve-sim 에 둔다(0.1.49 src/state.ts)
  fs.writeFileSync(
    path.join(root, 'bin', 'npx'),
    `#!/bin/sh
case "$*" in
  *--kill*) rm -f "$TMPDIR/serve-sim/server-U1.json" ;;
  *) mkdir -p "$TMPDIR/serve-sim"; echo '{"pid":${process.pid}}' > "$TMPDIR/serve-sim/server-U1.json"; echo '{"url":"http://127.0.0.1:3100"}' ;;
esac
`,
    { mode: 0o755 },
  )
  assert.equal(call('', 'serve', '--device', 'U1').ok, true)
  assert.match(call('pa', 'shutdown', 'U1').error ?? '껐다', /serve-sim 서버/)
  assert.equal(state(), 'Booted')
  // 직접 부르라고 알려 주는 쓸기 명령도 같은 서버를 찾는다
  const swipe = call('pb', 'swipe', '0', '0', '1', '1', '--device', 'U1').error ?? ''
  assert.ok(swipe.includes(`TMPDIR='${root}' npx -y serve-sim@`), swipe)
  assert.equal(call('pb', 'unserve', '--device', 'U1').ok, true)
  call('pb', 'shutdown', 'U1')
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
})

test('CLI(가짜 simctl): serve 가 다른 TMPDIR 에 이미 뜬 서버를 다시 쓰면 — 끝난 뒤에도 그 서버가 살아 있는 동안 shutdown 이 끄지 않는다', async (t) => {
  const { root, call, envOf, state } = fakeSimulator(t)
  call('pa', 'boot', 'U1')
  // pane 밖 터미널이 serve-sim 을 직접 띄웠다 — 상태 파일은 그 TMPDIR 에만 있다
  const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  t.after(() => server.kill())
  const folder = path.join(envOf('').TMPDIR, 'serve-sim')
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'server-U1.json'), JSON.stringify({ pid: server.pid }))
  fs.writeFileSync(
    path.join(root, 'bin', 'npx'),
    `#!/bin/sh
[ -f "$TMPDIR/serve-sim/server-U1.json" ] || exit 1
echo '{"url":"http://127.0.0.1:3100"}'
`,
    { mode: 0o755 },
  )
  assert.equal(call('', 'serve', '--device', 'U1').ok, true)
  assert.match(call('pa', 'shutdown', 'U1').error ?? '껐다', /쓰고 있다/)
  assert.equal(state(), 'Booted')
  const closed = new Promise((resolve) => server.on('close', resolve))
  server.kill()
  await closed
  assert.equal(call('pa', 'shutdown', 'U1').ok, true)
  assert.equal(state(), 'Shutdown')
})

test('CLI(가짜 simctl): 기록 자리가 링크면 켜기 전에 멈춘다 · 남이 읽을 수 있는 폴더면 권한을 좁힌다', (t) => {
  const { root, call, state } = fakeSimulator(t)
  const folder = path.join(root, 'athena-sim')
  const elsewhere = path.join(root, 'elsewhere')
  fs.mkdirSync(elsewhere)
  fs.symlinkSync(elsewhere, folder)
  assert.match(call('pa', 'boot', 'U1').error ?? '켰다', /기록 폴더/)
  assert.equal(state(), 'Shutdown')
  assert.deepEqual(fs.readdirSync(elsewhere), [])
  fs.rmSync(folder)
  fs.mkdirSync(folder)
  fs.chmodSync(folder, 0o755)
  assert.equal(call('pa', 'boot', 'U1').ok, true)
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700)
})

test('시뮬레이터 기록 자리는 TMPDIR 과 무관하다(macOS 사용자 임시 폴더)', { skip: process.platform !== 'darwin' }, () => {
  const lib = path.join(__dirname, '..', 'athena', 'scripts', 'lib', 'sim-temp.mjs')
  const tempWith = (env) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { simTemp } from ${JSON.stringify(lib)}; console.log(simTemp())`], { encoding: 'utf8', env }).stdout.trim()
  const plain = tempWith({})
  assert.ok(path.isAbsolute(plain), plain)
  assert.equal(tempWith({ TMPDIR: '/tmp/somewhere-else' }), plain)
  assert.equal(fs.statSync(plain).uid, process.getuid())
})

test('CLI(가짜 simctl): boot — heavy 를 기다리는 사이 다른 pane 이 켰으면 쓰는 쪽으로 적는다', (t) => {
  const { call } = fakeSimulator(t)
  call('pa', 'boot', 'U1')
  assert.equal(call('pb', '_boot', 'ios', 'U1').code, 0) // 목록은 꺼짐이었고 켤 차례가 왔을 때는 켜져 있다
  assert.match(call('pa', 'shutdown', 'U1').error, /다른 pane\(pb\)이 쓰고/)
})

// 가짜 에뮬레이터 — 받은 -port 를 적고 kill 표시가 생길 때까지 산다. second 파일이 있으면 같은 AVD 를 따로 띄운 emulator-5998 도 보인다
function fakeEmulator(t) {
  const fake = fakeSimulator(t)
  const { root } = fake
  const bin = path.join(root, 'bin')
  fs.writeFileSync(
    path.join(bin, 'emulator'),
    `#!/bin/sh
[ "$1" = -list-avds ] && { echo Pixel; exit 0; }
echo start >> '${root}/starts'
echo "$4" > '${root}/port'
while [ -d '${root}' ] && [ ! -f '${root}/kill' ]; do sleep 0.1; done
rm -f '${root}/port'
`,
    { mode: 0o755 },
  )
  fs.writeFileSync(
    path.join(bin, 'adb'),
    `#!/bin/sh
case "$*" in
  "devices -l")
    echo List
    [ -f '${root}/port' ] && echo "emulator-$(cat '${root}/port') device model:Pixel"
    [ -f '${root}/second' ] && echo 'emulator-5998 device model:Pixel' ;;
  *"emu avd name"*) [ -f '${root}/no-name' ] || printf 'Pixel\\nOK\\n' ;;
  *sys.boot_completed*) echo 1 ;;
  *"emu kill"*) echo "$2" > '${root}/kill' ;;
  *exec-out*)
    echo exec-out >> '${root}/recorded'
    while [ -f '${root}/recording' ]; do sleep 0.1; done ;;
  *" shell") exec /bin/sh ;;
esac
exit 0
`,
    { mode: 0o755 },
  )
  t.after(() => fs.existsSync(root) && fs.writeFileSync(path.join(root, 'kill'), ''))
  return { ...fake, bin, has: (name) => fs.existsSync(path.join(root, name)), serial: () => `emulator-${fs.readFileSync(path.join(root, 'port'), 'utf8').trim()}` }
}

test('CLI(가짜 adb · emulator): shutdown — 켠 에뮬레이터가 살아 있을 때만 emu kill 로 끈다', (t) => {
  const { root, call, has, serial } = fakeEmulator(t)
  assert.equal(call('pa', 'boot', 'Pixel').ok, true)
  const mine = serial()
  assert.match(call('pb', 'shutdown', mine).error, /다른 pane\(pa\)이 켠/)
  assert.equal(has('kill'), false)
  assert.equal(call('pa', 'shutdown', mine).ok, true)
  assert.equal(fs.readFileSync(path.join(root, 'kill'), 'utf8').trim(), mine)
  assert.equal(has('port'), false)
})

test('CLI(가짜 adb · emulator): shutdown — 같은 AVD 를 따로 띄운 다른 에뮬레이터는 끄지 않는다', (t) => {
  const { root, call, has, serial } = fakeEmulator(t)
  call('pa', 'boot', 'Pixel')
  fs.writeFileSync(path.join(root, 'second'), '')
  assert.match(call('pa', 'shutdown', 'emulator-5998').error, /이 pane 이 켠 에뮬레이터는 emulator-/)
  assert.equal(has('kill'), false)
  assert.equal(call('pa', 'shutdown', serial()).ok, true)
})

test('CLI(가짜 adb · emulator): boot — 이미 뜬 AVD 면 다시 띄우지 않고 켠 기록을 지키며 쓰는 쪽으로 적는다', (t) => {
  const { root, call, serial } = fakeEmulator(t)
  call('pa', 'boot', 'Pixel')
  assert.equal(call('pb', '_boot', 'android', 'Pixel').code, 0)
  assert.equal(fs.readFileSync(path.join(root, 'starts'), 'utf8'), 'start\n')
  assert.match(call('pa', 'shutdown', serial()).error, /다른 pane\(pb\)이 쓰고/)
  call('pb', 'shutdown', serial())
  assert.equal(call('pa', 'shutdown', serial()).ok, true)
})

test('CLI(가짜 adb · emulator): stream — 에뮬레이터 이름을 못 읽으면 화면을 받기 전에 이유와 함께 멈춘다', (t) => {
  const { root, call, has, serial } = fakeEmulator(t)
  call('pa', 'boot', 'Pixel')
  fs.writeFileSync(path.join(root, 'no-name'), '')
  const streamed = call('pb', 'stream', '--platform', 'android', '--device', serial())
  assert.equal(streamed.code, 1)
  assert.match(streamed.error, /사용 중 표시를 남길 수 없다/)
  assert.equal(has('recorded'), false)
})

test('CLI(가짜 adb · emulator): input 이 붙어 있는 동안 shutdown 이 끄지 않고, 끝나면 끈다', async (t) => {
  const { call, envOf, serial } = fakeEmulator(t)
  call('pa', 'boot', 'Pixel')
  const proc = spawn(process.execPath, [CLI, 'input', '--platform', 'android', '--device', serial(), '--size', '100x100', '--watch-stdin'], {
    env: envOf('pb'),
  })
  t.after(() => proc.kill())
  const closed = new Promise((resolve) => proc.on('close', resolve))
  await new Promise((resolve, reject) => {
    proc.stdout.once('data', resolve) // ready
    proc.once('close', () => reject(new Error('input 이 붙기 전에 끝났다')))
  })
  assert.match(call('pa', 'shutdown', serial()).error, /입력 명령이 쓰고/)
  proc.stdin.end()
  await closed
  assert.equal(call('pa', 'shutdown', serial()).ok, true)
})

test('CLI(가짜 adb · emulator): stream 으로 화면을 받는 동안 TMPDIR 이 다른 pane 의 shutdown 이 끄지 않고, 끝나면 끈다', async (t) => {
  const { root, call, envOf, has, serial } = fakeEmulator(t)
  call('pa', 'boot', 'Pixel')
  const recording = path.join(root, 'recording')
  fs.writeFileSync(recording, '')
  t.after(() => fs.rmSync(recording, { force: true }))
  const proc = spawn(process.execPath, [CLI, 'stream', '--platform', 'android', '--device', serial()], { env: envOf(''), stdio: 'ignore' })
  t.after(() => proc.kill())
  const closed = new Promise((resolve) => proc.on('close', resolve))
  const deadline = Date.now() + 15_000
  while (!has('recorded') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(has('recorded'), '화면 받기가 시작되지 않았다')
  assert.match(call('pa', 'shutdown', serial()).error ?? '껐다', /화면 받기/)
  assert.equal(has('kill'), false)
  fs.rmSync(recording)
  proc.kill('SIGTERM')
  await closed
  assert.equal(call('pa', 'shutdown', serial()).ok, true)
})
