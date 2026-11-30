#!/usr/bin/env node
/**
 * 끝난 일을 한 폴더로 묶어 보관한다 — archive/<원래 파일 이름>/
 *
 *   issue.md   이슈(있으면)
 *   plan.md    계획서(있으면) · plan.html 은 결정 콘솔이 있을 때만(정식, 또는 리뷰 뒤 결정을 덧붙인 경량)
 *   meta.json  { archivedAt, title, kind, from: { issue, plan, html } }
 *
 * archive/ 는 git 에 커밋한다(진행 중 계획서 plans/** 는 로컬 산출물이라 커밋하지 않는다).
 * 이슈의 plan: 과 계획서의 Issue: 는 새 위치로 고쳐 서로를 가리키게 한다.
 * 계획서 Issue: 에 이슈가 여럿이면(plan-bind.mjs issueLinksOf) 끝난 첫 이슈만 같이 묶고, 나머지는 issues/ 에 남기되 plan: 을 새 위치로 고친다
 * (끝난 것은 현황판 자동 보관이 따로 보관한다).
 * 현황판 [아카이브](server.mjs) · 30일 안전망(archive-plans.sh) · 예전 plans/archive·issues/archive 이전이 모두 이 함수를 쓴다.
 *
 * 사용: node scripts/board/archive.mjs <issues/…md | plans/…md> [--dry-run] [--no-commit]   보관한 것만 로컬 커밋(push 는 안 함)
 *       node scripts/board/archive.mjs --migrate [--dry-run]   예전 plans/archive/**·issues/archive/* 를 이 형태로 옮긴다
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync, statSync, rmSync } from 'node:fs'
import { join, dirname, basename, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { isMainModule } from '../lib/is-main.mjs'
import { hasStudioRepo, isSelfIssueRepo, STUDIO_REPO } from '../lib/athena-bug-issue.mjs'
import { loadConfig, paths } from '../lib/config.mjs'
import { gitEach, realRepoPath } from '../lib/git.mjs'
import { checkpointOf, issueLinksOf } from './plan-bind.mjs'
import { frontValue } from '../lib/front-value.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
export const ARCHIVE_DIR = 'archive'

const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16)
const exists = (rel) => Boolean(rel) && existsSync(join(ROOT, rel))
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

// 상대 경로를 정규화해 top(issues·plans) 폴더 안의 .md 일 때만 돌려준다 — plans/../ 같은 경로로 밖의 파일을 옮기지 않게
const inside = (rel, top) => {
  if (!rel) return ''
  const clean = normalize(rel)
  return clean.startsWith(`${top}${sep}`) && clean.endsWith('.md') && !clean.split(sep).includes('..') ? clean : ''
}
// 이슈 frontmatter 의 plan: · 계획서 Checkpoint 의 Issue: 에서 상대 경로를 뽑는다
const linkedPlanOf = (issueText) => inside(issueText.match(/^plan:\s*(\S+\.md)/m)?.[1] ?? '', 'plans')
// 이슈 plan: 이 이미 보관한 계획서(archive/<폴더>/plan.md)를 가리키면 그 경로
const archivedPlanOf = (issueText) => {
  const rel = inside(issueText.match(/^plan:\s*(\S+\.md)/m)?.[1] ?? '', ARCHIVE_DIR)
  return rel && basename(rel) === 'plan.md' && exists(rel) ? rel : ''
}
const ISSUE_LINE = /^(-\s*Issue:\s*)(.*)$/m
const linkedIssuesOf = (planText) => issueLinksOf(planText.match(ISSUE_LINE)?.[2] ?? '').map((rel) => inside(rel, 'issues')).filter(Boolean)
// 같이 보관한 계획서의 Issue: 줄 — 목록에 그 이슈가 있으면 그 경로만 보관 자리로 바꾸고,
// 목록에 없는 이슈(작업 중 발견)면 묶인 이슈를 지우지 않게 그대로 둔다. 목록이 비었으면(없음 · 옛 형식) 같이 보관한 이슈 자리를 적는다
const issueLineAfter = (head, value, issue, archived) => {
  const links = issueLinksOf(value)
  if (links.includes(issue)) return `${head}${value.replace(issue, archived)}`
  return links.length ? `${head}${value}` : `${head}${archived}`
}
const issueDone =(issueText) => /^status:\s*(done|wontfix)\b/m.test(issueText)
const planDone = (planText) => /^-\s*Status:\s*\**done\b/m.test(planText)
const titleOf = (issueText, planText) =>
  issueText.match(/^title:\s*"?(.+?)"?\s*$/m)?.[1] || planText.match(/^#\s+(.+)$/m)?.[1] || ''

// 같은 이름 폴더가 있으면 덮지 않고 -2, -3 … 을 붙인다
const freeDir = (name) => {
  let dir = join(ARCHIVE_DIR, name)
  for (let count = 2; exists(dir); count += 1) dir = join(ARCHIVE_DIR, `${name}-${count}`)
  return dir
}

/**
 * id 는 issues/… 또는 plans/… 의 .md (예전 plans/archive·issues/archive 도 받는다).
 * 연결된 짝(이슈 ↔ 계획서)을 찾아 같이 옮긴다. 반환: { dir, moved: [상대 경로…] } 또는 { error }
 */
