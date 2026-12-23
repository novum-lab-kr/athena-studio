#!/usr/bin/env node
// @ts-check
// 최근 정정 — 리드 기록(lead-log.mjs)의 [정정] 줄 중 이 에이전트 · 레포에 해당하는 최근 것을 지시문 "최근 정정" 절로 찍고(delegate.sh 가 부른다),
//   같은 줄을 학습 후보(learn 이슈 · signal: correction)로 올린다(결정 D3 — 사용자가 바로잡은 것이 다음 작업에 이어지게).
//
// 사용: node scripts/recent-corrections.mjs --agent <에이전트> [--days 30] [--max 5] [--no-learn]
//   → 해당 줄이 있으면 "최근 정정(…)" 절 글을 찍는다 · 없으면 아무것도 안 찍는다(언제나 종료 0 — 지시문 띄우기를 막지 않는다)
//
// 해당 판정 — 줄 글에 이 에이전트 이름 · 그 레포 이름 · 레포 aliases(팩 pack.json repos[].aliases — 예 ["나루"])가 낱말로 들어 있다
//   (한글도 낱말 경계 — "미나루" 는 "나루" 가 아니다 · 뒤에 붙은 조사 "나루가" · "나루의" · 겹친 조사 "나루에서는" 은 같은 이름).
// 빼기 — 30일(지금 시각부터) 넘은 줄 · 최근 5개 밖 · 이미 이 레포 후보로 올렸는데 [학습] 에서 넣거나 버려 이슈 폴더에서 사라진 줄(넣었으면 지식 베이스가 싣고, 버렸으면 사람이 뺀 것).
// 올린 기록: 팩 상태 폴더 correction-learn.json — { "<레포>:<줄 해시>": "issues/<파일>" } · 옛 키 "<줄 해시>" 는 파일 이름의 레포로 맞춘다.
//   여러 위임이 동시에 돌아도 잃거나 되살리지 않게 잠금(correction-learn.lock) 안에서 기록 읽기 → 빠짐 판정 → 후보 만들기 → 임시 파일 → rename 까지 한다.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { ATHENA_ROOT, loadConfig, paths } from './lib/config.mjs'
import { isMainModule } from './lib/is-main.mjs'
import { takeLock } from './lib/lock.mjs'
import { leadLogFile } from './lead-log.mjs'

const LINE = /^- (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?: <[^>]*>)? \[정정\] (.+)$/
const DAY_MS = 24 * 60 * 60 * 1000
// 이름 뒤에 붙어도 같은 이름으로 치는 한국어 조사 — 홑조사와 실제로 겹쳐 쓰는 꼴만 적는다(아무 조사나 이어 붙이면 별명 `문` 이 `문의가` 에 맞는다)
const PLACES = ['에', '에서', '에게', '에게서', '에게로', '한테', '한테서', '께', '로', '으로']
const RANGES = ['까지', '부터', ...PLACES.flatMap((place) => [`${place}까지`, `${place}부터`])]
const COMPARES = ['처럼', '보다', '와', '과']
const JOINERS = [...PLACES, ...RANGES, ...COMPARES, ...PLACES.flatMap((place) => COMPARES.map((compare) => `${place}${compare}`)), '께서', '이랑', '랑', '하고', '만', '만으로', '마다', '밖에', '조차']
const PARTICLES = [
  '은', '는', '이', '가', '을', '를', '의', '도', '이나',
  ...JOINERS,
  ...JOINERS.flatMap((joiner) => ['는', '도', '의', '만', '만은', '만이', '만을', '만도'].map((tail) => `${joiner}${tail}`)),
  ...RANGES.flatMap((range) => ['가', '를', '로', '로는', '로도'].map((tail) => `${range}${tail}`)),
  '만은', '만이', '만을', '이랑은', '랑은',
]

