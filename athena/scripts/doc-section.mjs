#!/usr/bin/env node
// @ts-check
// 큰 마크다운 문서에서 절 하나만 찍는다 — 규칙 문서가 "pr-auto.md '바로 머지 앞의 리뷰'" 처럼 절 이름으로 가리킬 때
//   문서 전체(수십 KB)를 대화에 싣지 않고 그 절과 하위 절만 읽으려고 만들었다.
//
// 사용: node scripts/doc-section.mjs <md 파일> "<절 제목>"   → 그 제목(# ~ ####)부터 같은 수준 이상의 다음 제목 앞까지
//       node scripts/doc-section.mjs <md 파일> --list        → 제목 목록(줄 번호 · 글자 수)
// 제목 맞추기: 앞뒤 공백 · 따옴표 · ` * _ 를 빼고 대소문자 없이 견준다. 똑같은 제목이 하나면 그 절 · 없으면 제목에 그 글이 든 것이 하나일 때만 그 절.
//   똑같은 제목이 둘 이상이거나 · 든 것이 둘 이상이거나 · 하나도 없으면 고르지 않고 후보 제목(줄 번호)을 찍고 종료 1 — 짐작으로 고르지 않는다
// 종료 코드: 0 = 찍음 · 1 = 못 고름(후보를 찍었다) · 2 = 사용법 · 파일을 못 읽음
// 코드 펜스(``` · ~~~) 안의 # 줄은 제목이 아니다
import { readFileSync } from 'node:fs'
import { isMainModule } from './lib/is-main.mjs'

const HEADING = /^(#{1,4})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/

/** @typedef {{ level: number, title: string, line: number, end: number, chars: number }} Heading 줄 번호는 1부터 · end 는 절 마지막 줄 */

/** @param {string} text */
export const normalize = (text) => text.trim().replace(/^["'“‘「]+|["'”’」]+$/g, '').replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * 문서의 제목(# ~ ####)과 그 절의 끝 줄
 * @param {string} text
 * @returns {Heading[]}
 */
export const headings = (text) => {
  const rows = text.split('\n')
  /** @type {Heading[]} */
  const found = []
  let fence = ''
  rows.forEach((row, index) => {
    const fenceMatch = FENCE.exec(row)
    if (fenceMatch?.[1]) {
      const mark = fenceMatch[1]
      if (!fence) fence = mark
      // 닫는 펜스 = 같은 문자 · 같거나 긴 길이 · 뒤에 공백만(```js 처럼 글이 붙으면 펜스 안의 글이다)
      else if (mark[0] === fence[0] && mark.length >= fence.length && !row.slice(fenceMatch[0].length).trim()) fence = ''
      return
    }
    if (fence) return
    const match = HEADING.exec(row)
    if (match?.[1] && match[2]) found.push({ level: match[1].length, title: match[2], line: index + 1, end: rows.length, chars: 0 })
  })
  // 절 끝 = 같은 수준 이상(# 이 같거나 적은)의 다음 제목 바로 앞 줄 — 제목마다 뒤로 한 번 훑는다(제목 수는 수백 개 이하)
  found.forEach((heading, index) => {
    const next = found.slice(index + 1).find((other) => other.level <= heading.level)
    if (next) heading.end = next.line - 1
    heading.chars = rows.slice(heading.line - 1, heading.end).join('\n').length
  })
  return found
}

/**
 * 제목으로 절 하나 고르기 — 하나로 정해질 때만 section, 아니면 후보
 * @param {Heading[]} list
 * @param {string} query
 * @returns {{ section: Heading } | { candidates: Heading[], reason: 'many' | 'none' }}
 */
export const pick = (list, query) => {
  const wanted = normalize(query)
  const exact = list.filter((heading) => normalize(heading.title) === wanted)
  if (exact.length === 1 && exact[0]) return { section: exact[0] }
  if (exact.length > 1) return { candidates: exact, reason: 'many' }
  const partial = wanted ? list.filter((heading) => normalize(heading.title).includes(wanted)) : []
  if (partial.length === 1 && partial[0]) return { section: partial[0] }
  if (partial.length > 1) return { candidates: partial, reason: 'many' }
  return { candidates: list, reason: 'none' }
}

/** @param {Heading} heading */
const listLine = (heading) => `${String(heading.line).padStart(5)}  ${'  '.repeat(heading.level - 1)}${'#'.repeat(heading.level)} ${heading.title}  (${heading.chars.toLocaleString('en-US')}자)`

// 함수 선언이어야 tsc 가 never 로 보고 뒤에서 file · query 를 string 으로 좁힌다(화살표 함수 const 는 좁히지 않는다)
/** @returns {never} */
function usage() {
  console.error('사용: node scripts/doc-section.mjs <md 파일> "<절 제목>"   ·   node scripts/doc-section.mjs <md 파일> --list')
  process.exit(2)
}

if (isMainModule(import.meta.url)) {
  const [file, query, ...rest] = process.argv.slice(2)
  if (!file || query === undefined || rest.length) usage()
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    console.error(`파일을 읽지 못했다: ${file} — ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
  const list = headings(text)
  if (query === '--list') {
    for (const heading of list) console.log(listLine(heading))
    process.exit(0)
  }
  const result = pick(list, query)
  if ('section' in result) {
    process.stdout.write(text.split('\n').slice(result.section.line - 1, result.section.end).join('\n') + '\n')
    process.exit(0)
  }
  console.error(result.reason === 'many'
    ? `"${query}" 에 맞는 제목이 ${result.candidates.length}개다 — 고르지 않았다. 아래 제목 하나를 그대로 넣거나 그 줄 번호부터 범위로 읽는다:`
    : `"${query}" 제목을 찾지 못했다 — 이 문서의 제목:`)
  for (const heading of result.candidates) console.error(listLine(heading))
  process.exit(1)
}