export const archiveBundle = (rawId, { dryRun = false } = {}) => {
  let id = rawId
  const clean = inside(id, 'issues') || inside(id, 'plans')
  if (!clean || !exists(clean) || basename(clean) === 'README.md') return { error: `보관할 파일을 찾지 못했어요: ${id}` }
  id = clean
  const isIssue = id.startsWith(`issues${sep}`)
  let issue = isIssue ? id : ''
  let plan = isIssue ? '' : id
  if (isIssue) {
    const candidate = linkedPlanOf(read(issue))
    // 이슈를 보관할 때, 연결 계획서가 아직 끝나지 않았으면 두고 간다(정식 계획서는 여러 이슈를 묶기도 한다)
    if (exists(candidate) && planDone(read(candidate))) plan = candidate
  } else {
    // 계획서만 보관할 때, Issue: 의 이슈 중 끝난 첫 이슈만 같이 묶는다 — 열린 이슈는 두고 간다(이슈 카드가 따로 끝나야 한다)
    issue = linkedIssuesOf(read(plan)).find((candidate) => exists(candidate) && issueDone(read(candidate))) ?? ''
  }
  // 남겨 두는 짝 — 계획서를 옮기면 그 계획서 Issue: 의 다른 이슈(issues/ 에 남는 것)의 plan: 을 새 위치로 고친다
  const leftIssues = plan ? linkedIssuesOf(read(plan)).filter((candidate) => candidate !== issue && exists(candidate)) : []
  const html = plan && exists(plan.replace(/\.md$/, '.html')) ? plan.replace(/\.md$/, '.html') : ''
  let issueText = issue ? read(issue) : ''
  let planText = plan ? read(plan) : ''
  const dir = freeDir(basename(isIssue ? issue : plan, '.md'))
  const target = { issue: issue && join(dir, 'issue.md'), plan: plan && join(dir, 'plan.md'), html: html && join(dir, 'plan.html') }
  if (dryRun) return { dir, moved: Object.values(target).filter(Boolean), leftIssues, dryRun: true }

  // 서로 가리키는 경로를 새 위치로
  if (issue && plan) {
    issueText = issueText.replace(/^plan:.*$/m, `plan: ${target.plan}`)
    planText = planText.replace(ISSUE_LINE, (line, head, value) => issueLineAfter(head, value, issue, target.issue))
  }
  mkdirSync(join(ROOT, dir), { recursive: true })
  // 경로를 고친 내용을 새 위치에 쓰고 원본은 지운다(내용이 같으니 옮긴 것과 같다)
  if (issue) { writeFileSync(join(ROOT, target.issue), issueText); rmSync(join(ROOT, issue)) }
  if (plan) { writeFileSync(join(ROOT, target.plan), planText); rmSync(join(ROOT, plan)) }
  if (html) renameSync(join(ROOT, html), join(ROOT, target.html))
  // 남겨 둔 이슈가 옮긴 계획서를 가리키면 새 위치로 고친다
  const retargeted = leftIssues.filter((leftIssue) => {
    const text = read(leftIssue)
    if (inside(text.match(/^plan:\s*(\S+\.md)/m)?.[1] ?? '', 'plans') !== plan) return false
    writeFileSync(join(ROOT, leftIssue), text.replace(/^plan:.*$/m, `plan: ${target.plan}`))
    return true
  })
  // 이슈만 보관할 때 — plan: 이 이미 보관한 계획서(archive/…/plan.md)면 그 계획서 Issue: 의 이 이슈 경로도 새 자리로(지운 issues/ 경로가 남지 않게)
  const archivedPlan = issue && !plan ? archivedPlanOf(issueText) : ''
  let retargetedPlan = ''
  if (archivedPlan) {
    const text = read(archivedPlan)
    const next = text.replace(ISSUE_LINE, (line, head, value) => issueLinksOf(value).includes(issue) ? `${head}${value.replace(issue, () => target.issue)}` : line)
    if (next !== text) {
      writeFileSync(join(ROOT, archivedPlan), next)
      retargetedPlan = archivedPlan
    }
  }
  const meta = { archivedAt: stamp(), title: titleOf(issueText, planText), kind: issue ? 'issue' : 'plan', from: { issue: issue || null, plan: plan || null, html: html || null } }
  writeFileSync(join(ROOT, dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`)
  return { dir, title: meta.title, paths: [dir, issue, plan, html, ...retargeted, retargetedPlan].filter(Boolean), moved: [issue && `${issue} → ${target.issue}`, plan && `${plan} → ${target.plan}`, html && `${html} → ${target.html}`, ...retargeted.map((leftIssue) => `${leftIssue} 의 plan: → ${target.plan} (이슈는 남김)`), retargetedPlan && `${retargetedPlan} 의 Issue: → ${target.issue}`].filter(Boolean) }
}

/**
 * 보관한 것만 로컬 커밋한다 — 옮긴 경로만 지정하므로 다른 세션이 스테이징해 둔 변경은 섞이지 않는다.
 * push 는 하지 않는다(아테나가 맡는다). 반환: { sha } 또는 { error }
 */
export const commitArchive = (results) => {
  const done = results.filter((result) => result.dir && !result.error && !result.dryRun)
  if (!done.length) return { skipped: true }
  try {
    // 원래 자리(이슈)는 추적 중이면 삭제로, plans/** 는 gitignore 라 무시된다.
    // archive/ 는 팩 링크일 수 있다 — 경로를 실제 레포(코어·팩)별로 나눠 각자 커밋한다(lib/git.mjs)
    const sources = done.flatMap((result) => result.paths.slice(1))
    const tracked = new Set(sources.length ? execFileSync('git', ['-C', ROOT, 'ls-files', '--', ...sources], { encoding: 'utf8' }).split('\n').filter(Boolean) : [])
    const all = [...new Set(done.flatMap((result) => [result.dir, ...result.paths.slice(1).filter((path) => tracked.has(path))]))]
    // 팩이 git 레포가 아니면(로컬만 — 사용자 결정 2026-10-17) archive/ 의 실제 자리가 바깥 레포가 무시하는 packs/ 안이다 — 커밋하지 않고 로컬에만 둔다
    const ignored = (path) => {
      let found
      try { found = realRepoPath(ROOT, path) } catch { return true }   // 어느 git 레포에도 없다(바깥에 둔 로컬 팩) — 로컬에만
      try { execFileSync('git', ['-C', found.top, 'check-ignore', '-q', '--', found.rel], { stdio: 'ignore' }); return true } catch { return false }
    }
    const local = all.filter(ignored)
    // 커밋할 경로 — 가져온 paths()(본체 자리)와 이름이 겹치지 않게(겹치면 아래 backupHint 가 늘 실패해 커밋을 못 했다)
    const toCommit = all.filter((path) => !local.includes(path))
    // 백업 안내 — 여러 팩 구조면 작업 기록까지 담는 backup --with-work(옛 pack backup 은 거부된다)
    const backupHint = paths(ROOT).mode === 'packs' ? 'bin/athena pack backup --with-work' : 'bin/athena pack backup'
    const note = local.length ? `팩이 git 레포가 아니라 로컬에만 보관했다 — 백업은 ${backupHint}` : ''
    if (!toCommit.length) return { skipped: true, note }
    const title = done.length === 1 ? done[0].title || done[0].dir : `${done.length}건`
    gitEach(ROOT, toCommit, ['add', '-A', '--', '{paths}'])
    gitEach(ROOT, toCommit, ['commit', '-q', '-m', `docs: 아카이브 — ${title}`, '--', '{paths}'])
    return { sha: gitEach(ROOT, toCommit, ['rev-parse', '--short', 'HEAD']).map((repo) => repo.out).join(','), note }
  } catch (error) {
    return { error: String(error.stderr || error.message).trim().split('\n').slice(-2).join(' ') }
  }
}

// ── 히스토리(현황판) ─────────────────────────────────────────────────────
const section = (text, heading) => text.match(new RegExp(`^#{2,3}\\s*${heading}[^\\n]*\\n([\\s\\S]*?)(?=^#{1,3} |$(?![\\s\\S]))`, 'm'))?.[1].trim() ?? ''
const front = (text) =>
  Object.fromEntries(
    (text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '')
      .split('\n')
      .map((line) => line.match(/^([\w-]+):\s*(.*)$/))
      .filter(Boolean)
      .map((match) => [match[1], frontValue(match[2])]),
  )
const plainLine = (value) => value.replace(/\*\*/g, '').replace(/`/g, '').trim()

// 레포 이름 하나로 맞춘다 — 이슈 repo: 는 그대로, 계획서는 Agent:(에이전트 이름)나 파일 이름에서 설정(scripts/lib/config.mjs)으로 찾는다
// 표기는 이슈 repo: 와 같다(<레포> · 모노레포 <레포>/<앱> · <레포>/packages · 아테나 자체)
// 아테나 자체 보관 키 — 팩에 코어 레포가 있으면 athena-studio 하나로(옛 athena · hermes 이슈도), 없으면 이름 변경 뒤에도 hermes
const SELF_KEY = (() => { try { return hasStudioRepo(loadConfig(ROOT)) ? STUDIO_REPO : 'hermes' } catch { return 'hermes' } })()
const issueRepoKey = (repo) => (SELF_KEY === STUDIO_REPO && isSelfIssueRepo(repo) ? STUDIO_REPO : repo)
const REPO_OF_AGENT = (() => {
  const map = new Map([['아테나', SELF_KEY], ['헤르메스', SELF_KEY], ['athena', SELF_KEY], ['hermes', SELF_KEY]])
  try {
    const config = loadConfig(ROOT)
    for (const repo of config.repos ?? []) {
      for (const agent of repo.agents ?? []) map.set(agent, repo.name)
      if (repo.packagesAgent) map.set(repo.packagesAgent, `${repo.name}/packages`)
      for (const [app, info] of Object.entries(repo.apps ?? {})) if (info.agent) map.set(info.agent, `${repo.name}/${app}`)
    }
  } catch (error) {
    // config 를 못 읽으면 아테나 이름만 맞춘다
  }
  return map
})()
const repoOfPlan = (agentField, dirName, workRef) => {
  // Agent: 의 첫 낱말(괄호·공백 앞) — "(아테나 직접 …)" 처럼 괄호로 시작하면 괄호 안 첫 낱말
  const word = agentField.replace(/^\(/, '').split(/[\s(—·+]/)[0]
  if (REPO_OF_AGENT.has(word)) return REPO_OF_AGENT.get(word)
  // 파일 이름 YYYYMMDD-<에이전트|hermes|아테나>-…
  const fromName = dirName.replace(/^\d{8}-/, '')
  for (const [agent, repo] of REPO_OF_AGENT) if (fromName.startsWith(`${agent}-`)) return repo
  // Work ref 가 athena 체크아웃이면 아테나 자체 작업
  if (/^(?:athena|hermes)\b/.test(workRef)) return SELF_KEY
  return ''
}

// 보관 폴더 → 처음 커밋한 사람. git log 한 번으로 전부 뽑는다(폴더마다 부르지 않게)
const archiveAuthors = () => {
  const authors = new Map()
  try {
    // archive/ 가 팩 링크면 팩 레포에서 조회한다
    const { top, rel } = realRepoPath(ROOT, ARCHIVE_DIR)
    const out = execFileSync('git', ['-C', top, '-c', 'core.quotepath=off', 'log', '--diff-filter=A', '--format=%x00%an', '--name-only', '--', `${rel}/*/meta.json`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    // 최신 커밋부터 나오므로 뒤에 나온(더 오래된) 값으로 덮어 처음 커밋한 사람을 남긴다
    for (const block of out.split('\0').filter(Boolean)) {
      const [author, ...files] = block.split('\n').filter(Boolean)
      for (const file of files) authors.set(file.slice(rel.length + 1).split('/')[0], author)
    }
  } catch {}
  return authors
}
const localUser = () => {
  try {
    return execFileSync('git', ['-C', ROOT, 'config', 'user.name'], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

export const listHistory = () => {
  const base = join(ROOT, ARCHIVE_DIR)
  if (!existsSync(base)) return []
  const authors = archiveAuthors()
  const me = localUser()
  return readdirSync(base)
    .filter((name) => statSync(join(base, name)).isDirectory())
    .map((name) => {
      const dir = join(ARCHIVE_DIR, name)
      const meta = exists(join(dir, 'meta.json')) ? JSON.parse(read(join(dir, 'meta.json'))) : {}
      const issueText = exists(join(dir, 'issue.md')) ? read(join(dir, 'issue.md')) : ''
      const planText = exists(join(dir, 'plan.md')) ? read(join(dir, 'plan.md')) : ''
      const issueMeta = front(issueText)
      const checkpoint = checkpointOf(planText)
      const agent = plainLine(checkpoint.match(/^-\s*Agent:\s*(.+)$/m)?.[1] ?? '')
      const commits = section(planText, 'Commits').split('\n').filter((line) => /^-\s+\d{4}-\d{2}-\d{2}/.test(line)).map((line) => plainLine(line.replace(/^-\s+/, '')))
      // 요약 — 이슈는 본문 첫 문단, 계획서는 '## 지시'(요청한 것) 첫 줄, 없으면 제목만
      const issueLead = issueText.replace(/^---[\s\S]*?---\s*/, '').split('\n').find((line) => line.trim() && !line.startsWith('#')) ?? ''
      const request = section(planText, '지시').split('\n').map((line) => line.replace(/^>\s?/, '').trim()).find((line) => line && !line.startsWith('(')) ?? ''
      const summary = plainLine(issueText ? issueLead : request)
      return {
        dir,
        archivedAt: meta.archivedAt || '',
        title: meta.title || issueMeta.title || planText.match(/^#\s+(.+)$/m)?.[1] || name,
        kind: issueText ? 'issue' : 'plan',
        repo: issueRepoKey(issueMeta.repo) || repoOfPlan(agent, name, plainLine(checkpoint.match(/^-\s*Work ref:\s*(.+)$/m)?.[1] ?? '')),
        issueKind: issueMeta.kind || '',
        severity: issueMeta.severity || '',
        status: issueMeta.status || plainLine(checkpoint.match(/^-\s*Status:\s*(.+)$/m)?.[1] ?? ''),
        fix: issueMeta.fix || '',
        pr: issueMeta.pr || '',
        // 작업자 — 계획서 Owner: → 이슈 owner: → 보관 커밋 작성자 → (아직 커밋 전이면) 이 워크스페이스 사용자
        owner: plainLine(checkpoint.match(/^-\s*Owner:\s*(.+)$/m)?.[1] ?? '') || issueMeta.owner || authors.get(name) || me,
        planType: planText ? (meta.from?.plan?.split('/')[1] === 'archive' ? meta.from.plan.split('/')[2] : meta.from?.plan?.split('/')[1]) || '' : '',
        commits,
        summary,
        // 이 일을 맡긴 아테나 pane(앱의 아테나 pane [상세] — 오늘 끝난 일)
        leadPane: plainLine(checkpoint.match(/^-\s*Lead pane:\s*(.+)$/m)?.[1] ?? '') || (exists(join(dir, 'plan.html')) ? read(join(dir, 'plan.html')).match(/"(?:leadPane|hermesPane)":\s*"([^"]*)"/)?.[1] ?? '' : ''),
        files: { issue: issueText ? join(dir, 'issue.md') : null, plan: planText ? join(dir, 'plan.md') : null, html: exists(join(dir, 'plan.html')) ? join(dir, 'plan.html') : null },
      }
    })
    .sort((left, right) => (right.archivedAt || right.dir).localeCompare(left.archivedAt || left.dir))
}

export const readHistoryItem = (dir) => {
  const path = join(ROOT, dir)
  if (!path.startsWith(join(ROOT, ARCHIVE_DIR) + '/') || !existsSync(path)) return null
  const pick = (file) => (existsSync(join(path, file)) ? readFileSync(join(path, file), 'utf8') : null)
  return { dir, issue: pick('issue.md'), plan: pick('plan.md'), html: existsSync(join(path, 'plan.html')), meta: pick('meta.json') ? JSON.parse(pick('meta.json')) : null }
}

// ── 예전 형식 이전 ──────────────────────────────────────────────────────
const walk = (rel) => {
  const abs = join(ROOT, rel)
  if (!existsSync(abs)) return []
  return readdirSync(abs).flatMap((name) => {
    const child = join(rel, name)
    return statSync(join(ROOT, child)).isDirectory() ? walk(child) : [child]
  })
}
export const migrateOld = ({ dryRun = false } = {}) => {
  const results = []
  const claimed = new Set()
  // 이슈 먼저 — 연결된 계획서를 같이 가져간다(미리 보기에서도 두 번 잡지 않게 기억한다)
  for (const issue of walk('issues/archive').filter((path) => path.endsWith('.md'))) {
    const plan = linkedPlanOf(read(issue))
    if (plan) claimed.add(plan)
    results.push(archiveBundle(issue, { dryRun }))
  }
  for (const plan of walk('plans/archive').filter((path) => path.endsWith('.md'))) if (exists(plan) && !claimed.has(plan)) results.push(archiveBundle(plan, { dryRun }))
  return results
}

// CLI
if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2)
  const dryRun = args.includes('--dry-run')
  const results = args.includes('--migrate') ? migrateOld({ dryRun }) : args.filter((arg) => !arg.startsWith('--')).map((id) => archiveBundle(id, { dryRun }))
  if (!results.length) { console.error('사용: node scripts/board/archive.mjs <issues/…md | plans/…md> [--dry-run] | --migrate [--dry-run]'); process.exit(2) }
  let failed = 0
  if (!dryRun && !args.includes('--no-commit')) {
    const committed = commitArchive(results)
    if (committed.sha) console.log(`커밋 ${committed.sha} (push 는 하지 않음)`)
    if (committed.note) console.log(`ℹ️ ${committed.note}`)
    if (committed.error) console.error(`⚠️ 커밋하지 못했어요: ${committed.error}`)
  }
  for (const result of results) {
    if (result.error) { failed += 1; console.error(`✖ ${result.error}`); continue }
    console.log(`${dryRun ? '(미리 보기) ' : ''}✔ ${result.dir}`)
    for (const line of result.moved) console.log(`    ${line}`)
  }
  process.exit(failed ? 1 : 0)
}
