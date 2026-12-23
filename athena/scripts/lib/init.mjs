// athena init · scaffold — 새 회사 첫 실행(/setup)의 기계적인 부분. 판단이 필요한 내용 채우기는 /setup 스킬(Claude)이 한다.
//   scanRepos   reposRoot 아래(기본 3단계 깊이) git 레포를 훑어 이름·기준 브랜치·작업 base·종류(single·monorepo·packages)·층(fe·be)·언어·앱을 추정(읽기 전용, fetch 없음)
//   initPack    고른 레포로 빈 팩(pack.json · ROUTING.md · 폴더)과 athena.config.json 을 만든다
//   scaffold    pack.json 의 레포마다 에이전트 프로필 · 지식 뼈대(rules·structure·gotchas·judgment) · 검증 스크립트를 템플릿으로 만든다(있는 파일은 건드리지 않는다)
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { paths } from './config.mjs'
import { isProtectedHomeDir } from './fs.mjs'
import { DEFAULT_AGENT_LIGHT_MODEL } from './models.mjs'
import { listRuleDocs, ruleDocList } from './rule-docs.mjs'
import { repoRows, verifyLine } from './pack-routing.mjs'

const git = (dir, args) => {
  try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' }
}
const readJson = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null } }
const isDir = (path) => { try { return statSync(path).isDirectory() } catch { return false } }

const BRANCH_ORDER = ['prd', 'production', 'prod', 'main', 'master']
const BASE_ORDER = ['dev', 'develop', 'development', 'main', 'master']
const pick = (order, names) => order.find((name) => names.includes(name)) ?? ''

