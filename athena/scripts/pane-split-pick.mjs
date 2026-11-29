// @ts-check
// delegate.sh 가 같은 레포 workspace 탭에 pane 을 덧붙일 때 나눌 자리를 고른다.
//
// 사용: scripts/screen pane list | node scripts/pane-split-pick.mjs --tab <탭> [--direction down]
//   → "<pane> <right|down>" 한 줄 · 크기를 모르면(옛 데몬) "<첫 pane> " · 쓸 수 있게 나눌 자리가 없으면 아무것도 찍지 않는다(종료 0)
// 고르는 규칙:
//   - 큰 pane(cols×rows)부터 — 늘 첫 pane 만 오른쪽으로 쪼개면 맨 왼쪽만 가늘어지고 아래가 빈다(2026-10-28)
//   - 긴 쪽으로 반 — 글자 칸은 세로가 가로의 약 2배라(터미널 13px · 줄 높이 1 — D2Coding 반각 0.5em ≈ 6.5px × 줄 ≈ 15px · SF Mono 0.6em ≈ 7.8px)
//     화면에서 가로가 긴지는 cols 와 rows×2 로 본다. 2개면 좌우 · 3~4개면 바둑판에 가깝다. --direction 을 주면 그 방향만
//   - 나눈 두 쪽이 MIN_COLS 칸 · MIN_ROWS 줄보다 작아지는 자르기는 하지 않는다 — 긴 쪽이 안 되면 다른 쪽 · 그것도 안 되면 다음 pane.
//     크기가 이상하거나 오래된 값이어도 폭 2칸 pane 을 만들지 않게(2026-11-30 슝 탭 — 숨은 탭 크기가 갱신되지 않아 같은 pane 을 계속 반으로 잘랐다)
import { readFileSync } from 'node:fs'
import { isMainModule } from './lib/is-main.mjs'

// 나눈 뒤 한쪽이 이보다 작으면 쓸 수 없다고 본다 — 폭은 지시 기준(40칸) · 높이는 에이전트 입력칸 · 상태줄이 들어갈 만큼
export const MIN_COLS = 40
export const MIN_ROWS = 10

/** @typedef {{ id: string, tab_id?: string | null, cols?: unknown, rows?: unknown }} ListedPane */
/** @typedef {'right' | 'down'} Direction */

/** @param {unknown} value */
const cells = (value) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null)

// 데몬 layout.computeRects 와 같은 나누기(사이 1칸) — 작은 쪽
/** @param {number} length */
const smallerHalf = (length) => Math.floor((length - 1) / 2)

/**
 * @param {number} cols
 * @param {number} rows
 * @param {Direction} direction
 */
// 나눈 두 쪽 모두 폭 · 높이가 최소 이상인가 — 위아래로 나누면 폭은 그대로라 이미 좁은 pane(8칸)은 어느 쪽으로도 나누지 않는다
const fits = (cols, rows, direction) =>
  direction === 'right' ? smallerHalf(cols) >= MIN_COLS && rows >= MIN_ROWS : cols >= MIN_COLS && smallerHalf(rows) >= MIN_ROWS

/**
 * 그 탭 pane 들 중 나눌 자리
 * @param {ListedPane[]} panes 그 탭의 pane(목록 순서)
 * @param {Direction | null} forced 방향을 정해 줬으면 그 방향만
 * @returns {{ pane: string, direction: Direction | null } | null} direction null = 크기를 몰라 방향도 모른다(부르는 쪽 기본값)
 */
export function pickSplit(panes, forced = null) {
  const [first] = panes
  if (!first) return null
  // 크기 칸이 아예 없으면 옛 데몬 — 예전처럼 첫 pane
  if (panes.every((pane) => pane.cols === undefined && pane.rows === undefined)) return { pane: first.id, direction: null }
  const sized = panes
    .map((pane, order) => ({ id: pane.id, cols: cells(pane.cols), rows: cells(pane.rows), order }))
    .filter((pane) => pane.cols !== null && pane.rows !== null)
    .map((pane) => ({ id: pane.id, cols: /** @type {number} */ (pane.cols), rows: /** @type {number} */ (pane.rows), order: pane.order }))
    .sort((left, right) => right.cols * right.rows - left.cols * left.rows || left.order - right.order) // 같으면 앞의 것
  for (const pane of sized) {
    /** @type {Direction} */
    const longer = pane.cols >= pane.rows * 2 ? 'right' : 'down'
    /** @type {Direction[]} */
    const tries = forced ? [forced] : [longer, longer === 'right' ? 'down' : 'right']
    const direction = tries.find((candidate) => fits(pane.cols, pane.rows, candidate))
    if (direction) return { pane: pane.id, direction }
  }
  return null
}

if (isMainModule(import.meta.url)) {
  const option = (/** @type {string} */ name) => {
    const at = process.argv.indexOf(name)
    return at < 0 ? '' : process.argv[at + 1] || ''
  }
  const tab = option('--tab')
  const forced = option('--direction')
  if (!tab || (forced && forced !== 'right' && forced !== 'down')) {
    console.error('사용: scripts/screen pane list | node scripts/pane-split-pick.mjs --tab <탭> [--direction right|down]')
    process.exit(2)
  }
  /** @type {ListedPane[]} */
  let panes = []
  try {
    const listed = JSON.parse(readFileSync(0, 'utf8')).panes
    panes = Array.isArray(listed) ? listed.filter((pane) => pane && pane.tab_id === tab) : []
  } catch {
    process.exit(0) // 목록을 못 읽으면 고르지 않는다(부르는 쪽이 현재 탭으로)
  }
  const picked = pickSplit(panes, /** @type {Direction | null} */ (forced || null))
  if (picked) console.log(`${picked.pane} ${picked.direction ?? ''}`)
}
