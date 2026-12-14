// @ts-check
/**
 * 계획서 '## 지시' 칸 검사 — 잘못된 멈춤 · 줄이다 빠뜨린 내용을 찾는다. 경고만 하고 막지 않는다(scripts/plan-check.mjs · delegate.sh).
 * 사람이 읽는 앞부분(## 한눈에 보기 … — docs/plan-template.md · plan-template-light.md)이 있는 계획서는 그 칸이 비었는지도 본다(human-empty · 앞부분이 없는 옛 계획서는 건너뜀).
 * 칸 형식은 docs/plan-template-light.md "지시 칸". 새 칸(handoff 전 · 후 · 멈춤 · 받은 뒤)이 하나도 없는 옛 계획서는 검사하지 않는다(checked: false).
 *
 * 줄 번호는 지시 절 안에서 센다 — '## 지시' 다음 줄이 1. 인용 표시(> )는 떼고 읽는다(new-plan.mjs 가 지시문을 인용으로 넣는다).
 * 원본 대조(←N)의 N 은 원본 파일의 줄 번호다(--orig 로 준 파일 · 1부터).
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

/** 경고 종류 — 지표 탭이 종류별로 센다(i18n `m.pc.<종류>`) */
export const KINDS = [
  'field-missing', 'stop-missing', 'after-missing', 'stop-ground', 'wait-without-stop', 'ship-option', 'branch-base',
  'progress-word', 'path-missing', 'orig-missing-line', 'orig-bad-number', 'orig-drop-reason', 'orig-negation', 'orig-token',
  'handoff-scatter', 'todo-conflict', 'human-empty',
]

