#!/usr/bin/env node
/**
 * 아테나 현황판 — 로컬 서버를 띄워 지금 무슨 일이 돌아가는지 브라우저에서 실시간으로 본다.
 *
 *   node scripts/board/server.mjs            # http://localhost:4700 (ATHENA_BOARD_PORT 로 변경)
 *   /board                                   # 아테나 세션에서 — 뒤에서 띄우고 브라우저를 연다(scripts/board.sh)
 *
 * 보여주는 것 (로컬 파일·명령에서 읽는다)
 *   - 카드: 이슈(issues/*.md) · 계획서(plans/**\/*.md 의 Checkpoint Status) — 페이지 첫 화면은 해결할 이슈 목록, 계획서는 앱 [작업] · pane [상세] 가 /api/state 로 읽는다
 *   - 지금 동작 중: 화면(Athena Studio) pane 의 에이전트(agent_status), 백그라운드 서브에이전트 로그, 워크트리
 *   - 머리: 마지막 sync, 다이어그램 점검 결과는 /board 에서 따로 돌리지 않는다(무겁다)
 *
 * 3초마다 모아서 바뀐 게 있으면 SSE(/events)로 밀어 준다. 브라우저는 새로고침하지 않아도 된다.
 *
 * 쓰기는 두 가지뿐이다 (브라우저 버튼)
 *   - POST /api/move   카드를 다른 칸으로 — 이슈 frontmatter status, 계획서 Checkpoint Status(md 와 html 의 plan-md 사본 둘 다)
 *   - POST /api/dispatch (이슈 [작업 시작] → "담당 에이전트로 바로(조사만)") 이슈마다 워크트리(.worktrees/<레포>/issue-<이슈>, 운영 기준 ref · detached — 조사 전용, 코드 수정 없음)를 만들고
 *     담당 에이전트를 그 레포 workspace 에 새 pane 으로 띄운다(scripts/delegate.sh --cwd). 한 레포에서 여러 이슈를 동시에 돌려도 부딪히지 않게
 *   - POST /api/worktree-remove 끝난 이슈의 워크트리를 지운다(미커밋 변경이 있으면 거부)
 *   - POST /api/delete 카드를 휴지통(.board-trash/<날짜>/)으로 옮긴다 — 이슈면 연결된 경량 계획서·워크트리도. 되돌릴 수 있게 지우지 않는다
 *   - POST /api/archive 끝난 카드를 archive/<이름>/ 한 폴더로 보관 — issue.md · plan.md(· plan.html) · meta.json(archive.mjs), 이슈 워크트리 정리. 보드에서 사라지고 히스토리 탭에 뜬다
 *   - GET  /api/history      보관된 일 목록 · /api/history/item?dir= 한 건의 이슈·계획서 원문
 *   - GET  /api/memory       아테나 메모리(~/.claude/projects/<원본 레포>/memory · autoMemoryDirectory) 목록·본문 — 읽기 전용
 *   - GET  /api/learn        [학습] 탭 — 학습 후보·학습한 내용·넣기/버리기 수 · POST /api/learn-{apply,batch,discard,edit,candidate-edit,remove,tidy}(learn.mjs — tidy 는 지식 베이스 정리 후보의 줄 하나 지우기·그대로 두기)
 *   - POST /api/hermes-new 이슈 [작업 시작] → 아테나: 새 아테나 pane(이름은 '<레포> · <이슈 제목>')을 열어 그 안에서 처리한다 — 떠 있는 아테나 대화에 섞지 않는다
 *   - GET  /api/github-issues GitHub 이슈 감시(github-issues.mjs · 팩 레포 "githubIssues": true)가 5분마다 가져와 새 아테나 pane 에 맡긴 것(최근 24시간) — 스튜디오 모니터가 읽는다
 *   - POST /api/action 이미 떠 있는 아테나·에이전트 pane 에 지시문을 입력한다(scripts/screen pane send-text + Enter)
 *                      결정 콘솔이 plan(계획서 경로)을 같이 주면 그 계획서의 결정 요청에 답을 적고(answered) 지시 앞에 [요청 <id>] 를 붙인다(docs/requests.md)
 *                      decisions(콘솔이 보여 준 결정 id)가 지금 html 의 결정과 다르면 답을 적지도 넣지도 않고 409 { stale: true } — 없으면(옛 콘솔) 지금처럼 받는다
 *     정식 계획서 결정 콘솔(/plans/*.html)의 [이대로 진행] 도 이걸로 PLAN.leadPane 에 보낸다
 *   브라우저가 보내기 전에 지시문을 보여주고 고치게 한다
 * 다른 사이트가 localhost 로 요청을 보내 아테나에 지시를 넣지 못하게, 서버를 띄울 때마다 만드는 토큰과
 * Origin 이 맞는 요청만 받는다.
 */
import { createServer } from 'node:http'
import { chmodSync, readFileSync, readdirSync, statSync, existsSync, writeFileSync, rmSync, mkdirSync, renameSync, realpathSync } from 'node:fs'
import { join, dirname, relative, basename, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { archiveBundle, commitArchive, listHistory, readHistoryItem } from './archive.mjs'
import { answerRequest, cancelRequest, listRequests, openRequest, withNoOpenQuestion } from '../lib/requests.mjs'
import { doneTimes, observePlanStatus, planActivity, planKeyOf, readEvents } from '../lib/events.mjs'
import { autoFlowOf, planProgress } from './plan-progress.mjs'
import { groupByPlan, parseSinceDate, summarize } from '../lib/metrics.mjs'
import { planTitles } from './plan-titles.mjs'
import { scanSessions, workTotals } from '../lib/session-work.mjs'
import { codexHome } from '../lib/codex-local.mjs'
import { applyBatch, applyLearn, checkLearnWithJev, discardLearn, discardMany, editCandidates, editLearned, isLearnIssue, listLearn, removeLearned, tidyLine } from './learn.mjs'
import { updatePlan, withPlanLock, writeAtomic } from '../lib/plan-update.mjs'
import { STATUS_WORD } from '../lib/plan-status.mjs'
import { liveCheckReason } from '../lib/live-check.mjs'
import { createHandoffWatch, handoffStateOf, HANDOFF_EVERY_MS } from '../lib/handoff.mjs'
import { jevEnabled } from '../lib/jev.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { bodyIdOf, boardPort, githubOrg, loadConfig, paths, prLinkPattern } from '../lib/config.mjs'
import { isSelfIssueRepo, selfIssueRepo } from '../lib/athena-bug-issue.mjs'
import { isPackBody } from '../lib/bodies.mjs'
import { autoMergeRepos, autoReviewAction, directMergeStatus, prBaseOf, prDoneHeldByDirect, claimAutoReview, needsReview, REOPEN_STATUS } from '../lib/pr-auto.mjs'
import { screen, screenName, screenText, submitToPane } from '../lib/screen.mjs'
import { paneNameOf, repoLabelOfValue } from '../lib/pane-name.mjs'
import { createDelivery, menuOpen } from './pane-delivery.mjs'
import { reconcileTurns } from './turn-watch.mjs'
import { createLeadNotifier } from '../lib/lead-notice.mjs'
import { recoverShellStart } from './shell-start.mjs'
import { memoryDirOf, projectDirOf } from './claude-paths.mjs'
import { codexMemorySources } from './codex-memory.mjs'
import { createGithubIssueWatch, GITHUB_ISSUES_EVERY_MS, watchedRepos } from './github-issues.mjs'
import { frontValue } from '../lib/front-value.mjs'
import { cleanupWorktree, withCleanupLine, worktreePathsOf } from './worktree-cleanup.mjs'
import { createWorktreeSweep, SWEEP_TICK_MS } from './worktree-sweep.mjs'
import { branchFinished, CLOSE_AFTER_MS, closeBlock, createCloseTimer, hasDraft, openStepsFor, paneIdle, prBranchesOf, REST_CLOSE_MS, restedLong } from './pane-close.mjs'
import { languageOf, readDictionaries, translate } from './i18n.mjs'
import { autoDoneDone, autoReopenedFor, clearReopened, needsAutoReopen, reopenLines, boardPaneOf, boundPaneIds, checkpointOf, DONE_KEEP_DAYS, field, followUpDue, followUpIssue, hasOpenSteps, issueLinksOf, nextPaneWatch, plain, TEMPLATE_PLACEHOLDER_LINES, planFiles, planRefs, progressOf, PROTECTED_BRANCH, readPaneSessions, statusOf } from './plan-bind.mjs'

// pane 의 차례 상태 파일(scripts/lib/agent_turn.py) — 없거나 못 읽으면 null
const paneTurn = (paneId) => {
  if (!BOOT_PATHS.state) return null
  try {
    return JSON.parse(readFileSync(join(BOOT_PATHS.state, 'agent-turn', `${paneId}.json`), 'utf8'))
  } catch {
    return null
  }
}
// 묶인 pane 의 마지막 차례 시각(ms) — 차례 상태 파일의 ts(초). 없으면 0
const paneTurnAt = (paneId) => (Number(paneTurn(paneId)?.ts) || 0) * 1000
// 자동 리뷰 대기열에 든 계획서(*.json — 기다림 · *.json.working — 처리기가 리뷰하는 중). 자리는 scripts/pr-auto.mjs QUEUE_DIR 와 같은 규칙.
// 대기열 파일의 plan 은 넣은 쪽에 따라 절대 경로일 수 있어 plans/ 뒤로 맞춘다. 못 읽으면 빈 목록(진행 칸에서 'review' 만 빠진다)
const queuedPlans = () => {
  const realRoot = realpathSync(ROOT)
  const packKey = BOOT_PATHS.mode === 'packs' ? `:${BOOT_PATHS.packId}` : ''
  const dir = process.env.ATHENA_PR_AUTO_QUEUE || (BOOT_PATHS.mode === 'packs' ? join(BOOT_PATHS.packDataReal, 'state', 'pr-auto-queue') : `/tmp/athena-pr-auto-queue-${createHash('sha1').update(realRoot + packKey).digest('hex').slice(0, 8)}`)
  const plans = new Set()
  let files = []
  try { files = readdirSync(dir).filter((file) => /\.json(\.working)?$/.test(file)) } catch { return plans }
  for (const file of files) {
    try { plans.add(planKeyOf(String(JSON.parse(readFileSync(join(dir, file), 'utf8')).plan ?? ''))) } catch { /* 처리기가 막 옮긴 파일 */ }
  }
  return plans
}
// 일하는 pane 의 "지금" 은 10분 단위로 내린다 — 수집(3초)마다 값이 바뀌면 화면 · 폰에 변경을 계속 보낸다
const ACTIVITY_STEP_MS = 10 * 60_000
// 계획서 카드마다 진행 칸 넷(waitingFor · lastActivity · stage · stale)을 채운다. 열린 요청을 못 읽으면 요청 몫 'answer' 만 빠진다(앱 workList 가 요청으로 다시 본다)
const fillProgress = (plans, paneStatuses, now) => {
  // 열린 요청을 둘로 — 질문(Question) · 권한 창 알림(키 perm:<pane> — pane 이 창에서 멈춘 것이라 Prompt). 둘 다 사용자 답을 기다린다
  let requested = new Set()
  let permitted = new Set()
  try {
    const open = listRequests(ROOT).requests.filter((request) => request.links?.plan)
    const isPermission = (request) => String(request.dedupeKey ?? '').startsWith('perm:')
    requested = new Set(open.filter((request) => !isPermission(request)).map((request) => request.links.plan))
    permitted = new Set(open.filter(isPermission).map((request) => request.links.plan))
  } catch (error) { console.log(`⚠️ 진행 칸 — 요청을 읽지 못했다: ${error.message}`) }
  const queued = queuedPlans()
  const activity = planActivity(ROOT)
  const workingAt = Math.floor(now / ACTIVITY_STEP_MS) * ACTIVITY_STEP_MS
  for (const plan of plans) {
    // 일하는 pane 은 지금 움직이는 중 · 쉬는 pane 은 마지막 차례 시각
    const paneAt = Math.max(0, ...plan.agents.map((id) => (paneStatuses.get(id) === 'working' ? workingAt : paneTurnAt(id))))
    // 리뷰 pane(Review · Security review 줄)이 일하면 리뷰를, 그 밖의 묶인 pane 이 일하면 에이전트를 기다린다
    const reviewPanes = new Set(plan.flow.reviewPanes)
    const reviewing = plan.agents.some((id) => reviewPanes.has(id) && paneStatuses.get(id) === 'working')
    const working = plan.agents.some((id) => !reviewPanes.has(id) && paneStatuses.get(id) === 'working')
    const events = activity.get(plan.id)
    // 묶인 pane 이 입력 대기(권한 · 고르기 창 — plan.waiting)거나 권한 창 알림 요청이 열려 있어도 사용자 답을 기다린다 — 이유 칸은 prompt
    Object.assign(plan, planProgress(plan, { requested: requested.has(plan.id), prompt: Boolean(plan.waiting) || permitted.has(plan.id), queued: queued.has(plan.id), reviewing, working, eventAt: events?.at ?? 0, fresh: events?.fresh ?? 0, paneAt, now }))
  }
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
// 화면 문구 사전(i18n/<언어>.json) — 앱이 본체 .claude/settings.local.json 에 적은 언어를 부를 때마다 읽는다(앱에서 바꾸면 바로 따른다)
const DICTIONARIES = readDictionaries(join(ROOT, 'scripts/board/i18n'))
/** 화면에 돌려주는 글 — 콘솔 로그 · 계획서에 적는 글 · 에이전트 지시문은 번역하지 않는다 @param {string} key @param {Record<string, unknown>} [values] */
const say = (key, values) => translate(DICTIONARIES, languageOf(ROOT))(key, values)
const PORT = boardPort(ROOT)   // ATHENA_BOARD_PORT → 본체 athena.config.json boardPort → 4700
// 여러 팩 — 뜰 때의 팩·세대를 기억한다. 쓰기 요청 때 지금 팩·세대와 다르면 409 stale-generation(팩을 갈아 끼운 뒤 남은 현황판이 다른 팩에 쓰지 않게)
const BOOT_PATHS = paths(ROOT)
const BOOT_PACK = BOOT_PATHS.mode === 'packs' ? (() => {
  let pack = {}
  try { pack = JSON.parse(readFileSync(join(BOOT_PATHS.packDir, 'pack.json'), 'utf8')) } catch { /* 빈 팩 자리(pack new 직후) */ }
  // bodyId · core(뜰 때의 코어 커밋) · instance(뜰 때마다 새 값) — 스튜디오가 "어느 본체의 어느 코드로 뜬 현황판인지" 안다
  let core = null
  try { core = execFileSync('git', ['-C', ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null } catch { /* git 아님 */ }
  return { id: BOOT_PATHS.packId, packId: pack.id ?? null, name: pack.name ?? BOOT_PATHS.packId, generation: BOOT_PATHS.generation, bodyId: bodyIdOf(ROOT), core, instance: randomBytes(6).toString('hex') }
})() : null
// 세대는 팩마다(paths().generation) — 다른 본체·다른 팩의 일로는 stale 이 되지 않는다
const staleGeneration = () => {
  if (!BOOT_PACK) return false
  const now = paths(ROOT)
  return now.mode !== 'packs' || now.packId !== BOOT_PACK.id || now.generation !== BOOT_PACK.generation
}
// 워크트리 자리 — 본체 .worktrees(옛 구조 · 옮긴 본체의 기존 워크트리) + 여러 팩이면 지금 팩 데이터의 worktrees(새 워크트리)
const WORKTREE_ROOTS = [...new Set([join(ROOT, '.worktrees'), BOOT_PATHS.worktrees].map((dir) => { try { return realpathSync(dir) } catch { return dir } }))]
const POLL_MS = 3000
const SUBAGENT_ACTIVE_SEC = 90 // 로그가 이 안에 바뀌었으면 "작업 중"
const SUBAGENT_RECENT_MIN = 30 // 이 안에 끝난 백그라운드 에이전트까지 보여준다

const run = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout) => resolve(error ? null : stdout))
  })

const readText = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

// ── 작업자 ──────────────────────────────────────────────────────────────
// 계획서 Checkpoint 의 Owner: · 이슈 frontmatter 의 owner: 가 정본. 없으면 그 파일을 처음 커밋한 사람,
// 커밋 전이면(plans/** 는 로컬) 이 워크스페이스의 git user.name — 로컬 파일은 이 사람이 만든 것이다
const LOCAL_USER = (() => {
  try {
    return execFileSync('git', ['-C', ROOT, 'config', 'user.name'], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
})()
// path → { author, at }. 커밋된 파일은 처음 커밋한 사람이 바뀌지 않아 계속 쓰고, 아직 없으면 1분 뒤 다시 본다
const authorCache = new Map()
const firstAuthor = async (path) => {
  const cached = authorCache.get(path)
  if (cached && (cached.author || Date.now() - cached.at < 60_000)) return cached.author
  const out = await run('git', ['-C', ROOT, 'log', '--diff-filter=A', '--format=%an', '--', relative(ROOT, path)])
  const author = out?.trim().split('\n').at(-1) ?? ''
  authorCache.set(path, { author, at: Date.now() })
  return author
}
const ownerOf = async (declared, path) => declared || (await firstAuthor(path)) || LOCAL_USER

// 숨은 폴더는 들어가지 않고 stat 이 안 되는 것(깨진 심볼릭 링크 · 훑는 사이 지워진 파일)은 건너뛴다 — 하나가 던지면 수집 전체가 실패한다(plan-bind.mjs planFiles 와 같이)
const listFiles = (dir, predicate) => {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    let stat
    try {
      stat = statSync(full)
    } catch {
      return []
    }
    if (stat.isDirectory()) return name.startsWith('.') ? [] : listFiles(full, predicate)
    return predicate(full) ? [full] : []
  })
}

// ── 계획서 ──────────────────────────────────────────────────────────────
const STATUS_COLUMN = { planned: 'plan', in_progress: 'doing', blocked: 'doing', ready_for_review: 'review', done: 'done' }

// 바깥 값(pane id · 브랜치)을 정규식에 넣을 때 — 특수문자를 글자 그대로. 치환 문자열에 바깥 값을 넣을 때는 함수형 치환으로($& · $1 · $$ 가 펼쳐지지 않게)
const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const section = (text, heading) => {
  const match = text.match(new RegExp(`^###\\s*${heading}\\s*\\n([\\s\\S]*?)(?=^##|$(?![\\s\\S]))`, 'm'))
  return match ? match[1].trim() : ''
}