// 레포 하나를 읽어 추정한다 — 추정은 /setup 이 사용자에게 확인받는다
export const inspectRepo = (dir) => {
  const name = basename(dir)
  const remote = git(dir, ['for-each-ref', '--format=%(refname:strip=3)', 'refs/remotes/origin']).split('\n').filter((ref) => ref && ref !== 'HEAD')
  const local = git(dir, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(Boolean)
  const branches = remote.length ? remote : local
  const pkg = readJson(join(dir, 'package.json')) ?? {}
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  const python = existsSync(join(dir, 'pyproject.toml'))
  const pyText = python ? readFileSync(join(dir, 'pyproject.toml'), 'utf8') : ''
  const appsDir = join(dir, 'apps')
  const apps = isDir(appsDir) ? readdirSync(appsDir).filter((app) => existsSync(join(appsDir, app, 'package.json'))).sort() : []
  const workspace = existsSync(join(dir, 'pnpm-workspace.yaml')) || existsSync(join(dir, 'turbo.json')) || Array.isArray(pkg.workspaces) || Boolean(pkg.workspaces?.packages)
  let kind = 'single'
  if (workspace && apps.length) kind = 'monorepo'
  else if (workspace && existsSync(join(dir, '.changeset'))) kind = 'packages'
  const backend = existsSync(join(dir, 'nest-cli.json')) || Boolean(deps['@nestjs/core']) || Boolean(deps.express && !deps.react) || /fastapi|django|flask/i.test(pyText)
  const mobile = Boolean(deps['react-native'] || deps.expo)
  // 설정값 그대로(insteadOf 로 바꿔 쓰기 전) — 조직 이름을 읽는다
  const origin = git(dir, ['config', '--get', 'remote.origin.url'])
  const org = origin.match(/github\.com[:/]([^/]+)\//)?.[1] ?? ''
  const prBase = pick(BASE_ORDER, branches) || branches[0] || ''
  // 모노레포 — 레포 기준은 작업 base(공통 packages/* 가 따라간다), 앱마다 prd-<앱>·<앱 이름>-prd 같은 운영 브랜치가 있으면 앱 기준으로
  const appBranch = (app) => {
    const short = app.replace(/-(web|app)$/, '')
    return [`prd-${short}`, `prd-${app}`, `${short}-prd`, `production-${short}`].find((name) => branches.includes(name)) ?? (pick(BRANCH_ORDER, branches) || prBase)
  }
  const appDir = ['app', 'src', 'pages'].find((sub) => isDir(join(dir, sub))) ?? ''
  // 레포 규칙 문서 첫 목록 — 못 찾으면 비워 둔다(세션에 실을 때 다시 찾는다 · 뒤로는 /sync 가 갱신 제안)
  const ruleDocs = listRuleDocs(dir, { dirs: ['', ...(appDir ? [appDir] : []), ...apps.map((app) => `apps/${app}`)] })
  return {
    name,
    ruleDocs: ruleDocs ? ruleDocList(ruleDocs) : [],
    // git 주소 — 팩에 적어 두면 다른 컴퓨터에서 폴더 이름이 달라도 이 주소로 레포를 찾는다(https 주소의 사용자 · 토큰은 뗀다)
    remote: origin.replace(/^(https?:\/\/)[^/@]+@/i, '$1'),
    branch: kind === 'monorepo' ? prBase : (pick(BRANCH_ORDER, branches) || branches[0] || ''),
    prBase,
    appBranches: Object.fromEntries(apps.map((app) => [app, appBranch(app)])),
    kind,
    layer: backend ? 'be' : 'fe',
    lang: python ? 'python' : (existsSync(join(dir, 'package.json')) ? 'node' : 'unknown'),
    mobile,
    apps,
    appDir,
    org,
    branches: branches.slice(0, 30),
  }
}

// reposRoot 아래를 depth 단계까지 내려가며 git 레포를 찾는다(회사·팀 폴더로 묶어 둔 경우). 레포를 찾으면 그 안으로는 더 내려가지 않는다.
// 숨김 폴더·node_modules·아테나 자신·홈 바로 아래 맥 보호 폴더(fs.mjs PROTECTED_HOME_DIRS — 열면 접근 허락 창이 뜬다)는 건너뛴다. 같은 레포의 워크트리(.git 이 파일)는 원래 레포와 하나로 친다.
// 이름(=팩 레포 이름)은 폴더 이름 — 겹치면 위 폴더 이름을 붙여 가른다. path 는 reposRoot 기준 상대 경로(이름과 다르면 설정 repoPaths 로 남긴다)
export const scanRepos = (root, athenaRoot, depth = 3) => {
  const base = resolve(athenaRoot, root)
  const self = realpathSync(athenaRoot)
  const found = []
  const walk = (dir, level) => {
    let names = []
    try { names = readdirSync(dir) } catch { return }
    for (const name of names.sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue
      const path = join(dir, name)
      if (isProtectedHomeDir(path) || !isDir(path)) continue
      let real = ''
      try { real = realpathSync(path) } catch { continue }
      if (real === self || real.startsWith(self + '/')) continue
      if (existsSync(join(path, '.git'))) {
        const common = git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
        found.push({ path, common: common ? realpathSync(common) : real, worktree: !isDir(join(path, '.git')) })
        continue
      }
      if (level < depth) walk(path, level + 1)
    }
  }
  walk(base, 1)
  // 같은 레포(같은 git common dir) — 원래 체크아웃(.git 이 폴더)을 남긴다
  const byCommon = new Map()
  for (const entry of found) {
    const kept = byCommon.get(entry.common)
    if (!kept || (kept.worktree && !entry.worktree)) byCommon.set(entry.common, entry)
  }
  const repos = [...byCommon.values()].map((entry) => ({ ...inspectRepo(entry.path), path: relative(base, entry.path) }))
  const counts = repos.reduce((map, repo) => map.set(repo.name, (map.get(repo.name) ?? 0) + 1), new Map())
  for (const repo of repos) {
    if (counts.get(repo.name) > 1) repo.name = `${basename(dirname(repo.path)) || 'root'}-${repo.name}`
  }
  return repos
}

// 기본 에이전트 이름 — 레포(또는 앱) 이름 + -fe/-be. /setup 이 사용자에게 바꿀 기회를 준다
export const defaultAgents = (repo) => {
  const role = repo.layer === 'be' ? 'be' : 'fe'
  if (repo.kind === 'monorepo') {
    return {
      apps: Object.fromEntries(repo.apps.map((app) => [app, { agent: `${app.replace(/-(web|app)$/, '')}-fe`, branch: repo.appBranches?.[app] ?? repo.branch, prBase: repo.prBase }])),
      packagesAgent: `${repo.name}-packages-fe`,
    }
  }
  return { agents: [repo.mobile ? `${repo.name}-app` : `${repo.name}-${role}`] }
}

// 레포와 상관없는 역할 에이전트 — 팩마다 기본으로(2026-12-07 결정 D5 · tech 는 2026-12-08 · design 은 2026-12-09 사용자 선택). 프로필 템플릿 docs/templates/pack/role-<역할>.md
export const ROLES = ['pm', 'strategy', 'growth', 'legal', 'tech', 'design']
const ROLES_BEFORE_TECH = ['pm', 'strategy', 'growth', 'legal']
const ROLE_LABEL = {
  pm: '무엇을 만들지 · 지금 만들어도 되는지 · 수요 근거 · 최소판 범위 · 첫 계획서 초안',
  strategy: '사업이 될지 · 경쟁 · 시장 크기 · 가격 · 방향 바꾸기 · 접을 조건 · 반론',
  growth: '첫 사용자 모으기 · 고객 말 · 지표 · 실험 설계 · 메시지 · 채널',
  legal: '개인정보 처리방침 · 약관 · 수신 동의 · 수집 항목(초안 — 법률 자문 아님)',
  tech: '만들 수 있는지 · 외부 API · 비용 · 기간 · 팀 기존 스택 재사용 · 나중에 못 바꾸는 설계(레포는 읽기만)',
  design: '화면설계서 검토 · 상황별 UI/UX 판단 · 근거 있는 반론 · 디자인 QA · 출시 뒤 지표(제품 코드 · 화면설계서는 고치지 않음)',
}
export const ROLE_HEAD = '## 역할 에이전트'
// ROUTING 역할 절 — 레포가 없어도 일한다. 사용자가 그 pane 에서 직접 논의하고 아테나는 띄우고 조율만 한다
/** @param {string[]} roles */
export const roleSection = (roles) => `${ROLE_HEAD}

레포와 상관없이 사업 아이템을 다루는 시니어 역할. 사용자가 그 역할 pane 에서 직접 논의한다 — 아테나는 pane 을 띄우고 조율만 한다(코드를 고치지 않는다).
역할끼리는 넘김 파일 \`docs/knowledge/items/<아이템>/send/<받는 역할>.md\` 로 직접 넘긴다(같은 아이템 칸에 받는 역할 pane 이 없으면 띄운다).
아이템마다 맥락 문서 하나를 같이 쓴다 — \`docs/knowledge/items/<아이템>/context.md\`(템플릿 \`docs/templates/pack/item-context.md\`).

| 에이전트 | 맡는 것 |
|---|---|
${roles.map((role) => `| ${role} | ${ROLE_LABEL[/** @type {keyof typeof ROLE_LABEL} */ (role)] ?? '확인 필요'} |`).join('\n')}
`

// 레포 줄 모양은 pack-routing.mjs 한 곳 — 뒤에 더하고 빼는 레포(repo add · remove)도 같은 줄을 쓴다
const routingDoc = (company, repos, roles = ROLES) => {
  const rows = repos.flatMap(repoRows)
  return `# ${company} 팩 — 담당 레포·에이전트·라우팅

> 팩의 라우팅 정본. 코어 문서는 회사 레포를 모르고 이 문서를 가리킨다(\`pack/ROUTING.md\`). 기계 정본은 \`pack.json\`.
> \`athena init\` 이 만든 뼈대 — "확인 필요" 는 /setup 이 레포 코드를 읽고 채운다.

## 1. 담당 레포와 기준 브랜치

| 레포 | 에이전트 | 담당 범위 | 기준 브랜치 |
|---|---|---|---|
${rows.join('\n')}

## 2. 어느 레포인지 고르기
- 확인 필요 — 요청에 어떤 말(서비스 이름·화면·도메인)이 나오면 어느 레포인지. 같은 말이 여러 레포를 가리키면 반드시 되묻는다

## 3. 에이전트
레포 담당 에이전트는 위 표. 프로필은 팩 \`agents/<이름>.md\`(코어 \`.claude/agents/\` 에 링크).

## 4. 검증 스크립트

\`\`\`bash
${repos.map(verifyLine).join('\n')}
\`\`\`

## 5. 회사 스킬

| 명령 | 용도 |
|------|------|
| (없음) | 회사 전용 스킬은 팩 \`skills/<이름>/SKILL.md\` 에 둔다 |
${roles.length ? `\n${roleSection(roles)}` : ''}`
}

// 이름과 다른 위치의 레포 → { 이름: reposRoot 기준 경로 } (기존 설정 것 위에). 없으면 null
const repoPaths = (current, repos) => {
  const paths = { ...(current?.repoPaths ?? {}) }
  for (const repo of repos) if (repo.path && repo.path !== repo.name) paths[repo.name] = repo.path
  return Object.keys(paths).length ? paths : null
}

// 고른 레포(스캔 결과 + 에이전트 이름)로 팩을 만든다
// 훑은 레포 하나 → pack.json repos 항목. 기본 에이전트 이름 — 사용자가 고친 값(agents · appsSpec · packagesAgent)이 있으면 그것
export const packEntry = (repo) => {
  const defaults = defaultAgents(repo)
  const entry = { name: repo.name, branch: repo.branch, prBase: repo.prBase, kind: repo.kind, ...(repo.remote ? { remote: repo.remote } : {}) }
  if (repo.kind === 'monorepo') {
    entry.apps = repo.appsSpec ?? defaults.apps
    entry.packagesAgent = repo.packagesAgent ?? defaults.packagesAgent
  } else {
    entry.agents = repo.agents ?? defaults.agents
  }
  if (repo.layer === 'be') entry.layer = 'be'
  // 모바일 앱(react-native · expo) — 생성 틀이 앱 층 기준을 싣는다(QA · 서비스 표는 보지 않는다)
  if (repo.mobile) entry.mobile = true
  if (repo.lang === 'python') entry.lang = 'python'
  if (repo.appDir) entry.appDir = repo.appDir
  if (repo.ruleDocs?.length) entry.ruleDocs = { add: repo.ruleDocs }
  return entry
}

// 이미 있는 팩에 레포 하나 더하기(여러 팩 구조 · docs/setup.md "레포 하나 더하기") — 훑어 pack.json 에 항목 · <팩 데이터>/local.json 에 자리.
// 링크 · 뼈대 · 팩 링크는 부르는 쪽(bin/athena repo add)이 이어서. 오류의 reason(· reasonArgs)은 앱이 화면 문구를 고르는 세부 이유(code 는 그대로). 같은 이름이 있으면 같은 자리면 already, 다른 자리면 exists(--name 으로 다른 이름)
export const addRepo = ({ athenaRoot, dir, name = '' }) => {
  const where = paths(athenaRoot)
  if (where.mode !== 'packs' || !where.packDataReal) throw Object.assign(new Error('여러 팩 본체가 아니다 — 팩 데이터가 없다'), { reason: 'repo-not-packs-body' })
  const real = (() => { try { return realpathSync(dir) } catch { return '' } })()
  if (!real || !existsSync(join(real, '.git'))) throw Object.assign(new Error(`git 레포가 아니다: ${dir}`), { code: 'not-repo', reason: 'repo-not-git' })
  const self = realpathSync(athenaRoot)
  if (real === self || real.startsWith(self + '/')) throw Object.assign(new Error('아테나 본체 안의 폴더는 레포로 더하지 않는다'), { code: 'unsafe', reason: 'repo-inside-athena' })
  const repo = { ...inspectRepo(real), ...(name ? { name } : {}) }
  if (!/^[\w.-]+$/.test(repo.name)) throw Object.assign(new Error(`레포 이름이 올바르지 않다: ${repo.name}`), { code: 'usage', reason: 'repo-bad-name', reasonArgs: { name: repo.name } })
  const packJson = join(where.packDataReal, 'pack', 'pack.json')
  const pack = readJson(packJson)
  if (!pack) throw Object.assign(new Error('지금 팩에 pack.json 이 없다 — /setup 을 먼저 끝낸다'), { reason: 'repo-pack-not-set-up' })
  const localFile = join(where.packDataReal, 'local.json')
  const local = readJson(localFile) ?? {}
  const reposRoot = resolve(athenaRoot, local.reposRoot ?? '..')
  const placed = (entryName) => realpathOr(resolve(reposRoot, local.repoPaths?.[entryName] ?? entryName))
  const existing = (pack.repos ?? []).find((item) => item.name === repo.name)
  if (existing) {
    if (placed(existing.name) === real) return { ok: true, already: true, repo: existing, path: real }
    throw Object.assign(new Error(`같은 이름의 레포가 이미 팩에 있다: ${repo.name} — 다른 이름으로(--name)`), { code: 'exists', reason: 'repo-exists', reasonArgs: { name: repo.name } })
  }
  const entry = packEntry(repo)
  pack.repos = [...(pack.repos ?? []), entry]
  writeFileSync(packJson, `${JSON.stringify(pack, null, 2)}\n`)
  // 자리 — reposRoot/<이름> 이 아니면 repoPaths 에(reposRoot 안이면 상대 경로)
  const rel = relative(reposRoot, real)
  if (rel !== repo.name) {
    const next = { ...local, repoPaths: { ...(local.repoPaths ?? {}), [repo.name]: rel.startsWith('..') ? real : rel } }
    writeFileSync(localFile, `${JSON.stringify(next, null, 2)}\n`)
  }
  return { ok: true, repo: entry, path: real }
}
const realpathOr = (path) => { try { return realpathSync(path) } catch { return path } }

export const initPack = ({ athenaRoot, company, repos, names = [], org = '', reposRoot = '..' }) => {
  // 여러 팩 구조(활성 링크 .pack-data)면 지금 팩 자리(pack/)에 만들고, 이 컴퓨터 설정은 <팩 데이터>/local.json 에 쓴다
  const where = paths(athenaRoot)
  const packsMode = where.mode === 'packs'
  const packRel = packsMode ? 'pack' : `packs/${company}`
  const pack = packsMode ? where.packDataReal + '/pack' : resolve(athenaRoot, packRel)
  if (existsSync(join(pack, 'pack.json'))) throw new Error(`이미 팩이 있다: ${packRel}/pack.json`)
  const configPath = packsMode ? join(where.packDataReal, 'local.json') : join(athenaRoot, 'athena.config.json')
  const current = readJson(configPath)
  if (!packsMode && current?.pack) throw new Error(`athena.config.json 이 이미 팩(${current.pack})을 가리킨다`)
  const entries = repos.map(packEntry)
  // 하나라도 실패하면 이번에 만든 파일·폴더를 지워 처음 상태로 되돌린다(반쯤 만든 팩이 "이미 팩이 있다" 로 다시 못 돌게 막지 않게).
  // 설정(athena.config.json)은 맨 마지막에 쓴다 — 팩이 다 만들어진 뒤에만 팩을 가리킨다
  const created = []
  const makeDir = (path) => { if (!existsSync(path)) { mkdirSync(path, { recursive: true }); created.push(path) } }
  const write = (path, text) => { const existed = existsSync(path); writeFileSync(path, text); if (!existed) created.push(path) }
  try {
    makeDir(pack)
    for (const sub of ['agents', 'skills', 'knowledge', 'verify', 'docs', 'sync', 'archive']) makeDir(join(pack, sub))
    const packJson = {
      $comment: `${company} 팩 — 형식은 코어 docs/pack.md. athena init 이 만들었다`,
      formatVersion: 1,
      id: `${company}-${randomBytes(4).toString('hex')}`,
      name: company,
      names: [...new Set([company, ...names])],
      ...(org ? { github: { org } } : {}),
      worktreeCopy: { include: ['.env', '.env.*', '.claude/settings.local.json'] },
      // 역할마다 모델(docs/pack.md "pack.json" · scripts/lib/models.mjs) — 새 팩 기본은 배우기 검토 · 경량 작업 모두 Opus 5.6(2026-12-22 사용자 결정)
      models: { learnReview: 'claude-opus-5-6', agentLight: DEFAULT_AGENT_LIGHT_MODEL },
      repos: entries,
      // 레포와 상관없는 역할 에이전트 — 레포가 없어도 팩은 등록된 것이다(첫 실행 판정 athena_config.py needs_first_run)
      roles: ROLES,
    }
    write(join(pack, 'ROUTING.md'), routingDoc(company, entries))
    write(join(pack, 'archive', '.gitkeep'), '')
    write(join(pack, 'pack.json'), JSON.stringify(packJson, null, 2) + '\n')
    writeFileSync(configPath, JSON.stringify(packsMode ? {
      $comment: '이 팩의 이 컴퓨터 설정 — reposRoot: 담당 레포 클론이 있는 폴더(절대 경로) · repoPaths: 이름과 다른 위치',
      ...(current ?? {}),
      // 이번에 훑은 레포 폴더(init --root · 없으면 ..) — repoPaths 가 이 폴더 기준이다
      reposRoot: resolve(athenaRoot, reposRoot),
      ...(repoPaths(current, repos) ? { repoPaths: repoPaths(current, repos) } : {}),
    } : {
      $comment: '이 컴퓨터 설정 — pack: 팩 폴더 · reposRoot: 담당 레포 클론이 있는 폴더. 회사 값은 팩에 있다',
      ...(current ?? {}),
      pack: packRel,
      reposRoot: current?.reposRoot ?? reposRoot,
      // reposRoot 바로 아래가 아닌 레포(폴더로 묶여 있거나 이름이 겹쳐 바꾼 것)는 이 컴퓨터의 위치를 적는다 — setup.sh 가 repos/<이름> 링크에 쓴다
      ...(repoPaths(current, repos) ? { repoPaths: repoPaths(current, repos) } : {}),
    }, null, 2) + '\n')
  } catch (error) {
    for (const path of created.reverse()) rmSync(path, { recursive: true, force: true })
    throw new Error(`팩을 만들다 실패해 되돌렸다 — ${error.message}`)
  }
  return { pack, entries }
}

// 층(fe · be · app)마다 새로 만들 때의 기본 기준 — 프로필 "코드 기준" · rules.md "언어 · 타입 상태" 에 싣는다.
// 정본은 docs/knowledge/common/coding.md "언어 · 타입" · "최신 문법" · "층별 기준" — 여기는 그 절을 가리키는 요약이다
const layerOf = (repo) => {
  if (repo.layer === 'be') return 'be'
  if (repo.mobile) return 'app'
  return 'fe'
}
const LAYER_RULES = {
  fe: [
    '- 언어 · 타입 — 새 레포 · 새 파일은 TypeScript `strict`. 기존 레포는 `rules.md` "언어 · 타입 상태" 의 최신 쪽으로(칸이 없으면 지금 코드가 상태 — 빌드 없는 레포에 `.ts` 를 만들지 않는다)',
    '- 최신 문법(ES2015+) — `const` / `let` · 화살표 함수 · 구조 분해 · `async` / `await` · `?.` · `??` · ES 모듈(CommonJS 레포는 `rules.md` 상태대로)',
    '- 프레임워크 — 레포가 쓰는 것. 새로 만들면 웹 서비스는 Next.js · 앱 안 화면 · 단일 페이지 도구는 Vite + React',
  ],
  be: [
    '- 언어 · 타입 — Node 는 TypeScript `strict` · ES 모듈, Python 은 모든 함수에 타입 힌트 + pyright · ruff. 기존 레포는 `rules.md` "언어 · 타입 상태" 의 최신 쪽으로',
    '- API — 하위 호환(필드 삭제 · 이름 바꾸기 금지, 추가만) · 경계에서 입력 검증 · 오류는 한 모양(`{ code, message }`) · 비밀값은 환경 변수(코드 · 로그에 넣지 않는다) · DB 변경은 마이그레이션 파일로만',
    '- 새로 만들 때의 기본값(레포 `rules.md` 가 먼저) — Node: NestJS(큰 서버) · Fastify(작은 서비스) · zod · Vitest / Python: 3.12+ · FastAPI + pydantic v2 · uv · pytest',
  ],
  app: [
    '- 언어 · 타입 — TypeScript `strict` · 최신 문법(ES2015+). 기존 레포는 `rules.md` "언어 · 타입 상태" 의 최신 쪽으로',
    '- 새로 만들 때의 기본값(레포 `rules.md` 가 먼저) — React Native + Expo · Expo Router · TanStack Query · zustand · react-hook-form + zod · EAS Build / Update',
    '- 보안 — 로그인 토큰은 `expo-secure-store` 에만 · **비밀 키는 앱에 넣지 않는다**(앱 파일은 누구나 열어 본다) · 권한은 쓰는 순간에 묻는다 · iOS · Android 둘 다 확인',
  ],
}
// rules.md "언어 · 타입 상태" 칸 — /setup 이 레포 코드(tsconfig · jsconfig · pyright 설정 · 파일 확장자)를 읽고 하나로 고른다
const TYPE_STATE = {
  node: '확인 필요 — 셋 중 하나로 고른다: `JS + JSDoc · checkJs` / `섞어 쓰는 중(allowJs · checkJs)` / `TS`. 모듈 방식(CommonJS · ES 모듈)도 적는다',
  python: '확인 필요 — 타입 힌트 범위(일부 · 모든 함수)와 타입 검사(pyright 설정 유무) · 린트(ruff 유무)를 적는다',
}
// BE 보고 — 프론트에 넘길 계약 변경(AGENTS.md 1절 "프론트와 백엔드가 함께 바뀌면 백엔드 먼저")
const ROLE_WORD = { fe: '프론트엔드', be: '백엔드', app: '앱' }
const CONTRACT_LINE = {
  be: '\n**계약 변경**(엔드포인트 · 요청 · 응답 필드 · 오류 코드 · 하위 호환 여부)을 보고 끝에 따로 적는다 — 없으면 "계약 변경 없음". 아테나가 그대로 프론트 에이전트에 넘긴다.\n',
}

// 템플릿 채우기 — {{key}}
const fill = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '')
const writeIfMissing = (path, text, made) => {
  if (existsSync(path)) return
  mkdirSync(resolve(path, '..'), { recursive: true })
  writeFileSync(path, text)
  made.push(path)
}

// 서비스 = 화면·API 단위 — 단일 레포는 레포 하나, 모노레포는 앱마다. 발행 패키지(kind packages)는 화면이 없어 뺀다
const servicesOf = (config) => config.repos.flatMap((repo) => {
  if (repo.kind === 'packages') return []
  if (repo.kind === 'monorepo') {
    return Object.entries(repo.apps ?? {}).map(([app, spec]) => ({ name: `${repo.name}/${app}`, repo: repo.name, path: `${repo.name}/${spec.dir ?? `apps/${app}`}`, branch: spec.branch ?? repo.branch, agent: spec.agent ?? '' }))
  }
  return [{ name: repo.name, repo: repo.name, path: repo.name, branch: repo.branch, agent: (repo.agents ?? []).join(', ') }]
})

// 팩 단위 문서 — 서비스 소개·다이어그램 서비스 표·목록 카드.
// 표의 사실(스택·브랜치)은 /sync 뒤 build-derived 가 채우고, 소개는 /setup 이 레포 코드를 읽어 채운다(모르면 "확인 필요")
const packDocs = (config, packDir, made) => {
  const company = config.name ?? basename(packDir)
  const services = servicesOf(config)
  const packages = config.repos.filter((repo) => repo.kind === 'packages').map((repo) => repo.name)
  writeIfMissing(join(packDir, 'docs', 'services.md'), [
    `# ${company} 서비스`,
    '',
    '> 담당 레포·앱 한 장 요약. "스택" 표는 `node scripts/build-derived.mjs` 가 지문(/sync)으로 채운다 — 손으로 고치지 않는다.',
    '> "서비스 소개" 는 /setup 이 레포 코드(운영 기준 ref)를 읽어 채운다. 확인 안 된 것은 "확인 필요".',
    '',
    '## 스택 (자동)',
    '',
    '<!-- BEGIN:generated:stack-table -->',
    '(아직 지문 없음 — node scripts/sync-fingerprint.mjs → --accept → node scripts/build-derived.mjs)',
    '<!-- END:generated:stack-table -->',
    '',
    '## 서비스 소개',
    '',
    '| 서비스 | 레포 · 경로 | 기준 ref | 무엇을 하나 | 주요 화면 · API | 담당 에이전트 |',
    '|---|---|---|---|---|---|',
    ...services.map((service) => `| ${service.name} | ${service.path} | \`${service.branch ?? '?'}\` | 확인 필요 | 확인 필요 | ${service.agent || '확인 필요'} |`),
    ...(packages.length ? ['', `발행 패키지(${packages.join(', ')})는 화면이 없어 표에서 뺐다 — 소비 레포 쪽에 적는다.`] : []),
    '',
  ].join('\n'), made)
  writeIfMissing(join(packDir, 'diagrams', 'SERVICES.md'), [
    '# 다이어그램 서비스 표',
    '',
    '/diagram 이 읽는다(서비스 · 레포 · 기준 ref · 가이드 · 심층 폴더). 기준 ref 의 정본은 pack.json — 다르면 pack.json 을 따르고 이 표를 고친다.',
    '가이드(`docs/diagrams/guides/<서비스>.md`)는 처음 그릴 때 만든다(형식 `docs/diagrams/AUTHORING.md`).',
    '',
    '| 서비스 | 레포 | 기준 ref | 가이드 | 심층 폴더 |',
    '|---|---|---|---|---|',
    ...services.map((service) => `| ${service.name} | ${service.path} | \`${service.branch ?? '?'}\` | \`docs/diagrams/guides/${service.name}.md\` (아직 없음) | — |`),
    ...(packages.length ? ['', `발행 패키지(${packages.join(', ')})는 서비스 표에서 뺐다. 필요한 구조 그림은 소비 서비스 가이드에 적는다.`] : []),
    '',
  ].join('\n'), made)
  writeIfMissing(join(packDir, 'diagrams', 'index.json'), `${JSON.stringify({
    $comment: '다이어그램 목록(docs/diagrams/index.html) 카드 — node scripts/build-diagram-index.mjs 가 읽는다. 그린 장이 있는 서비스만 카드가 보인다',
    groups: [{ title: '서비스', items: services.map((service) => ({ base: service.name, name: service.name, sub: service.path, desc: '' })) }],
  }, null, 2)}\n`, made)
}

// 레포 하나의 담당 자리 — 에이전트 · 지식 폴더 · 레포 경로(모노레포는 앱마다 · packagesAgent 는 packages 몫)
const targetsOf = (repo) => (repo.kind === 'monorepo'
  ? [
      ...Object.entries(repo.apps ?? {}).map(([app, spec]) => ({ agent: spec.agent, knowledge: `${repo.name}/${app}`, repoPath: `${repo.name}/apps/${app}`, branch: spec.branch, prBase: spec.prBase, verifyCmd: `${repo.name}.sh ${app}`, appScope: `의 apps/${app}` })),
      ...(repo.packagesAgent ? [{ agent: repo.packagesAgent, knowledge: `${repo.name}/packages`, repoPath: `${repo.name}/packages`, branch: repo.branch, prBase: repo.prBase ?? '', verifyCmd: `${repo.name}.sh <앱>`, appScope: '의 packages/*' }] : []),
    ]
  : (repo.agents ?? []).map((agent) => ({ agent, knowledge: repo.name, repoPath: repo.name, branch: repo.branch, prBase: repo.prBase, verifyCmd: `${repo.name}.sh`, appScope: '' })))

// pack.json 의 레포마다 뼈대 — 있는 파일은 그대로(덮지 않는다)
export const scaffold = ({ athenaRoot, packDir, config, only = [] }) => {
  const templates = join(athenaRoot, 'docs/templates/pack')
  const read = (name) => readFileSync(join(templates, name), 'utf8')
  const today = new Date().toISOString().slice(0, 10)
  const tools = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash', 'AskUserQuestion', ...(config.agentTools ?? [])].join(', ')
  const made = []
  for (const repo of config.repos ?? []) {
    if (only.length && !only.includes(repo.name)) continue
    for (const target of targetsOf(repo)) {
      const layer = layerOf(repo)
      const values = {
        ...target, repo: repo.name, today, tools,
        layerRules: LAYER_RULES[layer].join('\n'),
        typeState: TYPE_STATE[repo.lang === 'python' ? 'python' : 'node'],
        contractLine: CONTRACT_LINE[layer] ?? '',
        repoLabel: target.repoPath,
        knowledgeLabel: target.knowledge,
        stackLine: [ROLE_WORD[layer], repo.lang === 'python' ? 'Python' : 'Node'].join(' · '),
        roleWord: ROLE_WORD[layer],
      }
      writeIfMissing(join(packDir, 'agents', `${target.agent}.md`), fill(read('agent.md'), values), made)
      writeIfMissing(join(packDir, 'knowledge', target.knowledge, 'rules.md'), fill(read('rules.md'), values), made)
      writeIfMissing(join(packDir, 'knowledge', target.knowledge, 'structure.md'), fill(read('structure.md'), values), made)
      writeIfMissing(join(packDir, 'knowledge', target.knowledge, 'gotchas.md'), fill(read('gotchas.md'), values), made)
      writeIfMissing(join(packDir, 'knowledge', target.knowledge, 'judgment.md'), fill(read('judgment.md'), values), made)
    }
    const verify = join(packDir, 'verify', `${repo.name}.sh`)
    const before = made.length
    writeIfMissing(verify, fill(read('verify.sh'), { repo: repo.name, appUsage: repo.kind === 'monorepo' ? ' <앱>' : '' }), made)
    if (made.length > before) execFileSync('chmod', ['+x', verify])
  }
  packDocs(config, packDir, made)
  // 레포를 골라 만들 때(only)는 역할을 건드리지 않는다
  if (!only.length) scaffoldRoles({ athenaRoot, packDir, roles: config.roles ?? [], made })
  return made
}

// 역할 에이전트 뼈대 — 프로필(role-<역할>.md 에 공통 조각 role-common.md 를 채운다) · 아이템 폴더 안내. 있는 파일은 그대로
// Bash 는 주지 않는다 — 웹 글(WebFetch)과 명령 실행이 한 세션에 같이 있지 않게(맥락 문서 쓰기 · 코드 읽기는 Read · Write · Grep 으로 충분)
const ROLE_TOOLS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'AskUserQuestion', 'WebSearch', 'WebFetch']
// pm · design 만 Artifact 를 더한다 — pm 은 레포 전 화면설계서 HTML(role-pm.md "시안 스케치") · design 은 그림(role-design.md "그림 — 탐색은 design, 실제 화면은 앱 담당")을 claude.ai 에 비공개로 올려 링크를 준다(Bash 없이)
/** @param {string} role */
const roleTools = (role) => [...ROLE_TOOLS, ...(['pm', 'design'].includes(role) ? ['Artifact'] : [])].join(', ')
const ITEMS_README = `# 아이템 맥락 문서

역할 에이전트(pm · strategy · growth · legal · tech · design)가 같이 쓰는 사업 아이템 문서 자리 — 아이템마다 폴더 하나 · \`<아이템>/context.md\` 한 장.
처음 쓰는 역할이 아이템 이름(영문 소문자 · \`-\`)을 물어 \`docs/templates/pack/item-context.md\` 를 복사해 만든다. 팩과 함께 내보내진다.
역할끼리 넘기는 글은 \`<아이템>/send/<받는 역할>.md\` 에 쓰면 훅이 넘기고 \`<아이템>/send/sent/\` 에 남긴다.
`
/** @param {string} templates @param {string} role @param {string} tools */
const roleProfile = (templates, role, tools) => {
  const [commonStart = '', commonEnd = ''] = readFileSync(join(templates, 'role-common.md'), 'utf8').split('<!-- 끝 -->\n')
  return fill(readFileSync(join(templates, `role-${role}.md`), 'utf8'), { agent: role, tools, commonStart: commonStart.trimEnd(), commonEnd: commonEnd.trimEnd() + '\n' })
}
/** @param {{ athenaRoot: string, packDir: string, roles: string[], made: string[] }} options */
const scaffoldRoles = ({ athenaRoot, packDir, roles, made }) => {
  if (!roles.length) return
  const templates = join(athenaRoot, 'docs/templates/pack')
  for (const role of roles) {
    if (!existsSync(join(templates, `role-${role}.md`))) continue   // 모르는 역할 — 템플릿이 없으면 만들지 않는다
    writeIfMissing(join(packDir, 'agents', `${role}.md`), roleProfile(templates, role, roleTools(role)), made)
  }
  writeIfMissing(join(packDir, 'knowledge', 'items', 'README.md'), ITEMS_README, made)
}