/** @param {string} text */
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 이 에이전트를 가리키는 이름들 — 에이전트 · 담당 레포 · 레포 aliases @param {any} config @param {string} agent @returns {{ names: string[], repo: string }} */
export const namesOf = (config, agent) => {
  const repo = (config?.repos ?? []).find((/** @type {any} */ entry) => (entry?.agents ?? []).includes(agent) || entry?.packagesAgent === agent
    || Object.values(entry?.apps ?? {}).some((/** @type {any} */ app) => app?.agent === agent))
  const aliases = Array.isArray(repo?.aliases) ? repo.aliases.filter((/** @type {unknown} */ name) => typeof name === 'string' && name) : []
  return { names: [...new Set([agent, repo?.name, ...aliases].filter(Boolean))], repo: repo?.name ?? '' }
}

/** 줄 해시 — 같은 줄은 같은 후보 @param {string} line */
export const lineHash = (line) => createHash('sha1').update(line.trim()).digest('hex').slice(0, 10)

/** 이름 맞추기 — 앞뒤가 글자 · 숫자 · _ · - 가 아니다(한글 포함 · 뒤에는 PARTICLES 의 조사 하나만 허용) @param {string[]} names */
export const nameMatcher = (names) => new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${names.map(escape).join('|')})(?:${PARTICLES.join('|')})?(?![\\p{L}\\p{N}_-])`, 'u')

/** 해당하는 최근 [정정] 줄 — 새것이 뒤 · 지금부터 days 일 안(시각까지) @param {string[]} lines @param {string[]} names @param {{ days: number, max: number, now: Date, dropped: (line: string) => boolean }} options */
export const pickCorrections = (lines, names, { days, max, now, dropped }) => {
  if (!names.length) return []
  const match = nameMatcher(names)
  const until = now.getTime()
  const since = until - days * DAY_MS
  return lines.filter((line) => {
    const found = LINE.exec(line)
    if (!found) return false
    const time = Date.parse(`${found[1]}T${found[2]}:00`)
    return time >= since && time <= until && match.test(found[3] ?? '') && !dropped(line)
  }).slice(-max)
}

/** 후보 파일 이름의 레포 — <날짜>-<레포>-learn-correction-<해시>.md 에서 날짜 · 꼬리를 뗀 전체 · 모양이 다르면 '' @param {string} issue */
const repoOfIssue = (issue) => basename(issue).match(/^\d{8}-(.+)-learn-correction-[0-9a-f]+\.md$/)?.[1] ?? ''

/** 올린 기록에서 이 레포 · 이 줄의 후보 경로 — 새 키 "<레포>:<해시>" · 옛 키 "<해시>"(그 파일 이름의 레포 전체가 이 레포일 때만 — orders-api 는 api 가 아니다) @param {Record<string, string>} record @param {string} repo @param {string} hash */
export const recordOf = (record, repo, hash) => {
  const issue = record[`${repo}:${hash}`]
  if (issue) return issue
  const legacy = record[hash]
  return legacy && repoOfIssue(legacy) === repo ? legacy : ''
}

/** 학습 후보 글 @param {string} line @param {string} repo */
export const candidateText = (line, repo) => {
  const found = LINE.exec(line)
  const said = found?.[3]?.trim() ?? line
  const title = said.length > 60 ? `${said.slice(0, 59)}…` : said
  return `---
title: ${title.replace(/\n/g, ' ')}
status: open
repo: ${repo}
agent:
kind: knowledge
severity: low
signal: correction
source: lead-log
basis: user
target: docs/knowledge/${repo}/gotchas.md#학습
plan:
fix:
---

## 무엇을 배웠나
사용자가 바로잡은 것 — ${said}

## 왜 중요한가
같은 방식으로 다시 하면 사용자가 또 바로잡아야 한다. 이 줄은 지우기 전까지 이 레포 에이전트 지시문 "최근 정정" 절에 30일 동안 실린다.
넣기 전에 아래 문장을 다듬는다 — 사용자 말뿐이라 레포 사실인지 · 그 작업에만 해당하는지 보고 고르거나 버린다.

## 지식 베이스에 넣을 문장
${said}

