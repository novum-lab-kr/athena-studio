// @ts-check
import { readFileSync } from 'node:fs'
import { prLinkPattern } from '../lib/config.mjs'
import { isTemplatePlaceholder } from './plan-bind.mjs'
// 끝난 에이전트 pane 자동 닫기(2026-11-12 사용자 요청 — 맡은 일이 끝나고 더 할 일이 없으면 clear 가 아니라 pane 을 닫는다).
// 현황판(server.mjs closeFinishedPanes)이 수집마다 부른다. 여기는 판정만 — 화면 · git · 요청은 server.mjs 가 읽어 넘긴다.
//   닫는 pane: 에이전트 pane(delegate.sh 가 띄운 🤖 — 리뷰어 포함 · 아테나 pane 은 아니다) 중 묶인 계획서가 모두 끝났고
//   앞(턴)이 쉬고(foreground_status idle — 뒤 셸만 도는 것은 쉼 · 옛 데몬은 agent_status) · 사용자가 보고 있지 않고(focused 아님) ·
//   선택 창 · 입력칸의 보내지 않은 글 · 열린 요청 · 미커밋 변경이 없는 상태가 CLOSE_AFTER_MS 동안 이어진 것.
//   입력칸을 못 읽으면(화면 읽기 실패 · 입력칸을 못 찾음) 글이 있는지 모르니 닫지 않는다(PR #293 리뷰 — 쓰던 글을 두고 다른 pane 으로 가면 사라졌다)
//   자동 완료는 묶인 pane 이 모두 닫혀야 돈다(#217 — 살아 있는 pane 은 후속 일을 할 수 있다) — 그래서 "끝남" 은 자동 완료 전 조건
//   (PR 이 모두 머지 · 바로 머지 끝 · 남은 단계 칸 없음)이나 Status done 이다. pane 이 닫히면 다음 수집에 자동 완료 → 보관 · 워크트리 정리가 이어진다
//   기다리는 동안 아테나가 이어 일을 시키면 쉼이 끊겨 처음부터 다시 센다
//   pane 단위(2026-11-30 사용자 승인 — 정식 계획서 하나에 pane 여럿이 묶이면 각자 일이 끝나도 계획서 전체가 끝날 때까지 쌓였다):
//   계획서 전체가 안 끝났어도 그 pane 자기 작업 브랜치(pane cwd · foreground_cwd 워크트리의 팩 레포 · 브랜치 ↔ PR 줄의 레포 · `(<브랜치> → …)`)의 PR 이
//   모두 머지됐고 그 브랜치 · 워크트리를 가리키는 빈 칸이 없으면 그 계획서는 이 pane 몫이 끝난 것으로 본다(branchFinished).
//   여러 레포 계획서는 레포까지 같아야 자기 PR 이다(다른 레포의 같은 이름 브랜치 PR 로 닫지 않는다 · PR #390 리뷰).
//   자기 브랜치 PR 이 없거나 레포 · 브랜치를 못 읽으면 계획서 전체 기준 그대로(닫지 않는 쪽)
//   오래 쉰 pane(2026-12-22 사용자 결정 — 머지할 PR 이 없는 조사 · 역할 논의 pane 이 계속 쌓였다): 계획서가 안 끝났어도 마지막 차례가 끝난 지
//   REST_CLOSE_MS(24시간)가 넘으면 닫는다(restedLong). 나머지 조건(쉼 · 안 봄 · 선택 창 · 초안 · 요청 · 미커밋)은 그대로. 차례 기록이 없으면 닫지 않는다
//   백그라운드 명령이 남은 pane(2026-12-25 — 폰 앱 빌드가 도는 pane 을 닫아 빌드가 끊겼다): 맡은 일이 끝났어도 닫지 않는다. 차례 기록의 background 로 본다
//   (데몬 background_shells 는 화면 글자 추정이라 도는 중에도 0 일 수 있다). 명령이 끝나면 쉼을 처음부터 센다(값이 남아도 server.mjs settledTurn 이 출력 파일로 다시 본다). 기록이 없으면 이 조건은 보지 않는다

/** 끝나고 이만큼 계속 쉬어야 닫는다 — 머지 직후 아테나가 이어 시킬 틈(ATHENA_BOARD_PANE_CLOSE_MS 로 바꾼다 · 시험) */
export const CLOSE_AFTER_MS = 10 * 60 * 1000

/** 계획서가 안 끝났어도 이만큼 아무 차례가 없으면 닫는다(ATHENA_BOARD_PANE_REST_MS 로 바꾼다 · 시험) */
export const REST_CLOSE_MS = 24 * 60 * 60 * 1000

