// @ts-check
// 시뮬레이터 · 에뮬레이터를 누가 켰고 누가 쓰는지 — sim.mjs boot 가 적고 shutdown 이 읽는다.
// 자리는 TMPDIR 과 무관한 사용자 임시 폴더(lib/sim-temp.mjs — serve-sim 상태 파일과 같은 곳) — 기기는 본체 · 팩과 상관없이 맥 전체가 같이 쓴다. 기록이 지워지면 끄지 않는 쪽이 된다.
//   <임시>/athena-sim/<기기>.json            켠 기록 { pane: "<id>@<데몬>", token(iOS) | pid · started · serial(Android) }
//   <임시>/athena-sim/<기기>.uses/pane-<id>@<데몬>   켠 pane 말고 이 기기를 쓴 pane(그 pane 이 shutdown 을 부르면 지운다)
//   <임시>/athena-sim/<기기>.uses/pid-<pid>   도는 동안만 쓰는 프로세스(stream · input · serve 명령 · iOS 기기를 연 Studio 앱 — 앱 src/lib/sim-servers.mts 가 적는다. 자리 · 이름을 같이 바꾼다)
//                                            다른 TMPDIR 에 이미 뜬 serve-sim 서버를 serve 가 다시 쓰면 그 서버 pid 도 적는다(서버가 끝나면 무시된다)
//   <임시>/athena-sim/<기기>.lock/            켜기 · 끄기 · 사용 등록을 한 줄로 세우는 잠금(lib/lock.mjs) · %port.lock 은 에뮬레이터 포트 고르기
//   <임시>/athena-sim/<기기>.off              끄는 중 { pid, serial? } · 껐음 { …, done: 시각 } — 새 사용이 꺼질 기기를 열지 않게
// 기기 열쇠 = iOS UDID · Android AVD 이름. pane 밖(사용자 터미널 · Studio 칸)에서 켠 기기는 기록하지 않는다 — 에이전트가 끌 수 없다
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PackError, takeLock } from './lock.mjs'
import { serveStateFile, serveTemps, simFolder as folder, simTemp, simUsesFolder as usesFolder } from './sim-temp.mjs'

/** @typedef {{ pane: string, token?: string, pid?: number, started?: string, serial?: string }} BootRecord */
/** @typedef {{ pid: number, serial?: string, done?: number }} OffRecord */

/** @param {string} key */
const recordFile = (key) => join(folder(), `${encodeURIComponent(key)}.json`)
/** @param {string} key */
const offFile = (key) => join(folder(), `${encodeURIComponent(key)}.off`)
/** @param {string} key */
export const deviceLock = (key) => join(folder(), `${encodeURIComponent(key)}.lock`)
// % 뒤가 16진수가 아니라 기기 열쇠(encodeURIComponent)와 겹치지 않는다
export const portLock = () => join(folder(), '%port.lock')

/** 잠금을 한 번 잡아 본다 — 다른 프로세스가 쥐고 있으면 null @param {string} dir @param {string} what @returns {(() => void) | null} */
export function tryLock(dir, what) {
  try {
    return takeLock(dir, what)
  } catch (error) {
    if (error instanceof PackError && error.code === 'locked') return null
    throw error
  }
}

/** 새로 켰다 — 지난 켜짐의 사용 표시는 버린다 @param {string} key @param {BootRecord} record */
export function writeBoot(key, record) {
  clearBoot(key)
  clearOff(key)
  writeFileSync(recordFile(key), `${JSON.stringify(record)}\n`)
}

/** @param {string} key */
export function clearBoot(key) {
  rmSync(recordFile(key), { force: true })
  rmSync(usesFolder(key), { recursive: true, force: true })
}

/** @param {string} key @returns {BootRecord | null} */
export function readBoot(key) {
  try {
    const value = JSON.parse(readFileSync(recordFile(key), 'utf8'))
    return value && typeof value.pane === 'string' && value.pane ? value : null
  } catch {
    return null
  }
}

/** @param {string} key @param {OffRecord} record */
export function writeOff(key, record) {
  writeFileSync(offFile(key), `${JSON.stringify(record)}\n`)
}

/** @param {string} key */
export function clearOff(key) {
  rmSync(offFile(key), { force: true })
}

/**
 * 이 기기가 꺼지는 중이거나, since(이 명령이 시작한 때) 뒤에 꺼졌나 — 그 전에 읽은 기기 목록은 믿을 수 없다
 * @param {string} key
 * @param {string} serial Android 일련번호(iOS 는 '')
 * @param {number} since
 */
export function isGoingOff(key, serial, since) {
  try {
    /** @type {OffRecord} */
    const off = JSON.parse(readFileSync(offFile(key), 'utf8'))
    if (off.serial && serial && off.serial !== serial) return false // 같은 AVD 의 다른 에뮬레이터
    return typeof off.done === 'number' ? off.done > since : isAlive(off.pid)
  } catch {
    return false
  }
}

/** @param {string} key @param {string} name pane-<id>@<데몬> · pid-<pid> */
export function addUse(key, name) {
  mkdirSync(usesFolder(key), { recursive: true, mode: 0o700 })
  writeFileSync(join(usesFolder(key), encodeURIComponent(name)), '')
}

/** @param {string} key @param {string} name */
export function dropUse(key, name) {
  rmSync(join(usesFolder(key), encodeURIComponent(name)), { force: true })
}

/** @param {string} key @returns {string[]} */
export function listUses(key) {
  return existsSync(usesFolder(key)) ? readdirSync(usesFolder(key)).map(decodeURIComponent) : []
}

/** 살아 있는 프로세스인가(권한이 없어 못 보내도 살아 있는 것) @param {number} pid */
export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM'
  }
}

/** 이 기기의 serve-sim 서버가 떠 있나 @param {string} udid */
export const hasServer = (udid) => serveTemps().some((temp) => serverAlive(serveStateFile(temp, udid)))

/** 이 기기에 serve-sim 을 부를 때 줄 TMPDIR — 떠 있는 서버의 자리, 없으면 우리 자리 @param {string} udid */
export const serveTemp = (udid) => serveTemps().find((temp) => serverAlive(serveStateFile(temp, udid))) ?? simTemp()

/** 우리 자리 밖(다른 TMPDIR)에 떠 있는 서버의 pid — 그 자리는 다른 pane 이 못 본다. 없으면 0 @param {string} udid @returns {number} */
export function strayServerPid(udid) {
  const temp = serveTemp(udid)
  if (temp === simTemp()) return 0
  try {
    const { pid } = JSON.parse(readFileSync(serveStateFile(temp, udid), 'utf8'))
    return isAlive(pid) ? pid : 0
  } catch {
    return 0
  }
}

/** 상태 파일이 있는데 pid 를 못 읽으면 떠 있는 것으로 본다 @param {string} file */
function serverAlive(file) {
  if (!existsSync(file)) return false
  try {
    const { pid } = JSON.parse(readFileSync(file, 'utf8'))
    return typeof pid === 'number' ? isAlive(pid) : true
  } catch {
    return true
  }
}
