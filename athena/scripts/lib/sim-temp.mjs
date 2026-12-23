// @ts-check
// 시뮬레이터 기록 · serve-sim 상태 파일의 자리 — sim.mjs 와 Studio 앱(src/lib/sim-servers.mts · src/main/simulator.mts)이 같이 쓴다.
// 기기는 맥 전체가 같이 쓰는데 TMPDIR 은 pane 마다 다를 수 있다 — 다르면 남이 쓴다는 표시를 못 찾아 남의 기기를 끈다. 그래서 TMPDIR 을 보지 않는다.
// 자리 = macOS 사용자 임시 폴더(보통 TMPDIR 과 같은 곳 — 옮길 기록이 없다). macOS 가 아니면 os.tmpdir(). ATHENA_SIM_TEMP 는 시험용
import { execFileSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

let userTemp = ''

/** 이 사용자의 임시 폴더 — 알아내지 못하면 던진다(다른 자리를 쓰면 기록이 갈린다) @returns {string} */
export function simTemp() {
  if (process.env.ATHENA_SIM_TEMP) return process.env.ATHENA_SIM_TEMP
  if (process.platform !== 'darwin') return tmpdir()
  if (!userTemp) {
    const found = execFileSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8', timeout: 5_000 }).trim()
    if (!isAbsolute(found)) throw new Error('시뮬레이터 기록 폴더 자리를 알아내지 못했다(getconf DARWIN_USER_TEMP_DIR)')
    userTemp = found.replace(/\/+$/, '') // os.tmpdir() 처럼 끝 / 없이
  }
  return userTemp
}

/** 기록 폴더 — 없으면 만든다. 이 사용자만 읽고 쓰는 진짜 폴더가 아니면 던진다 @returns {string} */
export function simFolder() {
  const folder = join(simTemp(), 'athena-sim')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const info = lstatSync(folder)
  if (!info.isDirectory() || info.uid !== process.getuid?.()) throw new Error(`시뮬레이터 기록 폴더를 믿을 수 없다(링크이거나 다른 사용자 것): ${folder}`)
  if (info.mode & 0o077) chmodSync(folder, 0o700)
  return folder
}

/** 기기를 쓰는 쪽 표시를 두는 폴더 @param {string} key iOS UDID · Android AVD 이름 */
export const simUsesFolder = (key) => join(simFolder(), `${encodeURIComponent(key)}.uses`)

/** serve-sim 이 상태 파일을 두는 임시 폴더 후보 — 우리가 켜는 자리 먼저, 그다음 이 프로세스의 TMPDIR(옛 코드 · 직접 부른 serve-sim) @returns {string[]} */
export const serveTemps = () => [...new Set([simTemp(), tmpdir()])]

/** @param {string} temp @param {string} udid */
export const serveStateFile = (temp, udid) => join(temp, 'serve-sim', `server-${udid}.json`)