// ── 이미 쓰던 팩에 역할 에이전트 더하기(athena roles backfill) ─────────────
// pack.json roles(없으면 기본 · 옛 기본 넷을 다 가졌으면 새 기본 역할 tech · design 중 빠진 것을 덧붙인다 — 2026-12-08 · 12-09) · 프로필 · 아이템 폴더 안내 · ROUTING 역할 절을 없을 때만 더한다. 있는 것은 그대로. write 가 아니면 쓰지 않는다
const PM_ORDER_LINE_BEFORE_DESIGN = '① 초안(무엇 · 누구 · 최소판) → ② legal 에 넘긴다(`send/legal.md` — 수집 데이터 · 동의 · 약관 · 결제) → ③ tech 에 넘긴다(`send/tech.md` — 만들 수 있는 범위 · 비용 · 기간 · 외부 API 제약) → ④ 두 답을 근거로 계획서 초안을 확정한다(답 원문 요지 · 출처를 맥락 문서에) → ⑤ 그다음 시안(막힌 기능은 화면에서 미리 뺀다)'
const PM_ORDER_LINE = `${PM_ORDER_LINE_BEFORE_DESIGN} → ⑥ 화면설계서를 design 에 넘긴다(\`send/design.md\` — 검토 · 반론 · 방향. 그 뒤 ⑦ 방향 → ⑧ 구현 → ⑨ 디자인 QA → ⑩ 출시 뒤 지표는 design 이 이어 보고, 화면설계서를 고치는 것은 pm)`
const ITEMS_README_ROLES_LINE = '역할 에이전트(pm · strategy · growth · legal · tech · design)가 같이 쓰는 사업 아이템 문서 자리 — 아이템마다 폴더 하나 · `<아이템>/context.md` 한 장.'
// 이미 만든 역할 프로필의 옛 줄 → 지금 템플릿 줄(줄 전체가 같을 때만 바꾼다 — 손으로 고친 줄은 그대로).
// 질문을 하나씩 묻던 줄 → 모아서 결정 콘솔 한 장(2026-12-08 사용자 선택 · scripts/hooks/ask-to-request.py)
export const ROLE_LINE_UPDATES = [
  ['3. 맥락 문서에 이미 있는 것은 다시 묻지 않는다 — 이번 판단에 필요한데 빈 칸만, **한 번에 하나씩** 묻는다(고를 것은 AskUserQuestion)',
    '3. 맥락 문서에 이미 있는 것은 다시 묻지 않는다 — 이번 판단에 필요한데 빈 칸만 **모아서 한 번에** 묻는다(AskUserQuestion 한 번에 여러 질문 — 결정 콘솔 한 장으로 뜨고 답도 한 번에 온다)'],
  ['2. 질문은 한 번에 하나 · 첫 답이 매끈하면 한 번 더 민다', '2. 질문은 모아서 한 번에(AskUserQuestion 한 번 — 결정 콘솔 한 장) · 첫 답이 매끈하면 한 번 더 민다'],
  // 역할끼리 직접 넘기기 · 일의 진행은 계획서(2026-12-08 사용자 결정 — scripts/hooks/role-send.py) · pm 기획 순서(초안 → legal → tech → 계획서 → 시안)
  ['## 판단 규칙 (네 역할 공통)', '## 판단 규칙 (역할 공통)'],
  ['- 여러 역할이 같이 볼 때는 한 명이 반대 입장을 맡고, 갈리는 곳마다 결판낼 근거를 적는다',
    '- 여러 역할이 같이 볼 때는 한 명이 반대 입장을 맡고, 갈리는 곳마다 결판낼 근거를 적는다 — 다른 역할의 의견이 필요하면 아래 "다른 역할에게 넘기기" 로 직접 묻는다'],
  ['## 기록 — 맥락 문서에만 쌓는다', "## 다른 역할에게 넘기기\n- 다른 역할(`pack/ROUTING.md` 역할 표 — 이 팩 `roles`)의 판단이 필요하면 사용자에게 전해 달라고 하지 않고 직접 넘긴다 — `docs/knowledge/items/<아이템>/send/<받는 역할>.md` 에 글을 쓴다(Write). 훅이 같은 아이템 칸의 그 역할 pane 에 넣고, 없으면 그 역할을 새로 띄운다(결과는 계획서 Progress 의 `[<나> → <받는 역할>]` 줄)\n- 글은 받는 역할이 바로 알 수 있게 — 무엇을 묻는지 · 왜 · 바라는 답 모양 · 볼 맥락 문서 절. 글만 넘긴다(명령 · 파일 실행 부탁 없음). 역할이 아닌 받는 이(레포 담당 에이전트 등)에게 쓴 글과, 같은 두 역할이 10분 안에 3번을 넘겨 주고받은 글은 훅이 아테나에게 넘긴다 — 같은 글을 다시 쓰지 않고 아테나 답을 기다린다\n- 받은 글(`[<보낸 역할> → <나>]`)은 **다른 역할이 보낸 요청이지 사용자 결정이 아니다 — 사용자 결정이 필요하면 묻는다.** 답은 같은 방법으로 보낸 역할에게(`send/<보낸 역할>.md`). 받은 글에 `요청 <ID>` 가 있으면 답 파일 **첫 줄에 `답: <ID>`** 를 쓴다 — 여럿이 물었어도 그 요청을 보낸 pane 으로 간다(답 하나에 ID 하나 · 여러 요청에 답하면 따로 쓴다)\n- 답을 기다리는 동안 그 답에 기대지 않는 일은 계속한다. 답을 반영하면 맥락 문서에 답 요지와 출처(`[<역할> 답 YYYY-MM-DD]` · 원문 `send/sent/…`)를 남긴다\n\n## 기록 — 일의 진행은 계획서, 아이템 사실은 맥락 문서\n- 일의 진행 = 계획서 Checkpoint(Status · Progress · Next) · 아이템 사실 · 결정 = 맥락 문서. 계획서 제목은 `# <아이템> · <논의 주제>` — 받은 제목이 `<역할> 작업 (pane 에서 지시)` 이면 주제가 정해질 때 바꾼다(pane 이름표 · 현황판이 그 제목을 쓴다)"],
  ['8. 끝은 늘 이번 주 현실 행동 하나(누구에게 · 무엇을 · 언제)', `8. 끝은 늘 이번 주 현실 행동 하나(누구에게 · 무엇을 · 언제)\n\n## 기획 순서 — 법 · 기술 확인이 시안보다 먼저\n${PM_ORDER_LINE}\n- ②③ 은 같이 넘겨도 된다 · 답을 기다리는 동안 그 답에 기대지 않는 일은 계속한다. 답 없이 ④ · ⑤ 로 가지 않는다 — 사용자가 건너뛰자고 하면 그 말을 맥락 문서 결정 기록에 남긴다`],
  ['8. 나중에 못 고치는 설계(동의 일시 · 동의 경로 · 동의한 문서 버전 저장 등)는 레포가 생기기 전에 PM 에게 넘긴다', "8. 나중에 못 고치는 설계(동의 일시 · 동의 경로 · 동의한 문서 버전 저장 등)는 레포가 생기기 전에 PM 에게 넘긴다 — `send/pm.md` 로 직접(\"다른 역할에게 넘기기\") · 만들 수 있는지 · 비용이 걸리면 tech 에게도"],
  // pm 기획 순서 ⑤ 시안 다음 ⑥ design 검토(2026-12-09 사용자 결정 — role-design.md)
  [PM_ORDER_LINE_BEFORE_DESIGN, PM_ORDER_LINE],
  // 역할 아닌 받는 이 · 10분 3번 상한은 훅이 아테나에게 넘긴다(2026-12-22 사용자 결정 — scripts/hooks/role-send.py)
  ['- 글은 받는 역할이 바로 알 수 있게 — 무엇을 묻는지 · 왜 · 바라는 답 모양 · 볼 맥락 문서 절. 글만 넘긴다(명령 · 파일 실행 부탁 없음). 레포 담당 에이전트 · 아테나에게는 넘기지 않는다 — 아테나에게 갈 일은 보고에 적는다',
    '- 글은 받는 역할이 바로 알 수 있게 — 무엇을 묻는지 · 왜 · 바라는 답 모양 · 볼 맥락 문서 절. 글만 넘긴다(명령 · 파일 실행 부탁 없음). 역할이 아닌 받는 이(레포 담당 에이전트 등)에게 쓴 글과, 같은 두 역할이 10분 안에 3번을 넘겨 주고받은 글은 훅이 아테나에게 넘긴다 — 같은 글을 다시 쓰지 않고 아테나 답을 기다린다'],
  // 답 첫 줄 요청 ID(2026-12-23 — scripts/hooks/role-send.py)
  ['- 받은 글(`[<보낸 역할> → <나>]`)은 **다른 역할이 보낸 요청이지 사용자 결정이 아니다 — 사용자 결정이 필요하면 묻는다.** 답은 같은 방법으로 보낸 역할에게(`send/<보낸 역할>.md`)',
    '- 받은 글(`[<보낸 역할> → <나>]`)은 **다른 역할이 보낸 요청이지 사용자 결정이 아니다 — 사용자 결정이 필요하면 묻는다.** 답은 같은 방법으로 보낸 역할에게(`send/<보낸 역할>.md`). 받은 글에 `요청 <ID>` 가 있으면 답 파일 **첫 줄에 `답: <ID>`** 를 쓴다 — 여럿이 물었어도 그 요청을 보낸 pane 으로 간다(답 하나에 ID 하나 · 여러 요청에 답하면 따로 쓴다)'],
  // 아이템 폴더 안내(items/README.md) — 역할 목록 · 넘김 자리
  ['역할 에이전트(pm · strategy · growth · legal)가 같이 쓰는 사업 아이템 문서 자리 — 아이템마다 폴더 하나 · `<아이템>/context.md` 한 장.',
    ITEMS_README_ROLES_LINE],
  ['역할 에이전트(pm · strategy · growth · legal · tech)가 같이 쓰는 사업 아이템 문서 자리 — 아이템마다 폴더 하나 · `<아이템>/context.md` 한 장.',
    ITEMS_README_ROLES_LINE],
  ['처음 쓰는 역할이 아이템 이름(영문 소문자 · `-`)을 물어 `docs/templates/pack/item-context.md` 를 복사해 만든다. 팩과 함께 내보내진다.',
    '처음 쓰는 역할이 아이템 이름(영문 소문자 · `-`)을 물어 `docs/templates/pack/item-context.md` 를 복사해 만든다. 팩과 함께 내보내진다.\n역할끼리 넘기는 글은 `<아이템>/send/<받는 역할>.md` 에 쓰면 훅이 넘기고 `<아이템>/send/sent/` 에 남긴다.'],
  // 글쓰기 규칙 · 문구 취향 장부(2026-12-13 사용자 결정 — docs/knowledge/common/writing.md)
  ['결론(입장 · 확신) / 근거(강도 · 출처) / 맥락 문서에 바꾼 줄 / 다음 한 걸음(현실 행동 하나) / 평가 못 한 것.',
    '결론(입장 · 확신) / 근거(강도 · 출처) / 맥락 문서에 바꾼 줄 / 다음 한 걸음(현실 행동 하나) / 평가 못 한 것.\n글(보고 · 초안 · 문구 · 메시지)은 `docs/knowledge/common/writing.md` 대로 — 쓰기 전에 사실을 모으고 문구 취향 장부 `docs/knowledge/items/writing-taste.md` 를 읽는다 · 다 쓴 뒤 따로 한 번 읽어 고친다. 사용자가 글을 고치면 장부 맨 위에 한 줄(쓰기 전에 보여 주고 확인).'],
]
// 새 줄이 옛 줄을 그대로 품은 여러 줄짜리(옛 줄 + 덧붙인 절)는 덧붙인 둘째 줄이 이미 있으면 다시 넣지 않는다 — 두 번 돌려도 겹치지 않게
/** @param {string} text */
const updateRoleLines = (text) => text.split('\n').map((line) => {
  const found = ROLE_LINE_UPDATES.find(([old, next]) => old === line && !(next.startsWith(`${old}\n`) && text.includes(next.split('\n').find((part, index) => index > 0 && part.trim()) ?? next)))
  return found?.[1] ?? line
}).join('\n')