// 이 계획서가 어떻게 시작됐나 — 이슈 [작업 시작] · /call · 아테나 대화(정식·경량). 카드·팝업에 한 줄로
const planOrigin = (path, text, rawAgent, issueField) => {
  const title = text.match(/^#\s+(.+)$/m)?.[1] ?? ''
  const agent = rawAgent.startsWith('(') ? '' : rawAgent   // "(정해지지 않음)" 같은 자리표시는 없는 것으로
  if (/issues\/\S+\.md/.test(issueField)) return say('srv.origin.issue')
  // /call 이 만든 계획서 — 제목은 에이전트가 작업을 시작하며 바꾸므로 파일 이름(…-작업-pane-에서-지시)으로 본다
  if (/작업 \(pane 에서 지시\)\s*$/.test(title) || /-작업-pane-에서-지시\.md$/.test(path)) return `📞 /call ${agent}`.trim()
  if (path.split('/').at(-2) !== 'task') return say('srv.origin.formal')
  if (agent === 'athena' || agent === 'hermes') return say('srv.origin.hermes')
  return agent ? say('srv.origin.chatTo', { agent }) : say('srv.origin.chat')
}
const readPlan = (path) => {
  const text = readText(path)
  if (!text) return null
  const archived = path.includes('/archive/')
  const checkpoint = checkpointOf(text)
  const statusRaw = plain(field(checkpoint, 'Status'))
  const status = statusOf(checkpoint, archived)
  const progress = progressOf(section(checkpoint, 'Progress'))
  const blocked = plain(section(checkpoint, 'Blocked').split('\n')[0] ?? '').replace(/^-\s*/, '')
  const next = plain(section(checkpoint, 'Next').split('\n').find((line) => line.trim()) ?? '').replace(/^\d+\.\s*/, '')
  // 읽은 뒤 옮겨졌으면(보관 · 이름 바꾸기) 이번 수집에서 뺀다 — 던지면 수집 전체가 실패한다
  let mtime, created
  try {
    mtime = statSync(path).mtimeMs
    created = createdAt(path)
  } catch {
    return null
  }
  const card = {
    kind: 'plan',
    created,
    id: relative(ROOT, path),
    title: plain(text.match(/^#\s+(.+)$/m)?.[1] ?? basename(path, '.md')),
    type: path.split('/').at(archived ? -2 : -2),
    // 정식 = feature·bugfix·refactor (md + html 결정 콘솔) · 경량 = plans/task
    grade: path.split('/').at(-2) === 'task' ? 'light' : 'formal',
    owner: plain(field(checkpoint, 'Owner')),
    // athena 자체 작업 — 서비스 칸반과 따로 [정비] 탭에 보인다. 경량은 Agent: athena(옛 hermes),
    // 정식은 Agent 줄이 없으니 Work ref 가 athena 체크아웃("hermes 메인 체크아웃 · main …")인 것으로 본다(FE 워크트리는 절대 경로라 안 걸린다)
    scope: ['athena', 'hermes'].includes(plain(field(checkpoint, 'Agent'))) || /^(?:athena|hermes)\b/.test(plain(field(checkpoint, 'Work ref'))) ? 'hermes' : 'service',
    status,
    statusNote: plain(statusRaw.replace(new RegExp(`^(?:${STATUS_WORD.source})\\s*[—-]?\\s*`), '')),
    column: STATUS_COLUMN[status] ?? 'plan',
    blocked: status === 'blocked' || (blocked && !/^없음/.test(blocked)) ? blocked || say('srv.blocked') : '',
    next,
    // Work ref · Review · 맡긴 아테나 pane — pane 을 묶는 줄(plan-bind.mjs — 스튜디오 앱도 같은 함수로 읽는다)
    ...planRefs(path, checkpoint),
    // PR 줄은 여러 개일 수 있다(레포·앱마다 하나) — 전부 모은다
    pr: [...checkpoint.matchAll(/^-\s*PR:\s*(.+)$/gm)].map((match) => plain(match[1])).join('\n'),
    // Issue 줄 — 이 계획서가 맡은 이슈들(여럿이면 이어 적는다 · issueLinksOf). issue 는 그 첫째(이어 갈 이슈 · 출처 표시)
    issues: issueLinksOf(plain(field(checkpoint, 'Issue'))),
    issue: issueLinksOf(plain(field(checkpoint, 'Issue')))[0] ?? '',
    // 묶음 크기 — 보관해 archive/<폴더>/issue.md 로 바뀐 이슈도 센다(보관된 계획서에 남은 이슈가 묶음으로 계속 보이게 · followBundle)
    bundleSize: issueLinksOf(plain(field(checkpoint, 'Issue'))).length + (plain(field(checkpoint, 'Issue')).match(/archive\/[^\s,·)`/]+\/issue\.md/g) ?? []).length,
    origin: planOrigin(path, text, plain(field(checkpoint, 'Agent')), plain(field(checkpoint, 'Issue'))),
    updated: plain(field(checkpoint, 'Updated')),
    handoff: handoffStateOf(checkpoint),
    progress,
    archived,
    mtime,
    html: existsSync(path.replace(/\.md$/, '.html')) ? relative(ROOT, path.replace(/\.md$/, '.html')) : null,
  }
  // 진행 칸 재료(자동 리뷰 · 바로 머지 줄) — collect() 가 진행 칸을 채울 때만 읽는다. /api/state 에 실리지 않게 숨긴 칸
  Object.defineProperty(card, 'flow', { value: autoFlowOf(checkpoint), enumerable: false })
  return card
}

// 카드의 "시작" 시각 — 파일이 처음 생긴 때. birthtime 이 없거나(0) 수정 시각보다 뒤면 파일명 앞 YYYYMMDD 를 쓴다
const createdAt = (path) => {
  const { birthtimeMs, mtimeMs } = statSync(path)
  if (birthtimeMs > 0 && birthtimeMs <= mtimeMs) return birthtimeMs
  const day = basename(path).match(/^(\d{4})(\d{2})(\d{2})/)
  return day ? new Date(`${day[1]}-${day[2]}-${day[3]}T00:00:00+09:00`).getTime() : mtimeMs
}

// ── 이슈 ────────────────────────────────────────────────────────────────
// repo 값(`<레포>`, 모노레포 `<레포>/<앱>`·`<레포>/packages`)으로 담당 에이전트를 찾는다. 정본은 설정(scripts/lib/config.mjs)
// 빈 팩 자리(pack new 직후 · /setup 전)에도 뜬다 — 팩이 없으면 레포 없는 설정으로
const config = (() => { try { return loadConfig(ROOT) } catch { return { repos: [] } } })()
const ORG = githubOrg(config)
const AGENT_NAMES = new Set(readdirSync(join(ROOT, '.claude/agents')).map((name) => name.replace(/\.md$/, '')))
// 에이전트 → 담당 레포·운영 기준 브랜치 (워크트리를 어디서 어떤 ref 로 만들지)
const workspaceOf = (agent) => {
  for (const repo of config.repos) {
    if (repo.agents?.includes(agent)) return { repo: repo.name, branch: repo.branch }
    if (repo.packagesAgent === agent) return { repo: repo.name, branch: repo.branch }
    for (const app of Object.values(repo.apps ?? {})) if (app.agent === agent) return { repo: repo.name, branch: app.branch }
  }
  return null
}
const issueWorktree = (issueId, agent) => {
  const target = workspaceOf(agent)
  if (!target) return null
  const slug = `issue-${basename(issueId, '.md')}`
  // 실제 경로로 — 여러 팩이면 <데이터>/packs/<id>/worktrees(Work ref 가 팩을 갈아 끼운 뒤에도 그 팩을 가리키게)
  return { ...target, path: join(BOOT_PATHS.worktrees, target.repo, slug), rel: `.worktrees/${target.repo}/${slug}` }
}
const agentForRepo = (repoValue) => {
  const [repoName, app] = repoValue.split('/')
  const repo = config.repos.find((entry) => entry.name === repoName)
  if (!repo) return ''
  if (app === 'packages') return repo.packagesAgent || ''
  if (app && repo.apps?.[app]) return repo.apps[app].agent || ''
  return repo.agents?.[0] || ''
}
const ISSUE_COLUMN = { open: 'issue', planned: 'plan', in_progress: 'doing', done: 'done', wontfix: 'done' }
// 묶음(계획서 Issue: 줄에 이슈 둘 이상)의 이슈는 파일 status 가 open · planned 여도 계획서 Status 를 따라 보인다 — 열림에 남아
// [작업 시작] 이 새 계획서를 만들지 않게. 파일은 고쳐 쓰지 않는다(이슈 status 는 아테나가 옮긴다 · 현황판은 사용자가 카드를 옮길 때만 쓴다).
// 이슈 하나(옛 형식)는 그대로 — 현황판이 만드는 이어 갈 이슈(open + Issue 줄 하나)는 [작업 시작] 으로 계획서를 이어 간다
const BUNDLED_ISSUE_STATUS = { planned: 'planned', in_progress: 'in_progress', blocked: 'in_progress', ready_for_review: 'in_progress', done: 'in_progress' }
const followBundle = (issue, plan) => {
  if (plan.bundleSize < 2 || !plan.issues.includes(issue.id) || !['open', 'planned'].includes(issue.status)) return
  issue.status = BUNDLED_ISSUE_STATUS[plan.status] ?? issue.status
  issue.column = ISSUE_COLUMN[issue.status] ?? issue.column
}

const readIssue = (path) => {
  const text = readText(path)
  if (!text) return null
  const front = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? ''
  const meta = Object.fromEntries(
    front
      .split('\n')
      .map((line) => line.match(/^([\w-]+):\s*(.*)$/))
      .filter(Boolean)
      .map((match) => [match[1], frontValue(match[2])]),
  )
  const body = text.slice(front ? text.indexOf('---', 3) + 3 : 0).trim()
  const status = meta.status || 'open'
  // 읽은 뒤 옮겨졌으면 이번 수집에서 뺀다(readPlan 과 같이)
  let mtime, created
  try {
    mtime = statSync(path).mtimeMs
    created = createdAt(path)
  } catch {
    return null
  }
  return {
    kind: 'issue',
    id: relative(ROOT, path),
    title: meta.title || basename(path, '.md'),
    status,
    column: ISSUE_COLUMN[status] ?? 'issue',
    repo: meta.repo || '',
    // repo: athena-studio(팩에 코어 레포가 있을 때) · athena(없을 때 · 옛 이슈는 hermes) 는 아테나 자체 이슈 — 코어 담당 에이전트가 코어 정본 레포에서 브랜치 · PR 로 고치고 그 PR(pr:)이 머지되면 끝(옛 이슈는 fix: 커밋)
    scope: isSelfIssueRepo(meta.repo) ? 'hermes' : 'service',
    severity: meta.severity || '',
    type: meta.kind || '',
    source: meta.source || '',
    plan: meta.plan || '',
    agent: meta.agent || agentForRepo(meta.repo || ''),
    owner: meta.owner || '',
    fix: meta.fix || '',
    pr: meta.pr || '',
    reason: meta.reason || '',
    body,
    summary: plain(body.split('\n').find((line) => line.trim() && !line.startsWith('#')) ?? ''),
    created,
    mtime,
  }
}

// ── 완료 가능 판정 ───────────────────────────────────────────────────────
// 전부 파일·git·GitHub 에서 기계적으로 확인되는 신호만 쓴다. 판정은 배지일 뿐, 옮기는 건 사람이다
const prCache = new Map() // pr → { state, at }
// org — PR 주소에 적힌 조직(없으면 팩 github.org)
const prState = async (repoName, pr, org = ORG) => {
  const key = `${org}/${repoName}#${pr}`
  const cached = prCache.get(key)
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.state
  const out = await run('gh', ['pr', 'view', String(pr).replace(/^#/, ''), '--repo', `${org}/${repoName}`, '--json', 'state', '--jq', '.state'], { timeout: 15_000 })
  const state = out?.trim() || 'UNKNOWN'
  prCache.set(key, { state, at: Date.now() })
  return state
}

// 계획서 PR 줄의 GitHub PR 상태·base — 머지된 것은 바뀌지 않으니 계속 기억하고, 나머지는 5분마다 다시 본다
const prInfoCache = new Map()
const prInfo = async (repoName, number) => {
  const key = `${repoName}#${number}`
  const cached = prInfoCache.get(key)
  if (cached && (cached.state === 'MERGED' || Date.now() - cached.at < 5 * 60_000)) return cached
  const out = await run('gh', ['pr', 'view', String(number), '--repo', `${ORG}/${repoName}`, '--json', 'state,baseRefName,mergedAt,headRefOid'], { timeout: 15_000 })
  let info = { state: 'UNKNOWN', base: '', mergedAt: '', head: '' }
  try { const json = JSON.parse(out ?? ''); info = { state: json.state, base: json.baseRefName, mergedAt: json.mergedAt ?? '', head: json.headRefOid ?? '' } } catch { /* gh 실패 — 다음에 다시 */ }
  const entry = { ...info, at: Date.now() }
  prInfoCache.set(key, entry)
  return entry
}

// 계획서의 PR 이 전부 머지되면(GitHub state MERGED — 어느 base 든) 계획서를 자동으로 완료로. 하나라도 열려 있으면(OPEN·확인 실패) 그대로 둔다.
// 머지 없이 닫힌 것(CLOSED — 취소·다른 PR 로 대체)은 판정에서 빼고, 머지된 PR 이 하나도 없으면 옮기지 않는다.
// Progress 에 단계 칸(`N단계` · `(단계)` 표시 — 맨 앞 칸 · 들여 쓴 칸 모두)이 남아 있으면 옮기지 않는다 — 단계 PR 사이 틈에 완료 · 보관되지 않게(plan-bind.mjs hasOpenSteps).
// 진행 중·리뷰 계획서만, Status 줄만 바꾼다(정식이면 html 사본도)
// 학습 루프 5단계 — 내 계획서의 PR 이 모두 머지되면 배우기 검토자 대기열에 넣는다(scripts/learn-review.mjs).
// 표시는 PR 번호 묶음(merged-<번호들>) — 계획서 "- Learn review:" 줄에 같은 표시가 있으면 learn-review 가 건너뛴다
// 이 날짜 이후에 머지된 PR 만 — 기능을 켠 날보다 전에 끝난 작업은 자동으로 돌리지 않는다(지난 작업은 "배운 거 정리해줘"로 수동)
const LEARN_SINCE = '2026-10-09'
const learnQueued = new Set()
const enqueueLearn = (planId, mark, infos = []) => {
  if (infos.length && infos.every((info) => String(info.mergedAt).slice(0, 10) < LEARN_SINCE)) return
  const key = `${planId}@${mark}`
  if (learnQueued.has(key)) return
  learnQueued.add(key)
  const child = spawn(process.execPath, [join(ROOT, 'scripts/learn-review.mjs'), '--enqueue', '--plan', planId, '--head', mark], { cwd: ROOT, detached: true, stdio: 'ignore' })
  // 넣지 못했으면 다음 확인 때 다시 넣는다(넣기 전에 표시만 해 두면 이 현황판이 켜져 있는 동안 다시 시도하지 않는다)
  child.on('exit', (code) => { if (code !== 0) learnQueued.delete(key) })
  child.on('error', () => learnQueued.delete(key))
  child.unref()
  console.log(`📚 배우기 검토 대기열 ${planId} (${mark})`)
}
const mergedMark = (infos) => `merged-${infos.map((info) => info.number).sort().join('-')}`

// ── Jev(scripts/lib/jev.mjs) — 키(TYPESAFE_API_KEY)가 없으면 아무것도 하지 않는다 ─────────────
// 학습 후보가 지식 베이스 기존 줄과 같은지(scripts/board/learn.mjs checkLearnWithJev) — 1분에 한 번, 겹쳐 돌지 않게(한 번에 후보 몇 개까지는 learn.mjs JEV_PER_RUN)
const LEARN_JEV_EVERY_MS = 60 * 1000
let learnJevAt = 0
let learnJevRunning = false
const checkLearnJev = () => {
  if (!jevEnabled() || learnJevRunning || Date.now() - learnJevAt < LEARN_JEV_EVERY_MS) return
  learnJevAt = Date.now()
  learnJevRunning = true
  checkLearnWithJev().then((done) => {
    for (const line of done) console.log(`🤖 Jev ${line}`)
    if (done.length) refresh()
  }).catch((error) => console.error(`⚠️ Jev 학습 후보 점검 실패: ${error.message}`)).finally(() => { learnJevRunning = false })
}

// 일반 빈 칸을 남기고 자동 완료했으면 Status 설명 끝에 남은 칸 수를 적는다 — 아테나 pane 에는 넣지 않는다(할 일 없는 알림이 차례 하나를 쓴다 · 2026-11-26)
const leftoverNote = (plan) => (plan.progress?.open ? ` · 남은 빈 칸 ${plan.progress.open}개` : '')
// 맡은 아테나의 다음 입력에 붙을 한 줄을 차례 상태 폴더에 남긴다 — 종류(prefix) · 계획서(· 이유)마다 파일 하나
const leaveForLead = (plan, prefix, line, summary, reason = '') => {
  const folder = join(BOOT_PATHS.state, 'agent-turn')
  mkdirSync(folder, { recursive: true })
  const name = `${prefix}-${createHash('sha1').update(reason ? `${plan.id}\n${reason}` : plan.id).digest('hex').slice(0, 12)}`
  const item = { id: name, plan: plan.id, lead: String(plan.leadPane).split(/\s+/)[0], line: `[현황판 → 아테나] ${line} · 계획서 ${plan.id}`, summary }
  writeFileSync(join(folder, `.${name}.tmp`), `${JSON.stringify({ done_missed: [item] })}\n`)
  renameSync(join(folder, `.${name}.tmp`), join(folder, `${name}.json`))
}
// 남은 빈 칸이 있으면 맡은 아테나의 다음 입력에 한 줄 붙게 남긴다(F1 과 같은 길 — 입력 훅 pane-session.py 가 state/agent-turn/*.json 의 done_missed 를 읽는다).
// 아테나가 남은 일을 이슈로 올릴 계기다 — pane 에 넣지는 않는다. 계획서마다 파일 하나(board-<지문>.json · pane 번호가 아니라 차례 감시는 읽지 않는다).
// 담당(Lead pane)을 줄에 같이 적는다 — 완료된 계획서는 곧 자동 보관돼 경로가 바뀌니 입력 훅이 그때는 계획서에서 담당을 못 읽는다. 담당이 없으면 집을 쪽이 없어 남기지 않는다
const noteLeftoverForLead = (plan, reason) => {
  if (!plan.progress?.open || !plan.leadPane) return
  try {
    leaveForLead(plan, 'board', '자동 완료', `${reason} — 남은 일은 이슈로 올린다`)
  } catch (error) { console.log(`⚠️ 남은 빈 칸 알림을 남기지 못함 ${plan.id}: ${error.message}`) }
}
// 자동 완료 실패는 계획서 · 이유마다 한 번만 찍는다(Live check 거부처럼 고칠 때까지 매 주기 같은 이유가 난다)
const autoDoneFailNoted = new Set()
// 운영 확인(Live check) 거부는 맡은 아테나의 다음 입력에도 한 줄 — 아테나가 모르면 계획서가 확인 필요로 계속 남는다.
// 알린 이유를 파일에 남겨 서버를 다시 켜도 계획서 · 이유마다 한 번만(차례 파일은 아테나가 집으면 지워져 표시로 못 쓴다)
const LIVE_NOTED_FILE = join(BOOT_PATHS.state, 'live-check-noted.json')
const noteLiveRefusal = (plan) => {
  if (!plan.leadPane) return
  const live = liveCheckReason(readText(join(ROOT, plan.id)) || '', freshConfig())
  if (!live) return
  let noted = {}
  try { noted = JSON.parse(readFileSync(LIVE_NOTED_FILE, 'utf8')) } catch {}
  // 계획서마다 알린 이유 목록 — 옛 값은 마지막 이유 글 하나였다
  const reasons = [noted[plan.id] ?? []].flat()
  if (reasons.includes(live)) return
  try {
    leaveForLead(plan, 'board-live', '자동 완료 거부', `운영 확인 줄을 채워 주세요 — ${live}`, live)
    writeAtomic(LIVE_NOTED_FILE, `${JSON.stringify({ ...noted, [plan.id]: [...reasons, live] }, null, 2)}\n`)
  } catch (error) { console.log(`⚠️ 운영 확인 거부 알림을 남기지 못함 ${plan.id}: ${error.message}`) }
}
const noteAutoDoneFail = (plan, error) => {
  const { id } = plan
  noteLiveRefusal(plan)
  if (autoDoneFailNoted.has(`${id}\n${error}`)) return
  autoDoneFailNoted.add(`${id}\n${error}`)
  console.log(`⚠️ 자동 완료 실패 ${id}: ${error}`)
}
const openStepsNoted = new Set() // 보류 알림은 PR 묶음마다 한 번만(매 3초 같은 줄을 찍지 않게)
const autoDonePlans = async (plans, panesAvailable) => {
  // pane 목록을 읽지 못하면 닫힘을 확인할 수 없다.
  const targets = plans.filter((plan) => panesAvailable && !plan.agents.length && !plan.archived && (plan.status === 'ready_for_review' || plan.status === 'in_progress') && /\/pull\/\d+/.test(plan.pr))
  await Promise.all(targets.map(async (plan) => {
    const links = [...new Set([...plan.pr.matchAll(prLinkPattern(ORG))].map((match) => `${match[1]}#${match[2]}`))]
    const infos = await Promise.all(links.map(async (link) => {
      const [repoName, number] = link.split('#')
      return { number, ...(await prInfo(repoName, number)) }
    }))
    const counted = infos.filter((info) => info.state !== 'CLOSED')
    if (!counted.length || counted.some((info) => info.state !== 'MERGED')) return
    // 남은 단계 칸(`N단계` · `(단계)` 표시 — 2026-11-01)이 있으면 옮기지 않는다 — 단계마다 PR 을 나눠 올리는 계획서가 단계 PR 을 머지한 틈마다
    // 완료(그 뒤 자동 보관)되던 것(2026-10-27). 일반 빈 칸은 막지 않고 Status 설명에 남은 칸 수를 적는다(plan-bind.mjs · leftoverNote)
    if (hasOpenSteps(plan.progress)) {
      const key = `${plan.id}@${mergedMark(counted)}`
      if (!openStepsNoted.has(key)) { openStepsNoted.add(key); console.log(`⏸ 자동 완료 보류 ${plan.id} — PR 은 모두 머지됐지만 남은 단계 칸 ${plan.progress.steps}개`) }
      return
    }
    // 이 PR 묶음으로 이미 한 번 자동 완료했는데 지금 done 이 아니면 사람이 추가 요청으로 되돌린 것이다 — 새 PR 이 PR 줄에 들어오기 전까지 다시 덮지 않는다
    const planText = readText(join(ROOT, plan.id)) || ''
    // PR 과 바로 머지 기록이 섞인 계획서 — 바로 머지 쪽(새 작업)이 머지 확인 대기 등이면 PR 이 모두 머지됐어도 아직 끝이 아니다
    if (prDoneHeldByDirect(planText)) return
    if (autoDoneDone(planText, mergedMark(counted)) && !autoReopenedFor(planText, mergedMark(counted))) return
    // 마지막으로 머지된 PR 을 사유에 적는다
    const last = counted.reduce((latest, info) => (info.mergedAt > latest.mergedAt ? info : latest))
    const merged = last.mergedAt ? new Date(last.mergedAt).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16) : ''
    const reason = `${counted.length > 1 ? `자동 — PR ${counted.length}개 모두 머지됨(마지막 #${last.number} → ${last.base}, ${merged})` : `자동 — PR #${last.number} 이 ${last.base} 에 머지됨(${merged})`}${leftoverNote(plan)}`
    const error = setPlanStatus(plan.id, 'done', reason, mergedMark(counted))
    if (error) { noteAutoDoneFail(plan, error); return }
    console.log(`✅ 자동 완료 ${plan.id} — ${reason}`)
    noteLeftoverForLead(plan, reason)
    plan.status = 'done'
    plan.column = 'done'
    enqueueLearn(plan.id, mergedMark(counted), counted)
    await cleanupPlanWorktrees(plan, counted.map((info) => info.head).filter(Boolean))
  }))
  // PR 끔(바로 머지) 계획서 — PR 이 없다. "- Auto merge:" 줄이 같은 HEAD 의 머지 성공이면 완료(머지 확인 대기 · 사람이 직접 머지는 완료가 아니다 · lib/pr-auto.mjs directMergeStatus)
  const directTargets = plans.filter((plan) => panesAvailable && !plan.agents.length && !plan.archived && (plan.status === 'ready_for_review' || plan.status === 'in_progress') && !/\/pull\/\d+/.test(plan.pr))
  for (const plan of directTargets) {
    const planText = readText(join(ROOT, plan.id)) || ''
    const direct = directMergeStatus(planText)
    if (direct.state !== 'done' || hasOpenSteps(plan.progress)) continue
    if (autoDoneDone(planText, direct.mark) && !autoReopenedFor(planText, direct.mark)) continue
    const reason = `자동 — ${direct.why}${leftoverNote(plan)}`
    const error = setPlanStatus(plan.id, 'done', reason, direct.mark)
    if (error) { noteAutoDoneFail(plan, error); continue }
    console.log(`✅ 자동 완료 ${plan.id} — ${reason}`)
    noteLeftoverForLead(plan, reason)
    plan.status = 'done'
    plan.column = 'done'
    await cleanupPlanWorktrees(plan, [])
  }
  // 사람이 직접 완료로 옮긴 계획서도 — PR 이 모두 머지됐는데 아직 그 PR 묶음을 배우지 않았으면(Learn review 줄에 지금 표시가 없음) 넣는다.
  // 줄이 있어도 이어 머지된 PR 이 생겼으면 표시가 달라 다시 넣는다(자동 보관이 그 표시를 기다린다 — autoArchive)
  const learned = plans.filter((plan) => !plan.archived && plan.status === 'done' && /\/pull\/\d+/.test(plan.pr))
  await Promise.all(learned.map(async (plan) => {
    const links = [...new Set([...plan.pr.matchAll(prLinkPattern(ORG))].map((match) => `${match[1]}#${match[2]}`))]
    const infos = (await Promise.all(links.map(async (link) => {
      const [repoName, number] = link.split('#')
      return { number, ...(await prInfo(repoName, number)) }
    }))).filter((info) => info.state !== 'CLOSED')
    if (!infos.length || infos.some((info) => info.state !== 'MERGED')) return
    const learnLine = (readText(join(ROOT, plan.id)) || '').match(/^- Learn review:.*$/m)?.[0] ?? ''
    if (!learnLine.includes(mergedMark(infos))) enqueueLearn(plan.id, mergedMark(infos), infos)
  }))
}

// ── 끝난 에이전트 pane 자동 닫기(pane-close.mjs · 2026-11-12 사용자 요청) ──
// 묶인 계획서가 모두 끝나고(planFinished — 안 끝난 계획서는 그 pane 자기 브랜치 몫이 끝났으면 끝난 것으로 · paneBranchDone) 쉬는 상태가 CLOSE_AFTER_MS 이어지면 scripts/screen pane close 로 닫는다(pane 안 프로그램을 끄지 않는다).
// 계획서가 안 끝났어도 24시간 쉰 pane 은 닫는다(restedLong · 2026-12-22 사용자 결정) — 계획서는 그대로 남고, 1시간 뒤 이어 갈 이슈가 생긴다(followUpClosedPlans).
// 닫히면 다음 수집에 자동 완료 → 보관 · 워크트리 정리가 이어진다. 닫은 것은 묶인 계획서 Checkpoint 의 `- Pane closed:` 줄에만 적는다 — 아테나 pane 에는 넣지 않는다(할 일 없는 알림 · 2026-11-26)
const closeAfterEnv = Number(process.env.ATHENA_BOARD_PANE_CLOSE_MS)
const closeTimer = createCloseTimer(process.env.ATHENA_BOARD_PANE_CLOSE_MS && closeAfterEnv >= 0 ? closeAfterEnv : CLOSE_AFTER_MS)
const restCloseEnv = Number(process.env.ATHENA_BOARD_PANE_REST_MS)
const restCloseMs = process.env.ATHENA_BOARD_PANE_REST_MS && restCloseEnv >= 0 ? restCloseEnv : REST_CLOSE_MS
// 닫기 판정용 차례 기록 — background 를 지금 다시 본 수로 바꾼다(scripts/lib/agent_turn.py background_now · reviewer 감시와 같은 판정).
// 확인을 못 돌리면 적힌 수 그대로(닫지 않는다)
const settledTurn = async (paneId) => {
  const turn = paneTurn(paneId)
  if (!(turn?.background > 0)) return turn
  const out = await run('python3', [join(ROOT, 'scripts/lib/agent_turn.py'), '--background', join(BOOT_PATHS.state, 'agent-turn', `${paneId}.json`)], { timeout: 10_000 })
  return out?.trim() === '0' ? { ...turn, background: 0 } : turn
}
// 자동 완료 앞의 조건과 같다(autoDonePlans) — PR 이 모두 머지(머지 없이 닫힌 것은 빼고 하나 이상) · 바로 머지 끝 · 남은 단계 칸 없음 · 사람이 되돌린 것 아님. Status done 이면 끝
const planFinished = async (plan) => {
  if (plan.archived || hasOpenSteps(plan.progress)) return false
  if (plan.status === 'done') return true
  if (plan.status !== 'ready_for_review' && plan.status !== 'in_progress') return false
  const planText = readText(join(ROOT, plan.id)) || ''
  if (/\/pull\/\d+/.test(plan.pr)) {
    const links = [...new Set([...plan.pr.matchAll(prLinkPattern(ORG))].map((match) => `${match[1]}#${match[2]}`))]
    const infos = (await Promise.all(links.map(async (link) => {
      const [repoName, number] = link.split('#')
      return { number, ...(await prInfo(repoName, number)) }
    }))).filter((info) => info.state !== 'CLOSED')
    if (!infos.length || infos.some((info) => info.state !== 'MERGED') || prDoneHeldByDirect(planText)) return false
    return !(autoDoneDone(planText, mergedMark(infos)) && !autoReopenedFor(planText, mergedMark(infos)))
  }
  const direct = directMergeStatus(planText)
  return direct.state === 'done' && !(autoDoneDone(planText, direct.mark) && !autoReopenedFor(planText, direct.mark))
}
// 폴더에 미커밋 변경이 있나 — git 레포가 아니면 false · 그 밖의 실패는 모르니 true(닫지 않는다)
const gitDirty = (dir) =>
  new Promise((resolve) => {
    if (!dir || !existsSync(dir)) return resolve(false)
    execFile('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8', timeout: 5000 }, (error, stdout, stderr) => {
      if (error) return resolve(!/not a git repository/i.test(String(stderr)))
      resolve(Boolean(stdout.trim()))
    })
  })
// git 한 줄 출력 — 실패하면 ''
const gitLine = (dir, args) =>
  new Promise((resolve) => {
    execFile('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 5000 }, (error, stdout) => resolve(error ? '' : String(stdout).trim()))
  })
// 워크트리 폴더 → 팩 레포 이름 — 공통 .git 의 메인 체크아웃이 repos/<이름> 과 같은 곳(repoOfMain 과 같은 대응 · 레포 이름 = PR 줄의 GitHub 레포 이름). 못 찾으면 ''
const realOrEmpty = (path) => { try { return realpathSync(path) } catch { return '' } }
const packRepoOf = async (dir) => {
  const common = await gitLine(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (!common) return ''
  const main = realOrEmpty(basename(common) === '.git' ? dirname(common) : common)
  return (main && config.repos.find((entry) => realOrEmpty(join(ROOT, 'repos', entry.name)) === main)?.name) || ''
}
// pane 작업 자리 — cwd · foreground_cwd 의 워크트리 팩 레포 · 맨 위 폴더 · 브랜치. 폴더가 없거나 · git 이 아니거나 · 팩 레포가 아니거나 · 떨어진 HEAD 거나 · 둘이 다른 레포 · 브랜치면 모르니 null
const paneWorktree = async (raw) => {
  const dirs = [...new Set([raw.foreground_cwd, raw.cwd].filter(Boolean))]
  if (!dirs.length || !dirs.every((dir) => existsSync(dir))) return null
  const seen = await Promise.all(dirs.map(async (dir) => ({ repo: await packRepoOf(dir), top: await gitLine(dir, ['rev-parse', '--show-toplevel']), branch: await gitLine(dir, ['symbolic-ref', '--short', '-q', 'HEAD']) })))
  if (seen.some((item) => !item.repo || !item.top || !item.branch) || new Set(seen.map((item) => `${item.repo}@${item.branch}`)).size !== 1) return null
  return { repo: seen[0].repo, branch: seen[0].branch, tops: [...new Set(seen.map((item) => item.top))] }
}
// 안 끝난 계획서 중 이 pane 자기 브랜치 몫이 모두 끝났나(pane-close.mjs branchFinished) — 진행 중 · 리뷰 계획서만.
// PR 상태(prInfo 캐시)를 먼저 보고 머지된 PR 이 없으면 git 을 읽지 않는다. 끝났으면 그 브랜치 · 워크트리 · 아니면 null
const paneBranchDone = async (open, raw) => {
  if (!open.every((plan) => plan.status === 'in_progress' || plan.status === 'ready_for_review')) return null
  const prsOf = await Promise.all(open.map((plan) => Promise.all(prBranchesOf(plan.pr, ORG).map(async (entry) => ({ repo: entry.repo, branch: entry.branch, state: (await prInfo(...entry.link.split('#'))).state })))))
  if (!prsOf.every((prs) => prs.some((pr) => pr.branch && pr.state === 'MERGED'))) return null
  const worktree = await paneWorktree(raw)
  if (!worktree) return null
  const refs = [worktree.branch, ...worktree.tops, ...worktree.tops.map((top) => basename(top))]
  const done = open.every((plan, index) =>
    branchFinished({ repo: worktree.repo, branch: worktree.branch, prs: prsOf[index], openSteps: openStepsFor(section(checkpointOf(readText(join(ROOT, plan.id)) || ''), 'Progress'), refs) }))
  return done ? worktree : null
}
// 닫기 직전 다시 보기 — pane 목록 · 화면을 새로 읽어 앞이 쉬는지 · 백그라운드 명령이 남았는지 · 보고 있지 않은지 · 선택 창 · 입력칸 초안을 다시 판정한다.
// '' 이면 닫아도 된다 · 그 밖에는 막는 까닭(목록을 못 읽으면 'unread')
// plansDone — 맡은 일이 끝나 닫는 것인가. 아니면(오래 쉼) 그 사이 새 차례가 돌았는지도 다시 본다
const recheckPane = async (paneId, plansDone) => {
  const listed = await screen(['pane', 'list', '--agent-only'])
  if (!Array.isArray(listed?.panes)) return 'unread'
  const raw = listed.panes.find((pane) => pane.id === paneId)
  if (!raw) return 'gone'
  const text = await screenText(['pane', 'read', paneId, '--lines', '40'])
  const turn = await settledTurn(paneId)
  return closeBlock({ raw, plansDone, rested: restedLong(turn, Date.now(), restCloseMs), background: turn?.background > 0, menu: menuOpen(text, raw.agent_status), draft: hasDraft(raw.agent, text), request: false, dirty: false })
}
const closeFinishedPanes = async (plans, rawPanes) => {
  const live = plans.filter((plan) => !plan.archived && plan.agents.length)
  const finished = new Map(await Promise.all(live.map(async (plan) => [plan.id, await planFinished(plan)])))
  const byPane = new Map()
  for (const plan of live) for (const paneId of plan.agents) byPane.set(paneId, [...(byPane.get(paneId) ?? []), plan])
  closeTimer.keep(new Set(byPane.keys()))
  let requests = null
  for (const [paneId, bound] of byPane) {
    const raw = rawPanes.find((pane) => pane.id === paneId)
    let plansDone = bound.every((plan) => finished.get(plan.id))
    // 계획서 전체가 안 끝났으면 자기 브랜치 몫으로 — 쉬고 · 안 보는 pane 만(git 을 덜 읽게)
    const open = bound.filter((plan) => !finished.get(plan.id))
    const own = !plansDone && raw && paneIdle(raw) && !raw.focused ? await paneBranchDone(open, raw) : null
    if (own) plansDone = true
    // 백그라운드 명령이 지금도 도는지는 닫을 만한 pane 만 다시 본다(lsof 를 덜 부르게)
    const candidate = plansDone || restedLong({ ...paneTurn(paneId), background: 0 }, Date.now(), restCloseMs)
    const turn = candidate ? await settledTurn(paneId) : null
    const background = turn?.background > 0
    const rested = !plansDone && restedLong(turn, Date.now(), restCloseMs)
    // 싼 판정부터 — 끝나지 않았거나 일하는 pane 은 화면 · git · 요청을 읽지 않는다
    let block = closeBlock({ raw, plansDone, rested, background, menu: false, draft: false, request: false, dirty: false })
    if (!block) {
      if (requests === null) {
        try { requests = listRequests(ROOT).requests } catch { requests = undefined }
      }
      // 자기 브랜치 몫으로 본 계획서는 이 pane 을 적은 Work ref 줄의 워크트리만 — 같은 계획서의 다른 pane 워크트리(일하는 중)는 이 pane 의 미커밋이 아니다
      const refsOf = (plan) => (own && open.includes(plan) ? (plan.workRefs || '').split('\n').filter((line) => new RegExp(`\\bpane ${escapeRegExp(paneId)}(?!\\w)`).test(line)).join('\n') : plan.workRefs || '')
      const dirs = [raw.foreground_cwd, raw.cwd, ...bound.flatMap((plan) => worktreePathsOf(refsOf(plan)))].filter(Boolean)
      const text = await screenText(['pane', 'read', paneId, '--lines', '40'])
      block = closeBlock({
        raw,
        plansDone,
        rested,
        background,
        menu: menuOpen(text, raw.agent_status),
        // 입력칸에 보내지 않은 글 — 못 읽으면 모르니 닫지 않는다(쉼 시계도 처음부터)
        draft: hasDraft(raw.agent, text),
        // 요청을 못 읽으면 모르니 닫지 않는다
        request: requests === undefined || requests.some((request) => request.pane === paneId && request.state === 'open'),
        dirty: (await Promise.all([...new Set(dirs)].map(gitDirty))).some(Boolean),
      })
    }
    if (!closeTimer.due(paneId, !block, Date.now())) continue
    // 닫기 직전에 다시 본다 — 위에서 읽은 뒤(git · 요청 검사 동안) 사용자가 이 pane 으로 오거나 입력칸에 쓰기 시작했을 수 있다(PR #293 리뷰).
    // 바뀌었거나 못 읽으면 닫지 않고 쉼 시계를 처음부터
    const again = await recheckPane(paneId, plansDone)
    if (again) {
      closeTimer.forget(paneId)
      console.log(`↩️ 끝난 pane ${paneId} 닫기 취소 — 닫기 직전에 다시 보니 ${again}`)
      continue
    }
    if ((await screen(['pane', 'close', paneId])) === null) { console.log(`⚠️ 끝난 pane ${paneId} 을 닫지 못했다`); continue }
    closeTimer.forget(paneId)
    for (const plan of plans) plan.agents = plan.agents.filter((id) => id !== paneId)
    const ids = bound.map((plan) => plan.id).join(' · ')
    console.log(`🚪 끝난 pane 닫음 ${paneId} — ${ids}${own ? ` · 자기 브랜치 ${own.branch}` : ''}${rested ? ' · 오래 쉼' : ''}`)
    let reason = '맡은 일이 끝남'
    if (own) reason = `자기 브랜치 ${own.branch} PR 머지됨`
    else if (rested) reason = '24시간 쉼'
    const closedLine = `- Pane closed: ${paneId} — ${reason}(${stamp()})`
    for (const plan of bound) {
      try {
        updatePlan(join(ROOT, plan.id), (text) => (/^- Work ref:.*$/m.test(text) ? text.replace(/^(- Work ref:.*)$/m, (line) => `${line}\n${closedLine}`) : text.replace(/^(- Status:.*)$/m, (line) => `${line}\n${closedLine}`)))
      } catch (error) { console.log(`⚠️ pane 닫음 기록 실패 ${plan.id}: ${error.message}`) }
    }
  }
}

// PR 자동 리뷰가 아테나에 못 보내 남긴 요청(scripts/pr-auto.mjs notify → ask · 키 pr-auto:<레포>#<번호> · pane 없음)을 그 PR 이 머지되거나 닫히면 거둔다.
// pane 이 없어 ack 할 쪽도 닫힘 판정(pane 닫힘)도 없고, 질문이라 계획서 done 으로도 안 닫혀 [작업] 에 남던 것(2026-11-08 #264).
// 머지 확인 요청(pr-auto-merge:…)은 처리기 checkConfirms 가 PR 상태로 거두니 여기서 보지 않는다. PR 상태는 prInfo 캐시(5분)
const closeDonePrRequests = async () => {
  let requests
  try { requests = listRequests(ROOT).requests } catch (error) { console.log(`⚠️ 자동 리뷰 요청 — 요청을 읽지 못했다: ${error.message}`); return }
  for (const request of requests) {
    const hit = String(request.dedupeKey ?? '').match(/^pr-auto:([\w.-]+)#(\d+)$/)
    if (!hit) continue
    const [, repoName, number] = hit
    const { state } = await prInfo(repoName, number)
    if (state !== 'MERGED' && state !== 'CLOSED') continue
    const reason = `PR ${repoName}#${number} 이 ${state === 'MERGED' ? '머지됐다' : '머지 없이 닫혔다'}`
    try {
      cancelRequest(ROOT, request.id, { reason })
      console.log(`🧹 자동 리뷰 요청 ${request.id} 거둠 — ${reason}`)
    } catch (error) { console.log(`⚠️ 자동 리뷰 요청 ${request.id} 거두기 실패: ${error.message}`) }
  }
}

// 자동 완료한 계획서에 Progress 단계 칸이 새로 생기면 진행 중으로 되돌린다(plan-bind.mjs needsAutoReopen — 사람이 옮긴 done · 보관은 건드리지 않는다)
const autoReopenPlans = (plans) => {
  for (const plan of plans) {
    if (plan.archived || plan.status !== 'done') continue
    const text = readText(join(ROOT, plan.id)) || ''
    if (!needsAutoReopen(text, plan.status, plan.archived, plan.progress)) continue
    const error = setPlanStatus(plan.id, 'in_progress', `자동 완료 뒤 Progress 에 단계 칸 ${plan.progress.steps}개가 생겨 되돌림`, '', true)
    if (error) { console.log(`⚠️ 자동 완료 되돌리기 실패 ${plan.id}: ${error}`); continue }
    console.log(`↩️ 자동 완료 되돌림 ${plan.id} — Progress 단계 칸 ${plan.progress.steps}개`)
    plan.status = 'in_progress'
    plan.column = 'doing'
  }
}

// PR 자동 리뷰 · 수정 · 머지(scripts/pr-auto.mjs · docs/pr-auto.md) — 켠 레포(pack.json "autoMerge": true)의 열린 PR 에
// 새 HEAD 가 오면(계획서 "- Auto review:" 줄의 sha 와 다르면) 대기열에 넣는다. 보통은 ship.sh 가 push 하자마자 먼저 넣고, 여기는 놓친 것을 잡는 안전망이다
// (PR 상태는 prInfo 캐시(5분)라 늦어도 5분 안에). 같은 HEAD 는 한 번만 — 이 현황판의 메모리 · 대기열(pr-auto.mjs --enqueue 가 대기 · 처리 중인 같은 일을 막는다) ·
// 계획서 줄(처리기가 끝난 HEAD 를 건너뛴다). 머지 확인을 기다리는 일은 5분마다 처리기가 살아 있게 한다
const autoReviewQueued = new Set()
let autoKickAt = 0
const autoReviewPlans = async (plans) => {
  let config
  try { config = loadConfig(ROOT) } catch { return }
  const repos = autoMergeRepos(config)
  if (!repos.size) return
  if (Date.now() - autoKickAt > 5 * 60_000) {
    autoKickAt = Date.now()
    spawn(process.execPath, [join(ROOT, 'scripts/lib/pr-auto-output.mjs'), ROOT, '--kick'], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref()
  }
  // 진행 중 · 리뷰 계획서 + 완료 · 계획 계획서(이어 올린 PR — 열린 PR 의 새 HEAD 가 있으면 ready_for_review 로 되돌린 뒤 · ship.sh 와 같은 규칙 · lib/pr-auto.mjs autoReviewAction)
  const targets = plans.filter((plan) => !plan.archived && autoReviewAction(plan.status) !== 'skip' && /\/pull\/\d+/.test(plan.pr))
  await Promise.all(targets.map(async (plan) => {
    const links = [...new Set([...plan.pr.matchAll(prLinkPattern(ORG))].map((match) => `${match[1]}#${match[2]}`))]
    const text = readText(join(ROOT, plan.id)) || ''
    for (const link of links) {
      const [repoName, number] = link.split('#')
      if (!repos.has(repoName)) continue
      const info = await prInfo(repoName, number)
      if (info.state !== 'OPEN' || !/^[0-9a-f]{40}$/.test(info.head)) continue
      const key = `${plan.id}@${link}@${info.head}`
      // 처리가 끝난 HEAD(계획서 줄이 있음)는 메모리에서도 잊는다 — 사람이 그 줄을 지워 다시 돌리면 같은 HEAD 를 다시 넣게
      // (2026-11-27 syung#183 — 기억이 남아 줄을 지워도 2시간 넣지 않았다 · test/board-auto-review-requeue-test.sh)
      if (!needsReview(text, repoName, number, info.head)) { autoReviewQueued.delete(key); continue }
      if (autoReviewQueued.has(key)) continue
      // PR 을 조회하는 사이 Status 가 바뀌었을 수 있다(사람이 blocked 로 옮김 등) — 잠금 안에서 지금 Status 로 다시 판정하고,
      // 완료 · 계획이면 그 자리에서 ready_for_review 로 되돌린다. skip 이면 상태도 대기열도 건드리지 않는다(lib/pr-auto.mjs claimAutoReview)
      const path = safePath(plan.id, 'plans')
      if (!path) continue
      let action = 'skip'
      try {
        updatePlan(path, (current) => {
          const claim = claimAutoReview(current, { config, repoName, number, stamp: stamp(), by: '현황판 자동(이어 올린 PR)' })
          action = claim.action
          return claim.text
        })
      } catch (error) {
        console.log(`⚠️ 자동 리뷰 대상 확인 실패 ${plan.id}: ${error.message}`)
        continue
      }
      if (action === 'skip') continue
      if (action === 'reopened') {
        console.log(`↩️ ${plan.id} — 이어 올린 PR ${link} 이 열려 있어 ${REOPEN_STATUS} 로 되돌림`)
        plan.status = REOPEN_STATUS
        plan.column = STATUS_COLUMN[REOPEN_STATUS]
      }
      autoReviewQueued.add(key)
      const child = spawn(process.execPath, [join(ROOT, 'scripts/lib/pr-auto-output.mjs'), ROOT, '--enqueue', '--plan', plan.id, '--pr', link, '--head', info.head], { cwd: ROOT, detached: true, stdio: 'ignore' })
      child.on('exit', (code) => { if (code !== 0) autoReviewQueued.delete(key) })
      child.on('error', () => autoReviewQueued.delete(key))
      child.unref()
      console.log(`🤖 자동 리뷰 대기열 ${plan.id} · ${link} @${info.head.slice(0, 7)}`)
    }
  }))
}

// 묶인 pane 이 닫힌 지 1시간이 지난 계획서 → 그 계획서를 가리키는 open 이슈(plan-bind.mjs nextPaneWatch · followUpDue). 계획서 Status 는 바꾸지 않고 Issue 줄만 잇는다.
// 닫힌 시각은 현황판을 다시 켜도 남게 파일에 — 바뀔 때만 쓴다
const PANE_WATCH_FILE = BOOT_PACK ? join(BOOT_PATHS.state, 'plan-panes.json') : join(ROOT, '.board-plan-panes.json')
let paneWatch = (() => { try { return JSON.parse(readFileSync(PANE_WATCH_FILE, 'utf8')) } catch { return {} } })()
// 계획서 기준 레포 — Agent 의 담당 레포, 없으면(정식) Work ref 경로의 레포, 코어 자체 작업은 아테나 자체 이슈 값(팩에 athena-studio 가 있으면 그것 · 없으면 athena)
const planRepo = (plan) => {
  const agent = plain(field(checkpointOf(readText(join(ROOT, plan.id)) || ''), 'Agent'))
  const target = workspaceOf(agent)
  if (target) return target.repo
  if (plan.scope === 'hermes') return selfIssueRepo(config)
  return config.repos.find((repo) => plan.workRefs.includes(`/${repo.name}/`))?.name ?? ''
}
const openFollowUpIssue = (plan) => {
  const issue = followUpIssue(plan, planRepo(plan), stamp().slice(0, 10))
  const id = `issues/${issue.name}`
  try {
    writeFileSync(join(ROOT, id), issue.text, { flag: 'wx' })
    // 계획서 Issue 줄로 잇는다 — 이슈 카드에 합쳐져 [작업 시작] 이 이 계획서를 이어 간다(Status 는 그대로)
    updatePlan(join(ROOT, plan.id), (text) => (/^- Issue:.*$/m.test(text) ? text.replace(/^- Issue:.*$/m, () => `- Issue: ${id}`) : text.replace(/^(- Status:.*)$/m, (line) => `${line}\n- Issue: ${id}`)))
  } catch (error) {
    return error.message
  }
  console.log(`📌 이어 갈 이슈 ${id} — ${plan.id} 의 묶인 pane 이 닫힌 지 1시간`)
  return null
}
const followUpClosedPlans = (plans, issues, now) => {
  const next = nextPaneWatch(paneWatch, plans, now)
  let changed = next.changed
  paneWatch = next.watch
  const hasIssue = (plan) => Boolean(plan.issue) || issues.some((issue) => issue.plan === plan.id)
  const candidates = plans.filter((plan) => followUpDue(paneWatch[plan.id], now, { hasRequest: false, hasIssue: hasIssue(plan) }))
  if (candidates.length) {
    // 요청은 후보가 있을 때만 읽는다(잠금을 잡는다) — 못 읽으면 요청이 있는지 모르니 이번에는 만들지 않는다
    let waiting = null
    try { waiting = new Set(listRequests(ROOT).requests.map((request) => request.links?.plan).filter(Boolean)) } catch (error) { console.log(`⚠️ 이어 갈 이슈 — 요청을 읽지 못했다: ${error.message}`) }
    for (const plan of candidates) {
      if (!waiting || waiting.has(plan.id)) continue
      const error = openFollowUpIssue(plan)
      if (error) console.log(`⚠️ 이어 갈 이슈를 만들지 못했다 ${plan.id}: ${error}`)
      // 닫힘 한 번에 하나 — 실패해도 매 3초 다시 시도하지 않는다
      delete paneWatch[plan.id]
      changed = true
    }
  }
  if (changed) { try { writeAtomic(PANE_WATCH_FILE, JSON.stringify(paneWatch)) } catch (error) { console.log(`⚠️ pane 닫힌 시각을 적지 못했다: ${error.message}`) } }
}

// 자동 완료 · 자동 보관한 계획서의 Work ref 워크트리 정리(worktree-cleanup.mjs — 2026-11-02 · 판정은 그 파일 머리말).
// 지웠으면 · 남겼으면 계획서에 "- Worktree cleanup:" 한 줄. 이미 없는 폴더는 건드리지 않고 줄도 쓰지 않는다
const repoOfMain = (mainDir) => {
  const repo = config.repos.find((entry) => { try { return realpathSync(join(ROOT, 'repos', entry.name)) === mainDir } catch { return false } })
  return repo ? { prBase: prBaseOf(config, repo.name), direct: repo.direct === true } : null
}
// 계획서 PR 중 머지된 것의 head(prInfo — 머지된 것은 캐시에 계속 남는다)
const mergedHeadsOf = async (plan) => {
  const links = [...new Set([...plan.pr.matchAll(prLinkPattern(ORG))].map((match) => `${match[1]}#${match[2]}`))]
  const infos = await Promise.all(links.map((link) => prInfo(...link.split('#'))))
  return infos.filter((info) => info.state === 'MERGED' && info.head).map((info) => info.head)
}
const cleanupPlanWorktrees = async (plan, mergedHeads) => {
  const paths = worktreePathsOf(plan.workRefs || '')
  if (!paths.some((path) => existsSync(path))) return
  // 에이전트 pane 만이 아니라 모든 pane — 사람이 연 셸 pane 도 그 폴더를 쓰고 있을 수 있다
  const listed = await screen(['pane', 'list'])
  const panes = Array.isArray(listed?.panes) ? listed.panes : null
  for (const path of paths) {
    const result = await cleanupWorktree({ path, roots: WORKTREE_ROOTS, repoOf: repoOfMain, requireMerged: true, mergedHeads, panes, checkPanes: true })
    if (result.state === 'missing') continue
    const note = result.state === 'removed' ? '지움' : `남김 — ${result.reason}`
    console.log(`${result.state === 'removed' ? '🧹' : 'ℹ️'} 워크트리 ${note} · ${path} (${plan.id})`)
    try {
      updatePlan(join(ROOT, plan.id), (text) => withCleanupLine(text, path, note, stamp()))
    } catch (error) {
      console.log(`⚠️ 워크트리 정리 줄을 적지 못했다 ${plan.id}: ${error.message}`)
    }
  }
}

// 끝난 일 자동 보관(archive.mjs — 2026-10-26 결정 D4) — 이어서 쓸 일이 없을 때 그 자리에서 보관한다.
// 계획서: done · PR 이 모두 머지(머지 없이 닫힌 것은 빼고, 남은 PR 이 없으면 PR 없는 계획서와 같다) · 배우기 검토 끝(또는 대상 아님) · 묶인 에이전트 pane 이 모두 닫힘.
//   묶인 pane = Work ref · Review 줄의 pane(또는 브랜치) + 그 계획서로 띄운 pane 기록(state/pane-sessions — 같은 계획서로 여러 번 띄워 Work ref 가 덮여도 · plan-bind.mjs)
//   일찍 보관하면 commit.sh · ship.sh(--plan 이 plans/ 에 있어야 한다) · 배우기 검토(plans/ 계획서에 줄을 쓴다) · 이어 올린 PR 감지가 계획서를 못 찾는다
// 이슈: done · wontfix 이고 아직 plans/ 에 남은 연결 계획서가 없으면(있으면 계획서를 보관할 때 archive.mjs 가 같이 묶는다)
// 화면(pane 목록)을 못 읽으면 pane 이 닫혔는지 모르니 보관하지 않는다
const autoArchiveFailed = new Set() // 실패한 것은 이 현황판이 켜져 있는 동안 다시 시도하지 않는다(매 3초 같은 오류를 내지 않게)
const planReadyToArchive = async (plan) => {
  if (plan.archived || plan.status !== 'done' || plan.agents.length) return false
  const links = [...new Set([...plan.pr.matchAll(prLinkPattern(ORG))].map((match) => `${match[1]}#${match[2]}`))]
  const infos = (await Promise.all(links.map(async (link) => {
    const [repoName, number] = link.split('#')
    return { number, ...(await prInfo(repoName, number)) }
  }))).filter((info) => info.state !== 'CLOSED')
  if (infos.some((info) => info.state !== 'MERGED')) return false
  // 배우기 검토 대상(enqueueLearn 과 같은 기준)이면 계획서에 그 PR 묶음의 "- Learn review:" 줄이 생긴 뒤에
  const learnTarget = infos.length && infos.some((info) => String(info.mergedAt).slice(0, 10) >= LEARN_SINCE)
  if (!learnTarget) return true
  const learnLine = (readText(join(ROOT, plan.id)) || '').match(/^- Learn review:.*$/m)?.[0] ?? ''
  return learnLine.includes(mergedMark(infos))
}
const autoArchive = async (plans, issues) => {
  const archived = new Set()
  // 팩을 갈아 끼운 뒤 남은 현황판이면 옮기지도 커밋하지도 않는다(쓰기 API 의 409 와 같은 기준)
  if (staleGeneration()) return archived
  const notes = []
  const results = []
  const planIds = new Set(plans.map((plan) => plan.id))
  for (const plan of plans) {
    if (autoArchiveFailed.has(plan.id) || !(await planReadyToArchive(plan))) continue
    // 보관 전에 워크트리를 판정해 계획서에 한 줄 — 보관된 plan.md(아카이브 기록)에 그대로 남는다
    await cleanupPlanWorktrees(plan, await mergedHeadsOf(plan))
    const bundle = archiveBundle(plan.id)
    if (bundle.error) { autoArchiveFailed.add(plan.id); console.log(`⚠️ 자동 보관 실패 ${plan.id}: ${bundle.error}`); continue }
    results.push(bundle)
    archived.add(plan.id)
    // 같이 묶여 옮겨진 끝난 이슈만 목록에서 뺀다 — 열려 있어 남겨 둔 이슈(plan: 만 고친 것)는 그대로 둔다
    for (const path of bundle.paths) if (path.startsWith('issues/') && !existsSync(join(ROOT, path))) archived.add(path)
  }
  for (const issue of issues) {
    if (archived.has(issue.id) || autoArchiveFailed.has(issue.id) || !['done', 'wontfix'].includes(issue.status)) continue
    // 연결 계획서가 아직 plans/ 에 있으면 그 계획서와 함께 보관한다
    if (issue.plan && planIds.has(issue.plan) && !archived.has(issue.plan)) continue
    if (plans.some((plan) => plan.issues.includes(issue.id) && !archived.has(plan.id))) continue
    if (issue.agent) {
      const removed = await removeIssueWorktree(issue.id, issue.agent)
      if (removed.error && !removed.missing) notes.push(`${issue.id}: ${removed.error}`)
    }
    const bundle = archiveBundle(issue.id)
    if (bundle.error) { autoArchiveFailed.add(issue.id); console.log(`⚠️ 자동 보관 실패 ${issue.id}: ${bundle.error}`); continue }
    results.push(bundle)
    archived.add(issue.id)
  }
  if (!results.length) return archived
  // 보관한 것만 로컬 커밋(push 는 아테나) — 한 번에 묶어서
  const committed = commitArchive(results)
  console.log(`🗄 자동 보관 ${results.map((result) => result.dir).join(' · ')}${committed.sha ? ` · 커밋 ${committed.sha}` : ''}`)
  if (committed.error) console.log(`⚠️ 자동 보관 커밋 실패: ${committed.error}`)
  for (const note of [committed.note, ...notes].filter(Boolean)) console.log(`ℹ️ ${note}`)
  return archived
}

const doneCheck = async (issue) => {
  const checks = []
  // 이슈 파일은 로컬 전용(.gitignore) — 커밋·push 는 조건이 아니다. 끝나면 [아카이브]가 archive/ 로 묶어 커밋한다

  if (issue.status === 'wontfix') {
    checks.push({ label: 'reason: 하지 않는 이유', ok: Boolean(issue.reason) })
  } else if (issue.type === 'check') {
    checks.push({ label: '## 확인 결과 절', ok: /^## 확인 결과/m.test(issue.body) })
    const followUp = issue.body.match(/^## 후속\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1] ?? ''
    const items = followUp.split('\n').filter((line) => /^\s*- /.test(line))
    const open = items.filter((line) => {
      if (/^\s*- \[x\]/i.test(line)) return false
      const linked = line.match(/issues\/[\w.-]+\.md/)
      return !(linked && existsSync(join(ROOT, linked[0])))
    })
    checks.push({ label: items.length ? `## 후속 ${items.length - open.length}/${items.length} 정리` : '## 후속 절 (없으면 "- [x] 없음")', ok: items.length > 0 && open.length === 0 })
  } else if (issue.type === 'knowledge' || issue.type === 'diagram' || issue.scope === 'hermes') {
    // athena 자체 이슈는 kind 와 무관하게 이 기준.
    // 코어를 브랜치 · PR 로 고쳤으면(pr: PR 주소 또는 <레포>#<번호> — 2026-10-25 결정 D4) 그 PR 이 머지됐으면 끝(squash 머지라 fix: sha 는 main 에 없다).
    // pr: 이 없으면 옛 길 — PR 없이 코어 브랜치에 커밋·push 했으니 fix: 커밋이 그 원격 브랜치(이 체크아웃의 upstream · 없으면 origin/main)에 있으면 끝
    // PR 주소면 주소의 조직 · 레포 그대로(코어 정본 레포가 팩 github.org 밖일 수 있다) · <레포>#<번호> 면 팩 github.org
    // pr: 이 적혀 있는데 읽지 못하면 완료로 보지 않는다(옛 fix: 판정으로 넘어가 PR 머지를 건너뛰지 않게)
    const prText = String(issue.pr ?? '').trim()
    const prUrl = prText.match(/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/)
    const prShort = prText.match(/^([\w.-]+)#(\d+)$/)
    const prLink = prUrl ? { org: prUrl[1], repo: prUrl[2], number: prUrl[3] } : prShort && { org: ORG, repo: prShort[1], number: prShort[2] }
    if (prText && !prLink) {
      checks.push({ label: `pr: ${prText} — PR 주소 또는 <레포>#<번호> 가 아니다`, ok: false })
    } else if (prLink) {
      const merged = (await prState(prLink.repo, prLink.number, prLink.org)) === 'MERGED'
      checks.push({ label: `pr: ${prLink.org}/${prLink.repo}#${prLink.number} MERGED`, ok: merged })
    } else {
      const coreRef = (await run('git', ['-C', ROOT, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']))?.trim() || 'origin/main'
      const shas = issue.fix.split(/[,\s]+/).filter(Boolean)
      let allIn = shas.length > 0
      for (const sha of shas) if ((await run('git', ['-C', ROOT, 'merge-base', '--is-ancestor', sha, coreRef])) === null) allIn = false
      checks.push({ label: shas.length ? `fix: ${shas.join(', ')} ${coreRef} 에 push 됨` : 'fix: 수정 커밋 sha', ok: allIn })
    }
  } else if (issue.type === 'seo') {
    // 서비스당 하나로 매주 갱신되는 SEO Health 이슈(/seo-feedback) — 현재 항목이 전부 해결([x])이면 끝
    const current = issue.body.match(/^## 현재 항목\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1] ?? ''
    const items = current.split('\n').filter((line) => /^\s*- \[[ x]\]/i.test(line))
    const resolved = items.filter((line) => /^\s*- \[x\]/i.test(line))
    checks.push({ label: items.length ? `## 현재 항목 ${resolved.length}/${items.length} 해결` : '## 현재 항목 절', ok: items.length > 0 && resolved.length === items.length })
  } else if (issue.type === 'code') {
    const planPath = issue.plan ? join(ROOT, issue.plan) : ''
    const planText = planPath && existsSync(planPath) ? readText(planPath) ?? '' : ''
    checks.push({ label: 'plan: 계획서 Status done', ok: /^- Status:.*\bdone\b/m.test(planText) })
    // PR 끔(바로 머지) 레포는 PR 이 없다 — pr: 이 비었으면 계획서 "- Auto merge:" 줄로(자동 완료와 같은 기준 · lib/pr-auto.mjs directMergeStatus)
    const direct = issue.pr ? null : directMergeStatus(planText)
    if (direct && direct.state !== 'none') {
      checks.push({ label: `바로 머지: ${direct.why}`, ok: direct.state === 'done' })
    } else {
      const repoName = (issue.worktree?.repo || workspaceOf(issue.agent)?.repo || issue.repo.split('/')[0])
      const merged = issue.pr ? (await prState(repoName, issue.pr)) === 'MERGED' : false
      checks.push({ label: issue.pr ? `pr: ${issue.pr} MERGED` : 'pr: PR 번호', ok: merged })
    }
  }
  return { ready: checks.every((check) => check.ok), checks }
}

// ── 지금 동작 중 ─────────────────────────────────────────────────────────
// 조용한 끝 알림 — 아테나 pane 에 넣지 않은 끝 줄(agent-done-notify.py 가 차례 상태 파일에 done_notice 로 남긴다).
// pane 에 done { id, plan, summary, at } 로 실어 카드 알약 · 앱 트레이의 맥 알림이 읽는다. 다음 입력을 받으면 훅이 지운다
const withDoneNotice = (pane) => {
  if (!pane.agent || !BOOT_PATHS.state) return pane
  try {
    const turn = JSON.parse(readFileSync(join(BOOT_PATHS.state, 'agent-turn', `${pane.id}.json`), 'utf8'))
    const notice = turn.state === 'done' ? turn.done_notice : null
    if (!notice?.id) return pane
    return { ...pane, done: { id: String(notice.id), plan: String(notice.plan || ''), summary: String(notice.summary || ''), at: Number(notice.at) || 0 } }
  } catch {
    return pane
  }
}
const readPanes = async () => {
  // 화면 계층(scripts/screen)의 에이전트 pane 만 — 없거나 실패면 "찾지 못했어요"
  const listed = await screen(['pane', 'list', '--agent-only'])
  if (!listed) return { available: false, panes: [], raw: [] }
  try {
    // 현황판 pane 모양(plan-bind.mjs boardPaneOf — 스튜디오 앱도 같은 함수로)
    const panes = listed.panes.map((pane) => withDoneNotice(boardPaneOf(pane, ROOT, homedir())))
    // raw — 데몬 pane 그대로(끝난 pane 닫기가 foreground_status · cwd 를 본다)
    return { available: true, panes, raw: listed.panes }
  } catch {
    return { available: false, panes: [], raw: [] }
  }
}

// 대화 기록은 본체 폴더 이름 아래다(메모리는 원본 레포 기준이라 다르다 — claude-paths.mjs)
const projectDir = projectDirOf(ROOT, homedir())

// 지표 기간 — days=1|7|30|all · since=YYYY-MM-DD(틀린 날짜는 무시) · review=with|without
const metricsPeriod = (url) => {
  const review = url.searchParams.get('review')
  return {
    days: url.searchParams.get('days') === 'all' ? null : Number(url.searchParams.get('days')) || 7,
    since: parseSinceDate(url.searchParams.get('since')),
    review: review === 'with' || review === 'without' ? review : null,
  }
}
// 세션 훑기는 한 번에 하나만 — 바뀌지 않은 세션은 캐시(임시 폴더 · 지워져도 다시 센다)
let workScan = Promise.resolve()
const metricsWork = async ({ days, since, review }) => {
  const from = since ?? (days ? Date.now() - days * 86_400_000 : -Infinity)
  const scan = workScan.catch(() => {}).then(() => scanSessions({
    projectsDir: join(homedir(), '.claude/projects'),
    codexSessionsDir: join(codexHome(), 'sessions'),
    worktrees: paths(ROOT).worktrees,
    cachePath: join(tmpdir(), `athena-metrics-sessions-${bodyIdOf(ROOT)}.json`),
    from,
  }))
  workScan = scan
  const sessions = await scan
  const picked = review
    ? new Set(groupByPlan(readEvents(ROOT)).filter((plan) => plan.reviewed === (review === 'with')).map((plan) => plan.plan))
    : null
  return workTotals(sessions, { from, picked })
}

// 메모리 — 아테나 auto memory(*.md). 읽기 전용. 제목은 목차(MEMORY.md) 링크 글자, 순서도 목차를 따른다
const listMemory = (memoryDir) => {
  if (!existsSync(memoryDir)) return []
  const index = existsSync(join(memoryDir, 'MEMORY.md')) ? readFileSync(join(memoryDir, 'MEMORY.md'), 'utf8') : ''
  const titles = new Map([...index.matchAll(/\[([^\]]+)\]\(([^)]+\.md)\)/g)].map((match) => [match[2], match[1]]))
  const order = [...titles.keys()]
  // YAML 따옴표 값 — 큰따옴표 안의 \" · \\ 이스케이프도 푼다("\"이름\"" 이 그대로 보이던 것)
  const unquote = (value) => {
    const trimmed = value.trim()
    if (/^"[\s\S]*"$/.test(trimmed)) return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1')
    return trimmed.replace(/^'([\s\S]*)'$/, '$1')
  }
  return readdirSync(memoryDir)
    .filter((file) => file.endsWith('.md') && file !== 'MEMORY.md')
    .map((file) => {
      const text = readFileSync(join(memoryDir, file), 'utf8')
      const front = text.match(/^---\n([\s\S]*?)\n---\n?/)
      const field = (key) => {
        const match = front?.[1].match(new RegExp(`^\\s*${key}:\\s*(.*)$`, 'm'))
        return match ? unquote(match[1]) : ''
      }
      return {
        file,
        title: titles.get(file) || field('name') || file,
        type: field('type'),
        description: field('description'),
        updated: new Date(statSync(join(memoryDir, file)).mtimeMs).toISOString().slice(0, 10),
        body: front ? text.slice(front[0].length).trim() : text.trim(),
      }
    })
    .sort((left, right) => {
      const rank = (item) => (order.includes(item.file) ? order.indexOf(item.file) : order.length)
      return rank(left) - rank(right) || left.file.localeCompare(right.file)
    })
}
const readSubagents = () => {
  const now = Date.now()
  return listFiles(projectDir, (path) => /\/subagents\/agent-[^/]+\.jsonl$/.test(path))
    .map((path) => ({ path, mtime: statSync(path).mtimeMs }))
    .filter((log) => now - log.mtime < SUBAGENT_RECENT_MIN * 60_000)
    .map((log) => {
      let meta = {}
      try {
        meta = JSON.parse(readFileSync(log.path.replace(/\.jsonl$/, '.meta.json'), 'utf8'))
      } catch {
        // meta 가 없으면 이름만
      }
      // 마지막 도구 호출 한 줄
      let lastTool = ''
      const tail = readText(log.path)?.split('\n').filter(Boolean).slice(-40) ?? []
      for (const line of tail.reverse()) {
        try {
          const content = JSON.parse(line).message?.content
          const tool = Array.isArray(content) ? content.find((part) => part.type === 'tool_use') : null
          if (tool) {
            const input = tool.input ?? {}
            lastTool = `${tool.name} ${input.description || input.file_path || input.pattern || input.command || ''}`.slice(0, 90)
            break
          }
        } catch {
          // 깨진 줄은 건너뛴다
        }
      }
      const ageSec = Math.round((now - log.mtime) / 1000)
      return {
        kind: 'subagent',
        id: basename(log.path, '.jsonl'),
        agent: meta.agentType || 'agent',
        title: meta.description || '',
        status: ageSec < SUBAGENT_ACTIVE_SEC ? 'working' : 'done',
        ageSec,
        lastTool,
      }
    })
    .sort((left, right) => left.ageSec - right.ageSec)
}

const readWorktrees = async () => {
  const found = []
  for (const dir of WORKTREE_ROOTS) {
  if (!existsSync(dir)) continue
  for (const repo of readdirSync(dir)) {
    const repoDir = join(dir, repo)
    // 읽는 도중 워크트리 정리로 폴더가 사라질 수 있다(2026-10-14 현황판이 이걸로 죽음) — 없으면 건너뛴다
    let slugs
    try {
      if (!statSync(repoDir).isDirectory()) continue
      slugs = readdirSync(repoDir)
    } catch {
      continue
    }
    for (const slug of slugs) {
      const path = join(repoDir, slug)
      const branch = (await run('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD']))?.trim()
      if (!branch) continue
      const dirty = ((await run('git', ['-C', path, 'status', '--porcelain'])) ?? '').split('\n').filter(Boolean).length
      found.push({ repo, slug, branch, dirty })
    }
  }
  }
  return found
}

const readHeader = () => {
  let sync = ''
  try {
    sync = JSON.parse(readFileSync(join(ROOT, '.sync/state.json'), 'utf8')).acceptedAt ?? ''
  } catch {
    // sync 기록 없음
  }
  return { sync, usage: readUsage() }
}

// ── AI 사용량 ──────────────────────────────────────────────────────────
// 설치된 AI CLI 를 PATH 에서 찾아, 사용량(요금제 한도 %)을 로컬에 남기는 CLI 만 그 값을 읽어 보여 준다.
// 새 CLI 는 읽는 함수를 만들어 AI_CLIS 에 한 줄 추가하면 된다
// resets_at 은 ISO 문자열 또는 epoch 초로 올 수 있어 ms 로 맞춘다
const toMs = (value) => {
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value
  const parsed = Date.parse(value ?? '')
  return Number.isNaN(parsed) ? null : parsed
}
// 창 길이(분) → 표시 이름
const windowLabel = (minutes) => {
  if (minutes === 300) return '5시간'
  if (minutes === 10080) return '주간'
  if (minutes % 1440 === 0) return `${minutes / 1440}일`
  if (minutes % 60 === 0) return `${minutes / 60}시간`
  return `${minutes}분`
}
// at 은 분 단위로 내려 값이 들어올 때마다 화면을 다시 그리지 않게 한다
const toMinute = (ms) => Math.floor(ms / 60_000) * 60_000

// Claude — scripts/board/statusline.sh 가 statusline 입력에서 떨군 파일
const readClaudeUsage = () => {
  try {
    const { at, rate_limits: limits } = JSON.parse(readFileSync(join(ROOT, '.board-usage.json'), 'utf8'))
    // minutes 는 화면이 언어에 맞춰 창 이름을 지을 때 쓴다(스튜디오 메뉴 막대 — label 은 한국어 현황판 화면용)
    const windows = [['five_hour', 300], ['seven_day', 10080]]
      .filter(([key]) => typeof limits?.[key]?.used_percentage === 'number')
      .map(([key, minutes]) => ({ label: windowLabel(minutes), minutes, percent: Math.round(limits[key].used_percentage), resetsAt: toMs(limits[key].resets_at) }))
    return windows.length ? { at: toMinute(at * 1000), windows } : null
  } catch {
    return null // 아직 statusline 이 한 번도 안 돌았거나 래퍼가 연결되지 않음
  }
}

// Codex — 가장 최근 세션 로그(~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl)의 마지막 token_count 이벤트
// 로그가 커질 수 있어 끝부분만 읽고, 파일이 그대로면 이전 결과를 쓴다
const CODEX_SESSIONS = join(homedir(), '.codex/sessions')
let codexCache = { key: '', value: null }
const newestChild = (dir, filter) => {
  try {
    return readdirSync(dir).filter(filter).sort().pop() ?? null
  } catch {
    return null
  }
}
const newestCodexLog = () => {
  let dir = CODEX_SESSIONS
  for (let depth = 0; depth < 3; depth += 1) {
    const child = newestChild(dir, (name) => /^\d+$/.test(name))
    if (!child) return null
    dir = join(dir, child)
  }
  const file = newestChild(dir, (name) => name.endsWith('.jsonl'))
  return file ? join(dir, file) : null
}
const readCodexUsage = () => {
  const path = newestCodexLog()
  if (!path) return null
  try {
    const { mtimeMs, size } = statSync(path)
    const key = `${path}:${mtimeMs}:${size}`
    if (codexCache.key === key) return codexCache.value
    const text = readFileSync(path, 'utf8')
    const lines = text.slice(Math.max(0, text.length - 512 * 1024)).split('\n').reverse()
    let value = null
    for (const line of lines) {
      if (!line.includes('"rate_limits"')) continue
      try {
        const entry = JSON.parse(line)
        const limits = entry.payload?.rate_limits
        const windows = [limits?.primary, limits?.secondary]
          .filter((win) => typeof win?.used_percent === 'number')
          .map((win) => ({ label: windowLabel(win.window_minutes), minutes: win.window_minutes, percent: Math.round(win.used_percent), resetsAt: toMs(win.resets_at) }))
          .sort((left, right) => left.minutes - right.minutes)
        if (windows.length) value = { at: toMinute(Date.parse(entry.timestamp) || mtimeMs), windows }
        break
      } catch {
        // 잘린 줄 — 다음 줄
      }
    }
    codexCache = { key, value }
    return value
  } catch {
    return null
  }
}

const AI_CLIS = [
  { id: 'claude', label: 'Claude', bin: 'claude', read: readClaudeUsage },
  { id: 'codex', label: 'Codex', bin: 'codex', read: readCodexUsage },
]
// PATH 에서 실행 파일 찾기 — 1분마다만 다시 본다
const PATH_DIRS = [...new Set([...(process.env.PATH ?? '').split(':'), join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'])].filter(Boolean)
let installedCache = { at: 0, ids: [] }
const installedClis = () => {
  if (Date.now() - installedCache.at > 60_000) {
    installedCache = { at: Date.now(), ids: AI_CLIS.filter((cli) => PATH_DIRS.some((dir) => existsSync(join(dir, cli.bin)))).map((cli) => cli.id) }
  }
  return AI_CLIS.filter((cli) => installedCache.ids.includes(cli.id))
}
// minutes 도 넘긴다 — 스튜디오 메뉴 막대가 이 값으로 언어에 맞는 창 이름을 짓는다(빠지면 한국어 label 로 돌아감)
const readUsage = () =>
  installedClis().map((cli) => {
    const usage = cli.read()
    return { id: cli.id, label: cli.label, at: usage?.at ?? null, windows: usage?.windows.map(({ label, minutes, percent, resetsAt }) => ({ label, minutes, percent, resetsAt })) ?? [] }
  })

// ── 모으기 ──────────────────────────────────────────────────────────────
// 보호 브랜치 목록(PROTECTED_BRANCH)은 plan-bind.mjs

const collect = async () => {
  const now = Date.now()
  // archive 는 보드에서 치운 것 — 보이지 않는다
  // plans/setup/ 은 첫 실행 고르기 콘솔(scripts/setup-pick.mjs) — 작업 계획서가 아니라 칸반에 올리지 않는다(콘솔 주소 /plans/setup/*.html 은 그대로 열린다)
  const plans = planFiles(join(ROOT, 'plans'))
    .map(readPlan)
    .filter(Boolean)
    .filter((plan) => plan.column !== 'done' || now - plan.mtime < DONE_KEEP_DAYS * 86_400_000)
  const issues = listFiles(join(ROOT, 'issues'), (path) => path.endsWith('.md') && !path.endsWith('README.md') && !path.includes('/issues/archive/') && !isLearnIssue(path))
    .map(readIssue)
    .filter(Boolean)
    .filter((issue) => issue.column !== 'done' || now - issue.mtime < DONE_KEEP_DAYS * 86_400_000)
  // 자동 완료보다 먼저 묶인 pane 을 확인한다 — working · idle · waiting 모두 살아 있으면 보류한다.
  const [{ available, panes, raw: rawPanes }, worktrees] = await Promise.all([readPanes(), readWorktrees()])
  const sessions = BOOT_PATHS.mode === 'packs' ? readPaneSessions(join(BOOT_PATHS.state, 'pane-sessions')) : []
  for (const plan of plans) plan.agents = boundPaneIds(plan, panes, sessions, PROTECTED_BRANCH)
  await autoDonePlans(plans, available)
  autoReopenPlans(plans)
  await autoReviewPlans(plans)
  if (available && !staleGeneration()) await closeFinishedPanes(plans, rawPanes)
  if (!staleGeneration()) await closeDonePrRequests()
  // 계획서 Status 가 지난번과 달라졌으면 사건 기록에(측정 — docs/events.md)
  observePlanStatus(ROOT, plans)
  // 완료로 바뀐 시각 — 사건 기록에 없으면(기록 전에 끝난 것) null, 앱은 그때 mtime 을 쓴다
  const done = doneTimes(ROOT)
  for (const plan of plans) plan.doneAt = plan.status === 'done' ? done.get(plan.id) ?? null : null
  await Promise.all([...plans, ...issues].map(async (card) => { card.owner = await ownerOf(card.owner, join(ROOT, card.id)) }))
  const subagents = readSubagents()

  // 이슈마다 완료 가능 판정 (docs/issues.md "완료 기준")
  for (const issue of issues) {
    issue.doneCheck = await doneCheck(issue)
    delete issue.body
  }
  // 이슈마다 워크트리 계획(어느 레포·ref)과 실제로 있는지
  for (const issue of issues) {
    const worktree = issue.agent ? issueWorktree(issue.id, issue.agent) : null
    issue.worktree = worktree ? { repo: worktree.repo, ref: `origin/${worktree.branch}`, rel: worktree.rel, exists: existsSync(worktree.path) } : null
  }
  // 에이전트 pane 을 계획서에 붙인다 — delegate.sh 가 Work ref · Review 에 적은 "pane <id>"(없으면 브랜치) + 그 계획서로 띄운 pane 기록(plan-bind.mjs).
  // 같은 계획서로 여러 번 띄우면 Work ref 는 마지막 pane 으로 바뀌어도 기록은 pane 마다 남는다 — 자동 보관이 일하는 pane 을 놓치지 않게
  const paneStatuses = new Map(panes.map((pane) => [pane.id, pane.status]))
  for (const plan of plans) {
    // 에이전트가 지금 일하고 있으면 진행 중 칸에 — 요청을 여러 번 주고받으면 계획서 Status 가 리뷰에 머물러 있어도
    // 실제로는 작업 중이다. 파일은 바꾸지 않고 보여 주는 칸만 (끝나 대기로 돌아가면 다시 리뷰 칸)
    plan.working = plan.agents.some((id) => paneStatuses.get(id) === 'working')
    plan.waiting = plan.agents.some((id) => paneStatuses.get(id) === 'waiting')
    if ((plan.working || plan.waiting) && (plan.column === 'review' || plan.column === 'done')) plan.column = 'doing'
  }
  // 진행 칸 — 기다리는 것 · 마지막 움직임 · 단계 한 줄 · 멈춤(board/plan-progress.mjs · 2026-12-14 계획서 "진행 상황 보이기" 1단계)
  fillProgress(plans, paneStatuses, now)
  // 에이전트 끝 · 멈춤 · 질문 알림 지키기(turn-watch.mjs)가 볼 것 — 이슈 카드에 합치기 전의 계획서 전부
  if (available) turnInputs = { plans: plans.map(({ id, status, leadPane, agents }) => ({ id, status, leadPane, agents })), panes, statuses: paneStatuses }
  // 끝난 일 자동 보관 — 화면(pane 목록)을 읽었을 때만(pane 이 닫혔는지 알아야 한다)
  if (available) {
    const archived = await autoArchive(plans, issues)
    if (archived.size) {
      for (const list of [plans, issues]) for (let index = list.length - 1; index >= 0; index -= 1) if (archived.has(list[index].id)) list.splice(index, 1)
    }
  }
  // pane 이 닫혔는지 알 때만 — 팩을 갈아 끼운 뒤 남은 현황판은 쓰지 않는다. 만든 이슈는 다음 수집에 카드로 올라온다
  if (available && !staleGeneration()) followUpClosedPlans(plans, issues, now)
  // 이슈에 연결된 계획서는 카드를 따로 만들지 않고 이슈 카드 안에 합친다 — 같은 일이 두 장으로 보이지 않게
  const merged = new Set()
  const archivedPlans = new Map() // 보관된 계획서(plans/ 밖) — 묶인 이슈의 plan: 이 가리킬 때만 읽는다
  for (const issue of issues) {
    const plan = plans.find((entry) => entry.id === issue.plan || entry.issues.includes(issue.id))
    if (!plan) {
      // 묶음 계획서가 보관된 뒤 남은 이슈(archive.mjs 가 plan: 을 보관 자리로 고쳤다) — 카드에 합치지는 않고 보이는 상태만 따른다
      if (!/^archive\/[^/]+\/plan\.md$/.test(issue.plan)) continue
      if (!archivedPlans.has(issue.plan)) archivedPlans.set(issue.plan, safePath(issue.plan, 'archive') ? readPlan(join(ROOT, issue.plan)) : null)
      const archivedPlan = archivedPlans.get(issue.plan)
      if (archivedPlan) followBundle(issue, archivedPlan)
      continue
    }
    // 아직 열린(open) 이슈가 다른 작업의 계획서를 가리키면 "그 작업 중 발견" 이다 — 합치면 진행 중 계획서 카드가
    // 이슈 칸으로 빨려 들어가 사라진다. 계획서가 이 이슈를 맡은 것(Issue: 줄에 적힘 — 여럿이면 그중 하나)일 때만 합친다
    if (issue.status === 'open' && !plan.issues.includes(issue.id)) continue
    merged.add(plan.id)
    followBundle(issue, plan)
    issue.linkedPlan = { id: plan.id, grade: plan.grade, owner: plan.owner, created: plan.created, mtime: plan.mtime, doneAt: plan.doneAt, status: plan.status, progress: plan.progress, blocked: plan.blocked, next: plan.next, workRef: plan.workRef, agents: plan.agents, leadPane: plan.leadPane, handoff: plan.handoff, waitingFor: plan.waitingFor, actionReason: plan.actionReason, asked: plan.asked, lastActivity: plan.lastActivity, stage: plan.stage, stale: plan.stale }
    // 계획서가 리뷰 단계면 이슈 카드도 리뷰 칸에
    if (issue.status === 'in_progress' && plan.status === 'ready_for_review') issue.column = 'review'
    if (plan.working && issue.column !== 'done') issue.column = 'doing'
    issue.linkedPlan.working = plan.working
    if (plan.status === 'blocked') issue.blocked = plan.blocked || say('srv.blocked')
  }
  return { lang: languageOf(ROOT), header: readHeader(), screen: available, maintenance: MAINTENANCE, agents: [...AGENT_NAMES].sort(), cards: [...issues, ...plans.filter((plan) => !merged.has(plan.id))], panes, subagents, worktrees }
}

// ── 서버 ────────────────────────────────────────────────────────────────
let snapshot = null
// refresh 가 채우고 watchTurns 가 읽는다(에이전트 알림 지키기)
let turnInputs = null
// [정비] 탭(아테나 자체 작업)은 코어를 고치는 주 본체 · 개발 체크아웃에서만 — 팩 본체(사용자가 일하는 곳)에서는 그 카드를 서비스 칸반에 합친다
const MAINTENANCE = !isPackBody(ROOT)
let snapshotHash = ''
let updatedAt = 0
const clients = new Set()

// 새 상태를 내보낸다 — 지난번과 같으면 그대로
const publish = (state) => {
  const hash = createHash('sha1').update(JSON.stringify(state)).digest('hex')
  if (hash === snapshotHash) return
  snapshot = state
  snapshotHash = hash
  updatedAt = Date.now()
  const payload = `data: ${JSON.stringify({ ...snapshot, updatedAt, boot: BOOT })}\n\n`
  for (const client of clients) client.write(payload)
}
// 쓰기 요청(멈춘 일 · Blocked [닫기] · [그대로])이 바꾼 계획서 칸 — 다음 수집을 기다리지 않고 지금 상태에 바로 고쳐 내보낸다.
// 수집 한 번이 실제 본체에서 9~53초라(2026-12-16 board.log) 닫은 줄이 폰 · 맥 목록에 그만큼 남았다.
// 바꾸기 전에 시작한 수집은 옛 파일을 읽었으니 그 결과에도 같은 고침을 덧씌우고, 바꾼 뒤 시작한 수집이 끝나면(파일을 다시 읽었다) 버린다
let writeSeq = 0
const pendingPatches = new Map() // 계획서 id → { seq, fields }
const patchPlanCards = (cards, id, fields) => {
  for (const card of cards ?? []) {
    if (card.kind === 'plan' && card.id === id) Object.assign(card, fields, fields.status === 'done' ? { column: 'done' } : {})
    else if (card.kind === 'issue' && card.linkedPlan?.id === id) Object.assign(card.linkedPlan, fields)
  }
}
const patchPlan = (id, fields) => {
  writeSeq += 1
  pendingPatches.set(id, { seq: writeSeq, fields: { ...pendingPatches.get(id)?.fields, ...fields } })
  if (!snapshot) return
  patchPlanCards(snapshot.cards, id, fields)
  publish(snapshot)
}

const refreshOnce = async () => {
  const collectStarted = Date.now()
  // collect 는 첫 await 전에 계획서 파일을 모두 읽는다 — 이 번호 뒤의 고침은 이 수집이 못 본 것
  const seenSeq = writeSeq
  const state = await collect()
  const collectMs = Date.now() - collectStarted
  if (collectMs > 1500) console.log(`⚠️ 현황판 재계산 ${collectMs}ms`)
  checkLearnJev()
  for (const [id, patch] of pendingPatches) {
    if (patch.seq > seenSeq) patchPlanCards(state.cards, id, patch.fields)
    else pendingPatches.delete(id)
  }
  publish(state)
}
// 갱신은 한 번에 하나 — 수집이 3초보다 오래 걸려도 겹치지 않게(먼저 시작한 낡은 수집이 나중 것을 덮거나 자동 완료·학습 대기열을 두 번 돌리지 않게).
// 도는 중에 요청이 오면(카드 이동 등) 끝난 뒤 한 번 더 돈다. 3초 주기는 도는 중이면 건너뛴다. 오류는 남기고 서버는 계속 돈다
let refreshing = null
let refreshAgain = false
const refresh = (again = true) => {
  if (refreshing) {
    if (again) refreshAgain = true
    return refreshing
  }
  refreshing = (async () => {
    try {
      do {
        refreshAgain = false
        await refreshOnce()
      } while (refreshAgain)
    } catch (error) {
      console.error(`⚠️ 현황판 갱신 실패: ${error.message}`)
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

const TOKEN = randomBytes(16).toString('hex')
// 결정 콘솔 html 의 </head> 앞에 언어(· 토큰)를 넣는다 — 보관된 콘솔은 토큰 없이(읽기 전용)
const withConsoleGlobals = (html, token) => {
  // 결정 콘솔이 UI 글자를 이 언어로 고른다 — 내줄 때마다 다시 읽어 앱에서 언어를 바꾸면 새로고침에 따라온다(i18n.mjs languageOf)
  const lines = [`window.ATHENA_LANG = ${JSON.stringify(languageOf(ROOT))}`]
  if (token) lines.push(`window.ATHENA_BOARD_TOKEN = ${JSON.stringify(token)}`)
  return html.replace('</head>', `<script>${lines.join('; ')}</script>\n</head>`)
}
// 서버가 다시 뜨면 토큰이 바뀐다 — 열려 있던 브라우저가 알아채고 새로고침하도록 기동 번호를 따로 준다(토큰은 SSE 로 내보내지 않는다)
const BOOT = randomBytes(6).toString('hex')
// 화면이 쓰는 회사 값 — 화면에 직접 적지 않고 설정에서 넣는다(</script> 가 끼지 않게 < 는 이스케이프)
const PAGE_CONFIG = JSON.stringify({
  githubOrg: ORG,
  agents: [...AGENT_NAMES],
}).replace(/</g, '\\u003c')
const FAVICON = readFileSync(join(ROOT, 'scripts/board/favicon.png'))
const page = readFileSync(join(ROOT, 'scripts/board/index.html'), 'utf8').replace('__BOARD_TOKEN__', TOKEN).replace('__BOARD_BOOT__', BOOT)
  .replace('__BOARD_CONFIG__', () => PAGE_CONFIG)
// 페이지를 줄 때마다 지금 언어 사전을 넣는다 — 빠진 말은 한국어 사전(fallback)으로
const pageFor = (lang) => page.replace('__BOARD_I18N__', () => JSON.stringify({ lang, dict: DICTIONARIES[lang] ?? {}, fallback: DICTIONARIES.ko }).replace(/</g, '\\u003c'))

// ── 쓰기: 카드 이동 ──────────────────────────────────────────────────────
const PLAN_STATUS_OF = { plan: 'planned', doing: 'in_progress', review: 'ready_for_review', done: 'done' }
const ISSUE_STATUS_OF = { issue: 'open', plan: 'planned', doing: 'in_progress', review: 'in_progress', done: 'done' }
const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }).slice(0, 16)

// dir(plans·issues) 안의 파일만 — 이름(../ 섞임)과 실제 경로(링크가 밖을 가리킴) 둘 다 본다. dir 자체가 링크(팩)면 그 실제 폴더 안
const insideDir = (path, dir) => {
  if (!path.startsWith(join(ROOT, dir) + sep) || !existsSync(path)) return false
  try {
    return realpathSync(path).startsWith(realpathSync(join(ROOT, dir)) + sep)
  } catch {
    return false
  }
}
const safePath = (id, dir) => {
  const path = join(ROOT, id)
  return path.endsWith('.md') && insideDir(path, dir) ? path : null
}

const moveCard = (id, column) => {
  if (id.startsWith('issues/')) {
    const path = safePath(id, 'issues')
    const status = ISSUE_STATUS_OF[column]
    if (!path || !status) return say('srv.err.issueMove')
    const text = readFileSync(path, 'utf8')
    if (!/^status:.*$/m.test(text)) return say('srv.err.issueNoStatus')
    writeFileSync(path, text.replace(/^status:.*$/m, `status: ${status}`))
    return null
  }
  return setPlanStatus(id, PLAN_STATUS_OF[column])
}

// 팩 설정을 다시 읽는다(못 읽으면 켤 때 읽은 것)
const freshConfig = () => { try { return loadConfig(ROOT) } catch { return config } }

// 계획서 Status 를 바꾼다 — note 가 있으면 뒤 설명을 그걸로 바꾸고, 없으면 상태 값만 바꾸고 설명은 둔다
const setPlanStatus = (id, status, note = '', doneMark = '', reopen = false, expect = '') => {
  const path = safePath(id, 'plans')
  if (!path || !status) return say('srv.err.planMove')
  if (path.includes('/archive/')) return say('srv.err.planArchived')
  // 다른 스크립트(commit.sh·ship.sh 등)가 같은 계획서를 고치는 중일 수 있다 — 잠금 안에서 지금 내용을 읽어 Status·Updated 줄만 바꾼다(scripts/lib/plan-update.mjs)
  try {
    return withPlanLock(path, () => {
      const text = readFileSync(path, 'utf8')
      const oldStatus = text.match(/^- Status:.*$/m)?.[0]
      const oldUpdated = text.match(/^- Updated:.*$/m)?.[0]
      if (!oldStatus) return say('srv.err.planNoStatus')
      // expect — 잠금 안에서 본 지금 Status 가 이 값일 때만 바꾼다(Blocked [닫기] — 스냅샷 뒤 다시 열렸으면 거절)
      if (expect && oldStatus.match(STATUS_WORD)?.[0] !== expect) return say('srv.err.notClosable')
      // 서버 · 데이터 계획서는 운영 확인 줄(- Live check:)이 있어야 done — 사람 이동 · 자동 완료 모두(lib/live-check.mjs · 결정 D1). 팩 설정을 다시 읽어 끄기가 바로 먹는다
      if (status === 'done') {
        const live = liveCheckReason(text, freshConfig())
        if (live) return say('srv.err.liveCheck', { reason: live })
      }
      // 상태 값만 바꾸고 뒤의 설명은 둔다
      // in-progress 같은 하이픈 · 공백 표기도 정식 낱말로 바꾼다(plan-status.mjs)
      const replaced = STATUS_WORD.test(oldStatus) ? oldStatus.replace(STATUS_WORD, status) : oldStatus.replace(/^- Status:\s*/, `- Status: ${status} — `)
      const newStatus = note ? `- Status: ${status} — ${note}` : replaced
      const newUpdated = `- Updated: ${stamp()} / ${reopen ? '현황판 자동(완료 되돌림)' : note ? '현황판 자동(PR 머지)' : '현황판에서 이동'}`
      let next = text.replace(oldStatus, () => newStatus)
      if (reopen) next = reopenLines(next)
      if (doneMark) next = clearReopened(next)
      // 자동 완료가 본 PR 묶음 표시를 남긴다(autoDoneDone) — 이미 있으면 바꾸고, 없으면 Work ref 줄 아래(없으면 Updated 줄 아래)에
      if (doneMark) {
        const markLine = `- Auto done: ${doneMark}`
        if (/^- Auto done:.*$/m.test(next)) next = next.replace(/^- Auto done:.*$/m, () => markLine)
        else if (/^- Work ref:.*$/m.test(next)) next = next.replace(/^(- Work ref:.*)$/m, (line) => `${line}\n${markLine}`)
        else if (oldUpdated) next = next.replace(oldUpdated, () => `${oldUpdated}\n${markLine}`)
      }
      if (oldUpdated) next = next.replace(oldUpdated, () => newUpdated)
      writeAtomic(path, next)
      // 정식 계획서의 결정 콘솔 html 안 md 사본(plan-md)도 같이 — 경량 계획서는 html 이 없다
      const htmlPath = path.replace(/\.md$/, '.html')
      if (existsSync(htmlPath)) {
        let html = readFileSync(htmlPath, 'utf8')
        if (html.includes(oldStatus)) html = html.replace(oldStatus, () => newStatus)
        if (oldUpdated && html.includes(oldUpdated)) html = html.replace(oldUpdated, () => newUpdated)
        writeAtomic(htmlPath, html)
      }
      return null
    })
  } catch (error) {
    return say('srv.err.planWrite', { error: error.message })
  }
}

// ── 쓰기: 아테나에게 지시 ───────────────────────────────────────────────
const sendToPane = async (paneId, text) => {
  const panes = snapshot?.panes ?? []
  // 'hermes' 또는 보낼 수 없는 pane(현황판 pane 등)을 주면 떠 있는 아테나 pane 으로
  const target = panes.find((pane) => pane.id === paneId && pane.role !== 'other') ?? (paneId === 'hermes' || paneId.startsWith('hermes:') ? panes.find((pane) => pane.role === 'hermes') : null)
  if (!target) return say('srv.err.noPane')
  const oneLine = text.replace(/\s*\n\s*/g, ' ').trim()
  // 결정 콘솔 답은 질문 전문 · 지난 확정분이 쌓여 길다(역할 에이전트 콘솔 — 2026-12-08 리뷰) — 2000 이면 못 보냈다
  if (!oneLine || oneLine.length > 8000) return say('srv.err.badPrompt')
  // 질문 · 고르기 창이 떠 있으면 바로 넣지 않고 닫힌 뒤에(GitHub #100 — pane-delivery.mjs)
  const result = await delivery.submit(target.id, oneLine)
  if (result === 'sent') return null
  if (result === 'queued') return { queued: true }
  return result
}
// ── 쓰기: 멈춘 일 고르기(2026-12-14 계획서 "진행 상황 보이기" 3단계 · 사용자 답 2026-12-15) ──
// 맥 [작업] · 폰 · 현황판의 「멈춘 일」 묶음이 고른 것을 한 번에 — 지금 화면에 멈춘 일(stale · 내 답 기다림 아님 · 안 끝남)로 보이는 계획서만 받는다(폰에서 아무 계획서나 닫지 못하게) ·
// close 만 예외로 Action required 의 Blocked 줄(actionReason blocked)도 받는다
//   close  Status done(사람 이동과 같은 길 — 서버 · 데이터 계획서는 Live check 줄이 없으면 거절)
//   resume 계획서 Lead pane(살아 있으면) · 아니면 떠 있는 아테나 pane 에 이어 가라는 한 줄
//   keep   Checkpoint 에 "- Stale keep:" 줄(있으면 바꾼다) — 파일을 고친 시각이 마지막 움직임이라 3일을 다시 센다
const STALE_CHOICES = ['close', 'resume', 'keep']
const STALE_MAX = 100
const staleNow = () => {
  const found = new Map()
  for (const card of snapshot?.cards ?? []) {
    const plan = card.kind === 'issue' ? card.linkedPlan : card.kind === 'plan' ? card : null
    if (plan?.id && plan.stale && plan.status !== 'done' && plan.waitingFor !== 'answer' && !card.archived) found.set(plan.id, plan)
  }
  return found
}
// [닫기] 는 Action required 의 Blocked 줄도 받는다(2026-12-15 계획서 작업-탭-용어-Action-required · 사용자 정정 — Question · Prompt 줄은 닫지 않는다 · 질문에 답하는 게 먼저)
const blockedNow = () => {
  const found = new Map()
  for (const card of snapshot?.cards ?? []) {
    const plan = card.kind === 'issue' ? card.linkedPlan : card.kind === 'plan' ? card : null
    if (plan?.id && plan.actionReason === 'blocked' && plan.status !== 'done' && !card.archived) found.set(plan.id, plan)
  }
  return found
}
// Blocked [닫기] 는 스냅샷(최대 몇 초 전)을 믿지 않고 닫기 직전에 다시 본다 — 질문 열기와 같은 요청 폴더 잠금을 쥔 채 열린 질문을 보고,
// 그 안에서 계획서 잠금으로 Status 가 아직 blocked 인지 본 뒤 done 을 쓴다(그 사이 질문이 열리지 못한다) · 질문이 있거나 요청을 못 읽으면 거절(Question 은 답이 먼저)
const closeBlocked = (id) => {
  try {
    const { asked, result } = withNoOpenQuestion(ROOT, id, () => setPlanStatus(id, 'done', '', '', false, 'blocked'))
    return asked ? say('srv.err.notClosable') : result
  } catch (error) {
    console.log(`⚠️ Blocked 닫기 — 요청을 읽지 못해 거절: ${error.message}`)
    return say('srv.err.notClosable')
  }
}
const keepStale = (id, by) => {
  const path = safePath(id, 'plans')
  if (!path || path.includes('/archive/')) return say('srv.err.planMove')
  try {
    return withPlanLock(path, () => {
      const text = readFileSync(path, 'utf8')
      const line = `- Stale keep: ${stamp()} · ${by}`
      let next
      if (/^- Stale keep:.*$/m.test(text)) next = text.replace(/^- Stale keep:.*$/m, () => line)
      else if (/^- Updated:.*$/m.test(text)) next = text.replace(/^(- Updated:.*)$/m, (found) => `${found}\n${line}`)
      else if (/^- Status:.*$/m.test(text)) next = text.replace(/^(- Status:.*)$/m, (found) => `${found}\n${line}`)
      else return say('srv.err.planNoStatus')
      writeAtomic(path, next)
      return null
    })
  } catch (error) {
    return say('srv.err.planWrite', { error: error.message })
  }
}
const resumeStale = async (plan) => {
  const panes = snapshot?.panes ?? []
  const lead = String(plan.leadPane ?? '').split(/\s+/)[0]
  const target = lead && panes.some((pane) => pane.id === lead && pane.role !== 'other') ? lead : 'hermes'
  const outcome = await sendToPane(target, say('srv.stale.resume', { plan: plan.id }))
  return typeof outcome === 'string' ? outcome : null
}
const applyStale = async (choices, by) => {
  const stale = staleNow()
  const blocked = blockedNow()
  const results = []
  for (const entry of choices) {
    const id = String(entry?.id ?? '')
    const choice = String(entry?.choice ?? '')
    const plan = stale.get(id)
    let error = null
    if (!STALE_CHOICES.includes(choice)) error = say('srv.err.badRequest')
    else if (choice === 'close' && !plan && blocked.has(id)) error = closeBlocked(id)
    else if (!plan) error = say(choice === 'close' ? 'srv.err.notClosable' : 'srv.err.notStale')
    else if (choice === 'close') error = setPlanStatus(id, 'done')
    else if (choice === 'keep') error = keepStale(id, by)
    else error = await resumeStale(plan)
    // 바꾼 것은 지금 상태에 바로(patchPlan) — 닫음은 완료 · [그대로] 는 멈춘 일에서 빠짐(파일을 고친 시각이 마지막 움직임). [이어 하기] 는 계획서를 바꾸지 않는다
    if (!error && choice === 'close') patchPlan(id, { status: 'done', waitingFor: 'none', actionReason: null, stale: false, mtime: Date.now(), doneAt: Date.now() })
    if (!error && choice === 'keep') patchPlan(id, { stale: false, lastActivity: Date.now() })
    results.push(error ? { id, ok: false, error } : { id, ok: true })
  }
  return results
}
// ── 에이전트 끝 · 멈춤 · 질문을 아테나가 받았는지 지키기(turn-watch.mjs · 계획서 결정 D1~D4) ──
// 현황판이 떠 있을 때만 돈다 — 꺼져 있으면 훅이 바로 보내는 첫 알림만 간다
const TURN_WATCH_MS = 15_000
let turnWatching = false
const turnNotifier = BOOT_PATHS.mode === 'packs'
  ? createLeadNotifier({
      dir: join(BOOT_PATHS.state, 'lead-notices', '.queue'),
      // 계획서 Lead pane 이 살아 있을 때만 — 다른 아테나 pane 으로 바꾸지 않는다(lead-send.py 와 같은 규칙)
      pickPane: async (notice) => ((snapshot?.panes ?? []).some((pane) => pane.id === notice.lead) ? String(notice.lead) : ''),
    })
  : null
const watchTurns = async () => {
  if (!turnNotifier || !turnInputs || turnWatching || staleGeneration()) return
  turnWatching = true
  const { plans, panes, statuses } = turnInputs
  try {
    await turnNotifier.flush((notice, result) => { if (result === 'failed') console.log(`⚠️ 미룬 에이전트 알림을 넣지 못했다: ${notice.text}`) })
    await reconcileTurns({
      stateDir: BOOT_PATHS.state,
      plans,
      panes,
      now: Date.now(),
      menuOf: async (paneId) => menuOpen(await screenText(['pane', 'read', paneId, '--lines', '40']), statuses.get(paneId)),
      notify: async (notice) => (await turnNotifier.notify(notice)).result,
      openRequestFor: (notice) => {
        try {
          return openRequest(ROOT, {
            kind: 'question',
            title: say('srv.turn.requestTitle', { agent: notice.from || notice.pane || '?' }),
            body: say('srv.turn.requestBody', { lead: notice.lead, text: notice.text }),
            links: { plan: notice.plan || null },
            pane: notice.lead || null,
            dedupeKey: `lead-notice:${notice.id}`,
          }).request.id
        } catch (error) {
          console.log(`⚠️ 받지 않은 알림 요청을 열지 못했다: ${error.message}`)
          return null
        }
      },
      cancelRequest: (requestId) => cancelRequest(ROOT, requestId, { reason: say('srv.turn.received') }),
      hasOpenRequest: (paneId) => listRequests(ROOT).requests.some((request) => request.pane === paneId && request.state === 'open'),
      log: (message) => console.log(message),
    })
  } catch (error) {
    console.log(`⚠️ 에이전트 알림 지키기 실패: ${error.message}`)
  } finally {
    turnWatching = false
  }
}

const delivery = createDelivery({
  readPane: (paneId) => screenText(['pane', 'read', paneId, '--lines', '40']),
  // 공통 전송 경로(글 + Enter 전송 확인 — lib/screen.mjs submitToPane) · 쓰기 전 거절은 미뤘다 다시(pane-delivery.mjs)
  send: (paneId, text) => submitToPane(paneId, text),
  // 아직 pane 목록을 모르면 버리지 않는다
  paneExists: (paneId) => !snapshot || (snapshot.panes ?? []).some((pane) => pane.id === paneId),
  // 데몬이 입력 대기로 본 pane 도 창이 떠 있음(합집합 — prompt-menu.json) · 마지막 주기(3초)의 값
  paneStatus: async (paneId) => (snapshot?.panes ?? []).find((pane) => pane.id === paneId)?.status ?? '',
  log: (message) => console.log(message),
})

// 결정 콘솔 [이대로 진행] — 그 계획서의 결정 요청(plan:<경로>)에 사람이 답했다고 적고, 지시 앞에 요청 번호를 붙인다.
// 에이전트가 plan-html.mjs --decide 로 확정하면 요청이 delivered 로 닫힌다. 요청이 없거나(옛 계획서) 못 적어도 지시는 그대로 보낸다
// 앱 모바일 브리지가 폰 답을 대신 보낼 때만 by 'mobile' — 그 밖의 값은 board
const consoleAnswer = (plan, text, by = 'board') => {
  if (!/^plans\/[^\0]+\.md$/.test(plan) || plan.split('/').includes('..')) return text
  try {
    const live = listRequests(ROOT).requests.find((request) => request.dedupeKey === `plan:${plan}`)
    if (!live) return text
    if (live.state === 'open') answerRequest(ROOT, live.id, { choice: '결정 콘솔', text: text.slice(0, 1500), by })
    return `[요청 ${live.id}] ${text}`
  } catch (error) {
    console.log(`⚠️ 결정 요청을 적지 못했다 ${plan}: ${error.message}`)
    return text
  }
}

// 결정 콘솔의 판 — 콘솔은 보낼 때 자기가 보여 준 결정 id 목록을 같이 보낸다. 지금 html 의 결정 id 와 다르면(콘솔을 연 뒤 결정이 더해지거나 빠졌다) 받지 않는다.
// 판 표시가 없는 옛 콘솔 · 지금 판을 읽지 못한 html(손으로 만든 PLAN 블록 등 — plan-html.mjs 가 쓴 블록은 JSON)은 지금처럼 받는다
const PLAN_DATA_BLOCK = /<script id="plan-data">\nconst PLAN = ([\s\S]*?)\n<\/script>/
const planDecisionIds = (plan) => {
  try {
    const html = readFileSync(join(ROOT, plan.replace(/\.md$/, '.html')), 'utf8')
    const decisions = JSON.parse(html.slice(html.indexOf('-->') + 3).match(PLAN_DATA_BLOCK)?.[1] ?? '').decisions
    return Array.isArray(decisions) ? decisions.map((decision) => String(decision?.id ?? '')) : null
  } catch {
    return null
  }
}
const staleConsole = (plan, sentIds) => {
  if (!Array.isArray(sentIds) || !/^plans\/[^\0]+\.md$/.test(plan) || plan.split('/').includes('..')) return false
  const nowIds = planDecisionIds(plan)
  if (!nowIds) return false
  const sent = new Set(sentIds.map(String))
  return sent.size !== new Set(nowIds).size || nowIds.some((id) => !sent.has(id))
}

// 이슈 [작업 시작] → 아테나: 떠 있는 아테나 pane 에 끼워 넣지 않고 **새 아테나 pane** 을 열어 그 안에서 처리한다.
// 하던 대화 한가운데에 다른 이슈가 섞이지 않게 — 이슈 하나에 세션 하나. 자리는 아테나 pane 옆(없으면 현황판 pane 옆)
const openHermesPane = async (issueId, text) => {
  const issuePath = safePath(issueId, 'issues')
  if (!issuePath) return { error: say('srv.err.noIssue') }
  const prompt = text.trim()
  if (!prompt || prompt.length > 4000) return { error: say('srv.err.badPrompt') }
  const base = (snapshot?.panes ?? []).find((pane) => pane.role === 'hermes')
  // DISABLE_AUTO_UPDATE — oh-my-zsh 업데이트 질문이 실행 줄을 먹지 않게(delegate.sh 와 같다)
  const out = await screen(['pane', 'split', '--target', base ? base.id : 'focused', '--direction', 'right', '--ratio', '0.5', '--cwd', ROOT, '--env', 'DISABLE_AUTO_UPDATE=true', '--no-focus'])
  let pane = ''
  try {
    pane = out.pane.id
  } catch {
    return { error: say('srv.err.split', { screen: screenName() }) }
  }
  const issue = readIssue(issuePath)
  const paneName = paneNameOf(issue?.title ?? basename(issueId, '.md'), repoLabelOfValue(config, issue?.repo))
  if (paneName) await screen(['pane', 'rename', pane, paneName])
  // 지시문은 따옴표·줄바꿈이 섞여 있어 파일로 넘긴다(delegate.sh 와 같은 방식). 끝나면 러너가 지운다
  const stamp = randomBytes(4).toString('hex')
  const promptFile = join(tmpdir(), `hermes-issue-prompt-${stamp}`)
  const runner = join(tmpdir(), `hermes-issue-runner-${stamp}`)
  writeFileSync(promptFile, prompt)
  const startedFile = `${runner}.started`
  writeFileSync(runner, [
    '#!/usr/bin/env bash',
    `trap "rm -f '${promptFile}' '${runner}' '${startedFile}'" EXIT INT TERM`,
    `: > '${startedFile}'`, // 실행 줄이 셸 시작 질문에 먹히지 않고 돌았다는 표시
    `cd '${ROOT}' || exit 1`,
    // 앱 [Claude Code 설치] 는 ~/.local/bin 에 깔고 PATH 를 고치지 않는다 — 뒤에 붙여 찾게 한다
    'export PATH="$PATH:$HOME/.local/bin"',
    // 아테나는 Claude Code 로만 켠다(Codex 는 PR 자동 리뷰만 · 2026-12-10) — 로그인 전이면 pane 안에서 claude 가 로그인을 묻는다
    `claude "$(cat '${promptFile}')"`,
  ].join('\n') + '\n', { mode: 0o755 })
  // pane run 은 한 줄로 친다 — 경로를 셸 작은따옴표로 감싼다(TMPDIR 에 띄어쓰기가 있어도 · 경로에 ' 는 없다)
  const run = () => screen(['pane', 'run', pane, `'${runner}'`])
  if ((await run()) === null) return { error: say('srv.err.run', { pane }) }
  // 화면을 최대 10초 지켜본다 — 응답은 기다리게 하지 않는다
  recoverShellStart({
    started: () => existsSync(startedFile) || !existsSync(runner),
    readPane: () => screenText(['pane', 'read', pane, '--lines', '10']),
    sendKeys: (keys) => screen(['pane', 'send-keys', pane, keys]),
    sendText: (keyText) => screen(['pane', 'send-text', pane, keyText]),
    rerun: run,
  }).then((again) => {
    if (again) console.log(`⚠️ ${pane} — 셸 시작 질문이 실행 줄을 먹어 한 번 다시 넣었다`)
  }).catch((error) => console.log(`⚠️ ${pane} — 셸 시작 확인 실패: ${error.message}`))
  return { pane }
}

// 워크트리 자리 훑기(worktree-sweep.mjs) — 계획서 정리가 놓친 머지된 워크트리를 하나씩 지우고, 남긴 이유는 기록 파일에
const worktreeSweep = createWorktreeSweep({
  roots: WORKTREE_ROOTS,
  repoDirs: () => config.repos.map((repo) => join(ROOT, 'repos', repo.name)),
  repoOf: repoOfMain,
  plansDir: join(ROOT, 'plans'),
  stateFile: BOOT_PACK ? join(BOOT_PATHS.state, 'worktree-sweep.json') : join(ROOT, '.board-worktree-sweep.json'),
  // 에이전트 pane 만이 아니라 모든 pane(cleanupPlanWorktrees 와 같다)
  readPanes: async () => {
    const listed = await screen(['pane', 'list'])
    return Array.isArray(listed?.panes) ? listed.panes : null
  },
  stamp,
  canRun: () => !staleGeneration(),
  everyMs: Number(process.env.ATHENA_WORKTREE_SWEEP_MS) || undefined,
})

// GitHub 이슈 감시(github-issues.mjs) — 팩 레포에 "githubIssues": true 를 켠 것만. 처음 본 열린 이슈를 issues/ 로 가져오고
// 위 openHermesPane(현황판 [작업 시작 → 아테나] 와 같은 길)으로 새 아테나 pane 에 맡긴다. 규칙 정본 docs/github-issues.md
const githubIssues = createGithubIssueWatch({
  root: ROOT,
  issuesDir: join(ROOT, 'issues'),
  archiveDir: join(ROOT, 'archive'),
  // 여러 팩이면 <팩 데이터>/state(팩마다 따로) · 옛 구조면 본체
  stateFile: BOOT_PACK ? join(BOOT_PATHS.state, 'github-issues.json') : join(ROOT, '.board-github-issues.json'),
  org: ORG,
  repos: () => (ORG ? watchedRepos(config) : []),
  run,
  handOff: openHermesPane,
  canRun: () => !staleGeneration(),
})

// Actions 로 넘긴 작업 결과 읽기(lib/handoff.mjs) — 넘긴 일이 있을 때만 gh 를 부른다. 실패 원문은 맡았던 pane 으로, 없으면 같은 워크트리로 새로 띄운다
const handoffs = createHandoffWatch({
  root: ROOT,
  org: ORG,
  run,
  sendToPane,
  openPane: (agent, plan, worktree, text) => new Promise((done) => {
    // 현황판 프로세스는 아테나 pane 의 화면 ID 를 물려받을 수 있다 — 아테나가 옮긴 지시가 아니니 요청 원문 · 작업 크기 검사(delegate.sh)를 끈다
    execFile(join(ROOT, 'scripts/delegate.sh'), [agent, text, '--plan', plan, '--cwd', worktree], { cwd: ROOT, timeout: 60_000, env: { ...process.env, ATHENA_SKIP_ORIGINAL_CHECK: '1', ATHENA_SKIP_SIZE_CHECK: '1' } }, (error) => done(!error))
  }),
  logEvent: (type, fields) => logEvent(ROOT, type, fields),
  stamp,
  canRun: () => Boolean(ORG) && !staleGeneration(),
})

// delegate.sh 출력에서 pane 줄 — "<pane>  (<에이전트> — 계획서 …)" 모양의 마지막 줄(pr-auto.mjs 와 같은 판정).
// 마지막 줄이 아니다 — reviewer 는 그 뒤에 "결론 기다리기:" · 보안 검토 줄이 붙는다
const delegatedPaneLine = (out) => out.split('\n').filter((line) => /^[\w:-]+\s+\(/.test(line)).at(-1)?.trim() ?? ''
// 현황판이 부를 때는 시작 확인(pane wait-start · 최대 30초)을 기다리지 않는다 — 아테나 pane 에서 띄운 현황판이면 delegate.sh 가
// 아테나가 부른 것으로 보고 기다려, 아래 한도에 걸려 pane 이 떴는데도 실패로 보인다. 같은 까닭으로 요청 원문 검사도 끈다 —
// [작업 시작]은 사용자가 현황판에서 직접 누른 것이라 아테나가 옮긴 지시가 아니다(검사는 아테나 pane 의 delegate.sh 몫 · 결정 D4)
const DELEGATE_OPTIONS = { cwd: ROOT, timeout: 30_000, env: { ...process.env, ATHENA_NO_WAIT_START: '1', ATHENA_SKIP_ORIGINAL_CHECK: '1', ATHENA_SKIP_SIZE_CHECK: '1' } }
// 담당 에이전트를 레포 workspace 에 띄운다 — delegate.sh 가 workspace 찾기·pane 이름·임시 파일을 다 한다
// 디스패치는 몇 초~수십 초 걸린다 — 작업 번호를 바로 돌려주고, 단계마다 SSE(event: job)로 진행을 밀어 준다
const jobs = new Map()
// 맡기기 단계 — 이름은 맡길 때 화면 언어로(srv.step.<key>)
const STEPS = ['fetch', 'worktree', 'plan', 'pane']
const pushJob = (job) => {
  const payload = `event: job\ndata: ${JSON.stringify(job)}\n\n`
  for (const client of clients) client.write(payload)
}

const dispatchAgent = async (issueId, agent, text, job) => {
  const started = Date.now()
  const step = (key, state, detail = '') => {
    const entry = job.steps.find((item) => item.key === key)
    Object.assign(entry, { state, detail, sec: Math.round((Date.now() - started) / 100) / 10 })
    pushJob(job)
  }
  const fail = (key, message) => {
    step(key, 'error', message)
    return { error: message }
  }
  if (!AGENT_NAMES.has(agent)) return fail('fetch', say('srv.err.noAgent', { agent }))
  const prompt = text.trim()
  if (!prompt || prompt.length > 4000) return fail('fetch', say('srv.err.badPrompt'))
  if (!safePath(issueId, 'issues')) return fail('fetch', say('srv.err.noIssue'))
  const worktree = issueWorktree(issueId, agent)
  if (!worktree) return fail('fetch', say('srv.err.noRepo', { agent }))
  const repoDir = join(ROOT, 'repos', worktree.repo)
  let note = ''
  if (!existsSync(worktree.path)) {
    // 서버는 입력을 받을 수 없다 — ssh 키 암호를 묻다 멈추지 않게 비대화형으로. 안 되면 sync 처럼 https 로 재시도
    step('fetch', 'running', `origin/${worktree.branch}`)
    const quiet = { timeout: 45_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=10' } }
    let fetched = await run('git', ['-C', repoDir, 'fetch', '--quiet', 'origin', worktree.branch], quiet)
    let via = 'ssh'
    if (fetched === null) {
      via = 'https'
      fetched = await run('git', ['-C', repoDir, '-c', 'url.https://github.com/.insteadOf=git@github.com:', 'fetch', '--quiet', 'origin', worktree.branch], quiet)
    }
    if (fetched === null) note = ' (fetch 실패 — 로컬 ref 로 만들었다)'
    step('fetch', fetched === null ? 'warn' : 'done', fetched === null ? say('srv.step.fetchFailed') : `origin/${worktree.branch} (${via})`)
    step('worktree', 'running', worktree.rel)
    const added = await run('git', ['-C', repoDir, 'worktree', 'add', '--detach', worktree.path, `origin/${worktree.branch}`], { timeout: 120_000 })
    if (added === null) return fail('worktree', say('srv.err.worktree', { rel: worktree.rel, ref: `origin/${worktree.branch}` }))
  } else {
    step('fetch', 'skip', say('srv.step.worktreeExists'))
  }
  const sha = (await run('git', ['-C', worktree.path, 'rev-parse', '--short', 'HEAD']))?.trim() ?? '?'
  step('worktree', 'done', `${worktree.rel} @ ${sha}`)
  const header = `첫 보고 맨 앞에 '📋 경량으로 진행합니다 — 이슈 처리 · <계획서 경로>' 한 줄을 붙인다(계획서가 정식이면 '📋 정식으로 진행합니다'). 작업 디렉토리는 이 이슈 전용 워크트리 ${worktree.path} 다 (origin/${worktree.branch} @ ${sha}, detached — 브랜치 없음). 코드는 이 안에서만 읽는다. repos/${worktree.repo} 메인 체크아웃은 다른 작업이 올라가 있으니 읽지 않는다. `

  // 모든 작업은 계획서 하나에 묶인다 — 이슈에 계획서가 없으면 경량 계획서를 만들어 연결한다
  step('plan', 'running')
  const issueText = readText(join(ROOT, issueId)) ?? ''
  let plan = issueText.match(/^plan:\s*(\S+\.md)/m)?.[1] ?? ''
  if (!plan || !existsSync(join(ROOT, plan))) {
    const title = issueText.match(/^title:\s*(.+)$/m)?.[1]?.trim().replace(/^"|"$/g, '') || basename(issueId, '.md')
    const promptPath = join(tmpdir(), `hermes-issue-prompt-${Date.now()}.txt`)
    writeFileSync(promptPath, header + prompt)
    // --no-pane-name — 현황판을 띄운 pane(아테나일 수 있다) 이름을 이 이슈로 바꾸지 않게
    plan = ((await run('node', [join(ROOT, 'scripts/new-plan.mjs'), '--agent', agent, '--summary', title, '--issue', issueId, '--prompt-file', promptPath, '--no-pane-name'], { cwd: ROOT })) ?? '').trim()
    rmSync(promptPath, { force: true })
    if (!plan) return fail('plan', say('srv.err.noPlanMade'))
    const withPlan = /^plan:.*$/m.test(issueText) ? issueText.replace(/^plan:.*$/m, () => `plan: ${plan}`) : issueText.replace(/^(status:.*)$/m, (line) => `${line}\nplan: ${plan}`)
    writeFileSync(join(ROOT, issueId), withPlan)
  }
  step('plan', 'done', plan)
  step('pane', 'running', `${worktree.repo} workspace`)
  const out = await run(join(ROOT, 'scripts/delegate.sh'), [agent, header + prompt, '--cwd', worktree.path, '--plan', plan], DELEGATE_OPTIONS)
  if (out === null) return fail('pane', say('srv.err.agentPane', { screen: screenName() }))
  const pane = delegatedPaneLine(out)
  if (!pane) return fail('pane', say('srv.err.agentPane', { screen: screenName() }))
  step('pane', 'done', pane.split(' ')[0])
  // 맡겼으면 카드도 진행 중으로 — open·planned 일 때만 (이미 더 간 상태는 건드리지 않는다)
  const current = readText(join(ROOT, issueId))?.match(/^status:\s*(\S+)/m)?.[1]
  if (!current || current === 'open' || current === 'planned') moveCard(issueId, 'doing')
  return { pane, plan, worktree: worktree.rel, ref: `origin/${worktree.branch}@${sha}${note}` }
}

// 리뷰 요청 — 아테나 pane 을 거치지 않고 reviewer 를 바로 띄운다.
// 어느 레포 workspace·어느 워크트리에 띄울지는 delegate.sh 가 계획서의 Agent·Work ref 를 보고 정한다
const dispatchReview = async (planId, text) => {
  if (!safePath(planId, 'plans') || !planId.endsWith('.md')) return { error: say('srv.err.noPlan') }
  const prompt = text.trim()
  if (!prompt || prompt.length > 4000) return { error: say('srv.err.badPrompt') }
  const out = await run(join(ROOT, 'scripts/delegate.sh'), ['reviewer', prompt, '--plan', planId], DELEGATE_OPTIONS)
  const pane = out === null ? '' : delegatedPaneLine(out)
  if (!pane) return { error: say('srv.err.reviewerPane', { screen: screenName() }) }
  return { pane }
}

// 이슈 워크트리 — 미커밋 · push 안 된 커밋만 본다(옛 판정 그대로 · 지우기는 계획서 워크트리와 같은 함수 — worktree-cleanup.mjs)
const removeIssueWorktree = async (issueId, agent) => {
  const worktree = issueWorktree(issueId, agent)
  if (!worktree || !existsSync(worktree.path)) return { error: say('srv.err.noWorktree'), missing: true }
  const result = await cleanupWorktree({ path: worktree.path })
  if (result.state === 'missing') return { error: say('srv.err.noWorktree'), missing: true }
  if (result.state === 'removed') return { removed: worktree.rel }
  if (result.reason.startsWith('커밋하지 않은')) return { error: say('srv.err.uncommitted', { reason: result.reason }) }
  if (result.reason.startsWith('push 하지 않은')) return { error: say('srv.err.unpushed', { reason: result.reason }) }
  return { error: result.reason }
}

// 삭제는 휴지통으로 옮기기 — plans/ 는 gitignore 라 지우면 되돌릴 수 없다
const toTrash = (relPath) => {
  const from = join(ROOT, relPath)
  if (!existsSync(from)) return null
  const to = join(ROOT, '.board-trash', stamp().slice(0, 10), relPath)
  mkdirSync(dirname(to), { recursive: true })
  renameSync(from, existsSync(to) ? `${to}.${Date.now()}` : to)
  return relPath
}

const archiveCard = async (id) => {
  const moved = []
  const notes = []
  let lastBundle = null
  if (id.startsWith('issues/')) {
    const path = safePath(id, 'issues')
    if (!path || basename(path) === 'README.md') return { error: say('srv.err.noIssue') }
    const text = readFileSync(path, 'utf8')
    const agent = text.match(/^agent:\s*(\S+)/m)?.[1] || agentForRepo(text.match(/^repo:\s*(\S+)/m)?.[1] || '')
    if (agent) {
      const removed = await removeIssueWorktree(id, agent)
      if (removed.removed) moved.push(say('srv.moved.worktree', { rel: removed.removed }))
      else if (removed.error && !removed.missing) notes.push(removed.error)
    }
    // 연결된 계획서와 한 폴더로 묶어 보관한다(archive.mjs) — 이슈 plan: 은 새 위치로 고쳐진다
    const bundle = archiveBundle(id)
    if (bundle.error) return { error: bundle.error }
    lastBundle = bundle
    moved.push(...bundle.moved)
  } else {
    const path = safePath(id, 'plans')
    if (!path) return { error: say('srv.err.noPlan') }
    const bundle = archiveBundle(id)
    if (bundle.error) return { error: bundle.error }
    lastBundle = bundle
    moved.push(...bundle.moved)
  }
  // 보관한 것만 로컬 커밋(push 는 아테나)
  const committed = commitArchive([lastBundle])
  if (committed.sha) moved.push(say('srv.moved.commit', { sha: committed.sha }))
  if (committed.error) notes.push(say('srv.err.commit', { error: committed.error }))
  if (committed.note) notes.push(committed.note)
  return { moved: moved.filter(Boolean), notes }
}

const deleteCard = async (id) => {
  const moved = []
  const notes = []
  if (id.startsWith('issues/')) {
    const path = safePath(id, 'issues')
    if (!path || basename(path) === 'README.md') return { error: say('srv.err.noIssue') }
    const text = readFileSync(path, 'utf8')
    const agent = text.match(/^agent:\s*(\S+)/m)?.[1] || agentForRepo(text.match(/^repo:\s*(\S+)/m)?.[1] || '')
    // 워크트리 — 커밋 안 된 변경이 있으면 남긴다
    if (agent) {
      const removed = await removeIssueWorktree(id, agent)
      if (removed.removed) moved.push(say('srv.moved.worktree', { rel: removed.removed }))
      else if (removed.error && !removed.missing) notes.push(removed.error)
    }
    // 연결된 경량 계획서만 같이 — 정식 계획서는 다른 작업과 묶여 있을 수 있어 두지 않는다
    const plan = text.match(/^plan:\s*(plans\/task\/\S+\.md)/m)?.[1]
    if (plan && toTrash(plan)) moved.push(plan)
    moved.push(toTrash(id))
  } else {
    const path = safePath(id, 'plans')
    if (!path) return { error: say('srv.err.noPlan') }
    moved.push(toTrash(id))
    const html = id.replace(/\.md$/, '.html')
    if (existsSync(join(ROOT, html))) moved.push(toTrash(html))
  }
  return { moved: moved.filter(Boolean), notes, trash: `.board-trash/${stamp().slice(0, 10)}/` }
}

const readBody = (request) =>
  new Promise((resolve) => {
    let body = ''
    request.on('data', (chunk) => {
      body += chunk
      if (body.length > 20_000) request.destroy()
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(body))
      } catch {
        resolve(null)
      }
    })
  })

// 잘못된 퍼센트 인코딩(%E0%A4%A 등)이면 decodeURIComponent 가 던진다 — 서버가 죽지 않게 빈 경로(= 404)로
const ITEM_IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp' }
const safeDecodedPath = (pathname) => {
  try {
    return join(ROOT, decodeURIComponent(pathname))
  } catch {
    return ''
  }
}

const allowed = (request) => {
  const origin = request.headers.origin
  const okOrigin = origin === `http://localhost:${PORT}` || origin === `http://127.0.0.1:${PORT}`
  return okOrigin && request.headers['x-board-token'] === TOKEN && request.headers['content-type']?.startsWith('application/json')
}

const handleRequest = async (request, response) => {
  const url = new URL(request.url, `http://localhost:${PORT}`)
  if (url.pathname === '/events') {
    // 기동 번호 없이 붙는 건 옛 페이지 — 204 를 주면 EventSource 가 재연결을 멈춘다(연결 한도를 잡아먹지 않게)
    if (!url.searchParams.get('boot')) {
      response.writeHead(204)
      response.end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
    if (snapshot) response.write(`data: ${JSON.stringify({ ...snapshot, updatedAt, boot: BOOT })}\n\n`)
    clients.add(response)
    const keepAlive = setInterval(() => response.write(': ping\n\n'), 20_000)
    request.on('close', () => {
      clearInterval(keepAlive)
      clients.delete(response)
    })
    return
  }
  // 카드 상세 — 누를 때만 읽는다(실시간 갱신에 싣지 않는다). plans/·issues/ 안의 md 만
  if (url.pathname === '/api/card') {
    const id = String(url.searchParams.get('id') ?? '')
    const dir = id.startsWith('issues/') ? 'issues' : 'plans'
    const path = safePath(id, dir)
    response.writeHead(path ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' })
    if (!path) return response.end(JSON.stringify({ error: say('srv.err.noFile') }))
    const text = readFileSync(path, 'utf8')
    let plan = null
    if (dir === 'issues') {
      const planId = text.match(/^plan:\s*(\S+\.md)/m)?.[1]
      // 이슈 파일의 plan: 값도 plans/ 안의 계획서만(../ 로 밖을 가리켜도 읽지 않는다)
      const planPath = planId ? safePath(planId, 'plans') : null
      if (planPath) plan = { id: planId, text: readFileSync(planPath, 'utf8') }
    }
    // templateLines — 고치지 않은 템플릿 자리 줄(앱 [작업] 상세가 진행 칸에서 뺀다 · 규칙은 plan-bind.mjs 한 곳)
    return response.end(JSON.stringify({ id, text, plan, templateLines: TEMPLATE_PLACEHOLDER_LINES }))
  }
  // board.sh 가 이미 보고 있는 탭이 있는지 묻는다 — 있으면 새 탭을 열지 않는다
  // 히스토리 — 보관된 일(archive/). 누를 때만 읽는다
  if (url.pathname === '/api/history') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    return response.end(JSON.stringify({ items: listHistory() }))
  }
  if (url.pathname === '/api/history/item') {
    const item = readHistoryItem(String(url.searchParams.get('dir') ?? ''))
    response.writeHead(item ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8' })
    return response.end(JSON.stringify(item ?? { error: say('srv.err.noHistory') }))
  }
  // 지표 — 사건 기록(state/events.jsonl)을 계획서마다 묶은 숫자(scripts/lib/metrics.mjs). 누를 때만 읽는다
  if (url.pathname === '/api/metrics') {
    const now = Date.now()
    const summary = summarize(readEvents(ROOT), { ...metricsPeriod(url), now })
    const titles = planTitles(ROOT, summary.plans.map((plan) => plan.plan))
    for (const plan of summary.plans) Object.assign(plan, titles.get(plan.plan))
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    return response.end(JSON.stringify(summary))
  }
  // 작업 안쪽 — 세션 기록을 읽어 오래 걸릴 수 있어 /api/metrics 와 따로(화면이 뒤늦게 채운다)
  if (url.pathname === '/api/metrics/work') {
    const work = await metricsWork(metricsPeriod(url))
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    return response.end(JSON.stringify(work))
  }
  if (url.pathname === '/api/learn') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    return response.end(JSON.stringify(listLearn()))
  }
  if (url.pathname === '/api/memory') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    const memoryDir = memoryDirOf(ROOT, homedir())
    const sources = [{ source: 'claude', label: 'Claude', dir: memoryDir, items: listMemory(memoryDir) }, ...codexMemorySources()]
    return response.end(JSON.stringify({ dir: memoryDir.replace(homedir(), '~'), items: sources[0].items, sources: sources.map((source) => ({ ...source, dir: source.dir.replace(homedir(), '~') })) }))
  }
  // GitHub 이슈 감시가 아테나에 맡긴 것(최근 24시간) — 스튜디오 AGENT MONITOR 가 읽는다. /api/state 처럼 읽기 전용 · 토큰 없음
  if (url.pathname === '/api/github-issues') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ issues: githubIssues.recent() }))
    return
  }
  if (url.pathname === '/api/viewers') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    response.end(JSON.stringify({ viewers: clients.size }))
    return
  }
  if (url.pathname === '/api/state') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    // pack — 이 현황판이 뜰 때의 팩·세대(옛 구조면 없다). 스튜디오가 지금 팩과 비교해 다시 띄울지 정한다
    response.end(JSON.stringify({ ...snapshot, updatedAt, boot: BOOT, ...(BOOT_PACK ? { pack: BOOT_PACK } : {}) }))
    return
  }
  if (request.method === 'POST' && ['/api/move', '/api/action', '/api/stale', '/api/dispatch', '/api/review', '/api/worktree-remove', '/api/delete', '/api/archive', '/api/hermes-new', '/api/learn-apply', '/api/learn-discard', '/api/learn-edit', '/api/learn-candidate-edit', '/api/learn-remove', '/api/learn-tidy', '/api/shutdown', '/api/learn-batch'].includes(url.pathname)) {
    const reply = (code, body) => {
      response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify(body))
    }
    if (!allowed(request)) return reply(403, { error: say('srv.err.forbidden') })
    const body = await readBody(request)
    if (!body) return reply(400, { error: say('srv.err.badRequest') })
    // 끄기 — 스튜디오가 팩을 갈아 끼우기 전에(같은 출처 + 토큰 + JSON). 세대가 달라도 끌 수는 있다
    if (url.pathname === '/api/shutdown') {
      reply(200, { ok: true })
      setTimeout(() => shutdown(0), 50)
      return
    }
    if (staleGeneration()) return reply(409, { error: 'stale-generation', message: say('srv.err.stale') })
    if (url.pathname === '/api/dispatch') {
      // 바로 작업 번호를 돌려주고 뒤에서 돈다 — 진행은 SSE event: job
      const job = { id: randomBytes(4).toString('hex'), issue: String(body.id ?? ''), agent: String(body.agent ?? ''), state: 'running', steps: STEPS.map((key) => ({ key, label: say(`srv.step.${key}`), state: 'wait' })) }
      jobs.set(job.id, job)
      dispatchAgent(job.issue, job.agent, String(body.text ?? ''), job)
        .catch((error) => ({ error: say('srv.err.during', { error: error.message }) }))
        .then(async (result) => {
          Object.assign(job, result.error ? { state: 'error', error: result.error } : { state: 'done', result })
          pushJob(job)
          // 끝난 작업은 10분 뒤 잊는다(오래 켜 둬도 쌓이지 않게)
          setTimeout(() => jobs.delete(job.id), 600_000).unref()
          await refresh()
        })
      return reply(202, { ok: true, job: job.id })
    }
    if (url.pathname.startsWith('/api/learn-')) {
      const id = String(body.id ?? '')
      const edits = typeof body.edits === 'object' && body.edits ? body.edits : {}
      const action = { '/api/learn-apply': () => applyLearn(id, edits), '/api/learn-batch': () => applyBatch(Array.isArray(body.ids) ? body.ids.map(String) : []), '/api/learn-discard': () => (Array.isArray(body.ids) ? discardMany(body.ids.map(String)) : discardLearn(id)), '/api/learn-candidate-edit': () => editCandidates(Array.isArray(body.ids) ? body.ids.map(String) : [], edits), '/api/learn-edit': () => editLearned(id, edits), '/api/learn-remove': () => removeLearned(id), '/api/learn-tidy': () => tidyLine(id, Number(body.index), body.act === 'remove' ? 'remove' : 'keep', String(body.line ?? '')) }[url.pathname]
      let result
      try {
        result = action()
      } catch (error) {
        return reply(500, { error: say('srv.err.learn', { error: error.message }) })
      }
      return reply(result.error ? 400 : 200, result)
    }
    if (url.pathname === '/api/hermes-new') {
      const result = await openHermesPane(String(body.id ?? ''), String(body.text ?? ''))
      if (result.error) return reply(400, result)
      await refresh()
      return reply(200, { ok: true, ...result })
    }
    if (url.pathname === '/api/review') {
      const result = await dispatchReview(String(body.id ?? ''), String(body.text ?? ''))
      if (result.error) return reply(400, result)
      await refresh()
      return reply(200, { ok: true, ...result })
    }
    if (url.pathname === '/api/stale') {
      // 한 번에 STALE_MAX 개까지 — 넘으면 잘라 성공처럼 보이지 않게 통째로 거절(보내는 쪽이 나눠 보낸다)
      if (!Array.isArray(body.choices) || !body.choices.length || body.choices.length > STALE_MAX) return reply(400, { error: say('srv.err.badRequest') })
      const by = { mobile: '폰', app: '맥 앱' }[String(body.by ?? '')] ?? '현황판'
      const results = await applyStale(body.choices, by)
      // 바꾼 칸은 applyStale 이 지금 상태에 이미 고쳐 넣었다 — 수집(실제 본체에서 9~53초)을 기다리지 않고 바로 답한다. 파일 기준 새 상태는 뒤에서 모은다
      void refresh()
      return reply(200, { ok: results.every((result) => result.ok), results })
    }
    if (url.pathname === '/api/delete' || url.pathname === '/api/archive') {
      const result = url.pathname === '/api/delete' ? await deleteCard(String(body.id ?? '')) : await archiveCard(String(body.id ?? ''))
      if (result.error) return reply(400, result)
      await refresh()
      return reply(200, { ok: true, ...result })
    }
    if (url.pathname === '/api/worktree-remove') {
      const result = await removeIssueWorktree(String(body.id ?? ''), String(body.agent ?? ''))
      if (result.error) return reply(400, result)
      await refresh()
      return reply(200, { ok: true, ...result })
    }
    // 낡은 결정 콘솔 — 답을 적지도(요청을 닫지도) pane 에 넣지도 않는다. 콘솔이 stale 을 보고 새로 고치라고 알린다
    if (url.pathname === '/api/action' && staleConsole(String(body.plan ?? ''), body.decisions)) return reply(409, { error: say('srv.err.planChanged'), stale: true })
    const text = url.pathname === '/api/action' ? consoleAnswer(String(body.plan ?? ''), String(body.text ?? ''), body.by === 'mobile' ? 'mobile' : 'board') : ''
    const outcome = url.pathname === '/api/move' ? moveCard(String(body.id ?? ''), String(body.column ?? '')) : await sendToPane(String(body.pane ?? ''), text)
    if (typeof outcome === 'string') return reply(400, { error: outcome })
    await refresh()
    // queued — 받는 pane 에 질문 · 고르기 창이 떠 있어 닫히면 넣는다(콘솔이 그렇게 알린다 · 옛 콘솔은 보냄으로 본다)
    return reply(200, { ok: true, ...(outcome?.queued ? { queued: true } : {}) })
  }
  // 탭 아이콘(아테나 로고) — /favicon.ico 도 같은 그림을 준다(링크 줄이 없는 결정 콘솔에서 브라우저가 스스로 찾는다)
  if (url.pathname === '/favicon.png' || url.pathname === '/favicon.ico') {
    response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' })
    response.end(FAVICON)
    return
  }
  // 보관된 결정 콘솔(archive/<이름>/plan.html) — 히스토리에서 읽기 전용으로 본다. 토큰을 넣지 않아 [이대로 진행] 은 복사로 바뀐다
  if (url.pathname.startsWith('/archive/') && url.pathname.endsWith('/plan.html')) {
    const path = safeDecodedPath(url.pathname)
    if (path && path.startsWith(join(ROOT, 'archive') + sep) && existsSync(path)) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(withConsoleGlobals(readFileSync(path, 'utf8'), null))
      return
    }
  }
  // 계획서 HTML(결정 콘솔)은 plans/ 안의 것만 연다
  // 토큰을 넣어 준다 — 콘솔의 [이대로 진행] 이 /api/action 으로 PLAN.leadPane 에 결정을 보낸다(같은 출처라 Origin 검사도 통과)
  if (url.pathname.startsWith('/plans/') && url.pathname.endsWith('.html')) {
    const path = safeDecodedPath(url.pathname)
    if (path && insideDir(path, 'plans')) {
      const html = withConsoleGlobals(readFileSync(path, 'utf8'), TOKEN)
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      response.end(html)
      return
    }
  }
  // 결정 콘솔 화면 참조 그림 — 팩 아이템 폴더(docs/knowledge/items)의 png · jpg · svg · webp 만 읽기 전용(2026-12-09 사용자 결정).
  // 경로 탈출(.. · 링크로 밖)은 insideDir 가 막는다. svg 는 같은 출처라 스크립트가 돌 수 있어 CSP sandbox · nosniff 로 가둔다
  if (url.pathname.startsWith('/items/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const kind = ITEM_IMAGE_TYPES[url.pathname.slice(url.pathname.lastIndexOf('.') + 1).toLowerCase()]
    const path = kind ? safeDecodedPath('/docs/knowledge' + url.pathname) : ''
    if (path && insideDir(path, 'docs/knowledge/items') && statSync(path).isFile()) {
      response.writeHead(200, {
        'Content-Type': kind, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      })
      response.end(request.method === 'HEAD' ? undefined : readFileSync(path))
      return
    }
  }
  response.writeHead(url.pathname === '/' ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(url.pathname === '/' ? pageFor(languageOf(ROOT)) : 'not found')
}

// 쓰기 토큰 파일 — 여러 팩이면 <팩 데이터>/state/board-token(권한 600). 스튜디오는 bin/athena pack board-token --json 으로 받는다
const TOKEN_FILE = BOOT_PACK ? join(BOOT_PATHS.state, 'board-token') : null
const writeTokenFile = () => {
  if (!TOKEN_FILE) return
  try {
    mkdirSync(dirname(TOKEN_FILE), { recursive: true })
    writeFileSync(TOKEN_FILE, JSON.stringify({ token: TOKEN, port: PORT, pid: process.pid, generation: BOOT_PACK.generation, packId: BOOT_PACK.id }), { mode: 0o600 })
    chmodSync(TOKEN_FILE, 0o600)   // mode 는 새로 만들 때만 먹는다 — 이미 있던 파일(이전 현황판이 남긴 것)도 600 으로
  } catch (error) { console.error(`⚠️ 현황판 토큰 파일을 쓰지 못했다: ${error.message}`) }
}
const shutdown = (code) => {
  // 내 토큰 파일만 지운다(그 사이 다른 현황판이 새로 썼으면 그대로)
  try { if (TOKEN_FILE && JSON.parse(readFileSync(TOKEN_FILE, 'utf8')).pid === process.pid) rmSync(TOKEN_FILE, { force: true }) } catch { /* 없다 */ }
  process.exit(code)
}
process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))

// 요청 처리 중 예외(사라진 파일·깨진 JSON·쓰기 오류)는 500 으로 답하고 서버는 계속 돈다
createServer((request, response) => {
  handleRequest(request, response).catch((error) => {
    console.error(`⚠️ ${request.method} ${request.url} 처리 실패: ${error.message}`)
    if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    if (!response.writableEnded) response.end(JSON.stringify({ error: say('srv.err.failed', { error: error.message }) }))
  })
}).listen(PORT, '127.0.0.1', async () => {
  writeTokenFile()
  await refresh()
  setInterval(() => refresh(false), POLL_MS)
  setInterval(() => delivery.tick().catch((error) => console.error(`⚠️ 미룬 지시 넣기 실패: ${error.message}`)), 2000)
  setInterval(() => watchTurns(), Number(process.env.ATHENA_TURN_WATCH_MS) || TURN_WATCH_MS)
  // 첫 갱신(pane 목록) 뒤 한 번 · 그 뒤 5분마다 — 켠 레포가 없으면 아무것도 안 한다
  githubIssues.tick()
  setInterval(() => githubIssues.tick(), GITHUB_ISSUES_EVERY_MS)
  handoffs.tick()
  setInterval(() => handoffs.tick(), HANDOFF_EVERY_MS)
  setInterval(() => worktreeSweep.tick(), Number(process.env.ATHENA_WORKTREE_SWEEP_MS) || SWEEP_TICK_MS)
  // 하루 한 번 재사용 없는 전체 검증(scripts/full-verify.mjs --daily) — 한 시간마다 띄우고 오늘 이미 돈 레포 · 끈 팩(dailyVerify: false)은 그쪽이 건너뛴다.
  // 켜자마자는 안 띄운다(시험 · 잠깐 켠 현황판이 무거운 검증을 시작하지 않게)
  setInterval(() => {
    try { spawn(process.execPath, [join(ROOT, 'scripts/full-verify.mjs'), '--daily'], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref() } catch (error) { console.error(`⚠️ 하루 전체 검증을 못 띄움: ${error.message}`) }
    // 주간 점검(scripts/weekly-check.mjs) — 이번 주 보고서가 있거나 끈 팩(weeklyCheck: false)이면 그쪽이 건너뛴다
    try { spawn(process.execPath, [join(ROOT, 'scripts/weekly-check.mjs')], { cwd: ROOT, detached: true, stdio: 'ignore' }).unref() } catch (error) { console.error(`⚠️ 주간 점검을 못 띄움: ${error.message}`) }
  }, 60 * 60 * 1000)
  console.log(`아테나 현황판: http://localhost:${PORT}  (3초마다 갱신 · Ctrl+C 로 종료)`)
})
