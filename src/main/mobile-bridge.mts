// ── 모바일 브리지 — 폰 앱이 이 앱의 데몬 · 요청 · 결정 콘솔을 보고 답하게 하는 맥 쪽 처리기 ──
// 계획서 plans/feature/20261110-아테나-모바일-앱.md 4-7 "메시지". 기본 꺼짐 — 켜는 설정 · 화면이 생기기 전에는 아무 데서도 만들지 않는다.
// 전송층은 Transport 하나로 끼워 넣는다 — 진짜는 relay 의 짝 기기 하나(src/main/mobile-relay.mts · 기기마다 브리지 하나) · 시험은 createMemoryTransport.
// 메시지 모양은 데몬 줄 JSON 과 같다: 폰 → 맥 {id, op, args} · 맥 → 폰 답 {id, ok, result | error} · 알림 {event, …}
//
// 데몬은 자기를 띄운 앱의 것만(부르는 쪽이 main 의 daemonPaths() 를 넘긴다 — 배포판 daemon.json · 개발판 daemon-dev.json · 격리 집).
// 데몬을 띄우거나 다시 띄우지 않는다(peekDaemon — 이미 뜬 데몬 · 같은 프로토콜에만 붙는다).
// 크기는 제어하는 쪽에 맞춘다(D9 — 1편 D1 을 바꿈): pane 마다 제어 주인(mac | phone · 기본 mac). 폰이 열거나 입력하면 폰 크기로 resize ·
// 맥에서 입력하면 맥 크기로 되돌린다. 주인은 기기(브리지)끼리 · main 의 맥 입력과 같이 봐야 해서 createPaneControl 하나를 나눠 쓴다.
//
// 데몬 연결은 둘: 묻기용(pane list · input — attach 하지 않음)과 흘리기용(pane 을 열었을 때만 attach).
// attach 한 연결은 데몬이 "붙은 앱"으로 친다(fitTab 건너뜀 · open-url 받을 창 고르기 — src/daemon/daemon.mts) — 그래서 열린 pane 이 없으면 끊는다.
// 흘리기용은 본체로 묶지 않는다(body 없음) — 묶으면 open-url 을 그 본체 앱 창 대신 브리지가 받을 수 있다.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import * as daemonClient from '../daemon-client.mts'
import type { Reply } from '../daemon-client.mts'
import { mobileError } from './mobile-log.mts'
import * as core from '../lib/core.mts'
import { displayLabel } from '../lib/athena-workspace.mts'
import { ATHENA_LOGO, createIconTokens } from './mobile-look.mts'
import type { IconTokens } from './mobile-look.mts'
import { boardPoster } from './board.mts'
import { noMobileWork, staleChoices } from '../lib/work-model.mts'
import type { MobileWork, PlanDetail, StaleChoice } from '../lib/work-model.mts'
import { noMobileUsage } from '../lib/tray-model.mts'
import type { MobileUsage } from '../lib/tray-model.mts'
import type { MacBattery } from '../lib/mac-battery.mts'
import { isWheelInput, splitWheel, spreadOffsets } from '../lib/wheel-spread.mts'
import { createPaneChat, CHAT_LIMIT, CHAT_LIMIT_MAX } from './pane-chat.mts'
import type { ChatDirs } from './pane-chat.mts'
import type { PhotoThumb } from '../lib/pane-chat.mts'

type Connection = NonNullable<Awaited<ReturnType<typeof daemonClient.peekDaemon>>>
type DaemonPaths = Parameters<typeof daemonClient.peekDaemon>[0]['paths']

// 전송층 — 폰 쪽과 주고받는 한 통로. relay 가 생기면 같은 모양으로 끼운다
export type Transport = {
  send(message: object): void
  onMessage(handler: (message: unknown) => void): void
  close(): void
}

// 폰이 보낸 답(request.answer) — 부르는 쪽(main)이 ctx.answerRequest(id, answer, 'mobile') 로 잇는다
export type RequestAnswer = { choice?: string; text?: string; rev?: number }
export type AnswerResult = { ok: boolean; error?: string; [key: string]: unknown }
// 현황판 /api/action 에 보낼 몸통 — 결정 콘솔이 보내는 것과 같고 by 만 더한다
export type DecisionPost = { pane: string; plan: string; decisions: string[]; text: string; by: 'mobile' }
export type BoardReply = { status: number; body: unknown }
// 사건 기록 한 줄(코어 events.mjs logEvent 와 같은 모양 — 종류 · 칸)
export type LogEvent = (type: string, fields: Record<string, unknown>) => void
// 머지 피드 원천 — 코어 사건 기록(events.jsonl)의 줄(읽는 칸만)
export type EventRow = { type?: unknown; at?: unknown; ok?: unknown; repo?: unknown; plan?: unknown; pr?: unknown; sha?: unknown; merged?: unknown; direct?: unknown; branch?: unknown; verdict?: unknown; reviewers?: unknown; confirm?: unknown; mergedAt?: unknown }
// 머지 하나의 상세 — PR 은 gh pr view · 바로 머지는 git show --shortstat(머지 커밋)에서. 읽지 못한 칸은 null
// base 는 PR 이 머지된 브랜치(gh baseRefName — 사건에는 없다) · 폰에 넘기지 않고 prBase 밖 머지를 거를 때만 쓴다
export type MergeDetail = { title: string | null; branch: string | null; additions: number | null; deletions: number | null; files: number | null; base: string | null }
export type MergeRow = ReturnType<typeof weekMerges>[number]
// 머지 하나를 열었을 때(merge.detail) — PR 은 gh pr view(url · commits) + gh api 파일 목록(페이지 끝까지) · 바로 머지는 git(numstat · rev-list). 바이너리 파일은 줄 수 null
export type MergeFile = { path: string; additions: number | null; deletions: number | null }
export type MergeFull = { url: string | null; commits: number | null; files: MergeFile[] }
// 머지 흐름 한 단계 — 코어 사건(docs/events.md) 그대로. 그 종류에 없는 칸은 null · 빈 목록
export type MergeStep = { type: string; at: string; verdict: string | null; reviewers: { name: string; result: string }[]; ok: boolean | null; confirm: boolean | null; mergedAt: string | null }
// 이 맥 · 짝 기기(연결된 폰) — 폰 화면 머리에 보인다
export type DeviceView = { peer: string; label: string | null; online: boolean; lastSeen: string | null }

// 팩 탭 — 앞 창의 팩 목록(pack list 를 다듬은 ctx.packState 에서) · ⚙ 설정 팝업과 같은 레포 설정 칸
export type PackView = { current: string | null; packs: { id: string; name: string | null; displayName: string | null }[] }
// 폰에 보내는 팩 한 줄 — PackView 에 이미지 토큰(look.icon 으로 받는다 · 없으면 null)
export type PackRow = PackView['packs'][number] & { icon: string | null }
// 맥 사이드바 이름 · 이미지 원천 — 앞 창 본체 팩의 레포(pack.json 순 · 아이콘은 팩 안 실제 파일 경로) · 서버 이름 · 팩 이미지 경로(id → 경로).
// 경로는 브리지 안에서 토큰으로만 바꾸고 폰에 넘기지 않는다
export type LookSource = { repos: { name: string; displayName: string | null; iconPath: string | null }[]; servers: string[]; packIcons: Record<string, string | null> }
// 폰 스페이스 한 줄 — 맥 사이드바 줄 하나(workspace 는 panes[].workspace 와 같은 작업 공간 이름 · pane 이 없는 레포는 그 레포 이름)
export type MacSpace = { workspace: string; repo: string | null; displayName: string | null; icon: string | null }
export type RepoSettings = { ok: boolean; repos: unknown[] }
// ⚙ 설정 팝업이 바꾸는 값과 같다 — auto 는 팝업 스위치처럼 on(자동 PR) · direct(PR 끔)만
export type RepoChanges = { auto: 'on' | 'direct' | null; review: boolean | null; merge: 'auto' | 'confirm' | 'manual' | null }
// 계획서 하나 — text 는 md 전문 · 나머지는 맥 계획서 화면과 같은 요약(src/lib/work-model.mts planDetail).
// templateLines — 고치지 않은 템플릿 자리 줄(코어 plan-bind.mjs TEMPLATE_PLACEHOLDER_LINES · 현황판 /api/card 가 싣는다). 옛 코어면 빈 목록
export type PlanView = { text: string; templateLines?: string[] } & PlanDetail
export type PackResultLike = { ok?: unknown; error?: unknown; switched?: unknown; same?: unknown }

export type BridgeDeps = {
  daemonPaths: () => DaemonPaths
  transport: Transport
  inputAllowed: () => boolean // "폰 입력 허용" — 꺼지면 pane.input · pane.image · pane.create · request.answer · decision.answer · plan.stale · repo.set · pack.open 을 거절
  requests: () => unknown[] | Promise<unknown[]> // 확인 요청 목록(open · answered — 맥 [작업] 과 같은 목록)
  servers: () => unknown | Promise<unknown> // 서버 상태
  events: () => EventRow[] | Promise<EventRow[]> // 7일 머지 원천
  answerRequest: (id: string, answer: RequestAnswer) => Promise<AnswerResult>
  approveRequest: (id: string, generation: string, choice: number) => Promise<AnswerResult> // Codex 승인 — 앱 승인 대화상자와 같은 길(ctx.approveRequest)
  athenaDir: () => string | null // 결정 목록을 읽을 본체(앞 창)
  leadPaneOf: (plan: string) => string | null // 결정 콘솔이 보낼 pane(계획서 html PLAN.leadPane)
  postDecision: (body: DecisionPost) => Promise<BoardReply>
  packs: () => PackView
  repoSettings: () => Promise<RepoSettings> // ctx.mergeSettings 그대로
  setRepo: (repo: string, changes: RepoChanges) => Promise<PackResultLike> // ctx.setAutoMerge(코어 pack set-auto-merge)
  openPack: (id: string) => Promise<PackResultLike> // ctx.packOpen — 앞 창을 그 팩으로
  logEvent: LogEvent
  // 아래는 없으면 빈 값(옛 부르는 쪽 · 시험) — 모르는 값을 지어내지 않는다
  bodyPacks?: () => Record<string, string> // 본체 실제 경로 → 팩 id(pack list packs[].body) — pane 이 어느 팩 것인지
  look?: () => LookSource | Promise<LookSource> // 맥 사이드바 이름 · 이미지(snapshot.spaces · 팩 icon) — 없으면 spaces 빈 목록 · icon null
  iconTokens?: IconTokens // 이미지 토큰(기기끼리 나눠 쓴다) — 없으면 이 브리지 혼자 쓰는 것
  mergeDetails?: MergeDetails // 머지 상세 캐시(createMergeDetails)
  gitMerges?: GitMerges // 팩 레포 git 기록 머지(createGitMerges) — 없으면 auto.merge 사건만
  mac?: () => { name: string | null }
  work?: (onReady: () => void) => MobileWork | Promise<MobileWork> // onReady — 현황판을 띄우는 중으로 먼저 답했으면 다 뜬 뒤 부른다 · 맥 [작업] 과 같은 작업 목록(doing · done · 현황판을 못 띄웠으면 boardUp:false + boardError)
  usage?: () => MobileUsage | Promise<MobileUsage> // 맥 메뉴 막대와 같은 AI 사용량(현황판 header.usage · 꺼졌으면 boardUp:false) — work 다음에 읽는다
  battery?: () => Promise<MacBattery | null> // 맥 배터리(snapshot.battery) — 배터리 없는 맥은 null
  devices?: () => DeviceView[]
  pushKey?: (publicKey: unknown) => boolean // 폰 푸시 공개 열쇠(push.key) — 그 기기 기록에 저장(mobile-relay setPushKey) · 못 받으면 false
  serverDetail?: (name: string) => Promise<unknown | null> // 서버 하나의 상세 · 이력(server.detail) — 없는 서버면 null
  planDetail?: (id: string) => Promise<PlanView | null> // 계획서 하나(plan.detail) — md 전문 + 맥 [작업] 계획서 화면과 같은 요약 칸 · 못 읽으면 null
  // 멈춘 일 고르기(plan.stale) — 맥 [작업] 과 같은 길(앞 창 work.mts staleApply → 현황판 /api/stale · by mobile). 현황판이 지금 멈춘 일인 계획서만 받는다
  staleApply?: (choices: StaleChoice[]) => Promise<{ ok: boolean; error?: string; results?: { id: string; ok: boolean; error?: string }[] }>
  control?: PaneControl // 제어 주인(D9) — 기기끼리 나눠 쓴다. 없으면 이 브리지 혼자 쓰는 것
  imageDir?: () => string // 폰 이미지 저장 폴더 — 없으면 defaultImageDir()(맥 사용자 임시 폴더 아래)
  now?: () => number
  flushMs?: number
  fastFlushMs?: number
  fastHoldMs?: number
  wheelFlushMs?: number
  wheelHoldMs?: number
  sizePollMs?: number
  liveMs?: number
  chatDirs?: ChatDirs // 채팅 보기(chat.open) — Claude · Codex 대화 기록 자리. 없으면 모든 pane 이 no-chat
  chatThumb?: PhotoThumb // 채팅 보기 — 내 말에 붙인 사진 줄이기(chat.open photos: true 일 때만 쓴다). 없으면 사진을 싣지 않는다
  // 새 pane(pane.create) — 앞 창의 맥 ＋ 와 같은 길(그 창 데몬 연결로 tab new { workspace } · 크기는 맥 탭 크기). 없으면 pane.create 는 no-window
  // athenaDir 는 id 를 찾은 본체 — 그사이 앞 창이 다른 본체로 바뀌었으면 만들지 않는다(다른 범위의 tab new 는 홈 폴더 작업 공간을 새로 만든다)
  newTab?: (athenaDir: string, workspaceId: string) => Promise<{ pane?: unknown; error?: unknown }>
  wheelSpreadMs?: number // 폰 휠 묶음을 나눠 넣을 간격 — 폰이 그 길에서 휠 msg 를 보내는 간격(relay WHEEL_SPREAD_MS · 직접 mobile-lan DIRECT_WHEEL_SPREAD_MS)
}

export const FLUSH_MS = 100 // 출력은 100ms(초당 ~10번)로 묶는다 — 4-7 "트래픽" · 조용하다 처음 나온 조각은 바로(앞쪽) 보내고 뒤따르는 것만 묶는다
// relay 길 — 폰이 그 pane 에 입력(휠 포함)을 보낸 뒤 FAST_HOLD_MS 동안만 묶음을 FAST_FLUSH_MS 로 줄인다(fullscreen 쓸기 반응 · 2026-11-14).
// 50ms 근거: relay 는 맥 연결 하나에 초당 msg 50개까지(athena-app relay RELAY_MAX_MSG_PER_SEC · 넘으면 msg.dropped → 1초 뒤 resync)이고,
// 폰은 입력을 50ms 마다 하나씩 보내며(앱 SEND_GAP_MS · 휠 WHEEL_SEND_GAP_MS) 맥은 pane.input 마다 답을 하나 보낸다 — 출력 20 + 답 20 = 초당 ~40개로 상한 안.
// 입력이 50ms 마다 오니 그보다 잘게 보내도 새로 보일 쓸기 단계가 없다. 1초 근거: 휠 뒤 Claude 첫 출력은 2~8ms(측정) · 관성 휠은 계속 입력으로 와서 늘어난다
export const FAST_FLUSH_MS = 50
export const FAST_HOLD_MS = 1000
// relay 길 쓸기 — 폰이 그 pane 에 휠 · 화살표만으로 된 입력(쓸기)을 보낸 뒤 WHEEL_HOLD_MS 동안은 묶음을 WHEEL_FLUSH_MS 로 더 줄인다(2026-11-20).
// 한 휠 msg 를 WHEEL_SPREAD_MS(120ms) 안에 나눠 쓰니 Claude 가 그 사이 여러 번 그리는데, 50ms 묶음이면 msg 하나에 그림 2~3장만 폰에 간다.
// 33ms 상한 근거 — relay 는 맥 연결 하나에 1초 고정 창마다 msg 50개(athena-app relay/src/server.ts rateWindowStart · rateCount · RELAY_MAX_MSG_PER_SEC 50 · 넘은 것은 msg.dropped → RESYNC_DELAY_MS 뒤 다시 맞추기).
//   출력: 보낸 뒤에는 늘 묶음 창이 열려 다음 pane.data 는 33ms 뒤에야 나간다 → 1초 창에 많아야 31개(0 · 33 · … · 990ms · resize 뒤 LIVE_AFTER_RESIZE_MS 는 따로)
//   답: 쓸기 중 폰은 휠을 120ms 마다 한 msg(athena-app wheel.ts RELAY_WHEEL_SEND_GAP_MS)로 보내고 맥은 pane.input 마다 답 하나 → 1초 창에 많아야 9개
//   합 40 — 남은 10개가 changed · 주인 바뀜 같은 다른 알림 몫(옛 50ms 일 때는 21 + 9 = 30). 휠 아닌 입력(글자 · 엔터)은 FAST_FLUSH_MS 그대로
// 300ms 근거: 쓰는 동안 다음 휠 msg 는 120ms 뒤에 오고(그때 다시 늘린다) · 휠 뒤 Claude 첫 출력은 2~8ms(위) — 다음 msg 를 두 번 놓칠 만큼(240ms)에 꼬리를 더한 값. 쓸기가 끝나면 FAST_FLUSH_MS 로 돌아간다
export const WHEEL_FLUSH_MS = 33
export const WHEEL_HOLD_MS = 300
// PC 쪽 pane 크기가 바뀌었나 — 데몬은 resize 를 알리지 않아 묻기용 연결로 state(메모리에서 바로 답한다)를 1초마다 본다(Q8)
export const SIZE_POLL_MS = 1000
// resize · 주인 바뀜 뒤 이만큼은 묶지 않고 조각마다 바로 보낸다 — 다시 그림 첫 조각은 작은 머리(커서 · 지우기)라 본 그림이 묶음에 걸려 100ms 늦었다(2026-11-12 실측)
export const LIVE_AFTER_RESIZE_MS = 300
// relay 길 휠 나눠 넣기 — 폰은 relay 길에서 휠을 120ms 마다 한 msg 로 묶는다(athena-app wheel.ts RELAY_WHEEL_SEND_GAP_MS).
// 한 msg 의 휠(최대 32번)을 이 시간 안에 고르게 PTY 로 써서 Claude 가 중간 위치도 그리게 한다(src/lib/wheel-spread.mts).
// 출력 msg 는 늘어도 묶음 창(쓸기 뒤 WHEEL_FLUSH_MS)마다 하나라 relay 상한 50 안 — 셈은 WHEEL_FLUSH_MS 위
export const WHEEL_SPREAD_MS = 120
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
// 진행 중 pane — 데몬 pane list 의 agent_status(working · 질문 · 멈춤)
const IDLE_STATUSES = new Set(['', 'idle', 'unknown', 'none'])
const PLAN_ID = /^plans\/[^\0]+\.md$/

