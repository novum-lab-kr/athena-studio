#!/usr/bin/env node
// @ts-check
// 주간 점검 — 지난 한 주의 같은 지표(하루 정정 · 다시 고친 수 · 리뷰 바퀴 · 토큰)를 재서 팩 상태 폴더에 보고서로 남긴다.
//   계획서 plans/refactor/20261214-에이전트-시니어화-… 목표 "매주 같은 지표를 자동으로 잰다" — 현황판이 한 시간마다 띄우고, 이번 주 것이 있으면 건너뛴다.
//
// 사용: node scripts/weekly-check.mjs [--force] [--projects <대화 기록 폴더>] [--studio <스튜디오 집>]
//   기간 = 지난 완전한 한 주(지난 월요일 0시 ~ 이번 월요일 0시 · 이 컴퓨터 시간대)
//   → <상태>/weekly-check/<그 월요일>.md · .json(지난주 json 과 비교) · 사건 weekly.check
//   끄기: 팩 pack.json "weeklyCheck": false · 이슈는 만들지 않는다(정보성 — docs/issues.md 등록 기준)
//
// 지표
//   정정      리드 기록(lead-log.mjs)의 [정정] 줄 수 · 하루 평균(÷ 7)
//   다시 고친 수 · 머지 · 고친 비율 · 리뷰 바퀴 · 완료 — scripts/lib/metrics.mjs summarize 의 current(지표 탭과 같은 셈)
//   토큰      scripts/token-usage.mjs measure — 역할별 턴당 문맥 · 비용 비중 · 범위 없는 큰 Read. 이 컴퓨터의 대화 기록 전체라 팩마다 나뉘지 않는다
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ATHENA_ROOT, loadConfig, paths } from './lib/config.mjs'
import { logEvent, readEvents } from './lib/events.mjs'
import { isMainModule } from './lib/is-main.mjs'
import { takeLock } from './lib/lock.mjs'
import { formatRate, summarize } from './lib/metrics.mjs'
import { leadLogFile } from './lead-log.mjs'
import { measure } from './token-usage.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const CORRECTION = /^- (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?: <[^>]*>)? \[정정\] /
const TOKEN_ROLES = /** @type {const} */ (['lead', 'worker', 'reviewer'])
/** @type {Record<string, string>} */
const ROLE_NAME = { lead: '아테나', worker: '작업자', reviewer: '리뷰어' }

/** @param {number} value */
const pad = (value) => String(value).padStart(2, '0')
/** @param {Date} day */
const dayText = (day) => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`

/** 지난 완전한 한 주 — 이번 주 월요일 0시 기준 @param {Date} now */
export const lastWeek = (now) => {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
  const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7)
  return { from: start.getTime(), to: monday.getTime(), week: dayText(start), previousWeek: dayText(new Date(start.getFullYear(), start.getMonth(), start.getDate() - 7)) }
}

/** 기간 안 [정정] 줄 수 @param {string[]} lines @param {number} from @param {number} to */
export const countCorrections = (lines, from, to) => lines.filter((line) => {
  const found = CORRECTION.exec(line)
  if (!found) return false
  const at = new Date(`${found[1]}T${found[2]}:00`).getTime()
  return at >= from && at < to
}).length

/** @param {number | null | undefined} value */
const round1 = (value) => (typeof value === 'number' ? Math.round(value * 10) / 10 : null)

/**
 * @typedef {{ week: string, from: string, until: string, corrections: { total: number, perDay: number },
 *   work: { done: number, autoFixes: number, autoMerges: number, fixRate: number | null, reviewRounds: number | null },
 *   tokens: Record<string, { turns: number, contextPerTurn: number, costShare: number, bigReads: number }> | null, tokenError?: string }} Report
 */

/** @param {unknown} value @param {unknown} before @param {(value: any) => string} format @param {string} [unit] */
const withBefore = (value, before, format, unit = '') => (before === undefined ? `${format(value)}${unit}` : `${format(value)}${unit} (지난주 ${format(before)}${unit})`)
/** @param {unknown} value */
const plain = (value) => (value === null || value === undefined ? '—' : String(value))
/** @param {unknown} value */
const thousands = (value) => (typeof value === 'number' ? value.toLocaleString('en-US') : '—')

/** 보고서 글 @param {Report} report @param {Report | null} before */
export const reportText = (report, before) => {
  const lines = [
    `# 주간 점검 — ${report.from} ~ ${report.until}`,
    '',
    `> scripts/weekly-check.mjs 가 만든 보고서 · 지난주 보고서가 있으면 괄호 안이 지난주 값이다.`,
    '',
    '| 지표 | 값 |',
    '|---|---|',
    `| 정정(리드 기록 [정정] 줄) | ${withBefore(report.corrections.total, before?.corrections.total, plain, '건')} · 하루 ${withBefore(report.corrections.perDay, before?.corrections.perDay, plain, '건')} |`,
    `| 완료한 계획서 | ${withBefore(report.work.done, before?.work.done, plain)} |`,
    `| 자동 리뷰로 다시 고친 수 | ${withBefore(report.work.autoFixes, before?.work.autoFixes, plain)} · 머지 ${plain(report.work.autoMerges)} |`,
    `| 머지 1건당 고친 비율 | ${withBefore(report.work.fixRate, before?.work.fixRate, formatRate)} |`,
    `| 리뷰 바퀴(완료 계획서 평균) | ${withBefore(report.work.reviewRounds, before?.work.reviewRounds, plain)} |`,
    '',
  ]
  if (report.tokens) {
    lines.push('토큰(이 컴퓨터의 대화 기록 전체 — 팩마다 나뉘지 않는다)', '', '| 역할 | 턴 | 턴당 문맥 | 비용 비중 | 범위 없는 큰 Read |', '|---|---:|---:|---:|---:|')
    for (const role of TOKEN_ROLES) {
      const row = report.tokens[role]
      const old = before?.tokens?.[role]
      if (!row) continue
      lines.push(`| ${ROLE_NAME[role]} | ${thousands(row.turns)} | ${withBefore(row.contextPerTurn, old?.contextPerTurn, thousands)} | ${withBefore(row.costShare, old?.costShare, plain, '%')} | ${withBefore(row.bigReads, old?.bigReads, plain)} |`)
    }
  } else {
    lines.push(`토큰: 재지 못함 — ${report.tokenError ?? '알 수 없음'}`)
  }
  return `${lines.join('\n')}\n`
}