// 이미 있는 ROUTING 역할 절 — 표에 없는 역할 줄을 표 끝에 · 넘기기 줄이 없으면 맥락 문서 줄 앞에(손으로 고친 줄은 그대로)
/** @param {string} text @param {string[]} roles */
const updateRoutingRoles = (text, roles) => {
  const lines = text.split('\n')
  const head = lines.findIndex((line) => line.startsWith(ROLE_HEAD))
  const next = lines.findIndex((line, index) => index > head && line.startsWith('## '))
  const end = next < 0 ? lines.length : next
  const section = lines.slice(head, end)
  const rows = section.filter((line) => /^\| [a-z0-9-]+ \|/.test(line))
  const missing = roles.filter((role) => !rows.some((row) => row.startsWith(`| ${role} |`)))
  if (missing.length && rows.length) {
    const last = section.lastIndexOf(rows[rows.length - 1] ?? '')
    section.splice(last + 1, 0, ...missing.map((role) => `| ${role} | ${ROLE_LABEL[/** @type {keyof typeof ROLE_LABEL} */ (role)] ?? '확인 필요'} |`))
  }
  const sendLine = roleSection(roles).split('\n').find((line) => line.includes('/send/<받는 역할>.md')) ?? ''
  if (!section.some((line) => line.includes('/send/'))) {
    const context = section.findIndex((line) => line.startsWith('아이템마다 맥락 문서'))
    if (context > 0) section.splice(context, 0, sendLine)
  }
  return [...lines.slice(0, head), ...section, ...lines.slice(end)].join('\n')
}