/** 마지막 차례가 끝난 지 restMs 가 넘었나 — 차례 상태 파일(scripts/lib/agent_turn.py)로 본다. 파일이라 현황판을 다시 켜도 이어 센다.
 * 기록이 없거나 · 차례가 안 끝났거나(일하는 중 · 물음 · 권한 창) · 백그라운드 명령이 남았으면 false(닫지 않는 쪽)
 * @param {{ state?: string, ts?: number, background?: number } | null} turn @param {number} now @param {number} restMs */
export const restedLong = (turn, now, restMs) => {
  const endedAt = Number(turn?.ts) * 1000
  return turn?.state === 'done' && !turn.background && endedAt > 0 && now - endedAt >= restMs
}

/** pane 앞이 쉬는가 — 데몬 pane 모양(foreground_status 가 있으면 그것 · 없으면 agent_status)
 * @param {{ foreground_status?: string, agent_status?: string }} pane */
export const paneIdle = (pane) => (pane.foreground_status || pane.agent_status) === 'idle'

// 입력칸 끝 판정 글 — scripts/lib/input-box.json 한 곳(scripts/lead-fresh.py 와 같이 읽는다 · 앱 src/lib/pane-submit.mts 는 같은 글을 따로 둔다)
const BOX = JSON.parse(readFileSync(new URL('../lib/input-box.json', import.meta.url), 'utf8'))
const CLAUDE_QUEUED_HINT = new RegExp(BOX.claudeQueuedHint)
const CLAUDE_END = new RegExp(BOX.claudeEnd)
const CODEX_SHORTCUTS = new RegExp(BOX.codexShortcuts)
const CODEX_STATUS = new RegExp(BOX.codexStatus)

/** 입력칸 글 — 못 찾으면 null · 비었으면 ''. 규칙은 input-box.json(lead-fresh.py input_of · 앱 pane-submit.mts inputOf 와 같다):
 * Claude 는 가로선까지, Codex 는 맨 아래 상태줄 · 단축키 줄을 떼고 남은 것 전부(그 경계를 못 찾으면 모르니 null)
 * @param {string | undefined} agent @param {string} text */
export const inputOf = (agent, text) => {
  const lines = String(text ?? '').split('\n').map((line) => line.trimEnd())
  const mark = { codex: '›', claude: '❯' }[agent ?? '']
  if (!mark) return null
  const index = lines.findLastIndex((line) => line.trimStart().startsWith(mark))
  if (index < 0) return null
  const first = lines[index]?.trimStart().slice(1) ?? ''
  const rest = lines.slice(index + 1)
  if (agent === 'codex') {
    while (rest.length && !rest.at(-1)?.trim()) rest.pop()
    const shortcuts = CODEX_SHORTCUTS.test(rest.at(-1) ?? '')
    if (shortcuts) rest.pop()
    const status = CODEX_STATUS.test(rest.at(-1) ?? '')
    if (status) rest.pop()
    if (!shortcuts && !status) return null
    const input = [first, ...rest].join('\n').trim()
    // 빈 입력칸의 자리 글 — 초안이 아니다(core.mts 와 같다)
    return input === BOX.codexPlaceholder ? '' : input
  }
  // Claude 입력칸은 가로선으로 끝난다
  const end = rest.findIndex((line) => CLAUDE_END.test(line))
  if (end < 0) return null
  const input = [first, ...rest.slice(0, end)].join('\n').trim()
  // Claude 가 일하는 중 받은 글을 큐로 옮기고 빈 입력칸에 그리는 안내 — 초안이 아니다
  if (input === BOX.claudeQueued && lines.some((line) => CLAUDE_QUEUED_HINT.test(line.trim()))) return ''
  return input
}

/** 입력칸에 보내지 않은 글이 있나 — 화면을 못 읽었거나(null) 입력칸을 못 찾으면 모르니 true
 * @param {string | undefined} agent @param {string | null} text */
export const hasDraft = (agent, text) => text === null || inputOf(agent, text) !== ''

/** 지금 닫아도 되나 — '' 또는 막는 까닭(로그 · 시험용 한 낱말)
 * @param {{ raw: { foreground_status?: string, agent_status?: string, focused?: boolean } | undefined, plansDone: boolean, rested?: boolean, background?: boolean, menu: boolean, draft: boolean, request: boolean, dirty: boolean }} input
 *   raw — 데몬 pane(pane list) · plansDone — 이 pane 이 묶인 계획서가 모두 끝남 · rested — 24시간 쉼(restedLong · 계획서가 안 끝났어도 닫는다) · background — 차례 기록에 도는 백그라운드 명령이 남음 · menu — 선택 창 · draft — 입력칸에 보내지 않은 글(또는 모름) · request — 이 pane 의 열린 요청 · dirty — 미커밋 변경(또는 모름) */