/**
 * @param {{ root?: string, now?: Date, force?: boolean, projectsDir?: string, studioDir?: string }} [options]
 * @returns {Promise<{ skipped: string } | { file: string, report: Report }>}
 */
export const weeklyCheck = async ({ root = ATHENA_ROOT, now = new Date(), force = false, projectsDir = join(homedir(), '.claude', 'projects'), studioDir = process.env.ATHENA_STUDIO_HOME || join(homedir(), '.athena-studio') } = {}) => {
  /** @type {any} */
  let config = {}
  try { config = loadConfig(root) } catch { config = {} }
  if (config?.weeklyCheck === false) return { skipped: '주간 점검 꺼짐(weeklyCheck: false)' }
  const { from, to, week, previousWeek } = lastWeek(now)
  const dir = join(paths(root).state, 'weekly-check')
  const file = join(dir, `${week}.md`)
  if (!force && existsSync(file)) return { skipped: `이번 주 보고서가 이미 있음 — ${file}` }
  // 같은 주 점검이 겹치면(타이머 · 손 실행) 하나만 — 잠금을 잡은 뒤 보고서가 그새 생겼는지 다시 본다
  mkdirSync(dir, { recursive: true })
  let release
  try { release = takeLock(join(dir, `${week}.lock`), 'weekly-check') } catch { return { skipped: `같은 주 점검이 이미 도는 중 — ${week}` } }
  try {
    if (!force && existsSync(file)) return { skipped: `이번 주 보고서가 이미 있음 — ${file}` }
    return await measureWeek({ root, file, dir, week, previousWeek, from, to, projectsDir, studioDir })
  } finally { release() }
}

/** 리드 기록 줄 — 파일이 없으면 [] · 다른 읽기 오류(권한 등)는 던진다(정정 0건으로 확정하지 않게) @param {string} root */
const readLeadLog = (root) => {
  try { return readFileSync(leadLogFile(root), 'utf8').split('\n') } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return []
    throw error
  }
}

/**
 * 한 주를 재서 보고서 · 사건을 남긴다(잠금 안에서만 부른다)
 * @param {{ root: string, file: string, dir: string, week: string, previousWeek: string, from: number, to: number, projectsDir: string, studioDir: string }} job
 * @returns {Promise<{ skipped: string } | { file: string, report: Report }>}
 */
const measureWeek = async ({ root, file, dir, week, previousWeek, from, to, projectsDir, studioDir }) => {
  let logLines = /** @type {string[]} */ ([])
  try { logLines = readLeadLog(root) } catch (error) {
    return { skipped: `리드 기록을 읽지 못해 보고서를 미룸(${error instanceof Error ? error.message : String(error)}) — 다음 타이머가 다시 잰다` }
  }
  const total = countCorrections(logLines, from, to)
  const { current } = summarize(readEvents(root), { since: from, now: to })
  /** @type {Report} */
  const report = {
    week,
    from: dayText(new Date(from)),
    until: dayText(new Date(to - 1)),
    corrections: { total, perDay: round1(total / 7) ?? 0 },
    work: { done: current.done, autoFixes: current.autoFixes, autoMerges: current.autoMerges, fixRate: current.fixRate, reviewRounds: round1(current.reviewRounds) },
    tokens: null,
  }
  try {
    const measured = await measure({ from, to, projectsDir, studioDir })
    report.tokens = Object.fromEntries(TOKEN_ROLES.map((role) => {
      const row = measured.roles[role]
      return [role, { turns: row?.turns ?? 0, contextPerTurn: row?.contextPerTurn ?? 0, costShare: row?.costShare ?? 0, bigReads: row?.bigReads ?? 0 }]
    }))
  } catch (error) {
    report.tokenError = error instanceof Error ? error.message : String(error)
  }
  /** @type {Report | null} */
  let before = null
  try { before = JSON.parse(readFileSync(join(dir, `${previousWeek}.json`), 'utf8')) } catch { before = null }
  writeFileSync(join(dir, `${week}.json`), `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(file, reportText(report, before))
  logEvent(root, 'weekly.check', {
    week,
    corrections: total,
    autoFixes: report.work.autoFixes,
    reviewRounds: report.work.reviewRounds,
    leadContext: report.tokens?.lead?.contextPerTurn ?? null,
    workerContext: report.tokens?.worker?.contextPerTurn ?? null,
  })
  return { file, report }
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2)
  const option = (/** @type {string} */ name) => { const index = argv.indexOf(`--${name}`); return index >= 0 ? argv[index + 1] || undefined : undefined }
  const result = await weeklyCheck({ force: argv.includes('--force'), projectsDir: option('projects'), studioDir: option('studio') })
  console.log('skipped' in result ? result.skipped : `주간 점검 보고서: ${result.file}`)
}