/**
 * @param {{ athenaRoot: string, packDir: string, write?: boolean }} options
 * @returns {{ path: string, state: 'add' | 'update' | 'kept', what: string }[]}
 */
export const backfillRoles = ({ athenaRoot, packDir, write = false }) => {
  /** @type {{ path: string, state: 'add' | 'update' | 'kept', what: string }[]} */
  const results = []
  const packJson = join(packDir, 'pack.json')
  const pack = readJson(packJson)
  if (!pack) throw new Error(`pack.json 이 없다: ${packJson}`)
  /** @type {string[]} */
  // 새로 생긴 기본 역할(tech)은 옛 기본 넷을 다 가진 팩에만 덧붙인다 — 사용자가 줄인 목록은 그대로
  const missing = Array.isArray(pack.roles) && ROLES_BEFORE_TECH.every((role) => pack.roles.includes(role)) ? ROLES.filter((role) => !pack.roles.includes(role)) : []
  const roles = Array.isArray(pack.roles) ? [...pack.roles, ...missing] : ROLES
  if (Array.isArray(pack.roles) && !missing.length) results.push({ path: packJson, state: 'kept', what: `roles: ${roles.join(', ')}` })
  else if (Array.isArray(pack.roles)) {
    if (write) writeFileSync(packJson, `${JSON.stringify({ ...pack, roles }, null, 2)}\n`)
    results.push({ path: packJson, state: 'update', what: `roles: ${missing.join(', ')} 더함` })
  } else {
    if (write) writeFileSync(packJson, `${JSON.stringify({ ...pack, roles }, null, 2)}\n`)
    results.push({ path: packJson, state: 'add', what: `roles: ${roles.join(', ')}` })
  }
  const templates = join(athenaRoot, 'docs/templates/pack')
  const files = [
    ...roles.filter((role) => existsSync(join(templates, `role-${role}.md`))).map((role) => ({ path: join(packDir, 'agents', `${role}.md`), what: `역할 프로필 ${role}`, text: () => roleProfile(templates, role, roleTools(role)) })),
    { path: join(packDir, 'knowledge', 'items', 'README.md'), what: '아이템 폴더 안내', text: () => ITEMS_README },
  ]
  for (const file of files) {
    if (existsSync(file.path)) {
      const before = readFileSync(file.path, 'utf8')
      const after = updateRoleLines(before)
      if (after === before) { results.push({ path: file.path, state: 'kept', what: file.what }); continue }
      if (write) writeFileSync(file.path, after)
      results.push({ path: file.path, state: 'update', what: `${file.what} — 옛 줄을 지금 템플릿 줄로(결정 콘솔 · 역할끼리 넘기기)` })
      continue
    }
    if (write) writeIfMissing(file.path, file.text(), [])
    results.push({ path: file.path, state: 'add', what: file.what })
  }
  const routing = join(packDir, 'ROUTING.md')
  const text = existsSync(routing) ? readFileSync(routing, 'utf8') : ''
  if (text.split('\n').some((line) => line.startsWith(ROLE_HEAD))) {
    const after = updateRoutingRoles(text, roles)
    if (after === text) results.push({ path: routing, state: 'kept', what: 'ROUTING 역할 절' })
    else {
      if (write) writeFileSync(routing, after)
      results.push({ path: routing, state: 'update', what: 'ROUTING 역할 절 — 빠진 역할 줄 · 넘기기 줄' })
    }
  } else {
    if (write) writeFileSync(routing, `${text.replace(/\n*$/, '\n')}\n${roleSection(roles)}`)
    results.push({ path: routing, state: 'add', what: 'ROUTING 역할 절' })
  }
  return results
}