// 오류 답 — 화면 문구가 아니라 폰이 고를 코드(message 는 로그용)
class BridgeError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}
const fail = (code: string, message: string): never => {
  throw new BridgeError(code, message)
}

// 요청 목록에서 Codex 승인 하나 — 앱 요청 모양(src/lib/requests.mts StudioRequest.codexApproval)에서 읽는 칸만
type CodexApprovalView = { pane: unknown; choices: { key: string }[] }
function codexApprovalOf(requests: unknown[], id: string): CodexApprovalView | null {
  const found = requests.find((request) => Boolean(request) && typeof request === 'object' && (request as { id?: unknown }).id === id) as { pane?: unknown; codexApproval?: unknown } | undefined
  const approval = found && found.codexApproval && typeof found.codexApproval === 'object' ? (found.codexApproval as { choices?: unknown }) : null
  if (!approval || !Array.isArray(approval.choices)) return null
  return { pane: found!.pane ?? null, choices: approval.choices.map((choice) => ({ key: choice && typeof choice === 'object' ? String((choice as { key?: unknown }).key) : '' })) }
}
const repoName = (row: unknown) => (row && typeof row === 'object' ? (row as { name?: unknown }).name : undefined)
// 맥 쪽 결과의 오류 코드만 폰에 — 짧은 코드 모양이 아니면 대신 쓸 코드
const errorCode = (value: unknown, fallback: string) => (typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : fallback)

// "폰 입력 허용" — 앱 설정(userData/config.json)의 mobileInput 칸. 켜는 화면이 생기기 전까지 기본 꺼짐
export function mobileInputAllowed(config: { [key: string]: unknown } | null | undefined): boolean {
  return Boolean(config && config.mobileInput === true)
}