// 사람 확인을 기다린다는 뜻의 말 — "확인해"(검사) 같은 넓은 말은 넣지 않는다
const WAIT_WORDS = /사용자 확인|확인받|확인 받|확인 뒤|승인 뒤|["“]넘겨["”]|넘겨["”]|기다림|기다린|보고 정/
// 지시 칸에 쓰지 않는 진행 상태 말(Checkpoint 몫) — "남은 일로 보고" 는 할 일이라 뺀다
const PROGRESS_WORDS = /받음|남은 일(?!로)|끝남|끝났|완료됨|했음|진행 중/
const SCREEN_HINT = /\.(tsx|ts|css|html|jsx|vue|svelte)\b|캡처|화면|팝업|hover/
const CITE = /\(←([\d,\s]+)\)/g
// 원본의 금지 · 제외 뜻. "A 말고 B"(바꿔 쓰기) · "아직 X"(때 — 멈춤 칸 몫)는 넣지 않는다
const NEGATION = /않|안 함|안 씀|금지|뺀다|뺌|없애|빼고|하지 마/
const KEEP_TOKEN = /\d+×\d+|[\w-]+\.(?:png|webp|jpg|md|ts|tsx|mts|mjs|css|html)\b/g
const HANDOFF_WORDS = /커밋|넘기|넘겨|머지|push|ship\.sh|commit\.sh/
const FIELD_NAMES = ['요청', '할 것', '보존', '조건', '안 할 것', 'handoff 전 · 후', '버림', '정리', '브랜치', '끝', '위치', '재현', '기대', '대상']
const FIELD_START = new RegExp(`^-\\s*(${FIELD_NAMES.join('|')})(?=[\\s:(]|$)`)
// 넘기기 말이 나오면 안 되는 칸 — 일을 시키는 칸만 본다(위치 · 재현 · 기대에는 "자동 머지 버튼" 같은 화면 이름이 나온다)
const WORK_FIELDS = new Set(['할 것', '보존', '조건', '안 할 것', '정리', '브랜치'])
const NEW_FILE_HINT = /새로|새 파일|만든다|만들|추가|생성/

/**
 * @typedef {{ kind: string, line?: number, message: string }} Warning
 * @typedef {{ name?: string, prBase?: string, branch?: string, direct?: boolean, autoMerge?: boolean, autoPr?: boolean }} RepoEntry
 * @typedef {{ repo?: RepoEntry | null, ship?: string, roots?: string[], repoFiles?: string[] | null, orig?: string | null }} CheckOptions
 */

/** 계획서에서 '## 지시' 절의 줄들(인용 표시를 뗀) — 없으면 null */
export const instructionLines = (/** @type {string} */ text) => {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => /^## 지시\s*$/.test(line))
  if (start < 0) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^## /.test(line))
  return (end < 0 ? rest : rest.slice(0, end)).map((line) => line.replace(/^>\s?/, ''))
}

/** 줄마다 속한 칸 이름 — 들여 쓴 줄은 위 칸을 잇는다 */
export const fieldsOf = (/** @type {string[]} */ lines) => {
  let current = '머리'
  return lines.map((line) => {
    const start = line.match(FIELD_START)
    if (start) current = start[1] ?? current
    else if (line.startsWith('### ')) current = line.slice(4).trim()
    else if (/^(요청|결정)/.test(line)) current = line.startsWith('요청') ? '요청' : '결정'
    return current
  })
}

const isHandoffField = (/** @type {string} */ name) => name.startsWith('handoff')

/** 이 계획서가 새 지시 칸을 쓰는가 — handoff 칸 · 멈춤 · 받은 뒤 줄 중 하나라도 있으면 */
export const usesNewFields = (/** @type {string[]} */ lines) =>
  fieldsOf(lines).some(isHandoffField) || lines.some((line) => /^\s*-\s*(멈춤|받은 뒤):/.test(line))

/** 받은 뒤 ship.sh 에 --direct-merge 가 있어야 하는 레포인가 — delegate.sh 의 올리는 방식(handoff · pr-off)과 같은 기준 */
const needsDirectMerge = (/** @type {RepoEntry} */ repo, /** @type {string | undefined} */ ship) => {
  if (ship) return ship === 'handoff' || ship === 'pr-off'
  return !repo.direct && repo.autoMerge === true && repo.autoPr === false
}

/**
 * 멈춤 근거가 실제로 있는지
 * @param {string} ground @param {string[]} lines @param {number} stopIndex @param {RepoEntry} repo
 * @returns {string | null} 문제 글(없으면 null)
 */
const groundProblem = (ground, lines, stopIndex, repo) => {
  const lineRef = ground.match(/^요청\s*(\d+)\s*줄/)
  const decision = ground.match(/^(D\d+)/)
  if (lineRef) {
    const number = Number(lineRef[1])
    const target = lines[number - 1]
    if (target === undefined || number < 1) return `근거 ${number}줄이 지시 칸에 없음`
    return WAIT_WORDS.test(target) ? null : `근거 ${number}줄에 기다림 말이 없음`
  }
  if (decision) {
    const code = decision[1]
    const hits = lines.filter((line) => new RegExp(`\\b${code}\\b`).test(line) && !line.includes('근거:'))
    if (!hits.length) return `근거 결정 ${code} 이 지시 칸에 없음`
    return hits.some((line) => WAIT_WORDS.test(line)) ? null : `결정 ${code} 에 기다림 말이 없음`
  }
  if (ground.startsWith('설정 direct')) return repo.direct ? null : `${repo.name} 은 main 직접(direct) 레포가 아님`
  if (ground.startsWith('규칙 화면')) {
    const body = lines.filter((_line, index) => index !== stopIndex).join('\n')
    return SCREEN_HINT.test(body) ? null : '근거 "규칙 화면" 인데 화면을 바꾸는 작업이 아님'
  }
  return `근거 모양을 모름: ${ground} (요청 N줄 · D# · 설정 direct · 규칙 화면 중 하나)`
}

/** 적힌 경로가 있는지 — 본체 · 팩(roots) 또는 레포 파일 목록(끝이 같은 파일도 인정 · `ui/x.tsx`) */
const pathExists = (/** @type {string} */ path, /** @type {string[]} */ roots, /** @type {string[] | null} */ repoFiles) => {
  if (roots.some((root) => existsSync(join(root, path)))) return true
  if (!repoFiles) return true   // 레포 목록을 못 읽으면 경고하지 않는다
  return repoFiles.some((file) => file === path || file.endsWith(`/${path}`))
}

/**
 * 원본 대조 — 줄 끝 (←N,M) · 버림 아래 "- N — 이유"
 * @param {string[]} lines @param {string[]} names @param {string[]} origLines @returns {Warning[]}
 */
const checkOrigin = (lines, names, origLines) => {
  /** @type {Warning[]} */
  const warnings = []
  /** @type {Map<number, number[]>} 원본 줄 → 가리킨 지시 줄(0부터) */
  const cited = new Map()
  lines.forEach((line, index) => {
    for (const hit of line.matchAll(CITE)) {
      for (const number of (hit[1] ?? '').match(/\d+/g) ?? []) cited.set(Number(number), [...(cited.get(Number(number)) ?? []), index])
    }
  })
  /** @type {Map<number, { reason: string, index: number }>} */
  const dropped = new Map()
  lines.forEach((line, index) => {
    if (names[index] !== '버림') return
    const item = line.match(/^\s*-\s*(?:버림:\s*)?(\d+)\s*(?:—\s*(.*))?$/)
    if (item) dropped.set(Number(item[1]), { reason: (item[2] ?? '').trim(), index })
  })
  for (const [number, { reason, index }] of dropped) {
    if (!reason) warnings.push({ kind: 'orig-drop-reason', line: index + 1, message: `버림 ${number} 에 이유가 없음` })
  }
  for (const number of new Set([...cited.keys(), ...dropped.keys()])) {
    if (number < 1 || number > origLines.length) warnings.push({ kind: 'orig-bad-number', message: `원본 ${number}줄은 없음(원본 ${origLines.length}줄)` })
  }
  origLines.forEach((orig, offset) => {
    const number = offset + 1
    const trimmed = orig.trim()
    if (!trimmed || trimmed.startsWith('#')) return
    const citing = cited.get(number) ?? []
    if (!citing.length) {
      if (!dropped.has(number)) warnings.push({ kind: 'orig-missing-line', message: `원본 ${number}줄 빠짐: ${trimmed.slice(0, 40)}` })
      return
    }
    const joined = citing.map((index) => lines[index] ?? '').join('\n')
    // 뜻 보존 — 원본의 금지가 가리킨 줄 어디에도 없으면. 요청 줄(요약)이 가리키거나 안 할 것 칸이 가리키면 지킨 것으로 본다
    const negation = orig.match(NEGATION)
    const kept = citing.some((index) => names[index] === '요청' || names[index] === '안 할 것') || NEGATION.test(joined)
    if (negation && !kept) warnings.push({ kind: 'orig-negation', line: (citing[0] ?? 0) + 1, message: `원본 ${number}줄의 금지("${negation[0]}")가 줄인 지시에 없음` })
    // 숫자 · 파일 이름 보존
    for (const token of orig.match(KEEP_TOKEN) ?? []) {
      if (!joined.includes(token)) warnings.push({ kind: 'orig-token', line: (citing[0] ?? 0) + 1, message: `원본 ${number}줄의 "${token}" 이 줄인 지시에 없음` })
    }
  })
  return warnings
}

// 사람이 읽는 앞부분의 절 — '## Checkpoint' 앞에 있는 것만 본다(경량은 한눈에 보기 · 완료 조건 · 안 할 것만 둔다)
const HUMAN_SECTIONS = ['한눈에 보기', '목표', '안 할 것', '완료 조건', '결정과 이유', '위험', '되돌리기']

/** 줄에 틀의 안내 글 "(…)" 말고 적은 글이 있는가 — 목록 표시 · 체크 칸 · 표 칸막이 · "— 확인:" · 결정 번호는 글로 치지 않는다 */
const hasWriting = (/** @type {string} */ line) =>
  line.replace(/\([^()]*\)/g, '').replace(/확인:|\bD\d+\b|\[[ xX]\]/g, '').replace(/[\s|—·:-]/g, '') !== ''

/**
 * 사람용 앞부분의 빈 칸 — 절은 있는데 틀의 안내 글만 남았거나 아무것도 없으면 경고. 앞부분이 없는 계획서는 null
 * @param {string} text 계획서 전문 @returns {Warning[] | null}
 */
export const checkHumanFields = (text) => {
  const lines = text.split('\n')
  const checkpoint = lines.findIndex((line) => /^## Checkpoint\s*$/.test(line))
  const front = checkpoint < 0 ? [] : lines.slice(0, checkpoint)
  if (!front.some((line) => /^## 한눈에 보기\s*$/.test(line))) return null
  /** @type {Map<string, string[]>} */
  const sections = new Map()
  let current = ''
  for (const line of front) {
    const heading = line.match(/^## (.+?)\s*$/)
    if (heading) {
      current = heading[1] ?? ''
      sections.set(current, [])
    } else if (current) sections.get(current)?.push(line)
  }
  /** @type {Warning[]} */
  const warnings = []
  for (const name of HUMAN_SECTIONS) {
    const body = sections.get(name)
    if (!body) continue
    // 표는 머리 줄(첫 줄)과 구분 줄을 빼고 본다 · 인용(> 안내)과 구분선도 글이 아니다
    let tableRows = 0
    const written = body.some((line) => {
      if (/^\s*>/.test(line) || /^\s*---+\s*$/.test(line)) return false
      if (/^\s*\|/.test(line)) {
        tableRows += 1
        // 한눈에 보기의 표는 틀에 보기 글이 든 채라 문단으로만 가린다
        if (tableRows <= 2 || name === '한눈에 보기') return false
      }
      return hasWriting(line)
    })
    if (!written) warnings.push({ kind: 'human-empty', message: `사람용 칸 비었음: ${name} — 모르면 「아직 모름 — 확인할 것」 · 해당 없으면 「없음 — 이유」` })
  }
  return warnings
}

// 요청 원문 칸(결정 D4 · 2026-12-14) — 아테나가 사용자 말을 지시로 옮길 때 범위가 틀어지지 않게 원문과 옮긴 범위를 나란히 둔다.
// 옛 경량 계획서의 '## 이해한 것'(사용자 말 · 이해한 한 줄)도 같은 칸으로 읽는다
const ORIGINAL_HEADING = /^## (요청 원문|이해한 것)\s*$/
// 틀(docs/plan-template.md)의 보기 줄 그대로 — 줄 전체가 같을 때만 자리표시자다(사용자 말 안에 날짜 글자 · "사용자 말 그대로" 가 있어도 원문으로 친다)
const ORIGINAL_PLACEHOLDER = /^YYYY-MM-DD HH:mm\s+"사용자 말 그대로"$/

/** 칸 값이 틀의 자리표시자뿐인가 — 빈 값 · "(…)" 한 덩어리 · 틀 보기 줄 그대로 */
const isPlaceholder = (/** @type {string} */ value) => {
  const trimmed = value.trim()
  return trimmed === '' || /^\([^)]*\)$/.test(trimmed) || ORIGINAL_PLACEHOLDER.test(trimmed)
}

/**
 * 요청 원문 칸 — '## 요청 원문'(옛 경량은 '## 이해한 것')의 원문 줄과 옮긴 범위.
 * 원문 줄 = '옮긴 범위:' · '이해한 한 줄:' 이 아닌 줄(앞의 '- ' · '> ' · '사용자 말:' 은 뗀다). 자리표시자만 있으면 원문이 없는 것이다.
 * @param {string} text 계획서 전문
 * @returns {{ found: boolean, said: string[], scope: string }} found = 절이 있나 · said = 원문 줄(없으면 []) · scope = 옮긴 범위(없으면 '')
 */
export const originalOf = (text) => {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => ORIGINAL_HEADING.test(line))
  if (start < 0) return { found: false, said: [], scope: '' }
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^## /.test(line))
  /** @type {string[]} */
  const said = []
  let scope = ''
  for (const raw of end < 0 ? rest : rest.slice(0, end)) {
    if (/^\s*<!--/.test(raw) || /^\s*---+\s*$/.test(raw)) continue
    const line = raw.replace(/^\s*(?:[-*]|>)\s?/, '').trim()
    if (!line) continue
    const scopeMatch = line.match(/^옮긴 범위\s*:\s*(.*)$/)
    if (scopeMatch) {
      if (!isPlaceholder(scopeMatch[1] ?? '')) scope = (scopeMatch[1] ?? '').trim()
      continue
    }
    if (/^이해한 한 줄\s*:/.test(line)) continue
    const value = line.replace(/^사용자 말\s*:\s*/, '')
    if (!isPlaceholder(value)) said.push(value)
  }
  return { found: true, said, scope }
}

/**
 * 원문 칸이 비었는지 — 비었으면 이유 한 줄(delegate.sh 가 띄우지 않는다), 아니면 null
 * @param {string} text 계획서 전문 @returns {string | null}
 */
export const originalMissing = (text) => {
  const { found, said } = originalOf(text)
  if (!found) return "계획서에 '## 요청 원문' 절이 없다 — 사용자 말 그대로 · 옮긴 범위를 적은 뒤 띄운다(docs/plan-template.md)"
  if (!said.length) return "계획서 '## 요청 원문' 에 사용자 말이 없다(자리표시자뿐) — 사용자 말 그대로를 적은 뒤 띄운다"
  return null
}

// 계획서 단계 하나 = PR 하나(결정 D5 · docs/workflow.md 5절) — Progress 의 '- [x] N단계 …' 줄이 끝난 단계, '- PR: … · 단계 N)' 이 그 단계를 담아 올린 PR,
// '- Shipped stages: N · <방식> · <시각>' 이 PR 없이(바로 머지 · Actions 넘기기) 올린 단계(ship.sh record_stages 가 적는다)
const STAGE_DONE = /^\s*-\s+\[[xX]\]\s+[*`_]*(\d+)\s*단계/
const PR_STAGES = /^- PR:.*·\s*단계\s+([\d,\s]+)\)\s*$/
const SHIPPED_STAGES = /^- Shipped stages:\s*([\d,\s]+?)\s*(?:·|$)/

/** 숫자 목록을 작은 것부터 겹치지 않게 */
const sortedUnique = (/** @type {number[]} */ numbers) => [...new Set(numbers)].sort((left, right) => left - right)

/**
 * 이번 PR 이 담는 단계 — 끝난 단계(Progress) 가운데 앞 PR 줄 · Shipped stages 줄에 기록이 없는 것.
 * 기록이 없는 옛 PR 줄이 담은 단계는 알 수 없어 '이번' 에 섞일 수 있다 — 그래서 경고만 한다.
 * @param {string} text 계획서 전문
 * @returns {{ done: number[], shipped: number[], pending: number[] }}
 */
export const stagesOf = (text) => {
  const progress = text.match(/^### Progress\s*\n([\s\S]*?)(?=^#{1,3} |(?![\s\S]))/m)?.[1] ?? ''
  /** @type {number[]} */
  const done = []
  for (const line of progress.split('\n')) {
    const hit = line.match(STAGE_DONE)
    if (hit) done.push(Number(hit[1]))
  }
  /** @type {number[]} */
  const shipped = []
  for (const line of text.split('\n')) {
    const hit = line.match(PR_STAGES) ?? line.match(SHIPPED_STAGES)
    if (hit) shipped.push(...(hit[1] ?? '').split(',').map((part) => Number(part.trim())).filter((number) => number > 0))
  }
  const shippedSet = new Set(shipped)
  return { done: sortedUnique(done), shipped: sortedUnique(shipped), pending: sortedUnique(done).filter((number) => !shippedSet.has(number)) }
}

/**
 * 한 PR 에 단계가 둘 이상 담기면 경고 한 줄(막지 않는다 — ship.sh), 아니면 null
 * @param {string} text 계획서 전문 @returns {string | null}
 */
export const stageSplitWarning = (text) => {
  const { pending } = stagesOf(text)
  if (pending.length < 2) return null
  const names = pending.map((number) => `${number}단계`).join(' · ')
  return `이 PR 에 계획서 단계 ${pending.length}개(${names})가 담긴다 — 단계 하나 = PR 하나(docs/workflow.md 5절). 나눌 단계: ${names} — 단계마다 브랜치를 따로 올리거나, 일부러 묶으면 PR 본문에 이유를 적는다(이미 다른 PR 로 올린 단계면 무시 · 경고만)`
}

/**
 * 지시 칸 검사(+ 사람용 앞부분 빈 칸)
 * @param {string} text 계획서 전문
 * @param {CheckOptions} [options]
 * @returns {{ checked: boolean, warnings: Warning[] }}
 */
export const checkPlan = (text, options = {}) => {
  const lines = instructionLines(text)
  const human = checkHumanFields(text)
  if (!lines || !usesNewFields(lines)) return { checked: human !== null, warnings: human ?? [] }
  const repo = options.repo ?? {}
  const roots = options.roots ?? []
  const names = fieldsOf(lines)
  /** @type {Warning[]} */
  const warnings = []
  const warn = (/** @type {string} */ kind, /** @type {number | undefined} */ index, /** @type {string} */ message) =>
    warnings.push(index === undefined ? { kind, message } : { kind, line: index + 1, message })

  // 1. 칸 — 버그 수정 지시는 할 것 대신 재현 · 기대를 쓴다
  const present = new Set(names)
  if (!present.has('할 것') && !present.has('재현')) warn('field-missing', undefined, '칸 없음: 할 것')
  for (const field of ['조건', '안 할 것']) if (!present.has(field)) warn('field-missing', undefined, `칸 없음: ${field}`)
  if (!names.some(isHandoffField)) warn('field-missing', undefined, '칸 없음: handoff 전 · 후')

  // 2. 멈춤 · 받은 뒤 줄
  const stopIndex = lines.findIndex((line) => /^\s*-\s*멈춤:/.test(line))
  const afterIndex = lines.findIndex((line) => /^\s*-\s*받은 뒤:/.test(line))
  if (stopIndex < 0) warn('stop-missing', undefined, '멈춤: 줄이 없음 — 기다릴 게 없으면 "멈춤: 없음"')
  if (afterIndex < 0) warn('after-missing', undefined, '받은 뒤: 줄이 없음')
  const others = lines.map((line, index) => ({ line, index })).filter(({ index }) => index !== stopIndex && index !== afterIndex)

  if (stopIndex >= 0) {
    const stopLine = lines[stopIndex] ?? ''
    if (/멈춤:\s*없음/.test(stopLine)) {
      // 3. 멈춤 없음인데 다른 줄에 기다림 말
      for (const { line, index } of others) {
        const found = line.match(WAIT_WORDS)
        if (found) warn('wait-without-stop', index, `기다림("${found[0]}")이 있는데 멈춤: 없음`)
      }
    } else {
      // 4. 멈춤 근거가 실제로 있는지
      const ground = stopLine.match(/근거:\s*(.+)$/)
      const problem = ground ? groundProblem((ground[1] ?? '').trim(), lines, stopIndex, { name: '레포', ...repo }) : '멈춤에 근거가 없음 — "— 근거: 요청 N줄 | D# | 설정 direct | 규칙 화면"'
      if (problem) warn('stop-ground', stopIndex, problem)
    }
  }

  // 5. 받은 뒤 ship.sh 옵션이 레포 설정과 맞는지
  const afterLine = afterIndex >= 0 ? lines[afterIndex] ?? '' : ''
  if (afterLine.includes('ship.sh') && repo.name) {
    const needs = needsDirectMerge(repo, options.ship)
    const has = afterLine.includes('--direct-merge')
    // "레포 설정대로" 는 디스패치 결과의 올리는 방식 줄에 맡긴 것 — 빠진 옵션으로 보지 않는다
    if (needs && !has && !afterLine.includes('레포 설정대로')) warn('ship-option', afterIndex, `${repo.name} 은 PR 없이 넘기는 레포 — 받은 뒤 ship.sh 에 --direct-merge 가 없음`)
    if (!needs && has) warn('ship-option', afterIndex, `${repo.name} 은 PR 로 올리는 레포 — --direct-merge 를 쓰지 않음`)
  }

  // 6. 브랜치 base = prBase
  const prBase = repo.prBase ?? repo.branch
  lines.forEach((line, index) => {
    const base = line.match(/\((\S+) 에서\)/)
    if (prBase && line.includes('브랜치') && base && base[1] !== prBase) warn('branch-base', index, `브랜치 base ${base[1]} ≠ prBase ${prBase}`)
  })

  // 7. 진행 상태 말(요청 · 결정 줄과 버림 이유는 빼고)
  for (const { line, index } of others) {
    const found = line.match(PROGRESS_WORDS)
    if (found && !/^\s*(요청|결정)/.test(line) && names[index] !== '버림') warn('progress-word', index, `진행 상태 말 "${found[0]}" — Checkpoint 에 쓴다`)
  }

  // 8. 적힌 경로(`a/b.ext` 모양만 · 파일 이름만은 건너뜀 · 새로 만들 파일 · ~ · / 로 시작하는 것은 건너뜀)
  lines.forEach((line, index) => {
    if (NEW_FILE_HINT.test(line)) return
    for (const hit of line.matchAll(/`([\w./-]+\/[\w.-]+\.\w+)(?::\d+)?`/g)) {
      const path = hit[1] ?? ''
      if (path.startsWith('~') || path.startsWith('/')) continue
      if (!pathExists(path, roots, options.repoFiles ?? null)) warn('path-missing', index, `경로 없음: ${path}`)
    }
  })

  // 9. 원본 대조
  if (typeof options.orig === 'string') warnings.push(...checkOrigin(lines, names, options.orig.split('\n')))

  // 10. 넘기기 말이 handoff 칸 밖(일을 시키는 칸)에
  lines.forEach((line, index) => {
    const name = names[index] ?? ''
    if (!WORK_FIELDS.has(name)) return
    const found = line.match(HANDOFF_WORDS)
    if (found) warn('handoff-scatter', index, `넘기기 말 "${found[0]}" 이 handoff 칸 밖(${name}) — handoff 전 · 후 칸에 모은다`)
  })

  // 11. 할 것과 안 할 것 충돌
  const banned = lines.flatMap((line, index) => {
    if (names[index] !== '안 할 것') return []
    const body = line.replace(CITE, '').replace(/^\s*-\s*(안 할 것:)?/, '')
    return body.split(/[·,]/).map((item) => item.replace(/\(.*?\)/g, '').trim()).filter((item) => item.length >= 3)
  })
  lines.forEach((line, index) => {
    if (names[index] !== '할 것') return
    for (const item of banned) if (line.includes(item)) warn('todo-conflict', index, `할 것에 안 할 것 "${item}" 이 나옴`)
  })
  // 12. 사람용 앞부분 빈 칸
  warnings.push(...(human ?? []))
  return { checked: true, warnings }
}

/** 레포 파일 목록(git ls-files) — git 이 아니거나 못 읽으면 null */
export const listRepoFiles = (/** @type {string} */ dir) => {
  try {
    return execFileSync('git', ['-C', dir, 'ls-files'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean)
  } catch {
    return null
  }
}

/** 종류별 수 — { 'stop-ground': 1, … } */
export const countKinds = (/** @type {Warning[]} */ warnings) => {
  /** @type {Record<string, number>} */
  const counts = {}
  for (const warning of warnings) counts[warning.kind] = (counts[warning.kind] ?? 0) + 1
  return counts
}