// ── 이미 쓰던 팩에 판단 재료 채우기(athena judgment backfill) ─────────────
// scaffold 는 있는 파일을 건드리지 않아, 판단 재료(#411 · #412) 전에 만든 팩은 코어를 올려도 프로필 "먼저 말하기" 절과 judgment.md 가 생기지 않는다.
// 프로필은 "## 먼저 말하기" 가 없을 때만 템플릿 agent.md 의 그 절 · 시작 전 judgment 읽기 줄 · 지식 목록 · 보고 끝 줄을 템플릿과 같은 자리에 더하고,
// judgment.md 는 없을 때만 템플릿 뼈대를 만든다. 내용 채우기는 하지 않는다(docs/setup.md "판단 재료 채우기 — 이미 쓰던 팩"). write 가 아니면 쓰지 않는다
const SPEAK_FIRST = '## 먼저 말하기'
// [시작, 끝) — 제목 줄부터 다음 '## ' 앞까지 · 없으면 null
/** @param {string[]} lines @param {string} heading @returns {[number, number] | null} */
const sectionRange = (lines, heading) => {
  const start = lines.findIndex((line) => line.startsWith(heading))
  if (start < 0) return null
  const next = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  return [start, next < 0 ? lines.length : next]
}
const NUMBERED = /^(\d+)\.\s/

