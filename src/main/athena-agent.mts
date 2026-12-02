import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { codexSessionCommand } from '../lib/codex-approvals.mts'
// ── 아테나 에이전트 · 백업에서 되살리기 — 팩 창 ─────────────────
// main.js createPackWindow 에서 옮겼다(PR3f) — 화면 문구(say) · 코어 팩 명령(runPack) · 되살리기 표시 지우기(disarmRestore — main.js 의 restoreArmedFor)는 인자로 받고,
// ctx 에 같은 이름(openAthenaAgent · restoreStatus · packRestore · restoreNow)으로 붙인다
import * as core from '../lib/core.mts'
import * as packModel from '../lib/pack.mts'
import * as layout from '../lib/layout.mts'
import type { Tree } from '../lib/layout.mts'
import type { PackResult, Say } from '../lib/pack.mts'
import type { RunCoreOptions } from './core-runner.mts'

// 데몬 답에서 읽는 칸만(모양은 검사하지 않는다 — 옛 main.js 와 같다)
type Workspace = { id: string; label?: unknown; cwd?: string }
type StateReply = { result?: { workspaces: Workspace[]; tabs: { workspace: string; tree: Tree | null }[] }; error?: string }
type CreatedReply = { result: { root_pane: { id: string }; workspace: { id: string } }; error?: string }
type SplitReply = { result?: { pane?: { id: string } } }
type RunReply = { error?: string }
// pack restore-work 결과 — 되살린 아테나 대화(athena[] · 세션 id 는 코어가 모양을 본 값)만 더 읽는다
type RestoredSession = { session: unknown; engine?: 'claude' | 'codex' }
type Restore = PackResult & { athena?: RestoredSession[] }
type RunPack = (args: string[], options: RunCoreOptions) => Promise<PackResult>

// 팩 창 문맥(main.mts createPackWindow) 중 아테나 에이전트 · 되살리기가 읽는 것 · 붙이는 것
export type AthenaAgentCtx = {
  athenaDir: string | null
  restoreForPack?: string | null
  daemonCall(op: string, args?: Record<string, unknown>): Promise<unknown>
  packTask(name: string, work: () => Promise<PackResult>): Promise<PackResult>
  packProgress(step: unknown): void
  studioEnv(): Record<string, string>
  openAthenaAgent?: unknown
  restoreStatus?: unknown
  packRestore?: (options?: { discard?: boolean }) => Promise<Restore>
  restoreNow?: unknown
  codexHookTrust?: (engine?: string) => Promise<{ trust: core.HookTrust | 'skip' }>
}

type AthenaAgentDeps = { say: Say; runPack: RunPack; waitCoreUpdate: () => Promise<void>; disarmRestore: () => void; chooseAgent?: () => Promise<'claude' | 'codex' | null> }

