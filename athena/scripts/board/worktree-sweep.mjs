// @ts-check
/**
 * 현황판 — 워크트리 자리 훑기. 계획서 정리(server.mjs cleanupPlanWorktrees)가 놓친 머지된 워크트리를 지운다.
 *
 * 2026-12-25 — 계획서 정리는 자동 완료 · 자동 보관 때 Work ref 에 적힌 폴더만 한 번 본다. Work ref 에 없거나 그때 pane 이 열려 있던 것은
 * 다시 보지 않아 쌓였다. 그래서 팩 레포마다 `git worktree list` 를 읽어 워크트리 자리(roots) 안의 것을 한 시간에 한 바퀴, 하나씩 판정한다.
 *
 * 판정은 worktree-cleanup.mjs 그대로(미커밋 · 반영 안 됨 · pane 사용 중이면 남김 · 강제 삭제 없음 · 브랜치는 그대로)에,
 * 계획서와 상관없이 지우므로 남길 조건을 더한다 — 확인하지 못하면 남긴다:
 *   - 원격 prBase 를 새로 받지 못함(옛 ref 로는 되돌린 머지를 모른다 — 그 레포는 이번 바퀴에 모두 남긴다)
 *   - 만들었거나 HEAD 가 움직인 지 24시간이 안 됨(커밋이 없으면 prBase 와 같아 머지된 것으로 보인다 · reflog 가 없으면 알 수 없어 남긴다)
 *   - 끝나지 않은 계획서(plans/)가 그 폴더나 브랜치를 가리킴
 *   - git 이 무시하는 파일 중 다시 만들 수 있다고 아는 이름도, 메인 체크아웃에 사본이 있는 것도 아닌 것(.env · 캡처 등 —
 *     worktree-cleanup.mjs keepIgnored)
 *   - 변경이 git status 에 안 보이게 표시한 추적 파일이 있음(skip-worktree · assume-unchanged)
 *   - 그 폴더를 작업 폴더로 쓰거나 안의 파일을 연 프로그램이 있음(lsof)
 * 매일 검증용(state/full-verify)은 자리 밖이라 보지 않는다. 남긴 이유 · 지운 것은 기록 파일(stateFile)에.
 */
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { writeAtomic } from '../lib/plan-update.mjs'
import { checkpointOf, planFiles, statusOf } from './plan-bind.mjs'
import { cleanupWorktree, fetchPrBase } from './worktree-cleanup.mjs'

export const SWEEP_TICK_MS = 10 * 60_000 // 현황판을 자주 다시 켜도 돌게 짧게 보고, 지난 바퀴 뒤 SWEEP_EVERY_MS 가 지났을 때만 훑는다
const SWEEP_EVERY_MS = 60 * 60_000
const FRESH_MS = 24 * 60 * 60_000
const REMOVED_KEEP = 200 // 기록에 남기는 지운 것 수

/** @param {string} command @param {string[]} args @param {NodeJS.ProcessEnv} [env] @returns {Promise<string | null>} 실패면 null */
const run = (command, args, env = process.env) =>
  new Promise((resolve) => {
    execFile(command, args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 128 * 1024 * 1024, env }, (error, stdout) => resolve(error ? null : stdout))
  })

/** @param {string} path */
const realOf = (path) => { try { return realpathSync(path) } catch { return path } }
/** @param {string} child @param {string} parent */
const inside = (child, parent) => child === parent || child.startsWith(`${parent}${sep}`)

/** 레포의 워크트리(메인 체크아웃 빼고) @param {string} mainDir @returns {Promise<{ path: string, branch: string }[]>} */
const worktreesOf = async (mainDir) => {
  const out = await run('git', ['-C', mainDir, 'worktree', 'list', '--porcelain', '-z'])
  return (out ?? '').split('\0\0').slice(1).flatMap((block) => {
    const rows = block.split('\0')
    const path = rows.find((row) => row.startsWith('worktree '))?.slice('worktree '.length)
    const branch = rows.find((row) => row.startsWith('branch refs/heads/'))?.slice('branch refs/heads/'.length) ?? ''
    return path ? [{ path, branch }] : []
  })
}

/** 만들었거나 HEAD 가 마지막으로 움직인 때(ms) — 모르면 null. 브랜치에 커밋하면 HEAD 파일은 그대로라 reflog(logs/HEAD)가 없으면 알 수 없다
 * @param {string} path */
