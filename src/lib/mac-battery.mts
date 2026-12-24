// ── 맥 배터리 — 폰 앱 홈 카드가 보는 값(snapshot 의 battery). `pmset -g batt` 를 읽는다(권한 · 네이티브 모듈 없이 된다) ──
import { execFile } from 'node:child_process'

export type MacBattery = {
  percent: number // 0~100 정수
  charging: boolean // 실제로 차는 중
  plugged: boolean // 전원에 꽂힘 — 다 찼거나 충전을 쉬는 중이면 이것만 true
  minutesLeft: number | null // 충전 중이면 다 찰 때까지, 아니면 다 쓸 때까지의 분 — 맥이 아직 모르면 null
}

const PMSET = '/usr/bin/pmset'
const READ_TIMEOUT_MS = 5000

// 예: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t98%; charging; 0:17 remaining present: true"
// 내장 배터리가 없으면(데스크톱 맥 · UPS 만 있음) null
export function parseBattery(output: string): MacBattery | null {
  const line = output.split('\n').find((row) => row.includes('-InternalBattery'))
  if (!line || /present:\s*false/.test(line)) return null
  const found = /(\d+)%;\s*([^;]+?)\s*(?:;|present:|$)/.exec(line)
  if (!found) return null
  const state = (found[2] ?? '').trim()
  const charging = state === 'charging' || state === 'finishing charge'
  const plugged = output.includes("'AC Power'")
  // 다 찼거나 충전을 쉬면 '0:00 remaining' 이 나온다 — 남은 시간이 아니라 없는 값이다
  const time = /(\d+):(\d{2}) remaining/.exec(line)
  const minutes = time ? Number(time[1]) * 60 + Number(time[2]) : 0
  return { percent: Math.min(100, Number(found[1])), charging, plugged, minutesLeft: minutes > 0 ? minutes : null }
}

// 못 읽으면 던진다 — snapshot 은 null 로 싣고, 주기 확인은 그 회차를 건너뛴다
export function readBattery(): Promise<MacBattery | null> {
  return new Promise((resolve, reject) => {
    execFile(PMSET, ['-g', 'batt'], { encoding: 'utf8', timeout: READ_TIMEOUT_MS }, (error, stdout) => (error ? reject(error) : resolve(parseBattery(stdout))))
  })
}