export function installAthenaAgent(ctx: AthenaAgentCtx, { say, runPack, waitCoreUpdate, disarmRestore, chooseAgent }: AthenaAgentDeps): void {
  // 옛 main.js 의 지역 daemonCall 과 같은 함수(ctx.daemonCall 은 창을 만들 때 한 번 붙고 바뀌지 않는다)
  const daemonCall = ctx.daemonCall
  // ── 아테나 에이전트 ──
  // athena 작업 공간(이 창의 아테나 폴더)이 있으면 그리로 옮기기만 하고, 없으면 설치·로그인을 확인하고 주 도구를 고른다
  // keepView — 팩을 바꿔 돌아왔을 때: 이미 있으면 옮기지 않는다(그 본체에서 보던 자리 그대로)
  // 같은 창 문맥에서 '찾기 → (업데이트 대기) → 재확인 → 작업 공간 만들기 → 에이전트 시작' 은 한 번에 하나만 — 대기하던 두 호출이 함께 풀려도 둘 다 '없음'으로 보고 둘 만들지 않게
  let agentTail: Promise<unknown> = Promise.resolve()
  ctx.openAthenaAgent = (size: Record<string, unknown>, options: { keepView?: boolean } = {}) => {
    const run = agentTail.then(() => openAthenaAgentNow(size, options))
    agentTail = run.catch(() => {})
    return run
  }
  const openAthenaAgentNow = async (size: Record<string, unknown>, { keepView = false }: { keepView?: boolean } = {}) => {
    if (!core.checkAthenaDir(ctx.athenaDir).ok) return { skipped: true }
    const state = (await daemonCall('state')) as StateReply
    if (state.error) return { error: state.error }
    const existing = core.findAthenaWorkspace(state.result!.workspaces, ctx.athenaDir as string)
    // 백업에서 되살리기로 열었으면 — 워크트리 · 대화 기록 · 에이전트 pane 을 먼저 되살리고, 아테나는 그 대화로 잇는다
    const restore = ctx.restoreForPack ? await (ctx.packRestore as NonNullable<AthenaAgentCtx['packRestore']>)() : null
    const athenaSessions = (restore && restore.athena) || []
    if (existing && athenaSessions.length) await resumeAthenaBeside(existing, athenaSessions)
    if (existing && keepView) return { existing: true, restore }
    if (existing) {
      await daemonCall('workspace select', { workspace: existing.id })
      return { focused: true, restore }
    }
    // agentDecision 은 { none } | { agent } — 읽는 칸을 같이 적는다
    // 새 에이전트 pane 을 시작하기 전 — 코어 업데이트가 도는 중이면 끝날 때까지(옛 코어로 시작한 에이전트를 업데이트가 막거나 건너뛰지 않게). 있던 작업 공간으로 옮기기만 하는 위 경로는 기다리지 않는다
    await waitCoreUpdate()
    // 기다리는 사이 다른 호출이 작업 공간을 만들었을 수 있다 — 다시 확인해 있으면 새로 만들지 않고 그리로(중복 아테나 방지)
    const after = (await daemonCall('state')) as StateReply
    const createdMeanwhile = after.error ? null : core.findAthenaWorkspace(after.result!.workspaces, ctx.athenaDir as string)
    if (createdMeanwhile) {
      if (keepView) return { existing: true, restore }
      await daemonCall('workspace select', { workspace: createdMeanwhile.id })
      return { focused: true, restore }
    }
    const available = await core.authenticatedAgents()
    const restoreEngine = athenaSessions.length ? (athenaSessions[0]?.engine || 'claude') : null
    const remembered = core.readMainTool(ctx.athenaDir as string)
    const decision = (restoreEngine
      ? (available.includes(restoreEngine) ? { agent: restoreEngine } : { none: true })
      : core.agentDecision(available, remembered)) as { none?: true; choose?: true; agent?: 'claude' | 'codex' }
    if (decision.choose) {
      const selected = await chooseAgent?.()
      if (!selected) return { cancelled: true }
      decision.agent = selected
    }
    if (decision.none) return { error: say('error.agentNotInstalled') }
    // 기억한 도구가 지금 로그아웃이라 남은 도구로 켜는 것은 이번 실행만 — 기억은 두고, SessionStart 훅(setup-check.py)도 덮지 않게 표시한다
    const fallback = !restoreEngine && core.isFallbackAgent(remembered, decision.agent)
    // 사용자가 선택한 값은 다음 실행에도 유지한다. 실제 실행 도구는 SessionStart 가 다시 기록한다.
    if (decision.agent && !fallback) core.writeMainTool(ctx.athenaDir as string, decision.agent)
    const created = (await daemonCall('workspace create', { label: core.ATHENA_WORKSPACE, cwd: ctx.athenaDir, focus: true, ...size })) as CreatedReply
    if (created.error) return { error: say('error.athenaWorkspaceCreate', { message: created.error }) }
    // 되살린 아테나 대화가 있으면 첫 것을 이 pane 에서 잇는다(세션 도구·id는 코어가 확인한 값)
    const [first, ...rest] = athenaSessions
    const engine = first ? (first.engine || 'claude') : (decision.agent as 'claude' | 'codex')
    const text = first ? core.resumeCommand(first.session, engine) : core.agentCommand(engine)
    const command = core.withToolPath(codexSessionCommand(ctx.athenaDir, text) as string, engine)
    const run = (await daemonCall('pane run', { pane: created.result.root_pane.id, text: fallback ? core.keepMainTool(command) : command })) as RunReply
    if (run.error) return { error: say('error.agentStart', { agent: decision.agent }) }
    if (first) await ackRestore([first.session])
    if (rest.length) await resumeAthenaBeside({ id: created.result.workspace.id }, rest)
    return { started: decision.agent, restore }
  }

  // ── Codex 훅 믿음 ──
  // Codex 는 프로젝트를 믿기 전에는 본체 .codex/hooks.json 훅을 하나도 돌리지 않는다(보호 훅 · 첫 실행 안내 · 언어 설정이 빠진다).
  // 이 창의 아테나가 codex 면(이번에 켠 도구 · 아니면 기억한 주 도구) 코어 codex-hook-trust.py 로 확인만 한다 — ~/.codex/config.toml 은 고치지 않는다
  const HOOK_TRUST_TIMEOUT = 30000
  ctx.codexHookTrust = async (engine?: string) => {
    const dir = ctx.athenaDir
    if (!dir || !core.checkAthenaDir(dir).ok) return { trust: 'skip' }
    const tool = engine === 'claude' || engine === 'codex' ? engine : core.readMainTool(dir)
    if (tool !== 'codex') return { trust: 'skip' }
    const script = path.join(dir, 'scripts', 'codex-hook-trust.py')
    if (!fs.existsSync(script)) return { trust: 'unknown' }
    // 출력(개수 한 줄)은 읽지 않는다 — 종료 코드만
    const code = await new Promise<number | null>((resolve) => {
      execFile('python3', [script, dir], { cwd: dir, env: core.childEnv(process.env), timeout: HOOK_TRUST_TIMEOUT }, (error) => {
        if (!error) return resolve(0)
        resolve(typeof error.code === 'number' ? error.code : null)
      })
    })
    return { trust: core.hookTrustFromExit(code) }
  }

  // 아테나 작업 공간이 이미 있으면 — 되살린 아테나 대화마다 첫 pane 옆에 pane 을 하나 쪼개 잇는다
  async function resumeAthenaBeside(workspace: { id: string }, sessions: RestoredSession[]): Promise<void> {
    const state = (await daemonCall('state')) as StateReply
    const tab = state.result && state.result.tabs.find((entry) => entry.workspace === workspace.id)
    const base = tab && layout.paneIds(tab.tree)[0]
    if (!base) return
    for (const item of sessions) {
      const split = (await daemonCall('pane split', { target: base, direction: 'right', ratio: 0.5, cwd: ctx.athenaDir, focus: false })) as SplitReply
      const run = split.result && split.result.pane ? ((await daemonCall('pane run', { pane: split.result.pane.id, text: core.withToolPath(codexSessionCommand(ctx.athenaDir, core.resumeCommand(item.session, item.engine)) as string, item.engine || 'claude') })) as RunReply) : null
      if (run && !run.error) await ackRestore([item.session])
    }
  }
  // 아테나 대화를 pane 에서 켰다고 코어에 알린다 — 그 전에는 되살리기 정보를 지우지 않는다
  const ackRestore = (sessions: unknown[]) => runPack(['restore-work', ...sessions.flatMap((session) => ['--ack', session as string])], { dir: ctx.athenaDir })

  // ── 백업에서 되살리기 ──
  // 코어 pack restore-work(본체에서) — 워크트리(미커밋 변경 · push 안 한 커밋) → 대화 기록 → 에이전트 pane(delegate.sh --resume).
  // 에이전트 pane 을 띄우니 데몬 접속 값을 넘긴다(현황판과 같은 값 + 화면 계층 studio). 결과의 athena[] 는 위 openAthenaAgent 가 잇는다
  ctx.restoreStatus = () => runPack(['restore-work', '--dry-run'], { dir: ctx.athenaDir })
  ctx.packRestore = async ({ discard = false }: { discard?: boolean } = {}): Promise<Restore> => {
    disarmRestore()
    ctx.restoreForPack = null
    if (discard) return runPack(['restore-work', '--discard'], { dir: ctx.athenaDir })
    // ATHENA_STUDIO=1 — delegate.sh 가 화면 계층 안인지(screen inside) 본다
    const extraEnv = ctx.studioEnv()
    const result = await ctx.packTask(say('pack.task.restore'), () => runPack(['restore-work'], { dir: ctx.athenaDir, onProgress: ctx.packProgress, extraEnv }))
    if (!result.ok) return packModel.packFailure(result, say)
    return result
  }
  // 지금 창의 팩에 바로(가져오기로 지금 팩을 바꾼 뒤) — 아테나 대화는 아테나 작업 공간 옆에서 잇는다
  ctx.restoreNow = async () => {
    const result = await (ctx.packRestore as NonNullable<AthenaAgentCtx['packRestore']>)()
    if (!result.ok || !(result.athena || []).length) return result
    const state = (await daemonCall('state')) as StateReply
    const existing = state.result && core.findAthenaWorkspace(state.result.workspaces, ctx.athenaDir as string)
    if (existing) await resumeAthenaBeside(existing, result.athena as RestoredSession[])
    return result
  }
}