const touchedAt = async (path) => {
  const gitDir = (await run('git', ['-C', path, 'rev-parse', '--absolute-git-dir']))?.trim()
  if (!gitDir) return null
  try {
    return Math.max(...['commondir', 'HEAD', 'logs/HEAD'].map((name) => statSync(join(gitDir, name)).mtimeMs))
  } catch {
    return null
  }
}

/** 지금 브랜치 — 떨어진 HEAD 면 '' · 못 읽으면 null @param {string} path */
const branchOf = async (path) => {
  const ref = (await run('git', ['-C', path, 'rev-parse', '--symbolic-full-name', 'HEAD']))?.trim()
  if (!ref) return null
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ''
}

/** 그 워크트리를 가리키는 끝나지 않은 계획서 이름 — 없으면 '' . 폴더는 `<레포>/<이름>` 끝 두 칸으로 견줘 절대 · 상대 경로를 다 본다
 * @param {string} plansDir @param {string} path @param {string} branch */
const openPlanOf = (plansDir, path, branch) => {
  const escaped = `${basename(dirname(path))}/${basename(path)}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 뒤에 이름이 이어지면 다른 폴더다(a-2 · a.2) — 문장 끝 마침표는 이름이 아니다
  const pathPattern = new RegExp(`${escaped}(?!\\.?[\\w-])`)
  const found = planFiles(plansDir).find((file) => {
    let text
    try { text = readFileSync(file, 'utf8') } catch { return existsSync(file) } // 있는데 못 읽으면 가리키는 것으로 본다
    if (statusOf(checkpointOf(text), false) === 'done') return false
    return pathPattern.test(text) || (branch !== '' && [...text.matchAll(/🌿\s*`?([^\s`·]+)/gu)].some((match) => match[1] === branch))
  })
  return found ? basename(found, '.md') : ''
}

/** git status 에 안 보이게 표시한 추적 파일(skip-worktree 는 S · assume-unchanged 는 소문자) — 고친 것이 있어도 모른다. 못 읽으면 null
 * @param {string} path @returns {Promise<string[] | null>} */
const hiddenTracked = async (path) => {
  const out = await run('git', ['-C', path, 'ls-files', '-v', '-z'])
  return out === null ? null : out.split('\0').filter((row) => /^[Sa-z] /.test(row)).map((row) => row.slice(2))
}

/** 지금 도는 프로그램이 연 파일 · 작업 폴더 — 못 읽으면 null. 로캘이 C 면 한글 경로가 \x 로 깨져 나온다
 * @returns {Promise<string[] | null>} */
export const openPaths = async () => {
  const out = await run('lsof', ['-w', '-n', '-P', '-F', 'n'], { ...process.env, LC_ALL: 'en_US.UTF-8' })
  const paths = (out ?? '').split('\n').filter((line) => line.startsWith('n/')).map((line) => line.slice(1).normalize('NFC'))
  return paths.length ? paths : null
}
/** @param {string[]} paths @param {string} dir */
export const usesDir = (paths, dir) => {
  const real = realOf(dir).normalize('NFC')
  return paths.some((path) => inside(path, real))
}

/**
 * @typedef {{ path: string, branch: string, reason: string }} Kept
 * @typedef {{ path: string, branch: string, at: string }} Removed
 * @typedef {{ sweptAt: number, at: string, kept: Kept[], removed: Removed[] }} SweepState
 * @param {{
 *   roots: string[],
 *   repoDirs: () => string[],
 *   repoOf: (mainDir: string) => ({ prBase: string, direct: boolean } | null),
 *   plansDir: string,
 *   stateFile: string,
 *   readPanes: () => Promise<import('./worktree-cleanup.mjs').ScreenPane[] | null>,
 *   stamp: () => string,
 *   canRun: () => boolean,
 *   everyMs?: number,
 * }} options
 */
export const createWorktreeSweep = ({ roots, repoDirs, repoOf, plansDir, stateFile, readPanes, stamp, canRun, everyMs = SWEEP_EVERY_MS }) => {
  let running = false

  /** @returns {SweepState} */
  const readState = () => {
    try {
      const saved = JSON.parse(readFileSync(stateFile, 'utf8'))
      return { sweptAt: Number(saved.sweptAt) || 0, at: String(saved.at ?? ''), kept: saved.kept ?? [], removed: saved.removed ?? [] }
    } catch {
      return { sweptAt: 0, at: '', kept: [], removed: [] }
    }
  }

  /** 최근에 움직였거나 안 끝난 계획서가 쓰면 남길 이유 · 아니면 '' — 기다리는 사이 브랜치가 바뀔 수 있어 그때그때 읽는다 @param {string} path */
  const inUseReason = async (path) => {
    const touched = await touchedAt(path)
    if (touched === null) return '마지막으로 커밋 · 이동한 때를 확인하지 못해 지우지 않았어요'
    if (Date.now() - touched < FRESH_MS) return '만들었거나 커밋한 지 24시간이 안 돼 지우지 않았어요'
    const branch = await branchOf(path)
    if (branch === null) return '지금 브랜치를 읽지 못해 지우지 않았어요'
    if (!existsSync(plansDir)) return '계획서 폴더를 찾지 못해 지우지 않았어요'
    const plan = openPlanOf(plansDir, path, branch)
    return plan && `끝나지 않은 계획서 ${plan} 가 가리켜서 지우지 않았어요`
  }

  /** 워크트리 하나 — 남길 이유 · 지웠으면 '' · 이미 없으면 null @param {string} path */
  const sweepOne = async (path) => {
    const inUse = await inUseReason(path)
    if (inUse) return inUse
    const guard = async () => {
      const hidden = await hiddenTracked(path)
      if (!hidden) return '추적 파일 목록을 읽지 못해 지우지 않았어요'
      if (hidden.length) return `변경을 숨긴 추적 파일(skip-worktree · assume-unchanged)이 있어서 지우지 않았어요 — ${hidden.slice(0, 5).join(', ')}${hidden.length > 5 ? ` 외 ${hidden.length - 5}개` : ''}`
      const opened = await openPaths()
      if (!opened) return '이 폴더를 쓰는 프로그램이 있는지 읽지 못해 지우지 않았어요'
      if (usesDir(opened, path)) return '프로그램이 이 폴더를 쓰는 중이라 지우지 않았어요'
      if (!canRun()) return '현황판의 팩이 바뀌어 지우지 않았어요'
      return inUseReason(path) // 판정하는 사이 브랜치 · 계획서가 바뀌었을 수 있다
    }
    const result = await cleanupWorktree({ path, roots, repoOf, requireMerged: true, panes: await readPanes(), checkPanes: true, fetchBase: false, keepIgnored: true, guard })
    if (result.state === 'missing') return null
    return result.state === 'kept' ? result.reason : ''
  }

  const sweep = async () => {
    const realRoots = roots.map(realOf)
    /** @type {Kept[]} */
    const kept = []
    /** @type {Removed[]} */
    const removed = []
    for (const mainDir of new Set(repoDirs().filter((dir) => existsSync(dir)).map(realOf))) {
      const repo = repoOf(mainDir)
      if (!repo || repo.direct) continue
      const found = (await worktreesOf(mainDir)).filter(({ path }) => existsSync(path) && realRoots.some((root) => inside(realOf(path), root)))
      if (!found.length) continue
      const fetched = (await fetchPrBase(mainDir, repo.prBase)) !== null
      // 맥이 느려지지 않게 하나씩
      for (const { path, branch } of found) {
        if (!canRun()) return
        const reason = fetched ? await sweepOne(path) : `원격 기준 브랜치(${repo.prBase})를 확인하지 못해 지우지 않았어요`
        if (reason === null) continue
        if (reason) kept.push({ path, branch, reason })
        else {
          removed.push({ path, branch, at: stamp() })
          console.log(`🧹 워크트리 지움 · ${path} (훑기)`)
        }
      }
    }
    writeAtomic(stateFile, `${JSON.stringify({ sweptAt: Date.now(), at: stamp(), kept, removed: [...removed, ...readState().removed].slice(0, REMOVED_KEEP) }, null, 2)}\n`)
  }

  return {
    async tick() {
      if (running || !canRun() || Date.now() - readState().sweptAt < everyMs) return
      running = true
      try {
        await sweep()
      } catch (error) {
        console.error(`⚠️ 워크트리 훑기 실패: ${error instanceof Error ? error.message : error}`)
      } finally {
        running = false
      }
    },
  }
}