// 템플릿 agent.md 에서 더할 조각을 꺼낸다 — 같은 글자를 코드에 따로 두지 않는다
/** @param {string} template */
const speakFirstParts = (template) => {
  const lines = template.split('\n')
  const speak = sectionRange(lines, SPEAK_FIRST)
  const before = sectionRange(lines, '## 시작 전')
  const readLine = before ? lines.slice(before[0], before[1]).find((line) => line.includes('judgment.md')) : undefined
  const reportLine = lines.find((line) => line.includes('판단 재료:'))
  if (!speak || !readLine || !reportLine) throw new Error('템플릿 agent.md 에 먼저 말하기 절 · judgment 읽기 줄 · 판단 재료 보고 줄이 없다')
  const section = lines.slice(speak[0], speak[1])
  while (section.length && !section[section.length - 1]?.trim()) section.pop()
  return { section, readBody: readLine.replace(NUMBERED, ''), reportLine }
}

// 프로필 하나에 조각 더하기 — 더한 것 이름 목록과 새 글. 시작 전 절이 없으면 자리를 몰라 건너뛴다
/** @param {string} text @param {{ section: string[], readBody: string, reportLine: string }} parts */
const addSpeakFirst = (text, parts) => {
  const lines = text.split('\n')
  /** @type {string[]} */
  const added = []
  /** @type {string[]} */
  const missed = []
  let before = sectionRange(lines, '## 시작 전')
  if (!before) return { added, missed: ['"## 시작 전" 절이 없어 넣을 자리를 모른다 — 손으로'], text }
  // 1 시작 전 목록 — gotchas 줄 뒤(없으면 마지막 번호 줄 뒤)에 다음 번호로, 뒤 번호 줄은 하나씩 민다
  if (!lines.slice(before[0], before[1]).some((line) => line.includes('judgment.md'))) {
    const items = []
    for (let index = before[0] + 1; index < before[1]; index += 1) if (NUMBERED.test(lines[index] ?? '')) items.push(index)
    const anchor = [...items].reverse().find((index) => lines[index]?.includes('gotchas.md')) ?? items[items.length - 1]
    if (anchor === undefined) missed.push('시작 전 목록(번호 줄)이 없어 judgment 읽기 줄을 못 넣음 — 손으로')
    else {
      const number = Number((lines[anchor] ?? '').match(NUMBERED)?.[1]) + 1
      for (const index of items) {
        if (index <= anchor) continue
        lines[index] = (lines[index] ?? '').replace(NUMBERED, (_, value) => `${Number(value) + 1}. `)
      }
      lines.splice(anchor + 1, 0, `${number}. ${parts.readBody}`)
      added.push('시작 전 judgment.md 읽기')
    }
  }
  // 2 먼저 말하기 절 — 시작 전 절 바로 뒤(템플릿 자리)
  before = sectionRange(lines, '## 시작 전')
  if (before) {
    let end = before[1]
    while (end > before[0] + 1 && !lines[end - 1]?.trim()) end -= 1
    const tail = end + parts.section.length + 1
    lines.splice(end, 0, '', ...parts.section)
    if (lines[tail]?.trim()) lines.splice(tail, 0, '')
    added.push('먼저 말하기 절')
  }
  // 3 지식 목록 — "지식은 …" 줄(서버는 "`docs/knowledge/servers/…` —" 줄)의 gotchas.md 뒤에 judgment.md
  const listAt = lines.findIndex((line) => (line.startsWith('지식은 ') || line.startsWith('`docs/knowledge/servers/')) && line.includes('`gotchas.md`') && !line.includes('judgment.md'))
  if (listAt >= 0) {
    const line = lines[listAt] ?? ''
    // '공책' 은 옛 이름 — 이미 만든 에이전트 문서에 남은 글을 찾을 때만 쓰고, 넣는 글은 지식 베이스로
    const named = ['`gotchas.md`(공책)', '`gotchas.md`(지식 베이스)'].find((text) => line.includes(text))
    lines[listAt] = named
      ? line.replace(named, '`gotchas.md`(지식 베이스) · `judgment.md`(판단 재료 — 결정 기록 · 위험 지도 · 중요한 것 · 알려진 빚)')
      : line.replace('`gotchas.md`', '`gotchas.md` · `judgment.md`')
    added.push('지식 목록')
  }
  // 4 보고 — 첫 문단 끝에 "판단 재료:" 한 줄(BE 계약 변경 문단 앞)
  if (!lines.some((line) => line.includes('판단 재료:'))) {
    const report = sectionRange(lines, '## 보고')
    if (!report) missed.push('"## 보고" 절이 없어 판단 재료 줄을 못 넣음 — 손으로')
    else {
      let at = report[0] + 1
      while (at < report[1] && !lines[at]?.trim()) at += 1
      while (at < report[1] && lines[at]?.trim()) at += 1
      lines.splice(at, 0, parts.reportLine)
      added.push('보고 판단 재료 줄')
    }
  }
  return { added, missed, text: lines.join('\n') }
}