export const closeBlock = ({ raw, plansDone, rested = false, background = false, menu, draft, request, dirty }) => {
  if (!raw) return 'gone'
  if (!plansDone && !rested) return 'plan-open'
  if (!paneIdle(raw)) return 'working'
  if (background) return 'background'
  if (raw.focused) return 'focused'
  if (menu) return 'menu'
  if (draft) return 'draft'
  if (request) return 'request'
  if (dirty) return 'dirty'
  return ''
}

/** 계획서 PR 줄 → PR 마다 { link: '<레포>#<번호>', repo, branch } — ship.sh 가 쓰는 `- PR: <주소> (<브랜치> → <base>, …)` 모양.
 * 브랜치를 못 읽은 줄은 branch ''(자기 브랜치 판정에 쓰지 않는다) · 같은 PR · 브랜치는 한 번만
 * @param {string} prText 계획서 PR 줄들(줄바꿈으로 이은 것) @param {string} org GitHub 조직(비면 아무 조직) */
export const prBranchesOf = (prText, org) => {
  /** @type {Map<string, { link: string, repo: string, branch: string }>} */
  const entries = new Map()
  for (const line of String(prText ?? '').split('\n')) {
    const hit = [...line.matchAll(prLinkPattern(org))][0]
    if (!hit) continue
    const link = `${hit[1]}#${hit[2]}`
    const branch = line.slice((hit.index ?? 0) + hit[0].length).match(/^\s*\((\S+) → /)?.[1] ?? ''
    entries.set(`${link}@${branch}`, { link, repo: hit[1] ?? '', branch })
  }
  return [...entries.values()]
}

/** Progress 의 빈 칸(`- [ ]` · 들여 쓴 칸 포함) 중 refs(브랜치 · 워크트리 경로 · 폴더 이름) 하나라도 들어 있는 칸 수 — 고치지 않은 템플릿 자리 줄은 세지 않는다
 * @param {string} progress Progress 절 글 @param {string[]} refs */
export const openStepsFor = (progress, refs) => {
  const marks = refs.filter(Boolean)
  return String(progress ?? '').split('\n').filter((line) => /^[ \t]*- \[ \]/.test(line) && !isTemplatePlaceholder(line) && marks.some((mark) => line.includes(mark))).length
}

/** 이 계획서에서 pane 자기 브랜치 몫이 끝났나 — 자기 PR(레포 · 브랜치가 모두 같은 것 · 머지 없이 닫힌 것은 빼고 하나 이상)이 모두 MERGED · 그 브랜치를 가리키는 빈 칸 없음.
 * 레포 · 브랜치를 못 읽었거나('') 자기 PR 이 없으면 false(계획서 전체 기준으로 돌아간다)
 * @param {{ repo: string, branch: string, prs: { repo: string, branch: string, state: string }[], openSteps: number }} input */
export const branchFinished = ({ repo, branch, prs, openSteps }) => {
  if (!repo || !branch || openSteps) return false
  const own = prs.filter((pr) => pr.repo === repo && pr.branch === branch && pr.state !== 'CLOSED')
  return own.length > 0 && own.every((pr) => pr.state === 'MERGED')
}

/** 쉼이 이어진 때를 센다 — pane 마다 처음 닫을 수 있게 된 시각. 막히면 지운다(다시 처음부터)
 * @param {number} afterMs */
export const createCloseTimer = (afterMs) => {
  /** @type {Map<string, number>} */
  const since = new Map()
  return {
    /** 지금 닫을 때가 됐나 @param {string} paneId @param {boolean} ready @param {number} now */
    due(paneId, ready, now) {
      if (!ready) {
        since.delete(paneId)
        return false
      }
      const first = since.get(paneId) ?? now
      since.set(paneId, first)
      return now - first >= afterMs
    },
    /** 이번 수집에 보지 않은 pane 은 잊는다(닫혔거나 묶임이 풀렸다) @param {Set<string>} seen */
    keep(seen) {
      for (const paneId of [...since.keys()]) if (!seen.has(paneId)) since.delete(paneId)
    },
    /** @param {string} paneId */
    forget(paneId) {
      since.delete(paneId)
    },
  }
}