// git 기록의 머지 한 줄 — 팩 레포 prBase 의 first-parent 커밋 하나(오토 · 손 머지 · 직접 push 모두). full · parents 는 사건과 겹치는지 볼 때만 쓰고 폰에 넘기지 않는다
export type GitMerge = { repo: string; at: string; full: string; parents: string[]; pr: number | null; branch: string | null }
export const GIT_LOG_FORMAT = '%H%x09%P%x09%cI%x09%s'
const FULL_SHA = /^[0-9a-f]{40}$/
// git log --first-parent --format=GIT_LOG_FORMAT 출력 → 머지 줄. PR 번호는 GitHub 가 붙이는 제목에서만:
// squash · rebase 는 끝의 "(#N)" · 머지 커밋은 "Merge pull request #N from <org>/<브랜치>"(브랜치도 여기서) — 그 밖은 PR 없는 직접 push
export function parseFirstParentLog(text: string, repo: string): GitMerge[] {
  const merges: GitMerge[] = []
  for (const line of text.split('\n')) {
    const [full, parents, committed, ...rest] = line.split('\t')
    if (!full || !FULL_SHA.test(full) || parents === undefined || !committed) continue
    const time = Date.parse(committed)
    if (Number.isNaN(time)) continue
    const subject = rest.join('\t')
    const merged = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(subject)
    const squashed = /\(#(\d+)\)\s*$/.exec(subject)
    const number = Number((merged || squashed)?.[1] ?? 0)
    merges.push({ repo, at: new Date(time).toISOString(), full, parents: parents.split(' ').filter(Boolean), pr: number > 0 ? number : null, branch: merged ? merged[2]! : null })
  }
  return merges
}

// 사건의 PR 번호 — 코어가 문자열("322")로 적기도 해서 숫자로 맞춘다(git 줄과 겹침 비교 · mergeKey). 숫자 모양이 아니면 그대로
const prOf = (value: unknown): unknown => (typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : (value ?? null))
const inWeek = (at: string, now: number) => {
  const time = Date.parse(at)
  return !Number.isNaN(time) && time <= now && now - time <= WEEK_MS
}
// 지난 7일 머지 새것부터 — 코어 auto.merge 사건 중 성공(ok true) + 팩 레포 git 기록(gitMerges). 같은 머지는 사건 줄 하나로 합친다:
// 같은 레포의 PR 번호 · 사건의 merged(바로 머지 squash 커밋) · sha(브랜치 끝 — 빨리 감기면 그 커밋 · 머지 커밋이면 둘째 부모)가 git 커밋과 맞으면.
// 사건에 merged 가 없으면(Actions 로 넘긴 것) 맞은 git 커밋을 merged 로 채워 상세를 읽게 한다
export function weekMerges(events: EventRow[], now: number, gitMerges: GitMerge[] = []) {
  const rows = events
    .filter((event) => event.type === 'auto.merge' && event.ok === true && typeof event.at === 'string' && inWeek(event.at, now))
    .map((event) => ({ at: event.at as string, repo: event.repo ?? null, plan: event.plan ?? null, pr: prOf(event.pr), sha: event.sha ?? null, merged: event.merged ?? null, direct: event.direct === true, branch: typeof event.branch === 'string' ? event.branch : null, onBase: false }))
  // onBase — prBase 의 first-parent 기록에서 확인된 머지(그 브랜치에 실제로 들어간 것 · mergeFeed 가 base 로 거르지 않는다 · 폰에는 안 넘긴다)
  type Row = (typeof rows)[number]
  const byKey = new Map<string, Row>()
  for (const row of rows) {
    if (typeof row.repo !== 'string') continue
    if (Number.isInteger(row.pr)) byKey.set(`${row.repo}#${row.pr}`, row)
    for (const sha of [row.merged, row.sha]) if (typeof sha === 'string' && SHA.test(sha)) byKey.set(`${row.repo}@${sha.slice(0, 7)}`, row)
  }
  for (const merge of gitMerges) {
    if (!inWeek(merge.at, now)) continue
    const short = merge.full.slice(0, 7)
    const own = [...(merge.pr === null ? [] : [`${merge.repo}#${merge.pr}`]), `${merge.repo}@${short}`]
    const sideKeys = merge.parents.slice(1).map((sha) => `${merge.repo}@${sha.slice(0, 7)}`)
    const keys = [...own, ...sideKeys]
    // PR 번호 · 커밋 자체로 맞으면 같은 머지. 둘째 부모로만 맞는 것은 PR 없는 사건(Actions 넘기기 브랜치 끝)뿐 —
    // PR 사건이 둘째 부모로 맞으면 그 PR 은 다른 브랜치(dev)에 들어간 것이고 이 커밋은 그 브랜치를 prBase 로 합친 줄이다
    const known = own.map((key) => byKey.get(key)).find(Boolean) || sideKeys.map((key) => byKey.get(key)).find((row) => row !== undefined && row.pr === null)
    if (known) {
      known.onBase = true
      if (known.merged === null && known.pr === null) known.merged = short
      continue
    }
    const row: Row = { at: merge.at, repo: merge.repo, plan: null, pr: merge.pr, sha: short, merged: short, direct: merge.pr === null, branch: merge.branch, onBase: true }
    rows.push(row)
    for (const key of keys) byKey.set(key, row)
  }
  return rows.sort((left, right) => right.at.localeCompare(left.at))
}

// 살아 있는 pane 전부 — 쉬는 pane 도(Pane 탭에서 쉬는 아테나 pane 에 지시 · Q8). 진행 중인지는 status · running 으로 가른다.
// 폰에 필요한 칸만 넘긴다(cwd 등은 넘기지 않는다) · cols · rows 는 PC 크기(폰은 그대로 받는다 · D1)
type ListedPane = { id?: unknown; label?: unknown; name?: unknown; title?: unknown; agent?: unknown; agent_status?: unknown; cols?: unknown; rows?: unknown; workspace_id?: unknown; cwd?: unknown }
// 데몬 state(범위 없음)의 작업 공간 — id → 이름 · 본체(레포마다 하나 · body 는 본체 실제 경로)
type StateWorkspaces = { workspaces?: { id?: unknown; label?: unknown; cwd?: unknown; body?: unknown }[] } | null | undefined
export type PaneWhere = { workspaces: Map<string, { label: string | null; body: string | null }>; bodyPacks: Record<string, string> }
export function paneWhere(state: StateWorkspaces, bodyPacks: Record<string, string> = {}): PaneWhere {
  const workspaces = new Map<string, { label: string | null; body: string | null }>()
  for (const workspace of (state && state.workspaces) || []) {
    if (typeof workspace.id !== 'string') continue
    workspaces.set(workspace.id, { label: typeof workspace.label === 'string' ? workspace.label : null, body: typeof workspace.body === 'string' ? workspace.body : null })
  }
  return { workspaces, bodyPacks }
}
// pane 이 일하는 레포 — 시작 자리(cwd)가 작업 워크트리(…/worktrees/<레포>/<브랜치>) · 본체 repos/<레포> 아래일 때만(본체 루트 · 그 밖은 null)
export function repoOfCwd(cwd: unknown): string | null {
  if (typeof cwd !== 'string') return null
  const found = /\/worktrees\/([\w.-]+)\/[^/]+(?:\/|$)/.exec(cwd) || /\/repos\/([\w.-]+)(?:\/|$)/.exec(cwd)
  return found ? found[1]! : null
}
// cwd 는 넘기지 않는다(레포 이름만) · workspace 는 작업 공간 이름 · pack 은 그 작업 공간 본체의 팩 id(모르면 null)
export function livePanes(panes: ListedPane[], where: PaneWhere = paneWhere(null)) {
  return panes
    .filter((pane) => typeof pane.id === 'string')
    .map((pane) => {
      const status = typeof pane.agent_status === 'string' ? pane.agent_status : null
      const workspace = typeof pane.workspace_id === 'string' ? where.workspaces.get(pane.workspace_id) : undefined
      const body = workspace ? workspace.body : null
      return {
        id: pane.id as string,
        label: pane.label ?? null,
        name: pane.name ?? null,
        title: pane.title ?? null,
        agent: pane.agent ?? null,
        status,
        running: status !== null && !IDLE_STATUSES.has(status),
        cols: sizeOf(pane.cols),
        rows: sizeOf(pane.rows),
        repo: repoOfCwd(pane.cwd),
        workspace: workspace ? workspace.label : null,
        pack: body ? (where.bodyPacks[body] ?? null) : null,
      }
    })
}

// 지금 팩 밖 팩마다 일하는 · 질문 대기 pane 수(데몬 agent_status working · waiting) — 팩 목록 순서 · pane 이 없는 팩도 0 으로
// icons 는 팩 id → 이미지 토큰(없으면 null)
export function otherPackCounts(panes: ReturnType<typeof livePanes>, packs: PackView, icons: Record<string, string | null> = {}) {
  return packs.packs
    .filter((pack) => pack.id !== packs.current)
    .map((pack) => {
      const own = panes.filter((pane) => pane.pack === pack.id)
      return { id: pack.id, name: pack.name, displayName: pack.displayName, icon: icons[pack.id] ?? null, working: own.filter((pane) => pane.status === 'working').length, question: own.filter((pane) => pane.status === 'waiting').length }
    })
}

// 맥 사이드바 줄 — 화면 renderSides(src/renderer/space-actions.ts)와 같은 순서:
// 아테나 작업 공간 → 그 밖 작업 공간(데몬 순서) → 작업 공간이 없는 팩 레포(pack.json 순 · 흐린 줄) → 서버 작업 공간(<서버>-ops · ssh-<서버> · 서버 순).
// 앞 창 본체(athenaDir) 것만 — 창이 보는 데몬 state(scope)와 같이 본체가 없는 작업 공간도 넣는다.
// 레포 이름 · 이미지는 작업 공간 이름이 팩 레포 이름과 같을 때만(아테나 작업 공간은 같은 이름 레포가 있어도 쓰지 않는다).
// 아테나 작업 공간 줄은 맥 사이드바처럼 이름 athena(옛 폴더 이름 label 이어도 — displayLabel) · 이미지는 아테나 로고 토큰(athenaIcon)
type SpaceWorkspace = { id: string; label: string; cwd?: string; body: string | null }
// 앞 창 본체(athenaDir)가 보는 작업 공간 — 그 본체 것 · 본체가 없는 것(데몬 순서 그대로)
function frontWorkspaces(state: StateWorkspaces, athenaDir: string): SpaceWorkspace[] {
  const body = core.realDir(athenaDir)
  const visible: SpaceWorkspace[] = []
  for (const workspace of (state && state.workspaces) || []) {
    if (typeof workspace.id !== 'string' || typeof workspace.label !== 'string') continue
    const owner = typeof workspace.body === 'string' && workspace.body ? workspace.body : null
    if (owner && owner !== body) continue
    visible.push({ id: workspace.id, label: workspace.label, ...(typeof workspace.cwd === 'string' ? { cwd: workspace.cwd } : {}), body: owner })
  }
  return visible
}

// 폰 스페이스 이름(snapshot.spaces[].workspace = 작업 공간 label) → 데몬 작업 공간 id. macSpaces 와 같은 작업 공간만 · 같은 이름이 둘이면 데몬 순서 첫 것.
// pane 이 없는 레포 줄(작업 공간 없음)은 null
export function spaceWorkspaceId(state: StateWorkspaces, athenaDir: string, label: string): string | null {
  const found = frontWorkspaces(state, athenaDir).find((workspace) => workspace.label === label)
  return found ? found.id : null
}

export function macSpaces(state: StateWorkspaces, athenaDir: string | null, repos: { name: string; displayName: string | null; icon: string | null }[], servers: string[], athenaIcon: string | null = null): MacSpace[] {
  if (!athenaDir) return []
  const visible = frontWorkspaces(state, athenaDir)
  const athena = core.findAthenaWorkspace(visible, athenaDir)
  const byName = new Map(repos.map((repo) => [repo.name, repo]))
  const row = (workspace: SpaceWorkspace): MacSpace => {
    if (workspace === athena) return { workspace: workspace.label, repo: null, displayName: displayLabel(workspace.label, true), icon: athenaIcon }
    const repo = byName.get(workspace.label)
    return { workspace: workspace.label, repo: repo ? repo.name : null, displayName: repo ? repo.displayName : null, icon: repo ? repo.icon : null }
  }
  const serverOf = (workspace: SpaceWorkspace) => (workspace === athena ? -1 : servers.findIndex((name) => workspace.label === `${name}-ops` || workspace.label === `ssh-${name}`))
  const rest = visible.filter((workspace) => workspace !== athena)
  const labels = new Set(visible.map((workspace) => workspace.label))
  return [
    ...(athena ? [row(athena)] : []),
    ...rest.filter((workspace) => serverOf(workspace) < 0).map(row),
    ...repos.filter((repo) => !labels.has(repo.name)).map((repo) => ({ workspace: repo.name, repo: repo.name, displayName: repo.displayName, icon: repo.icon })),
    ...servers.flatMap((_name, index) => rest.filter((workspace) => serverOf(workspace) === index).map(row)),
  ]
}

// ── 머지 상세 — PR 은 gh · 바로 머지는 git. 머지된 것은 바뀌지 않아 한 번 읽으면 둔다(실패는 10분 뒤 다시) ──
// 읽는 동안 snapshot 을 붙잡지 않는다: 없는 것은 null 로 보내고 뒤에서 읽어 다 되면 onReady(브리지가 changed merges 를 보낸다)
export type MergeRunner = (command: 'gh' | 'git', args: string[], cwd: string) => Promise<string | null>
export type MergeDetails = ReturnType<typeof createMergeDetails>
const RETRY_MS = 10 * 60 * 1000
const MERGE_READS = 3 // 한꺼번에 도는 gh · git 수
const SHA = /^[0-9a-f]{7,40}$/
export function mergeKey(merge: MergeRow): string | null {
  // '.' · '..' 은 repos/ 밖(본체 폴더)을 가리키니 레포 이름이 아니다
  if (typeof merge.repo !== 'string' || !/^[\w.-]+$/.test(merge.repo) || /^\.+$/.test(merge.repo)) return null
  if (Number.isInteger(merge.pr) && (merge.pr as number) > 0) return `${merge.repo}#${merge.pr}`
  // 바로 머지는 squash 커밋(merged — 부모 하나라 shortstat 가 바뀐 것 전부). Actions 로 넘긴 것은 merged 가 없어 읽지 않는다(sha 는 브랜치 끝 커밋 하나뿐)
  return merge.direct && typeof merge.merged === 'string' && SHA.test(merge.merged) ? `${merge.repo}@${merge.merged}` : null
}
const countOf = (value: unknown): number | null => (Number.isInteger(value) && (value as number) >= 0 ? (value as number) : null)
// gh pr view --json title,headRefName,baseRefName,additions,deletions,changedFiles
export function parsePrView(text: string): MergeDetail | null {
  try {
    const data = JSON.parse(text) as { title?: unknown; headRefName?: unknown; baseRefName?: unknown; additions?: unknown; deletions?: unknown; changedFiles?: unknown }
    return { title: typeof data.title === 'string' ? data.title : null, branch: typeof data.headRefName === 'string' ? data.headRefName : null, additions: countOf(data.additions), deletions: countOf(data.deletions), files: countOf(data.changedFiles), base: typeof data.baseRefName === 'string' && data.baseRefName ? data.baseRefName : null }
  } catch {
    return null
  }
}
// git show --shortstat --format=%s: 첫 줄 제목 · " 3 files changed, 10 insertions(+), 2 deletions(-)"
export function parseShortstat(text: string, branch: string | null): MergeDetail | null {
  const lines = text.split('\n').filter((line) => line.trim())
  if (!lines.length) return null
  const stat = lines.find((line) => /\bfiles? changed\b/.test(line)) || ''
  const number = (pattern: RegExp) => Number(pattern.exec(stat)?.[1] ?? 0)
  return { title: lines[0]!.trim(), branch, additions: number(/(\d+) insertions?\(\+\)/), deletions: number(/(\d+) deletions?\(-\)/), files: number(/(\d+) files? changed/), base: null }
}
const lineCount = (value: string): number | null => (/^\d+$/.test(value) ? Number(value) : null)
// gh pr view --json url,commits(파일은 parsePrFiles 로 따로) — files 가 오면 { path, additions, deletions }[]
export function parsePrFull(text: string): MergeFull | null {
  try {
    const data = JSON.parse(text) as { url?: unknown; commits?: unknown; files?: unknown }
    const files = Array.isArray(data.files) ? data.files : []
    return {
      url: typeof data.url === 'string' && /^https:\/\//.test(data.url) ? data.url : null,
      commits: Array.isArray(data.commits) ? data.commits.length : null,
      files: files.flatMap((file: unknown) => {
        const row = (file && typeof file === 'object' ? file : {}) as { path?: unknown; additions?: unknown; deletions?: unknown }
        return typeof row.path === 'string' && row.path ? [{ path: row.path, additions: countOf(row.additions), deletions: countOf(row.deletions) }] : []
      }),
    }
  } catch {
    return null
  }
}
// PR 파일 목록 — gh api --paginate …/pulls/<n>/files 의 --jq PR_FILES_JQ 출력(한 줄에 { path, additions, deletions } 하나).
// gh pr view --json files 는 100개에서 잘려 REST 로 끝까지 받는다. GitHub REST 도 이 목록은 최대 3000개까지만 준다 — 넘으면 받은 만큼
export const PR_FILES_JQ = '.[] | {path: .filename, additions, deletions}'
export function parsePrFiles(text: string): MergeFile[] | null {
  try {
    return text.split('\n').flatMap((line) => {
      if (!line.trim()) return []
      const row = JSON.parse(line) as { path?: unknown; additions?: unknown; deletions?: unknown } | null
      return row && typeof row.path === 'string' && row.path ? [{ path: row.path, additions: countOf(row.additions), deletions: countOf(row.deletions) }] : []
    })
  } catch {
    return null
  }
}
// git show --numstat --format= : "10\t2\t경로" · 바이너리는 "-\t-\t경로"(줄 수 null) · 이름 바뀜은 git 이 적은 그대로("a => b")
export function parseNumstat(text: string): MergeFile[] {
  return text.split('\n').flatMap((line) => {
    const [added, deleted, ...rest] = line.split('\t')
    const file = rest.join('\t')
    return added !== undefined && deleted !== undefined && file ? [{ path: file, additions: lineCount(added), deletions: lineCount(deleted) }] : []
  })
}
// 머지 흐름 — 사건 기록에서 그 머지의 pr.open · review · auto.fix · auto.merge 를 시간순으로.
// PR 은 같은 레포 · PR 번호. 바로 머지(PR 없음)는 같은 레포의 PR 없는 사건 중 sha · merged 가 그 커밋과 맞는 것 —
// auto.merge 의 merged(squash 커밋)로 찾은 뒤 그 사건의 sha(브랜치 끝 — 리뷰 사건이 보는 HEAD)도 같이 본다
const FLOW_TYPES = new Set(['pr.open', 'review', 'auto.fix', 'auto.merge'])
const short7 = (value: unknown): string | null => (typeof value === 'string' && SHA.test(value) ? value.slice(0, 7) : null)
export function reviewersOf(value: unknown): { name: string; result: string }[] {
  if (typeof value !== 'string') return []
  return value.split(',').flatMap((part) => {
    const cut = part.lastIndexOf(':')
    return cut > 0 ? [{ name: part.slice(0, cut).trim(), result: part.slice(cut + 1).trim() }] : []
  })
}
export function mergeFlow(events: EventRow[], target: { repo: string; pr: number | null; sha: string | null }): MergeStep[] {
  const mine = events.filter((event) => FLOW_TYPES.has(event.type as string) && event.repo === target.repo && typeof event.at === 'string')
  let picked: EventRow[]
  if (target.pr !== null) picked = mine.filter((event) => prOf(event.pr) === target.pr)
  else {
    const shas = new Set([short7(target.sha)].filter((sha): sha is string => sha !== null))
    const direct = mine.filter((event) => event.pr === undefined || event.pr === null)
    for (const event of direct) {
      const merged = short7(event.merged)
      const tip = short7(event.sha)
      if (event.type === 'auto.merge' && merged !== null && shas.has(merged) && tip !== null) shas.add(tip)
    }
    picked = direct.filter((event) => [short7(event.sha), short7(event.merged)].some((sha) => sha !== null && shas.has(sha)))
  }
  return picked
    .map((event) => ({
      type: event.type as string,
      at: event.at as string,
      verdict: event.type === 'review' && typeof event.verdict === 'string' ? event.verdict : null,
      reviewers: reviewersOf(event.reviewers),
      ok: typeof event.ok === 'boolean' ? event.ok : null,
      confirm: typeof event.confirm === 'boolean' ? event.confirm : null,
      mergedAt: typeof event.mergedAt === 'string' ? event.mergedAt : null,
    }))
    .sort((left, right) => left.at.localeCompare(right.at))
}
export function createMergeDetails({ athenaDir, run, now = Date.now }: { athenaDir: () => string | null; run: MergeRunner; now?: () => number }) {
  const done = new Map<string, MergeDetail>()
  const failed = new Map<string, number>() // 키 → 실패한 때
  const reading = new Set<string>()
  // 캐시는 팩마다 하나라 기기 여럿이 같이 본다 — 읽는 중에 들여다본 기기 모두에게 알린다(먼저 읽기를 시작한 기기만 알면 다른 폰은 새 머지를 못 받는다)
  const readers = new Set<() => void>()
  // 열어 본 머지(full) — 같은 방식(한 번 읽으면 둔다 · 실패는 10분 뒤 다시) · 같은 키를 동시에 열면 한 번만 읽는다
  const fullDone = new Map<string, MergeFull>()
  const fullFailed = new Map<string, number>()
  const fullReading = new Map<string, Promise<MergeFull | null>>()
  // gh · git 은 요약 · 열어 본 것 합쳐 한꺼번에 MERGE_READS 개까지
  let active = 0
  const waiting: (() => void)[] = []
  const limited = async <T,>(work: () => Promise<T>): Promise<T> => {
    while (active >= MERGE_READS) await new Promise<void>((resolve) => waiting.push(resolve))
    active++
    try {
      return await work()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
  const repoDir = (merge: MergeRow): string | null => {
    const dir = athenaDir()
    return dir ? path.join(dir, 'repos', merge.repo as string) : null
  }
  const readFull = async (merge: MergeRow, key: string): Promise<MergeFull | null> => {
    const cwd = repoDir(merge)
    if (!cwd) return null
    if (key.includes('#')) {
      // url · 커밋 수는 gh pr view, 파일은 REST 페이지로 끝까지({owner}/{repo} 는 gh 가 cwd 레포로 채운다) — 둘 중 하나라도 못 읽으면 실패
      const [out, list] = await Promise.all([
        limited(() => run('gh', ['pr', 'view', String(merge.pr), '--json', 'url,commits'], cwd)),
        limited(() => run('gh', ['api', '--paginate', `repos/{owner}/{repo}/pulls/${merge.pr}/files?per_page=100`, '--jq', PR_FILES_JQ], cwd)),
      ])
      const full = out === null ? null : parsePrFull(out)
      const files = list === null ? null : parsePrFiles(list)
      return full && files ? { ...full, files } : null
    }
    const sha = key.slice(key.indexOf('@') + 1)
    // 손 머지 커밋이면 첫 부모 대비(요약과 같은 기준) · 커밋 수는 첫 부모 뒤로 들어온 머지 아닌 커밋(squash · 빨리 감기 한 커밋은 1)
    const [stat, count] = await Promise.all([
      limited(() => run('git', ['show', '--diff-merges=first-parent', '--numstat', '--format=', sha, '--'], cwd)),
      limited(() => run('git', ['rev-list', '--count', '--no-merges', `${sha}^1..${sha}`, '--'], cwd)),
    ])
    if (stat === null) return null
    return { url: null, commits: count !== null && /^\d+\s*$/.test(count) ? Number(count.trim()) : null, files: parseNumstat(stat) }
  }
  const read = async (merge: MergeRow, key: string): Promise<MergeDetail | null> => {
    const cwd = repoDir(merge)
    if (!cwd) return null
    if (key.includes('#')) {
      const out = await limited(() => run('gh', ['pr', 'view', String(merge.pr), '--json', 'title,headRefName,baseRefName,additions,deletions,changedFiles'], cwd))
      return out === null ? null : parsePrView(out)
    }
    const sha = key.slice(key.indexOf('@') + 1)
    // 머지 커밋(PR 없는 손 머지)은 첫 부모 대비 — prBase 에 들어온 변경 전부
    const out = await limited(() => run('git', ['show', '--diff-merges=first-parent', '--shortstat', '--format=%s', sha, '--'], cwd))
    return out === null ? null : parseShortstat(out, merge.branch)
  }
  return {
    // 지금 아는 상세(없으면 null) — 모르는 것은 뒤에서 읽기 시작하고, 새로 읽힌 것이 있으면 onReady 한 번
    peek(merges: MergeRow[], onReady: () => void): (MergeDetail | null)[] {
      const queue: { merge: MergeRow; key: string }[] = []
      let waits = false
      const found = merges.map((merge) => {
        const key = mergeKey(merge)
        if (!key) return null
        const known = done.get(key)
        if (known) return known
        const failedAt = failed.get(key)
        if (reading.has(key)) waits = true
        else if ((failedAt === undefined || now() - failedAt >= RETRY_MS) && !queue.some((item) => item.key === key)) queue.push({ merge, key })
        return null
      })
      if (waits || queue.length) readers.add(onReady)
      if (queue.length) {
        for (const item of queue) reading.add(item.key)
        let added = false
        const readOne = async (item: (typeof queue)[number]) => {
          const detail = await read(item.merge, item.key).catch(() => null)
          reading.delete(item.key)
          if (detail) {
            done.set(item.key, detail)
            failed.delete(item.key)
            added = true
          } else failed.set(item.key, now())
        }
        void Promise.all(queue.map(readOne)).then(() => {
          const listeners = [...readers]
          // 다른 읽기가 아직 돌면 그쪽을 기다리는 기기는 남긴다(알림을 받은 기기는 다시 들여다보며 다시 들어온다)
          if (added || !reading.size) readers.clear()
          if (added) for (const listener of listeners) listener()
        })
      }
      return found
    },
    // 열어 본 머지 하나 — 아는 것은 바로 · 모르면 읽고 기다린다. 못 읽었거나 10분 안에 실패했으면 null
    async full(merge: MergeRow): Promise<MergeFull | null> {
      const key = mergeKey(merge)
      if (!key) return null
      const known = fullDone.get(key)
      if (known) return known
      const pending = fullReading.get(key)
      if (pending) return pending
      const failedAt = fullFailed.get(key)
      if (failedAt !== undefined && now() - failedAt < RETRY_MS) return null
      const started = readFull(merge, key)
        .catch(() => null)
        .then((found) => {
          fullReading.delete(key)
          if (found) {
            fullDone.set(key, found)
            fullFailed.delete(key)
          } else fullFailed.set(key, now())
          return found
        })
      fullReading.set(key, started)
      return started
    },
  }
}

// ── git 기록 머지 — 팩 레포마다 origin/<prBase> 지난 7일 first-parent. 손 머지 · 직접 push 는 auto.merge 사건이 없어 여기서만 보인다 ──
// snapshot 은 지난 값으로 바로 답하고 오래됐으면 뒤에서 읽는다(다 읽어 달라졌으면 onReady). 로그는 로컬이라 1분마다 · fetch 는 네트워크라 10분마다
export type GitMerges = ReturnType<typeof createGitMerges>
export type MergeBase = { repo: string; base: string }
export const GIT_LOG_MS = 60 * 1000
export const GIT_FETCH_MS = 10 * 60 * 1000
const BRANCH = /^\w[\w./-]*$/
export function createGitMerges({ athenaDir, bases, run, now = Date.now }: { athenaDir: () => string | null; bases: () => Promise<MergeBase[]>; run: MergeRunner; now?: () => number }) {
  let merges: GitMerge[] = []
  let baseOf: Record<string, string> = {} // 레포 → prBase(마지막으로 읽은 팩 설정)
  let readAt: number | null = null
  let reading = false
  const fetchedAt = new Map<string, number>() // 레포 → fetch 한 때(실패도 — 네트워크가 없을 때 1분마다 두드리지 않는다)
  // 팩마다 하나라 기기 여럿이 같이 본다 — 읽는 중에 들여다본 기기 모두에게 알린다
  const readers = new Set<() => void>()
  const notify = () => {
    for (const listener of readers) listener()
  }
  const logOf = async (dir: string, repo: string, base: string): Promise<GitMerge[] | null> => {
    const since = new Date(now() - WEEK_MS).toISOString()
    const out = await run('git', ['log', `origin/${base}`, '--first-parent', `--since=${since}`, `--format=${GIT_LOG_FORMAT}`, '--'], path.join(dir, 'repos', repo))
    return out === null ? null : parseFirstParentLog(out, repo)
  }
  const refresh = async (onReady: () => void) => {
    const dir = athenaDir()
    if (!dir) return
    const list = (await bases().catch(() => [])).filter((item) => /^[\w.-]+$/.test(item.repo) && BRANCH.test(item.base))
    baseOf = Object.fromEntries(list.map((item) => [item.repo, item.base]))
    const read = async () => (await Promise.all(list.map((item) => logOf(dir, item.repo, item.base).catch(() => null)))).flatMap((rows) => rows || [])
    const publish = (next: GitMerge[]) => {
      const same = next.length === merges.length && next.every((merge, index) => merge.full === merges[index]!.full)
      merges = next
      if (!same) onReady()
    }
    // 먼저 지금 있는 원격 ref 로(빠르다) — 그다음 fetch 할 때가 된 레포만 fetch 하고 다시
    publish(await read())
    const due = list.filter((item) => now() - (fetchedAt.get(item.repo) ?? -Infinity) >= GIT_FETCH_MS)
    if (!due.length) return
    for (const item of due) fetchedAt.set(item.repo, now())
    await Promise.all(due.map((item) => run('git', ['fetch', '--quiet', 'origin', item.base], path.join(dir, 'repos', item.repo)).catch(() => null)))
    publish(await read())
  }
  return {
    // 지금 아는 git 머지 — 오래됐으면 뒤에서 다시 읽기 시작
    peek(onReady: () => void): GitMerge[] {
      if (!reading && (readAt === null || now() - readAt >= GIT_LOG_MS)) {
        reading = true
        readAt = now()
        readers.add(onReady)
        void refresh(notify).finally(() => {
          reading = false
          readers.clear()
        })
      } else if (reading) readers.add(onReady)
      return merges
    },
    // 레포마다 prBase — mergeFeed 가 prBase 밖(dev 등)으로 머지된 PR 을 거른다. 아직 못 읽었으면 빈 값(거르지 않는다)
    bases(): Record<string, string> {
      return baseOf
    },
  }
}

// 머지 줄 + 상세 · 오늘(이 맥 날짜) 가장 큰 변경(+ − 합) — 상세를 모르는 머지는 견주지 않는다.
// prBase 가 아닌 브랜치(dev 등)로 머지된 PR 은 뺀다 — 그 변경은 나중에 prBase 로 합칠 때(git 기록의 합치기 머지) 다시 세어 두 번 잡힌다.
// 사건에는 대상 브랜치가 없어 gh 상세의 base 로 본다(상세 · prBase 를 모르면 남긴다).
// prBase 의 git 기록에서 확인된 줄(onBase)은 base 가 달라도 남긴다 — dev 에 머지한 뒤 main 을 dev 로 빨리 감은 경우 합치기 머지가 따로 없다
export function mergeFeed(merges: MergeRow[], details: (MergeDetail | null)[], now: number, bases: Record<string, string> = {}) {
  const empty: MergeDetail = { title: null, branch: null, additions: null, deletions: null, files: null, base: null }
  const offBase = (merge: MergeRow, detail: MergeDetail) => !merge.onBase && typeof merge.repo === 'string' && detail.base !== null && Object.hasOwn(bases, merge.repo) && detail.base !== bases[merge.repo]
  const rows = merges.flatMap((merge, index) => {
    const detail = details[index] || empty
    if (offBase(merge, detail)) return []
    const { onBase: _onBase, ...row } = merge
    return [{ ...row, title: detail.title, branch: detail.branch ?? merge.branch, additions: detail.additions, deletions: detail.deletions, files: detail.files }]
  })
  const today = new Date(now).toDateString()
  let todayTop: (typeof rows)[number] | null = null
  for (const row of rows) {
    if (new Date(row.at).toDateString() !== today || row.additions === null || row.deletions === null) continue
    if (!todayTop || row.additions + row.deletions > (todayTop.additions as number) + (todayTop.deletions as number)) todayTop = row
  }
  return { merges: rows, todayTop }
}
const sizeOf = (value: unknown): number | null => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : null)

// 데몬 state 의 pane 크기 — {pane: {cols, rows}}
type StatePanes = { panes?: { id?: unknown; cols?: unknown; rows?: unknown }[] } | null | undefined
export function paneSizes(state: StatePanes): Record<string, { cols: number | null; rows: number | null }> {
  const sizes: Record<string, { cols: number | null; rows: number | null }> = {}
  for (const pane of (state && state.panes) || []) if (typeof pane.id === 'string') sizes[pane.id] = { cols: sizeOf(pane.cols), rows: sizeOf(pane.rows) }
  return sizes
}
const sizeKey = (sizes: ReturnType<typeof paneSizes>) =>
  Object.keys(sizes)
    .sort()
    .map((pane) => `${pane}:${sizes[pane]?.cols}x${sizes[pane]?.rows}`)
    .join(',')

// 계획서 html 의 결정 콘솔 PLAN 블록에서 leadPane — 현황판 server.mjs planDecisionIds 와 같은 자리를 읽는다
const PLAN_DATA_BLOCK = /<script id="plan-data">\nconst PLAN = ([\s\S]*?)\n<\/script>/
export function readLeadPane(athenaDir: string, plan: string): string | null {
  if (!PLAN_ID.test(plan) || plan.split('/').includes('..')) return null
  try {
    const html = fs.readFileSync(path.join(athenaDir, plan.replace(/\.md$/, '.html')), 'utf8')
    const block = html.slice(html.indexOf('-->') + 3).match(PLAN_DATA_BLOCK)?.[1]
    const leadPane: unknown = block ? JSON.parse(block).leadPane : null
    return typeof leadPane === 'string' && leadPane ? leadPane : null
  } catch {
    return null
  }
}

// ── 결정 시트 — 결정 콘솔(계획서 html)이 읽는 그 PLAN 블록에서 ──
type PlanOption = { label: string; desc: string; recommended: boolean; custom: boolean }
export type PlanDecision = { id: string; title: string; desc: string; type: 'single' | 'multi'; required: boolean; options: PlanOption[]; decided: string[] | null }
export type PlanData = { title: string; mdFile: string; decisions: PlanDecision[] }

const plainText = (value: unknown): string => (typeof value === 'string' ? value : '')
// 결정 하나 — 모양이 하나라도 어긋나면 null(그 계획서는 통째로 뺀다 — 현황판이 보는 결정 id 목록과 어긋나지 않게)
function planDecision(raw: unknown): PlanDecision | null {
  if (!raw || typeof raw !== 'object') return null
  const dec = raw as { id?: unknown; title?: unknown; desc?: unknown; type?: unknown; required?: unknown; options?: unknown; decided?: unknown }
  if (typeof dec.id !== 'string' || !dec.id || !Array.isArray(dec.options)) return null
  const options: PlanOption[] = []
  for (const option of dec.options as unknown[]) {
    const entry = (option && typeof option === 'object' ? option : {}) as { label?: unknown; desc?: unknown; recommended?: unknown; custom?: unknown }
    if (typeof entry.label !== 'string' || !entry.label) return null
    options.push({ label: entry.label, desc: plainText(entry.desc), recommended: entry.recommended === true, custom: entry.custom === true })
  }
  // 콘솔 decidedList — null · undefined 면 미확정, 배열이 아니면 한 개짜리
  let decided: string[] | null = null
  if (dec.decided != null) decided = (Array.isArray(dec.decided) ? dec.decided : [dec.decided]).map(String)
  return { id: dec.id, title: plainText(dec.title), desc: plainText(dec.desc), type: dec.type === 'multi' ? 'multi' : 'single', required: dec.required === true, options, decided }
}

// 계획서 html → PLAN(제목 · md 경로 · 결정). plan-html.mjs 가 쓴 JSON 블록만(손으로 만든 JS 블록은 현황판처럼 읽지 못한 것으로)
export function readPlanData(athenaDir: string, plan: string): PlanData | null {
  if (!PLAN_ID.test(plan) || plan.split('/').includes('..')) return null
  try {
    const html = fs.readFileSync(path.join(athenaDir, plan.replace(/\.md$/, '.html')), 'utf8')
    const block = html.slice(html.indexOf('-->') + 3).match(PLAN_DATA_BLOCK)?.[1]
    const data: unknown = block ? JSON.parse(block) : null
    if (!data || typeof data !== 'object' || !Array.isArray((data as { decisions?: unknown }).decisions)) return null
    const raw = data as { title?: unknown; mdFile?: unknown; decisions: unknown[] }
    const decisions: PlanDecision[] = []
    for (const entry of raw.decisions) {
      const decision = planDecision(entry)
      if (!decision) return null
      decisions.push(decision)
    }
    return { title: plainText(raw.title), mdFile: typeof raw.mdFile === 'string' && raw.mdFile ? raw.mdFile : plan, decisions }
  } catch {
    return null
  }
}

// 남은 결정이 있나 — 콘솔 allConfirmed 의 반대(필수 표시가 있으면 필수만, 없으면 전부가 확정돼야 끝)
export function hasOpenDecisions(data: PlanData): boolean {
  const required = data.decisions.filter((decision) => decision.required)
  const targets = required.length ? required : data.decisions
  return targets.length > 0 && !targets.every((decision) => decision.decided !== null)
}

// 계획서 md 의 Checkpoint "- Status:" 첫 낱말(** · ` 는 걷는다) — 줄이 없으면 ''
function planStatus(mdText: string): string {
  const value = /^- Status:(.*)$/m.exec(mdText)?.[1] ?? ''
  return value.replace(/\*\*/g, '').replace(/`/g, '').trim().split(/\s+/)[0] ?? ''
}

// 폰 결정 목록에서 빼는 Status — 보류(blocked)는 사용자가 결정을 미뤄 둔 것 · done 은 끝난 것
const CLOSED_PLAN_STATUS = new Set(['blocked', 'done'])

// 열린 결정 콘솔 요청이면 그 계획서(아니면 null) — 맥 [작업] 이 콘솔을 여는 기준(kind decision + html)과 같고, html 은 그 계획서의 것이어야 한다.
// 답했지만 전달 전(answered)은 맥처럼 세지 않는다 — 폰은 요청 줄의 "아직 전달 안 됨" 으로 보인다
function consolePlanOf(request: unknown): string | null {
  if (!request || typeof request !== 'object') return null
  const { kind, state, plan, html } = request as { kind?: unknown; state?: unknown; plan?: unknown; html?: unknown }
  if (kind !== 'decision' || state !== 'open' || typeof plan !== 'string' || !PLAN_ID.test(plan) || plan.split('/').includes('..')) return null
  return html === plan.replace(/\.md$/, '.html') ? plan : null
}

// 폰 결정 줄 — 맥 [작업] 과 같은 요청 목록에서 결정 콘솔 요청이 열려 있고 남은 결정이 있는 계획서(오래 기다린 것 먼저 — 목록 차례).
// 요청이 취소 · 만료되면 html 의 결정이 비어 있어도 나오지 않는다 · md 가 없거나 Status 가 blocked · done 이면 뺀다
export function openDecisionPlans(athenaDir: string, requests: unknown[]): { plan: string; data: PlanData }[] {
  const found: { plan: string; data: PlanData }[] = []
  for (const plan of new Set(requests.map(consolePlanOf))) {
    if (plan === null) continue
    let mdText = ''
    try {
      mdText = fs.readFileSync(path.join(athenaDir, plan), 'utf8')
    } catch {
      continue
    }
    if (CLOSED_PLAN_STATUS.has(planStatus(mdText))) continue
    const data = readPlanData(athenaDir, plan)
    if (data && hasOpenDecisions(data)) found.push({ plan, data })
  }
  return found
}

// snapshot 의 요청 · 작업 줄 — 결정 줄(decision.list)로 나가는 계획서는 뺀다. 폰은 결정 줄 · 요청 줄 · 요청 줄이 없는 '내 답 기다림' 계획서 줄을 따로 그려
// 하나라도 남으면 같은 결정이 두 줄이 된다. 결정 줄로 못 나가는 결정은 그대로 남는다.
// 폰은 요청 목록으로 [패인] 탭 확인 요청 표시 · 팩 시트 숫자도 만들어 거기서도 빠진다(나누려면 폰 앱이 결정 요청을 알아봐야 한다)
function withoutDecisionRows(athenaDir: string | null, requests: unknown[], work: MobileWork): { requests: unknown[]; work: MobileWork } {
  const plans = new Set(athenaDir ? openDecisionPlans(athenaDir, requests).map(({ plan }) => plan) : [])
  if (plans.size === 0) return { requests, work }
  return {
    requests: requests.filter((request) => !plans.has(consolePlanOf(request) ?? '')),
    work: { ...work, doing: work.doing.filter((item) => !(item.waitingFor === 'answer' && plans.has(item.id ?? ''))) },
  }
}

// 고른 값({D1: "B"} · 복수면 배열) → 결정 콘솔 [이대로 진행] 과 같은 글(plan-template.html buildPrompt — 콘솔도 언어와 상관없이 이 한국어 글)
// 확정된 결정은 확정값 그대로(콘솔도 바꿀 수 없다) · 골라야 할 필수 결정이 남으면 거절
export function decisionPrompt(data: PlanData, picks: Record<string, unknown>): string {
  const known = new Map(data.decisions.map((decision) => [decision.id, decision]))
  const chosen = new Map<string, string[]>()
  for (const [id, value] of Object.entries(picks)) {
    const decision = known.get(id)
    if (!decision) fail('usage', `없는 결정: ${id}`)
    if (decision!.decided !== null) fail('usage', `이미 확정된 결정이에요: ${id}`)
    const labels = [...new Set(Array.isArray(value) ? value : [value])]
    if (!labels.length || !labels.every((label) => typeof label === 'string' && decision!.options.some((option) => option.label === label))) fail('usage', `없는 선택지: ${id}`)
    if (decision!.type === 'single' && labels.length !== 1) fail('usage', `하나만 고를 수 있어요: ${id}`)
    chosen.set(id, labels as string[])
  }
  const left = data.decisions.filter((decision) => decision.required && decision.decided === null && !chosen.has(decision.id))
  if (left.length) fail('usage', `필수 결정이 남았어요: ${left.map((decision) => decision.id).join(', ')}`)
  const lines = [`[작업계획서 결정사항 확정] ${data.title}`, '', `아래 결정사항으로 ${data.mdFile} 계획서를 확정하고 진행해주세요.`, '']
  data.decisions.forEach((decision, index) => {
    const value = (decision.decided || chosen.get(decision.id) || []).join(', ')
    lines.push(`${index + 1}. ${decision.title}: ${value || '(미결정)'}`)
  })
  lines.push('', '추가 메모: (없음)')
  return lines.join('\n')
}

// 현황판 /api/action — 결정 콘솔과 같은 출처(Origin) · 토큰(runPack board-token)으로 맥 안에서 부른다(몸통은 board.mts boardPoster)
export function boardActionPoster({ port, token }: { port: number; token: string }) {
  return (body: DecisionPost): Promise<BoardReply> => boardPoster({ port, token }, '/api/action')(body)
}

// ── 제어 주인(D9) ──
export type CellSize = { cols: number; rows: number }
export type PaneOwner = 'mac' | 'phone'
// 기기(브리지) 하나 — 데몬 resize 는 그 브리지 연결로(몸 없는 연결이라 어느 본체 pane 이든 된다) · 주인이 바뀌면 그 브리지가 폰에 알린다
export type ControlHolder = {
  resize(pane: string, size: CellSize): Promise<void> // 끝나면(답 · 실패 모두) 그 기기에는 이미 pane.owner 를 보냈다
  changed(pane: string, size: CellSize | null): void // 다른 기기가 바꿨다(size 는 바뀐 크기 · 모르면 null) — 그 pane 을 열어 둔 기기면 pane.owner
}
export type PaneControl = ReturnType<typeof createPaneControl>
const MAX_COLS = 1000
const MAX_ROWS = 500
// 폰이 보낸 크기 — 둘 다 2 이상 정수(데몬 Pane.resize 가 2 미만은 버린다) · 너무 큰 값은 거절
export function cellSize(cols: unknown, rows: unknown): CellSize | null {
  const ok = (value: unknown, max: number) => Number.isInteger(value) && (value as number) >= 2 && (value as number) <= max
  return ok(cols, MAX_COLS) && ok(rows, MAX_ROWS) ? { cols: cols as number, rows: rows as number } : null
}
// 터미널이 스스로 보내는 답(사람이 친 것이 아님) — 커서 위치(CPR) · 상태(DSR) · 장치 속성(DA) · 모드(DECRPM) · kitty 키 · 창 보고 · 포커스 들어옴/나감 · OSC · DCS 답.
// 맥 · 폰 xterm 이 프로그램 물음에 저절로 답한다 — 이것으로 주인을 바꾸면 크기를 바꾼 뒤 다시 그리며 묻는 물음에 두 화면이 서로 빼앗는다
const TERMINAL_REPLY = /^(?:\x1b\[[IO]|\x1b\[\??[\d;]*[Rn]|\x1b\[[?>=][\d;.]*c|\x1b\[\??[\d;]*\$y|\x1b\[\?[\d;]*u|\x1b\[[\d;]*t|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/
export function isTerminalReply(data: string): boolean {
  return TERMINAL_REPLY.test(data)
}
// 맥 포인터가 pane 위를 누르지 않고 지나가기만 한 것(SGR 마우스 보고 · 단추 없음 + 움직임 = 35 · Shift 4 · Meta 8 · Ctrl 16 을 더한 값).
// Claude Code 는 움직임 추적(DECSET 1003 · 1006)을 켜서 맥 xterm 이 창에 포커스가 없어도 이것을 입력으로 보낸다 — 사람이 친 것이 아니니 주인을 바꾸지 않는다(누르기는 pane 포커스로 · 휠은 입력으로 되찾는다)
const POINTER_HOVER = /^(?:\x1b\[<(?:35|39|43|47|51|55|59|63);\d+;\d+M)+$/
export function isPointerHover(data: string): boolean {
  return POINTER_HOVER.test(data)
}

// 주인 표 — pane → 가진 폰(없으면 맥) · 폰이 가져갈 때의 맥 크기(돌려줄 크기 · 폰 제어 중 맥 화면이 요청한 크기로 바뀐다)
// onPhoneTook: 맥 → 폰으로 넘어갈 때만(폰 → 폰은 아님) — 맥 Studio 의 잠깐 알림
export function createPaneControl({ onPhoneTook }: { onPhoneTook?: (pane: string) => void } = {}) {
  const phones = new Map<string, { holder: ControlHolder; size: CellSize }>()
  const macSizes = new Map<string, CellSize>()
  // 아는 pty 크기 — 맥 화면 resize(폰이 안 가졌을 때 데몬에 가는 것) · 브리지 resize · attach · state 로. 폰이 가져갈 때 돌려줄 맥 크기(모르면 브리지가 state 로 묻는다)
  const sizes = new Map<string, CellSize>()
  const holders = new Set<ControlHolder>()
  const tell = (pane: string, except: ControlHolder, size: CellSize | null) => {
    for (const holder of holders) if (holder !== except) holder.changed(pane, size)
  }
  // 맥으로 되돌리기 — 가진 폰의 연결로 맥 크기 resize(모르면 크기는 그대로 · 맥 화면이 다음 상태에서 다시 맞춘다)
  async function backToMac(pane: string) {
    const held = phones.get(pane)
    if (!held) return
    phones.delete(pane)
    const size = macSizes.get(pane)
    macSizes.delete(pane)
    if (size) await held.holder.resize(pane, size).catch(() => {})
    else held.holder.changed(pane, null)
    tell(pane, held.holder, size || null)
  }
  return {
    register(holder: ControlHolder) {
      holders.add(holder)
    },
    unregister(holder: ControlHolder) {
      holders.delete(holder)
    },
    ownerOf(pane: string): { owner: PaneOwner; holder: ControlHolder | null; size: CellSize | null } {
      const held = phones.get(pane)
      return held ? { owner: 'phone', holder: held.holder, size: held.size } : { owner: 'mac', holder: null, size: null }
    },
    // 폰이 가져간다(열기 · 입력 · 가진 폰의 크기 바뀜) — current 는 지금 pty 크기(맥이 주인일 때 돌려줄 맥 크기로 기억)
    async phoneTake(holder: ControlHolder, pane: string, size: CellSize, current: CellSize | null) {
      const held = phones.get(pane)
      if (held && held.holder === holder && held.size.cols === size.cols && held.size.rows === size.rows) return
      if (!held && current) macSizes.set(pane, current)
      phones.set(pane, { holder, size })
      await holder.resize(pane, size).catch(() => {})
      tell(pane, holder, size)
      if (!held && onPhoneTook) onPhoneTook(pane)
    },
    // 폰이 나감(pane 닫기 · 앱 뒤로 · 연결 끊김) — 그 폰이 가진 것만 맥으로(맥 알림 없음)
    async phoneRelease(holder: ControlHolder, pane: string) {
      const held = phones.get(pane)
      if (held && held.holder === holder) await backToMac(pane)
    },
    heldBy(holder: ControlHolder): string[] {
      return [...phones].filter(([, held]) => held.holder === holder).map(([pane]) => pane)
    },
    // 맥 화면에서 입력 — 터미널 자동 답 · 포인터 지나가기가 아니고 폰이 가졌으면 맥 크기로
    macInput(pane: string, data: string) {
      if (phones.has(pane) && !isTerminalReply(data) && !isPointerHover(data)) void backToMac(pane)
    },
    // 맥 화면에서 pane 에 포커스(누르기 · 창이 앞으로 — D9 보완) — 폰이 가졌으면 맥 크기로
    macFocus(pane: string) {
      if (phones.has(pane)) void backToMac(pane)
    },
    // 맥 화면이 크기를 요청 — 폰이 가진 pane 이면 기억만 하고 true(부르는 쪽은 데몬에 보내지 않고 받은 것처럼 답한다)
    macResize(pane: string, size: CellSize): boolean {
      if (!phones.has(pane)) {
        sizes.set(pane, size)
        return false
      }
      macSizes.set(pane, size)
      return true
    },
    paneGone(pane: string) {
      phones.delete(pane)
      macSizes.delete(pane)
      sizes.delete(pane)
    },
    noteSize(pane: string, size: CellSize) {
      sizes.set(pane, size)
    },
    sizeOf(pane: string): CellSize | null {
      return sizes.get(pane) || null
    },
  }
}

// ── 폰 → 맥 이미지(pane.image) ──
// 폰이 고른 사진을 base64 로 보내면 맥 임시 폴더에 저장하고 그 경로를 pane 입력에 넣는다(엔터 없음 — 사람이 보낼 때 누른다).
// 안쪽 메시지 하나는 조각 모으기 상한 16 MiB(mobile-crypto ASSEMBLE_MAX_BYTES) — base64 가 4/3 로 늘어 원본은 10 MiB 까지만 받는다
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const IMAGE_KEEP_MS = 24 * 60 * 60 * 1000 // 저장한 그림은 하루 — 그 뒤 다음 저장 때 지운다(에이전트가 엔터 뒤 읽을 시간)
const IMAGE_BASE64_MAX = Math.ceil(IMAGE_MAX_BYTES / 3) * 4
const IMAGE_NAME = /^athena-img-\d{8}-\d{6}-[0-9a-f]{8}\.(?:png|jpg|gif|webp)$/
export const defaultImageDir = () => path.join(os.tmpdir(), 'athena-mobile-images')

// 형식은 파일 앞 바이트로만 판단한다(폰이 보낸 이름 · 형식 값은 쓰지 않는다) — png · jpeg · gif · webp. HEIC 등은 폰이 jpeg 로 바꿔 보낸다
export function imageType(bytes: Buffer): 'png' | 'jpg' | 'gif' | 'webp' | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('latin1'))) return 'gif'
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp'
  return null
}

// base64 글자 → 바이트(줄바꿈 · 공백 · data: 머리 없이 순수 base64 만) — 크기는 풀기 전에 글자 수로 먼저 거른다
export function decodeImage(data: unknown): Buffer {
  if (typeof data !== 'string' || !data) return fail('usage', 'data 가 필요해요')
  if (data.length > IMAGE_BASE64_MAX) return fail('too-large', `이미지는 ${IMAGE_MAX_BYTES / 1024 / 1024} MiB 까지예요`)
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return fail('usage', 'data 는 base64 여야 해요')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length > IMAGE_MAX_BYTES) return fail('too-large', `이미지는 ${IMAGE_MAX_BYTES / 1024 / 1024} MiB 까지예요`)
  return bytes
}

const pad2 = (value: number) => String(value).padStart(2, '0')
// 이름은 맥 시각 + 무작위만(사용자 입력 없음 · 공백 없음 — 경로를 따옴표 없이 넣는다)
export function imageFileName(at: number, type: string): string {
  const date = new Date(at)
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  return `athena-img-${stamp}-${crypto.randomBytes(4).toString('hex')}.${type}`
}

// 저장 — 폴더 0700 · 파일 0600 · 이미 있으면 덮지 않는다(wx). 저장 전에 하루 지난 우리 그림을 지운다(우리 이름 규칙에 맞는 일반 파일만)
export async function saveImage(dir: string, bytes: Buffer, type: string, at: number): Promise<string> {
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 })
  const info = await fs.promises.lstat(dir)
  if (!info.isDirectory() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) return fail('internal', '이미지 폴더를 쓸 수 없어요')
  if ((info.mode & 0o077) !== 0) await fs.promises.chmod(dir, 0o700)
  await sweepImages(dir, at)
  const file = path.join(dir, imageFileName(at, type))
  await fs.promises.writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
  return file
}

export async function sweepImages(dir: string, at: number) {
  const names = await fs.promises.readdir(dir).catch(() => [] as string[])
  for (const name of names) {
    if (!IMAGE_NAME.test(name)) continue
    const file = path.join(dir, name)
    const info = await fs.promises.lstat(file).catch(() => null)
    if (info && info.isFile() && at - info.mtimeMs > IMAGE_KEEP_MS) await fs.promises.unlink(file).catch(() => {})
  }
}

// 시험용 메모리 전송 — bridge 쪽은 브리지에 넘기고, phone 쪽으로 폰 흉내(보내기 · 받은 것 보기)
export function createMemoryTransport() {
  const toBridge: ((message: unknown) => void)[] = []
  const toPhone: ((message: unknown) => void)[] = []
  const received: Record<string, unknown>[] = []
  let closed = false
  // JSON 으로 한 번 오가게 — 실제 전송처럼 함수 · 공유 객체가 넘어가지 않는다
  const copy = (message: unknown) => JSON.parse(JSON.stringify(message))
  const bridge: Transport = {
    send: (message) => {
      if (closed) return
      const sent = copy(message)
      received.push(sent)
      for (const handler of toPhone) handler(sent)
    },
    onMessage: (handler) => void toBridge.push(handler),
    close: () => void (closed = true),
  }
  const phone = {
    send: (message: unknown) => {
      if (!closed) for (const handler of toBridge) handler(copy(message))
    },
    onMessage: (handler: (message: unknown) => void) => void toPhone.push(handler),
    received,
    get closed() {
      return closed
    },
  }
  return { bridge, phone }
}

export function createMobileBridge(deps: BridgeDeps) {
  const { transport } = deps
  const now = deps.now || Date.now
  const flushMs = deps.flushMs ?? FLUSH_MS
  const liveMs = deps.liveMs ?? LIVE_AFTER_RESIZE_MS
  const wheelSpreadMs = deps.wheelSpreadMs ?? WHEEL_SPREAD_MS
  // pane → 나눠 넣는 중인 휠(units 중 next 부터 아직 안 씀 · start 는 msg 가 온 시각)
  const spreads = new Map<string, { units: string[]; next: number; start: number; offsets: number[]; timer: NodeJS.Timeout | null }>()
  // pane → 그 pane 입력 쓰기 줄(앞 쓰기가 크기 가져가기를 기다리는 동안 뒤 입력이 앞지르지 않게)
  const inputChains = new Map<string, Promise<void>>()
  let liveUntil = 0 // 이 시각까지는 묶지 않는다(resize · 주인 바뀜 뒤)
  // 짧은 묶음은 그 길의 묶음보다 길지 않게 — 직접 길(DIRECT_FLUSH_MS 16)은 늘 그 값 그대로
  const fastFlushMs = Math.min(deps.fastFlushMs ?? FAST_FLUSH_MS, flushMs)
  const fastHoldMs = deps.fastHoldMs ?? FAST_HOLD_MS
  // 쓸기 묶음은 짧은 묶음보다 길지 않게 — 직접 길은 늘 그 길 묶음(16ms) 그대로
  const wheelFlushMs = Math.min(deps.wheelFlushMs ?? WHEEL_FLUSH_MS, fastFlushMs)
  const wheelHoldMs = deps.wheelHoldMs ?? WHEEL_HOLD_MS
  let control: Connection | null = null // 묻기용
  let controlConnecting: Promise<Connection> | null = null
  let stream: Connection | null = null // 흘리기용(attach)
  let streamConnecting: Promise<Connection> | null = null
  const open = new Set<string>() // 폰이 연 pane
  const opening = new Set<string>() // 스냅숏을 기다리는 pane — 그 전 출력은 스냅숏에 이미 들어 있다
  const pending = new Map<string, string>() // pane → 모아 둔 출력
  let flushTimer: NodeJS.Timeout | null = null
  let flushDue = 0 // 걸린 flushTimer 가 도는 시각
  const fastUntil = new Map<string, number>() // pane → 이 시각까지 짧은 묶음(폰 입력 뒤)
  const wheelUntil = new Map<string, number>() // pane → 이 시각까지 쓸기 묶음(폰 휠 · 화살표 입력 뒤)
  let resyncing = false
  let stopped = false
  let stopping = false // stop() 이 시작됐다 — 새 입력은 받지 않고 이미 받은 입력 · 남은 휠만 마저 쓴다
  let sizeTimer: NodeJS.Timeout | null = null
  let lastSizes: string | null = null
  let sizeWatching = false // 크기 보기는 브리지(기기)마다 한 번만 시작 — 첫 state 가 진행 중이거나 실패해도 다시 켜지 않는다
  // 제어 주인(D9) — 이 기기가 알린 pane 크기(열기 · 입력 · pane.size) · 주인 표에서의 이 기기
  const owners = deps.control || createPaneControl()
  const phoneSizes = new Map<string, CellSize>()
  // 아는 pty 크기를 주인 표에 — attach · 크기 보기(state) 답으로(가져갈 때 돌려줄 맥 크기를 데몬에 다시 묻지 않게)
  const learnSizes = (sizes: ReturnType<typeof paneSizes>) => {
    for (const [pane, size] of Object.entries(sizes)) if (size.cols && size.rows) owners.noteSize(pane, { cols: size.cols, rows: size.rows })
  }
  const holder: ControlHolder = { resize: (pane, size) => resizeFor(pane, size), changed: (pane, size) => emitOwner(pane, size) }
  owners.register(holder)

  // 폰 앱이 뒤로 감(setAway) — 연결 · 암호 세션 · 데몬 흘리기는 그대로 두고 폰으로 보내기만 멈춘다
  let away = false
  const held: object[] = [] // 뒤에 있는 동안의 답 · 채팅 알림(채팅은 읽은 자리를 이미 넘겨서 버리면 사라진다)
  const heldParts = new Set<string>() // 뒤에 있는 동안 바뀐 칸
  const released = new Set<string>() // 뒤로 가며 맥 크기로 돌려준 pane — 돌아오면 다시 폰 크기로
  let settling: Promise<void> | null = null // 뒤로 감 · 돌아옴의 크기 되돌리기 · 다시 가져가기 줄
  // 뒤에 있는 동안 — 답과 채팅은 모아 두고 · changed 는 칸만 합치고 · 나머지(출력 · 주인 · 다시 맞추기)는 돌아올 때 새로 보내니 버린다
  function hold(message: object) {
    const { id, event, parts } = message as { id?: unknown; event?: unknown; parts?: string[] }
    if (id !== undefined || (typeof event === 'string' && event.startsWith('chat.'))) held.push(message)
    else if (event === 'changed') for (const part of parts || []) heldParts.add(part)
  }

  const emit = (message: object) => {
    if (stopped) return
    if (away) hold(message)
    else transport.send(message)
  }

  // 채팅 보기 — pane 의 에이전트 · 기록을 찾을 본체(그 작업 공간 본체 · 앞 창 본체 · 팩 본체들). 데몬 목록은 2초 동안 같이 쓴다(연 pane 마다 1초에 한 번 묻는다)
  let paneLookup: { at: number; read: Promise<{ panes: ListedPane[]; state: StateWorkspaces }> } | null = null
  const lookupPanes = () => {
    if (paneLookup && Date.now() - paneLookup.at < 2000) return paneLookup.read
    const read = (async () => {
      const connection = await connectControl()
      const listed = (await connection.call('pane list')) as { panes?: ListedPane[] } | null
      const state = (await connection.call('state').catch(() => null)) as StateWorkspaces
      return { panes: (listed && listed.panes) || [], state }
    })()
    paneLookup = { at: Date.now(), read }
    read.catch(() => (paneLookup = null))
    return read
  }
  const chat = deps.chatDirs
    ? createPaneChat({
        dirs: deps.chatDirs,
        agent: async (pane) => (await lookupPanes()).panes.find((row) => row.id === pane)?.agent ?? null,
        bodies: async (pane) => {
          const { panes, state } = await lookupPanes()
          const row = panes.find((item) => item.id === pane)
          const where = paneWhere(state)
          const own = row && typeof row.workspace_id === 'string' ? where.workspaces.get(row.workspace_id)?.body : null
          return [own, deps.athenaDir(), ...Object.keys(deps.bodyPacks ? deps.bodyPacks() : {})].filter((body): body is string => typeof body === 'string' && body !== '')
        },
        emit: (message) => emit(message),
        thumb: deps.chatThumb ?? null,
      })
    : null

  // 채팅 보기 열기 — 최근 limit 개 + 그 뒤로는 chat.messages · chat.reset 알림. 대화 기록이 없는 pane(일반 셸 등)은 no-chat.
  // photos: true — 내 말에 붙인 사진을 줄여 메시지의 images(장 수) · photos(jpeg) 로 싣는다(이 pane 의 뒤 알림에도). 없으면(옛 앱) 지금처럼 글 끝에 「🖼 그림 N장」
  async function chatOpen(args: Record<string, unknown>) {
    const pane = text(args.pane, 'pane')
    const limit = args.limit === undefined ? CHAT_LIMIT : Number.isInteger(args.limit) && (args.limit as number) >= 1 && (args.limit as number) <= CHAT_LIMIT_MAX ? (args.limit as number) : fail('usage', `limit 는 1~${CHAT_LIMIT_MAX}`)
    const opened = chat ? await chat.open(pane, limit, args.photos === true) : null
    if (!opened) return fail('no-chat', '이 pane 은 채팅 보기가 없어요')
    return { pane, ...opened }
  }

  // 도구 줄 펼치기 — 채팅을 연 pane 의 도구 메시지 id 하나의 명령 · 결과(가림 · 결과는 앞부분만). 채팅을 안 열었으면 no-chat · 그 id 가 도구 줄이 아니거나 대화가 바뀌었으면 no-tool
  async function chatTool(args: Record<string, unknown>) {
    const pane = text(args.pane, 'pane')
    const session = text(args.session, 'session')
    const id = text(args.id, 'id')
    if (!chat || !chat.isOpen(pane)) return fail('no-chat', '이 pane 은 채팅 보기가 없어요')
    const detail = await chat.tool(pane, session, id)
    if (!detail) return fail('no-tool', '이 도구 줄을 찾지 못했어요')
    return { pane, id, ...detail }
  }

  function flush() {
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = null
    // 기기 하나에 묶음 시간(100ms · 입력 직후 50ms · 쓸기 직후 33ms)마다 메시지 하나 — 그사이 나온 pane 들을 한 번에(안쪽 약속 v1)
    if (pending.size) emit({ event: 'pane.data', panes: Object.fromEntries(pending) })
    pending.clear()
  }
  // 그 표에서 pane 이 아직 유지 시간 안인가 — 지난 것은 지운다.
  // 시각은 setTimeout 과 같은 벽시계(Date.now) — deps.now 는 머지 피드 기준 시각이다
  function holding(table: Map<string, number>, pane: string, at: number) {
    const until = table.get(pane)
    if (until === undefined) return false
    if (until > at) return true
    table.delete(pane)
    return false
  }
  // 그 pane 의 묶음 길이 — 쓸기 직후 33ms · 입력 직후 50ms · 그 밖 100ms(직접 길은 모두 그 길 묶음 그대로)
  function paneDelay(pane: string, at: number) {
    if (holding(wheelUntil, pane, at)) return wheelFlushMs
    if (holding(fastUntil, pane, at)) return fastFlushMs
    return flushMs
  }
  // 묶음 창 길이 — 묶인 pane 중 가장 짧은 것
  function windowMs(at: number) {
    let delay = flushMs
    for (const pane of pending.keys()) delay = Math.min(delay, paneDelay(pane, at))
    return delay
  }
  function openWindow(delay: number) {
    flushDue = Date.now() + delay
    flushTimer = setTimeout(flushWindowEnd, delay)
  }
  // 묶음 창 끝 — 그사이 쌓인 것이 있으면 보내고 창을 한 번 더(계속 나오는 동안은 묶음 시간마다 하나) · 없으면 닫아 다음 조각은 바로 보낸다
  function flushWindowEnd() {
    flushTimer = null
    if (!pending.size) return
    const delay = windowMs(Date.now())
    flush()
    openWindow(delay)
  }

  // 출력이 묶음에 들어왔다 — 조용하던 참(묶음 창 없음 — 열기 · 닫기의 flush 뒤 포함)이면 바로 보내고 창을 연다(첫 조각이 늦지 않게).
  // 창이 열려 있으면 입력 직후 pane 일 때만 창 끝을 짧은 묶음으로 당긴다(늦추지는 않는다)
  function scheduleFlush(pane: string) {
    const at = Date.now()
    const delay = paneDelay(pane, at)
    if (!flushTimer) {
      flush()
      openWindow(delay)
      return
    }
    if (flushDue <= at + delay) return
    clearTimeout(flushTimer)
    openWindow(delay)
  }

  async function connectControl(): Promise<Connection> {
    if (control) return control
    if (controlConnecting) return controlConnecting
    controlConnecting = (async () => {
      const own = await daemonClient.peekDaemon({ paths: deps.daemonPaths(), onClose: () => void (control === own ? (control = null) : null) })
      if (!own) return fail('daemon-unavailable', '떠 있는 데몬이 없거나 프로토콜이 달라요')
      control = own
      return own
    })().finally(() => (controlConnecting = null))
    return controlConnecting
  }

  function onStreamEvent(message: Reply & { pane?: string; data?: string }) {
    if (message.event === 'data' && typeof message.pane === 'string') {
      if (away || resyncing || !open.has(message.pane) || opening.has(message.pane)) return
      pending.set(message.pane, (pending.get(message.pane) || '') + String(message.data ?? ''))
      // resize · 주인 바뀜 바로 뒤면 조각마다 바로(다시 그림 전체가 늦지 않게)
      if (Date.now() < liveUntil) {
        flush()
        return
      }
      scheduleFlush(message.pane)
    } else if (message.event === 'exit' && typeof message.pane === 'string') {
      flush()
      open.delete(message.pane)
      phoneSizes.delete(message.pane)
      released.delete(message.pane)
      owners.paneGone(message.pane)
      fastUntil.delete(message.pane)
      wheelUntil.delete(message.pane)
      takeSpread(message.pane)
      emit({ event: 'changed', parts: ['panes'] })
      if (!open.size) closeStream()
    } else if (message.event === 'state') {
      emit({ event: 'changed', parts: ['panes'] })
    } else if (message.event === 'resync') {
      resync().catch(() => {})
    }
    // open-url 은 앱 창 몫이다 — 흘리기용은 본체로 묶지 않아 데몬이 고르지 않는다
  }

  async function connectStream(): Promise<Connection> {
    if (stream) return stream
    if (streamConnecting) return streamConnecting
    streamConnecting = (async () => {
      let own: Connection | null = null
      own = await daemonClient.peekDaemon({
        paths: deps.daemonPaths(),
        onEvent: (message) => {
          if (own && own === stream) onStreamEvent(message as Reply & { pane?: string; data?: string })
        },
        onClose: () => {
          if (own !== stream) return
          stream = null
          // 데몬 쪽에서 끊겼다 — 열린 pane 은 끊김으로 알리고 비운다(폰이 다시 연다)
          if (open.size) emit({ event: 'changed', parts: ['panes'] })
          open.clear()
          opening.clear()
          pending.clear()
          // 폰이 가진 pane 은 맥 크기로(묻기용 연결이 살아 있으면 된다)
          for (const pane of owners.heldBy(holder)) void owners.phoneRelease(holder, pane)
        },
      })
      if (!own) return fail('daemon-unavailable', '떠 있는 데몬이 없거나 프로토콜이 달라요')
      stream = own
      return own
    })().finally(() => (streamConnecting = null))
    return streamConnecting
  }

  function closeStream() {
    const current = stream
    stream = null
    if (current) current.close().catch(() => {})
  }

  // attach — 답을 읽은 그 자리에서(같은 소켓의 뒤 출력보다 먼저) 기다리던 pane 을 풀어 그 뒤 출력부터 받는다
  async function attach(connection: Connection, onReplied: () => void) {
    const result = (await connection.call('attach', {}, (reply) => {
      if (reply.ok) onReplied()
    })) as { snapshots?: Record<string, string>; state?: StatePanes } | null
    const sizes = paneSizes(result && result.state)
    learnSizes(sizes)
    return { snapshots: (result && result.snapshots) || {}, sizes }
  }
  // 폰에 보낼 pane 한 장 — 스냅숏과 그때의 PC 크기(Q8)
  const paneView = (pane: string, view: Awaited<ReturnType<typeof attach>>) => ({ pane, snapshot: view.snapshots[pane] ?? '', cols: view.sizes[pane]?.cols ?? null, rows: view.sizes[pane]?.rows ?? null })
  const ownerView = (pane: string) => {
    const found = owners.ownerOf(pane)
    return { owner: found.owner, mine: found.holder === holder }
  }

  // 주인 알림 — 이 폰이 연 pane 만(스냅숏을 기다리는 중이면 아직) · cols · rows 는 바뀐 pty 크기(모르면 null — 폰은 지금 크기 그대로)
  function emitOwner(pane: string, size: CellSize | null) {
    if (!open.has(pane) || opening.has(pane)) return
    // 크기가 바뀌었으니 뒤따르는 다시 그림은 잠깐 묶지 않는다(맥 → 폰 · 폰 → 맥 · 다른 폰이 가져감 모두 여기를 지난다)
    liveUntil = Date.now() + liveMs
    emit({ event: 'pane.owner', pane, ...ownerView(pane), cols: size ? size.cols : null, rows: size ? size.rows : null })
  }

  // 데몬 resize — 연 pane 이면 흘리기 연결로 보내 답을 읽은 자리에서(같은 소켓의 뒤 출력보다 먼저) 앞 출력을 내보내고 pane.owner.
  // 그래서 폰은 받은 출력을 다 쓴 뒤 크기를 바꾸면 데몬 화면과 같은 지점이다(맥 화면 ctx.resizePane · pane:resized 와 같은 방식)
  async function resizeFor(pane: string, size: CellSize) {
    let told = false
    const tell = () => {
      if (told) return
      told = true
      emitOwner(pane, size)
    }
    const args = { pane, cols: size.cols, rows: size.rows }
    try {
      if (stream && open.has(pane) && !opening.has(pane)) {
        await stream.call('resize', args, () => {
          flush()
          tell()
        })
      } else await (await connectControl()).call('resize', args)
      owners.noteSize(pane, size)
    } finally {
      tell()
    }
  }

  // 지금 pty 크기 — 맥이 주인일 때 가져가면 돌려줄 맥 크기
  async function currentSize(pane: string): Promise<CellSize | null> {
    try {
      const found = paneSizes((await (await connectControl()).call('state')) as StatePanes)[pane]
      return found && found.cols && found.rows ? { cols: found.cols, rows: found.rows } : null
    } catch {
      return null
    }
  }

  // 이 폰이 가져간다 — 맥이 주인이었으면 지금 크기를 돌려줄 크기로(이미 알면 그것)
  async function take(pane: string, size: CellSize, known: CellSize | null = null) {
    phoneSizes.set(pane, size)
    // 돌아오는 중이면 새 스냅숏 · 다시 가져가기가 끝난 뒤에(pane.owner 가 pane.resync 를 앞지르지 않게)
    while (settling && !away) await settling
    await takeNow(pane, size, known)
  }
  async function takeNow(pane: string, size: CellSize, known: CellSize | null = null) {
    const current = !away && owners.ownerOf(pane).owner === 'mac' ? known || owners.sizeOf(pane) || (await currentSize(pane)) : null
    // 폰이 뒤에 있으면 맥 크기를 그대로 둔다 — 돌아오면 가져간다
    if (away) return void released.add(pane)
    await owners.phoneTake(holder, pane, size, current)
  }

  // 뒤로 감 · 돌아옴의 뒷일을 차례대로 — 그사이 또 바뀌었으면 각 일이 away 를 보고 그만둔다
  function settle(work: () => Promise<void>) {
    const run: Promise<void> = (settling || Promise.resolve())
      .then(work)
      .catch((error) => mobileError('[mobile-bridge] 뒤로 감 · 돌아옴 처리 실패', '-', error))
      .finally(() => {
        if (settling === run) settling = null
      })
    settling = run
  }

  async function releaseAll() {
    for (const pane of owners.heldBy(holder)) {
      if (!away) return
      released.add(pane)
      await owners.phoneRelease(holder, pane)
    }
  }

  async function comeBack(resynced: Promise<void>) {
    await resynced
    for (const pane of [...open]) {
      if (away || stopping) return
      const size = phoneSizes.get(pane)
      const retake = released.has(pane) && size && deps.inputAllowed()
      // 되돌리기 전에 돌아왔으면 이미 이 폰 것이다 — 같은 크기는 phoneTake 가 알리지 않으니 여기서 알린다
      const mine = owners.ownerOf(pane).holder === holder
      if (retake) await takeNow(pane, size)
      if (!retake || mine) emitOwner(pane, owners.sizeOf(pane))
      if (!away) released.delete(pane)
    }
    if (away || stopping) return
    released.clear()
    if (chat) chat.pause(false)
  }

  function setAway(next: boolean) {
    if (stopped || stopping || away === next) return
    if (next) {
      flush()
      away = true
      if (chat) chat.pause(true)
      settle(releaseAll)
      return
    }
    away = false
    for (const message of held.splice(0)) emit(message)
    if (heldParts.size) emit({ event: 'changed', parts: [...heldParts] })
    heldParts.clear()
    // 바로 부른다 — 부른 순간부터 새 스냅숏 앞의 출력은 버려져 옛 화면 위에 섞이지 않는다
    const resynced = resync().catch((error) => mobileError('[mobile-bridge] 돌아온 폰 다시 맞추기 실패', '-', error))
    settle(() => comeBack(resynced))
  }

  // 데몬이 못 따라온 폰 연결을 끊었다(8MB) — 다시 attach 해서 열린 pane 마다 새 스냅숏
  async function resync() {
    if (resyncing || !stream) return
    resyncing = true
    pending.clear()
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = null
    try {
      const view = await attach(stream, () => (resyncing = false))
      for (const pane of open) emit({ event: 'pane.resync', ...paneView(pane, view) })
    } finally {
      resyncing = false
    }
  }

  // pane 하나만 다시 맞추기 — 맥 → 폰 출력이 relay 에서 버려졌을 때(msg.dropped). 다시 attach 해 그 pane 스냅숏만 보내고,
  // 답을 읽기 전 출력은 스냅숏에 들어 있으니 버린다(paneOpen 과 같은 opening 표시)
  async function resyncPane(pane: string) {
    if (stopped || !stream || !open.has(pane) || opening.has(pane)) return
    pending.delete(pane)
    opening.add(pane)
    try {
      const view = await attach(stream, () => opening.delete(pane))
      if (open.has(pane)) emit({ event: 'pane.resync', ...paneView(pane, view) })
    } finally {
      opening.delete(pane)
    }
  }

  // size 를 보냈고 입력 허용이 켜져 있으면 답을 보낸 뒤 폰 크기로 가져간다(later) — 스냅숏(지금 크기)이 pane.owner 보다 먼저 가게
  async function paneOpen(pane: string, size: CellSize | null, later: (work: () => Promise<void>) => void) {
    const connection = await connectStream()
    flush()
    opening.add(pane)
    open.add(pane)
    try {
      const view = await attach(connection, () => opening.delete(pane))
      if (!(pane in view.snapshots)) {
        open.delete(pane)
        if (!open.size) closeStream()
        return fail('not_found', `없는 pane: ${pane}`)
      }
      const shown = paneView(pane, view)
      if (size && deps.inputAllowed()) {
        const known = shown.cols && shown.rows ? { cols: shown.cols, rows: shown.rows } : null
        later(() => take(pane, size, known))
      } else if (size) phoneSizes.set(pane, size)
      return { ...shown, ...ownerView(pane) }
    } catch (error) {
      open.delete(pane)
      if (!open.size) closeStream()
      throw error
    } finally {
      opening.delete(pane)
    }
  }

  // 닫기(나가기 · 앱이 뒤로) — 이 폰이 가진 pane 이면 맥 크기로 되돌린다(이 폰에는 알리지 않는다 · 닫았으니)
  async function paneClose(pane: string) {
    flush()
    open.delete(pane)
    phoneSizes.delete(pane)
    released.delete(pane)
    fastUntil.delete(pane)
    wheelUntil.delete(pane)
    await owners.phoneRelease(holder, pane)
    if (!open.size) closeStream()
    return { pane }
  }

  // 폰 화면 크기가 바뀜(돌리기 · 키보드) — 기억하고, 이 폰이 가진 pane 이면 바로 그 크기로. 맥이나 다른 폰이 가졌으면 가져가지 않는다.
  // take: true — 폰에서 그 pane 에 포커스(D9 보완) · 입력 허용이면 바로 가져온다(맥 · 다른 폰이 가졌어도)
  async function paneSize(args: Record<string, unknown>) {
    const pane = text(args.pane, 'pane')
    const size = cellSize(args.cols, args.rows) || fail('usage', 'cols · rows 는 2 이상 정수')
    if (args.take !== undefined && typeof args.take !== 'boolean') fail('usage', 'take 는 true · false')
    phoneSizes.set(pane, size)
    if (deps.inputAllowed() && (args.take === true || owners.ownerOf(pane).holder === holder)) await take(pane, size)
    return { pane, ...ownerView(pane) }
  }

  // 크기 바뀜 보기 — 첫 snapshot 뒤부터 브리지가 멈출 때까지. 처음 본 크기는 기준으로만 삼는다
  async function pollSizes() {
    sizeTimer = null
    if (stopped) return
    try {
      const connection = await connectControl()
      const sizes = paneSizes((await connection.call('state')) as StatePanes)
      learnSizes(sizes)
      const key = sizeKey(sizes)
      if (lastSizes !== null && key !== lastSizes) emit({ event: 'changed', parts: ['panes'] })
      lastSizes = key
    } catch {}
    if (!stopped) sizeTimer = setTimeout(() => void pollSizes(), deps.sizePollMs ?? SIZE_POLL_MS)
  }

  // 작업 목록 — 안 넘긴 부르는 쪽 · 읽다 실패한 것은 빈 값(snapshot 전체를 실패시키지 않는다)
  const workReady = () => emit({ event: 'changed', parts: ['work', 'usage'] })
  const readWork = async (): Promise<MobileWork> => {
    try {
      return deps.work ? await deps.work(workReady) : noMobileWork()
    } catch {
      return noMobileWork()
    }
  }

  // 사용량 — 안 넘긴 부르는 쪽 · 읽다 실패한 것은 빈 값(snapshot 전체를 실패시키지 않는다)
  const readUsage = async (): Promise<MobileUsage> => {
    try {
      return deps.usage ? await deps.usage() : noMobileUsage()
    } catch {
      return noMobileUsage()
    }
  }

  // 맥 배터리 — 안 넘긴 부르는 쪽 · 읽다 실패한 것은 배터리 없는 맥과 같은 null(snapshot 전체를 실패시키지 않는다)
  const readBattery = async (): Promise<MacBattery | null> => {
    try {
      return deps.battery ? await deps.battery() : null
    } catch {
      return null
    }
  }

  // 이름 · 이미지 원천 — 안 넘긴 부르는 쪽 · 읽다 실패한 것은 빈 값(snapshot 전체를 실패시키지 않는다)
  const iconTokens = deps.iconTokens || createIconTokens()
  const noLook = (): LookSource => ({ repos: [], servers: [], packIcons: {} })
  const readLook = async (): Promise<LookSource> => {
    try {
      return deps.look ? await deps.look() : noLook()
    } catch {
      return noLook()
    }
  }
  // 팩 id → 이미지 토큰
  async function packIconTokens(look: LookSource): Promise<Record<string, string | null>> {
    const entries = await Promise.all(Object.entries(look.packIcons).map(async ([id, iconPath]) => [id, await iconTokens.tokenOf(iconPath)] as const))
    return Object.fromEntries(entries)
  }
  // 앞 창 본체를 모르면(athenaDir 를 안 넘긴 옛 부르는 쪽 · 시험) 사이드바도 모른다 — 빈 목록 · 실패해도 snapshot 은 그대로
  async function spacesOf(state: StateWorkspaces, look: LookSource): Promise<MacSpace[]> {
    try {
      const athenaDir = typeof deps.athenaDir === 'function' ? deps.athenaDir() : null
      if (!athenaDir) return []
      const [repos, athenaIcon] = await Promise.all([
        Promise.all(look.repos.map(async (repo) => ({ name: repo.name, displayName: repo.displayName, icon: await iconTokens.tokenOf(repo.iconPath) }))),
        iconTokens.tokenOf(ATHENA_LOGO),
      ])
      return macSpaces(state, athenaDir, repos, look.servers, athenaIcon)
    } catch (error) {
      mobileError('[mobile-bridge] 스페이스 목록 실패', 'snapshot', error)
      return []
    }
  }
  const withIcons = (packs: PackView['packs'], icons: Record<string, string | null>): PackRow[] => packs.map((pack) => ({ ...pack, icon: icons[pack.id] ?? null }))

  // 이미지 하나 — snapshot · pack.list 가 내준 토큰만. 모르는 토큰 · 지워졌거나 바뀐 파일은 null(오류 아님 — 폰은 색 점 그대로)
  async function lookIcon(args: Record<string, unknown>) {
    const token = text(args.token, 'token')
    return iconTokens.read(token)
  }

  async function snapshot() {
    const connection = await connectControl()
    const listed = (await connection.call('pane list')) as { panes?: ListedPane[] } | null
    // 범위 없는 state — 작업 공간마다 본체(body)가 실려 pane 이 어느 팩 것인지 안다(못 읽으면 workspace · pack 만 null)
    const state = (await connection.call('state').catch(() => null)) as StateWorkspaces
    // 사용량은 작업 목록 다음 — 작업 목록이 현황판을 띄우니 처음 snapshot 에서도 떠 있는 현황판을 읽는다
    const workThenUsage = readWork().then(async (work) => ({ work, usage: await readUsage() }))
    const [requests, servers, events, { work, usage }, look, battery] = await Promise.all([deps.requests(), deps.servers(), deps.events(), workThenUsage, readLook(), readBattery()])
    if (!sizeWatching) {
      sizeWatching = true
      void pollSizes()
    }
    const panes = livePanes((listed && listed.panes) || [], paneWhere(state, deps.bodyPacks ? deps.bodyPacks() : {}))
    const merges = weekMerges(events, now(), deps.gitMerges ? deps.gitMerges.peek(() => emit({ event: 'changed', parts: ['merges'] })) : [])
    const details = deps.mergeDetails ? deps.mergeDetails.peek(merges, () => emit({ event: 'changed', parts: ['merges'] })) : merges.map(() => null)
    const feed = mergeFeed(merges, details, now(), deps.gitMerges ? deps.gitMerges.bases() : {})
    const [spaces, icons] = await Promise.all([spacesOf(state, look), packIconTokens(look)])
    return {
      ...withoutDecisionRows(typeof deps.athenaDir === 'function' ? deps.athenaDir() : null, requests, work),
      usage,
      battery,
      panes,
      spaces,
      otherPacks: otherPackCounts(panes, deps.packs(), icons),
      merges: feed.merges,
      todayTop: feed.todayTop,
      servers,
      mac: { name: deps.mac ? deps.mac().name : null },
      devices: deps.devices ? deps.devices() : [],
    }
  }

  // 서버 하나 — 지금 읽기(상세 칸 포함) · 7일 이력 · sar. 마지막 배포는 맥 · 서버 어디에도 원천이 없어 null
  async function serverDetail(args: Record<string, unknown>) {
    const name = text(args.name, 'name')
    const found = deps.serverDetail ? await deps.serverDetail(name) : null
    if (!found) return fail('not_found', `없는 서버: ${name}`)
    return { ...(found as object), lastDeploy: null }
  }

  // 계획서 하나 — 작업 탭 줄(snapshot.work 의 id)을 눌렀을 때. id 는 plans/…md 만 · '..' 는 막는다(맥 work.mts workDetail 과 같은 검사)
  async function planDetail(args: Record<string, unknown>) {
    const id = text(args.id, 'id')
    if (!PLAN_ID.test(id) || id.split('/').includes('..')) fail('bad_id', '계획서 id 가 아니에요')
    const found = deps.planDetail ? await deps.planDetail(id) : null
    if (!found) return fail('not_found', '계획서를 읽지 못했어요')
    // templateLines 는 폰이 진행 칸을 거를 때 쓰는 코어 목록 — 맥이 실어 줘 폰에 복사본을 두지 않는다(없으면 빈 목록)
    const templateLines = Array.isArray(found.templateLines) ? found.templateLines.filter((line): line is string => typeof line === 'string') : []
    return { id, text: found.text, why: found.why, decided: found.decided, progress: found.progress, validation: found.validation, results: found.results, next: found.next, blocked: found.blocked, templateLines }
  }

  // 멈춘 일 고르기 — {choices:[{id, choice:"close"|"resume"|"keep"}]} → {ok, results:[{id, ok, error?}]}. 계획서를 닫는 원격 쓰기라 "폰 입력 허용" 이 켜져 있어야 한다.
  // 모양이 하나라도 틀리면 아무것도 보내지 않는다(work-model staleChoices) · 바뀐 [작업] 은 맥 workWatch 가 알린다
  async function planStale(args: Record<string, unknown>) {
    requireInput()
    const choices = staleChoices(args.choices)
    if (!choices) return fail('usage', 'choices 는 [{id: plans/…md, choice: close|resume|keep}] 여야 해요')
    if (!deps.staleApply) return fail('failed', '현황판에 보내지 못했어요')
    const reply = await deps.staleApply(choices)
    if (!reply.results) return fail('failed', `현황판이 받지 않았어요(${reply.error || '?'})`)
    return { ok: reply.ok, results: reply.results }
  }

  // 머지 하나 — 머지 줄(snapshot.merges)을 눌렀을 때. 열쇠는 그 줄의 repo + pr(PR 머지) 또는 repo + sha(바로 머지 · 줄의 merged).
  // 파일 · 커밋 · url 을 못 읽으면 그 칸만 null(흐름은 사건 기록에서 그대로) — 흐름 사건이 없으면 빈 목록
  async function mergeDetail(args: Record<string, unknown>) {
    const repo = text(args.repo, 'repo')
    const pr = args.pr === undefined || args.pr === null ? null : prArg(args.pr)
    const sha = pr !== null ? null : typeof args.sha === 'string' ? args.sha : fail('usage', 'pr 또는 sha 가 필요해요')
    const merge = { repo, pr, direct: pr === null, merged: sha } as unknown as MergeRow
    if (!mergeKey(merge)) fail('usage', '머지 열쇠가 아니에요')
    const [full, events] = await Promise.all([deps.mergeDetails ? deps.mergeDetails.full(merge) : Promise.resolve(null), Promise.resolve(deps.events()).catch(() => [] as EventRow[])])
    return { repo, pr, sha, url: full ? full.url : null, commits: full ? full.commits : null, files: full ? full.files : null, flow: mergeFlow(events, { repo, pr, sha }) }
  }

  const requireInput = () => {
    if (!deps.inputAllowed()) fail('input-off', '폰 입력 허용이 꺼져 있어요')
  }
  // 폰은 PR 번호를 글자로 들고 있기도 한다("12") — 사건과 같이 prOf 로 맞춘다
  const prArg = (value: unknown): number => {
    const number = prOf(value)
    return Number.isInteger(number) && (number as number) > 0 ? (number as number) : fail('usage', 'pr 는 양의 정수')
  }
  const text = (value: unknown, name: string): string => (typeof value === 'string' && value ? value : fail('usage', `${name} 가 필요해요`))

  const sentSize = (args: Record<string, unknown>) =>
    args.cols !== undefined || args.rows !== undefined ? cellSize(args.cols, args.rows) || fail('usage', 'cols · rows 는 2 이상 정수') : null

  async function paneInput(args: Record<string, unknown>) {
    requireInput()
    const pane = text(args.pane, 'pane')
    const data = text(args.data, 'data')
    // 이 입력에 대한 출력(쓸기 다시 그림 · 글자 되울림)은 짧은 묶음으로 — 입력을 넣기 전에 걸어 둔다(출력이 답보다 먼저 올 수 있다)
    fastUntil.set(pane, Date.now() + fastHoldMs)
    // 쓸기(휠 · 화살표만)면 더 짧게 — 글자 · 엔터 같은 다른 입력은 짧은 묶음 그대로
    if (isWheelInput(data)) wheelUntil.set(pane, Date.now() + wheelHoldMs)
    // 입력 전에 원래 묶음으로 기다리던 그 pane 출력도 앞당긴다(입력 뒤 새 출력이 없어도)
    if (pending.has(pane)) scheduleFlush(pane)
    const sent = sentSize(args)
    // 휠 · 화살표 반복 묶음이면 첫 번만 지금 쓰고 나머지는 다음 msg 가 올 간격 안에 고르게(splitWheel) — 다른 입력은 그대로 한 번에
    const units = splitWheel(data)
    const arrived = Date.now()
    await inOrder(pane, async () => {
      await writeNow(pane, units ? (units[0] ?? data) : data, sent)
      if (units) startSpread(pane, units, arrived)
    })
    // 내용은 적지 않는다(비밀값이 섞일 수 있다) — 누가 · 어느 pane · 크기만
    deps.logEvent('mobile.input', { by: 'mobile', pane, bytes: Buffer.byteLength(data) })
    return null
  }

  // 새 pane — 고른 작업 공간(snapshot.spaces[].workspace)에 빈 셸 탭 하나. 맥 ＋ 와 같은 길(deps.newTab)이라 맥 화면에도 그 탭이 앞에 선다.
  // 크기는 받지 않는다 — 맥 탭 크기로 만들고 폰은 답의 pane 을 pane.open(cols · rows)으로 열어 가져간다.
  // 데몬 tab new 는 없는 작업 공간 id 면 홈 폴더로 새 작업 공간을 만드니 id 를 먼저 찾는다 — pane 이 없는 레포 줄(작업 공간 없음)은 no-workspace
  async function paneCreate(args: Record<string, unknown>) {
    requireInput()
    const workspace = text(args.workspace, 'workspace')
    const athenaDir = typeof deps.athenaDir === 'function' ? deps.athenaDir() : null
    if (!deps.newTab || !athenaDir) return fail('no-window', '맥에 열린 팩 창이 없어요')
    const state = (await (await connectControl()).call('state')) as StateWorkspaces
    const id = spaceWorkspaceId(state, athenaDir, workspace)
    if (!id) {
      const look = await readLook()
      if (look.repos.some((repo) => repo.name === workspace)) return fail('no-workspace', `작업 공간이 아직 없는 레포예요: ${workspace}`)
      return fail('not_found', `없는 작업 공간: ${workspace}`)
    }
    const made = await deps.newTab(athenaDir, id)
    if (!made || typeof made.pane !== 'string' || !made.pane) {
      // 데몬 · 창 오류 원문은 맥 로그에만(경로가 섞일 수 있다)
      mobileError('[mobile-bridge] 새 pane 을 만들지 못했어요', workspace, made && made.error)
      return fail('failed', 'pane 을 만들지 못했어요')
    }
    const pane = made.pane
    // 누가 · 어느 작업 공간 · 새 pane 만
    deps.logEvent('mobile.pane-create', { by: 'mobile', workspace, pane })
    emit({ event: 'changed', parts: ['panes'] })
    return { pane, workspace }
  }

  // 폰 이미지 — 저장한 경로를 pane 입력에 넣는다(엔터 없음). 입력과 같이 폰 크기로 가져간다.
  // paste: true 면 붙여넣기 표시(\x1b[200~ … \x1b[201~)로 감싼다 — Claude Code 는 붙여넣은 그림 경로만 첨부([Image #N])로 바꾼다(그냥 친 글자는 경로 글자 그대로 · 2026-11-12 실측).
  // pane 프로그램이 붙여넣기 모드(DECSET 2004)를 켰는지는 폰 xterm 이 안다(데몬 스냅숏이 모드를 싣는다) — 모드가 꺼진 pane 에 감싸면 표시 글자가 그대로 들어가니 폰이 정한다. 없으면 경로 + 공백
  async function paneImage(args: Record<string, unknown>) {
    requireInput()
    const pane = text(args.pane, 'pane')
    const sent = sentSize(args)
    if (args.paste !== undefined && typeof args.paste !== 'boolean') fail('usage', 'paste 는 true · false')
    const bytes = decodeImage(args.data)
    const type = imageType(bytes) || fail('unsupported-type', '이미지는 png · jpeg · gif · webp 만 받아요')
    // 없는 pane 에 파일만 남기지 않게 — 먼저 pane 이 있는지 본다
    const listed = (await (await connectControl()).call('pane list')) as { panes?: ListedPane[] } | null
    if (!((listed && listed.panes) || []).some((row) => row && row.id === pane)) fail('not_found', `없는 pane: ${pane}`)
    const file = await saveImage(deps.imageDir ? deps.imageDir() : defaultImageDir(), bytes, type, now())
    await writeInput(pane, args.paste === true ? `\x1b[200~${file}\x1b[201~` : `${file} `, sent)
    // 내용 · 경로는 적지 않는다 — 누가 · 어느 pane · 크기 · 형식만
    deps.logEvent('mobile.image', { by: 'mobile', pane, bytes: bytes.length, type })
    return { path: file, type, bytes: bytes.length }
  }

  const writeInput = (pane: string, data: string, sent: CellSize | null) => inOrder(pane, () => writeNow(pane, data, sent))

  // 같은 pane 입력은 온 차례대로 — 앞 쓰기가 실패해도 다음은 쓴다
  function inOrder(pane: string, work: () => Promise<void>): Promise<void> {
    if (stopping) return Promise.reject(new BridgeError('stopped', '연결을 닫는 중이에요'))
    const run = (inputChains.get(pane) || Promise.resolve()).then(work)
    const tail = run.catch(() => {})
    inputChains.set(pane, tail)
    void tail.then(() => {
      if (inputChains.get(pane) === tail) inputChains.delete(pane)
    })
    return run
  }

  // 나머지 휠을 msg 가 온 시각부터 간격 안에 고르게 — 늦게 시작했으면 지난 몫은 바로
  function startSpread(pane: string, units: string[], start: number) {
    if (units.length < 2 || stopped) return
    spreads.set(pane, { units, next: 1, start, offsets: spreadOffsets(units.length, wheelSpreadMs), timer: null })
    scheduleSpread(pane)
  }
  function scheduleSpread(pane: string) {
    const spread = spreads.get(pane)
    if (!spread) return
    const offset = spread.offsets[spread.next] ?? 0
    spread.timer = setTimeout(() => spreadStep(pane), Math.max(0, spread.start + offset - Date.now()))
  }
  function spreadStep(pane: string) {
    const spread = spreads.get(pane)
    if (!spread) return
    spread.timer = null
    const unit = spread.units[spread.next] ?? ''
    spread.next += 1
    if (spread.next >= spread.units.length) spreads.delete(pane)
    else scheduleSpread(pane)
    // 크기 · 주인은 첫 번에 이미 맞췄다 — 키 그대로
    void connectControl()
      .then((connection) => connection.call('input', { pane, data: unit }))
      .catch((error) => mobileError('[mobile-bridge] 휠 나눠 넣기 실패', pane, error))
  }
  // 아직 안 쓴 휠을 거둔다 — 다른 입력 앞에서는 바로 다 쓰고(순서 그대로) · pane 이 끝났으면 버린다
  function takeSpread(pane: string): string {
    const spread = spreads.get(pane)
    if (!spread) return ''
    if (spread.timer) clearTimeout(spread.timer)
    spreads.delete(pane)
    return spread.units.slice(spread.next).join('')
  }

  async function writeNow(pane: string, data: string, sent: CellSize | null) {
    const connection = await connectControl()
    // 나눠 넣던 휠이 남았으면 이 입력보다 먼저 다 쓴다
    const rest = takeSpread(pane)
    if (rest) await connection.call('input', { pane, data: rest })
    // 사람이 친 입력이면 폰 크기로 가져간 뒤 넣는다(터미널 자동 답은 주인을 바꾸지 않는다) — 크기를 모르면(열 때 · 입력 때 안 보냄) 가져가지 않는다
    const size = sent || phoneSizes.get(pane) || null
    if (size && !isTerminalReply(data)) await take(pane, size)
    else if (sent) phoneSizes.set(pane, sent)
    // 키 그대로(D2) — 붙여넣기 · 줄바꿈도 바꾸지 않는다
    await connection.call('input', { pane, data })
  }

  async function requestAnswer(args: Record<string, unknown>) {
    requireInput()
    const id = text(args.id, 'id')
    // 권한 요청(Claude 허락 · Codex 승인)도 위 requireInput 을 지난 뒤에만 — 입력 허용이 꺼져 있으면 input-off
    const approval = codexApprovalOf(await deps.requests(), id)
    if (approval) return approveCodex(id, approval, args)
    const choice = typeof args.choice === 'string' ? args.choice : ''
    const answerText = typeof args.text === 'string' ? args.text : ''
    if (!choice.trim() && !answerText.trim()) fail('usage', 'choice 또는 text 가 필요해요')
    // 본 rev 가 꼭 있어야 한다 — 없으면 앱 answerRevChanged 검사를 건너뛰어 그사이 바뀐 요청에 답이 붙는다
    if (!Number.isInteger(args.rev)) fail('usage', 'rev 가 필요해요')
    const answer: RequestAnswer = { choice, text: answerText, rev: args.rev as number }
    const result = await deps.answerRequest(id, answer)
    if (!result.ok) fail(result.error || 'failed', '답을 적지 못했어요')
    return result
  }

  // Codex 승인 — choice 는 승인 선택지의 key(snapshot requests[].codexApproval.choices[].key) · generation 은 본 그대로
  async function approveCodex(id: string, approval: CodexApprovalView, args: Record<string, unknown>) {
    const generation = text(args.generation, 'generation')
    const index = approval.choices.findIndex((choice) => choice.key === args.choice)
    if (index < 0) fail('usage', 'choice 는 승인 선택지 key 여야 해요')
    const result = await deps.approveRequest(id, generation, index)
    if (!result.ok) fail(errorCode(result.error, 'conflict'), '승인을 넣지 못했어요')
    // 명령 · 경로는 적지 않는다 — 누가 · 어느 pane · 고른 key 만
    deps.logEvent('mobile.approve', { by: 'mobile', pane: approval.pane, choice: approval.choices[index]?.key ?? null })
    return { ok: true }
  }

  // 결정 시트 — 결정 요청이 열려 있고 남은 결정이 있는 계획서마다 결정(제목 · 설명 · 택1/복수 · 필수 · 선택지 · 확정값)
  async function decisionList() {
    const requests = await deps.requests()
    const dir = deps.athenaDir()
    const plans = dir ? openDecisionPlans(dir, requests) : []
    return {
      plans: plans.map(({ plan, data }) => ({
        plan,
        title: data.title,
        hasPane: Boolean(deps.leadPaneOf(plan)),
        decisions: data.decisions.map(({ id, title, desc, type, required, options, decided }) => ({ id, title, desc, type, required, options, decided })),
      })),
    }
  }

  async function decisionAnswer(args: Record<string, unknown>) {
    requireInput()
    const plan = text(args.plan, 'plan')
    if (!PLAN_ID.test(plan) || plan.split('/').includes('..')) fail('usage', 'plan 은 plans/…md 여야 해요')
    if (!Array.isArray(args.decisions) || !args.decisions.every((entry) => typeof entry === 'string')) fail('usage', 'decisions 는 결정 id 목록이어야 해요')
    // 글을 폰이 만들어 보내거나(text) · 고른 값만 보내면 맥이 콘솔과 같은 글을 만든다(picks)
    const prompt = args.picks !== undefined ? promptFromPicks(plan, args.decisions as string[], args.picks) : text(args.text, 'text')
    const pane = deps.leadPaneOf(plan)
    if (!pane) return fail('no-pane', '결정을 보낼 pane 이 없어요')
    const reply = await deps.postDecision({ pane, plan, decisions: args.decisions as string[], text: prompt, by: 'mobile' })
    const body = (reply.body && typeof reply.body === 'object' ? reply.body : {}) as { stale?: unknown; queued?: unknown }
    if (reply.status === 409 && body.stale) fail('stale', '계획서 결정이 그사이 바뀌었어요')
    if (reply.status !== 200) fail('failed', `현황판이 받지 않았어요(${reply.status})`)
    return { ok: true, queued: body.queued === true }
  }

  function promptFromPicks(plan: string, seen: string[], picks: unknown): string {
    if (!picks || typeof picks !== 'object' || Array.isArray(picks)) return fail('usage', 'picks 는 {결정 id: 선택지} 여야 해요')
    const dir = deps.athenaDir()
    const data = dir ? readPlanData(dir, plan) : null
    if (!data) return fail('not_found', '결정을 읽지 못했어요')
    // 폰이 본 결정 id 와 지금 결정이 다르면 현황판처럼 stale(같은 글을 만들 수 없다)
    const now = data.decisions.map((decision) => decision.id)
    if (new Set(seen).size !== now.length || now.some((id) => !seen.includes(id))) return fail('stale', '계획서 결정이 그사이 바뀌었어요')
    return decisionPrompt(data, picks as Record<string, unknown>)
  }

  // ── 팩 탭 ──
  async function packList() {
    const view = deps.packs()
    const [settings, icons] = await Promise.all([deps.repoSettings(), readLook().then(packIconTokens)])
    // repos 는 ⚙ 설정 팝업과 같은 줄(main 직접 레포 빠짐) · 읽지 못하면 null · packs[].icon 은 이미지 토큰
    return { current: view.current, packs: withIcons(view.packs, icons), repos: settings.ok ? settings.repos : null }
  }

  async function repoSet(args: Record<string, unknown>) {
    requireInput()
    const repo = text(args.repo, 'repo')
    if (!/^[\w.-]+$/.test(repo)) fail('usage', 'repo 이름이 맞지 않아요')
    const changes: RepoChanges = { auto: null, review: null, merge: null }
    if (args.auto !== undefined) changes.auto = args.auto === 'on' || args.auto === 'direct' ? args.auto : fail('usage', 'auto 는 on · direct')
    if (args.review !== undefined) changes.review = typeof args.review === 'boolean' ? args.review : fail('usage', 'review 는 true · false')
    if (args.merge !== undefined) changes.merge = args.merge === 'auto' || args.merge === 'confirm' || args.merge === 'manual' ? args.merge : fail('usage', 'merge 는 auto · confirm · manual')
    if (changes.auto === null && changes.review === null && changes.merge === null) fail('usage', '바꿀 값이 없어요')
    const before = await deps.repoSettings()
    if (!before.ok) fail('unreadable', '레포 설정을 읽지 못했어요')
    if (!before.repos.some((row) => repoName(row) === repo)) fail('not_found', `설정할 수 없는 레포: ${repo}`)
    const result = await deps.setRepo(repo, changes)
    if (result.ok !== true) fail(errorCode(result.error, 'failed'), '설정을 바꾸지 못했어요')
    deps.logEvent('mobile.repo-set', { by: 'mobile', repo, auto: changes.auto, review: changes.review, merge: changes.merge })
    const after = await deps.repoSettings()
    return { repo: (after.ok && after.repos.find((row) => repoName(row) === repo)) || null }
  }

  async function packOpen(args: Record<string, unknown>) {
    requireInput()
    const id = text(args.id, 'id')
    if (!deps.packs().packs.some((pack) => pack.id === id)) fail('not_found', `없는 팩: ${id}`)
    const result = await deps.openPack(id)
    if (result.ok !== true) fail(errorCode(result.error, 'failed'), '팩을 바꾸지 못했어요')
    deps.logEvent('mobile.pack-open', { by: 'mobile', pack: id })
    // 팩이 바뀌면 요청 · 머지 · 서버 · 결정 · 팩 칸이 모두 그 팩 것으로(pane 은 데몬 전체라 그대로)
    if (result.same !== true) emit({ event: 'changed', parts: ['requests', 'merges', 'servers', 'decisions', 'packs'] })
    return { id, switched: result.switched === true }
  }

  async function dispatch(op: unknown, args: Record<string, unknown>, later: (work: () => Promise<void>) => void): Promise<unknown> {
    switch (op) {
      case 'snapshot':
        return snapshot()
      case 'pane.open':
        return paneOpen(text(args.pane, 'pane'), sentSize(args), later)
      case 'pane.size':
        return paneSize(args)
      case 'pane.close':
        return paneClose(text(args.pane, 'pane'))
      case 'pane.input':
        return paneInput(args)
      case 'pane.image':
        return paneImage(args)
      case 'pane.create':
        return paneCreate(args)
      case 'request.answer':
        return requestAnswer(args)
      case 'decision.list':
        return decisionList()
      case 'decision.answer':
        return decisionAnswer(args)
      case 'pack.list':
        return packList()
      case 'repo.set':
        return repoSet(args)
      case 'pack.open':
        return packOpen(args)
      case 'server.detail':
        return serverDetail(args)
      case 'plan.detail':
        return planDetail(args)
      case 'plan.stale':
        return planStale(args)
      case 'merge.detail':
        return mergeDetail(args)
      case 'look.icon':
        return lookIcon(args)
      case 'chat.open':
        return chatOpen(args)
      case 'chat.tool':
        return chatTool(args)
      case 'chat.close': {
        const pane = text(args.pane, 'pane')
        if (chat) chat.close(pane)
        return { pane }
      }
      case 'push.key':
        // 알림 내용 암호화(athena-push v1)에 쓸 폰 푸시 공개 열쇠 — X25519 raw 32B 를 base64 로
        if (!deps.pushKey || !deps.pushKey(args.publicKey)) fail('usage', 'publicKey 가 필요해요')
        return {}
      default:
        return fail('usage', `모르는 요청: ${String(op)}`)
    }
  }

  async function handle(message: unknown) {
    if (stopped || !message || typeof message !== 'object') return
    const { id, op, args } = message as { id?: unknown; op?: unknown; args?: unknown }
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
    const afterReply: (() => Promise<void>)[] = []
    try {
      const result = await dispatch(op, safeArgs, (work) => void afterReply.push(work))
      if (id !== undefined) emit({ id, ok: true, result: result ?? null })
      for (const work of afterReply) await work().catch((error) => mobileError('[mobile-bridge] 답 뒤 처리 실패', String(op), error))
    } catch (caught) {
      // 브리지가 정한 오류만 그대로 — 그 밖(데몬 · 파일 · 코어)의 원문은 경로 등이 섞일 수 있어 맥 로그에만 남기고 폰에는 고정 문구
      if (caught instanceof BridgeError) {
        if (id !== undefined) emit({ id, ok: false, error: { code: caught.code, message: caught.message } })
        return
      }
      mobileError('[mobile-bridge] 요청 처리 실패', String(op), caught)
      if (id !== undefined) emit({ id, ok: false, error: { code: 'internal', message: '맥에서 처리하지 못했어요' } })
    }
  }

  transport.onMessage((message) => void handle(message))

  return {
    // 맥 쪽에서 바뀐 칸을 알린다(요청 → ['requests', 'work'] · 작업 목록 → ['work'] — mobile-dev workWatch · 사용량 → ['usage'] — usageWatch · 배터리 → ['battery'] — batteryWatch) — 폰은 다시 snapshot 한다
    changed(parts: string[]) {
      emit({ event: 'changed', parts })
    },
    openPanes: () => [...open],
    resyncPane,
    setAway,
    async stop() {
      if (stopped || stopping) return
      stopping = true
      flush()
      // 이미 받은 입력의 쓰기(크기 가져가기 · 첫 휠 뒤 나머지 등록)가 끝나기를 기다린다 — 그사이 등록된 휠도 아래에서 마저 쓴다
      while (inputChains.size) await Promise.all([...inputChains.values()])
      while (settling) await settling
      // 나눠 넣던 휠은 끊기기 전에 마저 쓴다(받은 입력은 다 넣는다)
      for (const pane of [...spreads.keys()]) {
        const rest = takeSpread(pane)
        if (rest && control) await control.call('input', { pane, data: rest }).catch((error: unknown) => mobileError('[mobile-bridge] 휠 나눠 넣기 실패', pane, error))
      }
      // 연결이 끊겼다 — 이 폰이 가진 pane 은 맥 크기로(맥 알림 없음 · 이 폰에는 보내지 않는다)
      open.clear()
      for (const pane of owners.heldBy(holder)) await owners.phoneRelease(holder, pane)
      owners.unregister(holder)
      stopped = true
      if (chat) chat.stop()
      if (sizeTimer) clearTimeout(sizeTimer)
      sizeTimer = null
      open.clear()
      const closing = [control, stream].filter((connection): connection is Connection => Boolean(connection)).map((connection) => connection.close())
      control = null
      stream = null
      await Promise.all(closing)
      transport.close()
    },
  }
}