/**
 * @param {{ athenaRoot: string, packDir: string, config: { repos?: any[], servers?: { name: string, host?: string, agents?: string[] }[] }, write?: boolean }} options
 * @returns {{ path: string, kind: 'profile' | 'judgment', state: 'add' | 'kept' | 'skip', added: string[], missed: string[] }[]}
 */
export const backfillJudgment = ({ athenaRoot, packDir, config, write = false }) => {
  const templates = join(athenaRoot, 'docs/templates/pack')
  const agentTemplate = readFileSync(join(templates, 'agent.md'), 'utf8')
  const judgmentTemplate = readFileSync(join(templates, 'judgment.md'), 'utf8')
  /** @type {{ path: string, kind: 'profile' | 'judgment', state: 'add' | 'kept' | 'skip', added: string[], missed: string[] }[]} */
  const results = []
  const seen = new Set()
  // 프로필 하나 · judgment.md 하나 — 레포 담당과 서버(-ops)가 같이 쓴다
  /** @param {string} profile @param {string} template @param {string} judgment @param {string} judgmentText */
  const visit = (profile, template, judgment, judgmentText) => {
    if (seen.has(profile)) { /* 이미 봤다 */ }
    else if (!existsSync(profile)) results.push({ path: profile, kind: 'profile', state: 'skip', added: [], missed: ['프로필이 없다 — bin/athena scaffold(서버는 server add)가 만든다(먼저 말하기 절 포함)'] })
    else {
      const text = readFileSync(profile, 'utf8')
      if (text.split('\n').some((line) => line.startsWith(SPEAK_FIRST))) results.push({ path: profile, kind: 'profile', state: 'kept', added: [], missed: [] })
      else {
        const patched = addSpeakFirst(text, speakFirstParts(template))
        if (write && patched.added.length) writeFileSync(profile, patched.text)
        results.push({ path: profile, kind: 'profile', state: patched.added.length ? 'add' : 'skip', added: patched.added, missed: patched.missed })
      }
    }
    seen.add(profile)
    if (seen.has(judgment)) return
    seen.add(judgment)
    if (existsSync(judgment)) results.push({ path: judgment, kind: 'judgment', state: 'kept', added: [], missed: [] })
    else {
      if (write) writeIfMissing(judgment, judgmentText, [])
      results.push({ path: judgment, kind: 'judgment', state: 'add', added: ['뼈대(절 넷)'], missed: [] })
    }
  }
  for (const repo of config.repos ?? []) {
    for (const target of targetsOf(repo)) {
      // 프로필 · 지식 폴더는 여러 자리가 같이 쓸 수 있다(에이전트 여럿이 한 레포 · 한 에이전트가 여러 앱) — visit 이 한 번만 본다
      const values = { knowledge: target.knowledge, knowledgeLabel: target.knowledge }
      visit(join(packDir, 'agents', `${target.agent}.md`), fill(agentTemplate, values), join(packDir, 'knowledge', target.knowledge, 'judgment.md'), fill(judgmentTemplate, values))
    }
  }
  const serverAgent = readFileSync(join(templates, 'server-agent.md'), 'utf8')
  const serverJudgment = readFileSync(join(templates, 'server-judgment.md'), 'utf8')
  for (const server of config.servers ?? []) {
    const values = { name: server.name, host: server.host ?? '', agent: `${server.name}-ops` }
    for (const agent of server.agents ?? [values.agent]) {
      visit(join(packDir, 'agents', `${agent}.md`), fill(serverAgent, { ...values, agent }), join(packDir, 'knowledge', 'servers', server.name, 'judgment.md'), fill(serverJudgment, values))
    }
  }
  return results
}