## 어디서 배웠나
- 리드 기록 [정정] 줄(${found?.[1] ?? ''})
`
}

/** @param {{ root?: string, agent: string, days?: number, max?: number, learn?: boolean, now?: Date }} options */
export const recentCorrections = ({ root = ATHENA_ROOT, agent, days = 30, max = 5, learn = true, now = new Date() }) => {
  let config
  try { config = loadConfig(root) } catch { return '' }
  const { names, repo } = namesOf(config, agent)
  const file = leadLogFile(root)
  if (!existsSync(file)) return ''
  const where = paths(root)
  const recordFile = join(where.state, 'correction-learn.json')
  const lines = readFileSync(file, 'utf8').split('\n')
  /** @returns {Record<string, string>} */
  const readRecord = () => { try { return JSON.parse(readFileSync(recordFile, 'utf8')) } catch { return {} } }
  // 후보는 where.issues 에 만드니 사라졌는지도 거기서 본다(팩 데이터가 본체와 따로인 구성 — ATHENA_DATA_DIR)
  const pick = (/** @type {Record<string, string>} */ record) => pickCorrections(lines, names, {
    days, max, now,
    dropped: (line) => {
      const issue = recordOf(record, repo, lineHash(line))
      return issue ? !existsSync(join(where.issues, basename(issue))) : false
    },
  })
  if (!learn || !repo) return section(pick(readRecord()), days, max)
  // 기록 읽기 → 빠짐 판정 → 후보 만들기 → 기록 바꾸기를 한 잠금 안에서 — 동시 위임 사이에 사용자가 버린 후보를 늦은 쪽이 되살리지 않게
  let release
  try {
    mkdirSync(where.state, { recursive: true })
    release = takeLock(join(where.state, 'correction-learn.lock'), 'recent-corrections', { waitMs: 5000 })
  } catch {
    return section(pick(readRecord()), days, max) // 잠금을 못 잡으면 후보는 다음 위임에(지시문은 그대로)
  }
  try {
    const record = readRecord()
    const picked = pick(record)
    /** @type {Record<string, string>} */
    const added = {}
    for (const line of picked) {
      const hash = lineHash(line)
      if (recordOf(record, repo, hash)) continue
      const day = (LINE.exec(line)?.[1] ?? '').replace(/-/g, '')
      const name = `${day}-${repo}-learn-correction-${hash}.md`
      try {
        mkdirSync(where.issues, { recursive: true })
        writeFileSync(join(where.issues, name), candidateText(line, repo), { flag: 'wx' })
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') continue
      }
      added[`${repo}:${hash}`] = `issues/${name}`
    }
    if (Object.keys(added).length) {
      try {
        const temp = `${recordFile}.${process.pid}.tmp`
        writeFileSync(temp, `${JSON.stringify({ ...record, ...added }, null, 2)}\n`)
        renameSync(temp, recordFile)
      } catch { /* 기록을 못 남기면 다음에 다시 올린다(wx 라 겹치지 않는다) */ }
    }
    return section(picked, days, max)
  } finally { release() }
}

/** 지시문 절 글 · 줄이 없으면 '' @param {string[]} picked @param {number} days @param {number} max */
const section = (picked, days, max) => {
  if (!picked.length) return ''
  const body = picked.map((line) => `  - ${LINE.exec(line)?.[1]} ${LINE.exec(line)?.[3]}`).join('\n')
  return `최근 정정(사용자가 이 레포 · 에이전트 일에서 바로잡은 것 — 최근 ${days}일 · 최대 ${max}개 · 같은 실수를 되풀이하지 않는다):\n${body}\n`
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2)
  const option = (/** @type {string} */ name) => { const index = argv.indexOf(`--${name}`); return index >= 0 ? argv[index + 1] ?? '' : '' }
  try {
    process.stdout.write(recentCorrections({
      agent: option('agent'),
      days: Number(option('days')) || 30,
      max: Number(option('max')) || 5,
      learn: !argv.includes('--no-learn'),
    }))
  } catch {
    // 지시문 띄우기를 막지 않는다
  }
}
