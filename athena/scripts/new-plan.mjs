#!/usr/bin/env node
/**
 * 경량 계획서를 만든다 — 모든 작업은 계획서 하나에 묶인다(AGENTS.md 5절).
 *
 *   node scripts/new-plan.mjs --agent <에이전트> --summary "<한 줄 요약>" [--said "<사용자 말 원문>"] [--issue issues/…md] [--prompt-file <파일>] [--status in_progress] [--no-pane-name]
 *   --said : 사용자 말 원문 — 맨 위 '## 요청 원문' 에 옮긴 범위 · 이해한 한 줄과 나란히 둔다(결정 D4 · D5). 없으면 자리표시자 — 아테나 pane 에서 띄울 때 delegate.sh 가 막는다
 *   → 만든 계획서 경로를 한 줄 출력 (plans/task/YYYYMMDD-<에이전트>-<요약>.md)
 *   아테나 pane 에서 부르면 그 pane 이름을 '<레포> · <요약 앞 30자>'(레포는 --agent 가 맡은 레포 · 모르면 요약만)로 바꾼다(에이전트 pane · 화면 밖은 안 함 — lib/screen.mjs nameLeadPane).
 *   --no-pane-name : 바꾸지 않는다 — 현황판 서버처럼 부른 pane 이 그 작업을 맡지 않을 때
 *
 * 정식 계획서(md + html 결정 콘솔 — scripts/plan-html.mjs)는 새 기능·여러 레포·API·구조 변경용이다(docs/plan-template.md).
 * 이 스크립트는 문구 수정·버그 하나·확인·조사·직접 부른 에이전트 작업용 경량판(docs/plan-template-light.md)만 만든다.
 * 경량판은 사용자의 지시가 곧 승인이라 결정 콘솔이 없다.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { nameLeadPane } from './lib/screen.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const option = (name) => {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 ? argv[index + 1] ?? '' : ''
}

const agent = option('agent')
const summary = option('summary').trim()
const issue = option('issue')
const said = option('said').trim()
const promptFile = option('prompt-file')
const status = option('status') || 'in_progress'
if (!summary) {
  console.error('사용: node scripts/new-plan.mjs --agent <에이전트> --summary "<한 줄 요약>" [--issue issues/…md] [--prompt-file <파일>]')
  process.exit(2)
}

// 작업자(사람) — 현황판 카드에 👤 로 뜬다
const owner = (() => {
  try {
    return execFileSync('git', ['-C', ROOT, 'config', 'user.name'], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
})()

const now = new Date()
const stamp = now.toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' })
const day = stamp.slice(0, 10).replace(/-/g, '')
// 파일명: 한글·영문·숫자만 남기고 짧게
const slug = summary
  .normalize('NFC')
  .replace(/[^\p{L}\p{N}]+/gu, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 40)
const dir = join(ROOT, 'plans/task')
mkdirSync(dir, { recursive: true })
const nameOf = (count) => join(dir, `${day}-${agent || 'athena'}-${slug}${count > 1 ? `-${count}` : ''}.md`)

const prompt = promptFile && existsSync(promptFile) ? readFileSync(promptFile, 'utf8').trim() : ''
const template = readFileSync(join(ROOT, 'docs/plan-template-light.md'), 'utf8')
const body = template
  .slice(template.indexOf('<!-- BEGIN:template -->') + '<!-- BEGIN:template -->'.length, template.indexOf('<!-- END:template -->'))
  .trim()
  // 값은 함수로 넘긴다 — 글자로 넘기면 지시문 · 제목의 $` · $' · $& · $$ 를 바꾸기 패턴으로 풀어 템플릿 앞뒤가 통째로 끼어 든다
  .replaceAll('{{title}}', () => summary)
  .replaceAll('{{updated}}', () => `${stamp.slice(0, 16)} / ${agent ? `아테나 → ${agent}` : '아테나'}`)
  .replaceAll('{{status}}', () => status)
  .replaceAll('{{owner}}', () => owner || '(모름)')
  .replaceAll('{{agent}}', () => agent || '(정해지지 않음)')
  .replaceAll('{{said}}', () => (said ? `"${said.replace(/\s+/g, ' ')}"` : "(원문 따로 없음 — 아테나가 사용자 말 그대로를 적는다)"))
  .replaceAll('{{issue}}', () => issue || '없음')
  .replaceAll('{{prompt}}', () => (prompt ? prompt.split('\n').map((line) => `> ${line}`).join('\n') : '> (지시문 없음 — pane 에서 대화로 지시)'))

// 없을 때만 만든다(wx) — 같은 이름으로 동시에 만들어도 서로 덮지 않고 다음 번호로 간다
let file = ''
for (let count = 1; !file; count += 1) {
  try {
    writeFileSync(nameOf(count), body.normalize('NFC') + '\n', { flag: 'wx' })
    file = nameOf(count)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}
// 출력은 경로 한 줄뿐이다(delegate.sh 가 받는다) — 이름 바꾸기는 아무것도 찍지 않는다
if (!argv.includes('--no-pane-name')) nameLeadPane(summary, { agents: agent ? [agent] : [] })
console.log(file.replace(ROOT + '/', ''))
