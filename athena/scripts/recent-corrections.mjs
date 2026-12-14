#!/usr/bin/env node
// @ts-check
// 최근 정정 — 리드 기록(lead-log.mjs)의 [정정] 줄 중 이 에이전트 · 레포에 해당하는 최근 것을 지시문 "최근 정정" 절로 찍고(delegate.sh 가 부른다),
//   같은 줄을 학습 후보(learn 이슈 · signal: correction)로 올린다(결정 D3 — 사용자가 바로잡은 것이 다음 작업에 이어지게).
//
// 사용: node scripts/recent-corrections.mjs --agent <에이전트> [--days 30] [--max 5] [--no-learn]
//   → 해당 줄이 있으면 "최근 정정(…)" 절 글을 찍는다 · 없으면 아무것도 안 찍는다(언제나 종료 0 — 지시문 띄우기를 막지 않는다)
//
// 해당 판정 — 줄 글에 이 에이전트 이름 · 그 레포 이름 · 레포 aliases(팩 pack.json repos[].aliases — 예 ["나루"])가 낱말로 들어 있다.
// 빼기 — 30일 넘은 줄 · 최근 5개 밖 · 이미 후보로 올렸는데 [학습] 에서 넣거나 버려 issues/ 에서 사라진 줄(넣었으면 지식 베이스가 싣고, 버렸으면 사람이 뺀 것).
// 올린 기록: 팩 상태 폴더 correction-learn.json — { "<줄 해시>": "issues/<파일>" }
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ATHENA_ROOT, loadConfig, paths } from './lib/config.mjs'
import { isMainModule } from './lib/is-main.mjs'
import { leadLogFile } from './lead-log.mjs'

const LINE = /^- (\d{4}-\d{2}-\d{2}) \d{2}:\d{2}(?: <[^>]*>)? \[정정\] (.+)$/
const DAY_MS = 24 * 60 * 60 * 1000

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

/** 해당하는 최근 [정정] 줄 — 새것이 뒤 @param {string[]} lines @param {string[]} names @param {{ days: number, max: number, now: Date, dropped: (line: string) => boolean }} options */
export const pickCorrections = (lines, names, { days, max, now, dropped }) => {
  if (!names.length) return []
  const match = new RegExp(`(?<![\\w-])(?:${names.map(escape).join('|')})(?![\\w-])`)
  const since = now.getTime() - days * DAY_MS
  return lines.filter((line) => {
    const found = LINE.exec(line)
    if (!found) return false
    const time = Date.parse(`${found[1]}T00:00:00`)
    return time >= since - DAY_MS && match.test(found[2] ?? '') && !dropped(line)
  }).slice(-max)
}

/** 학습 후보 글 @param {string} line @param {string} repo */
export const candidateText = (line, repo) => {
  const found = LINE.exec(line)
  const said = found?.[2]?.trim() ?? line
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
  /** @type {Record<string, string>} */
  let record = {}
  try { record = JSON.parse(readFileSync(recordFile, 'utf8')) } catch { record = {} }
  const gone = (/** @type {string} */ line) => {
    const issue = record[lineHash(line)]
    return issue ? !existsSync(join(root, issue)) : false
  }
  const picked = pickCorrections(readFileSync(file, 'utf8').split('\n'), names, { days, max, now, dropped: gone })
  if (!picked.length) return ''
  if (learn && repo) {
    let changed = false
    for (const line of picked) {
      const hash = lineHash(line)
      if (record[hash]) continue
      const day = (LINE.exec(line)?.[1] ?? '').replace(/-/g, '')
      const issue = `issues/${day}-${repo}-learn-correction-${hash}.md`
      try {
        mkdirSync(where.issues, { recursive: true })
        writeFileSync(join(where.issues, `${day}-${repo}-learn-correction-${hash}.md`), candidateText(line, repo), { flag: 'wx' })
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') continue
      }
      record[hash] = issue
      changed = true
    }
    if (changed) {
      try { mkdirSync(where.state, { recursive: true }); writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`) } catch { /* 기록을 못 남기면 다음에 다시 올린다(wx 라 겹치지 않는다) */ }
    }
  }
  const body = picked.map((line) => `  - ${LINE.exec(line)?.[1]} ${LINE.exec(line)?.[2]}`).join('\n')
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
