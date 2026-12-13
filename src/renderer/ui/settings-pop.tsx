// ⚙ 설정 팝업 몸통(settings-pop-body) — 이 창 팩의 레포별 PR 자동 리뷰 · 머지 + 앱 업데이트 줄
// 첫 React 화면(PR-R4). 팝업 껍데기(열기 · 닫기 · 머리줄 팩 이름 · Esc · 바깥 누르기)는 바닐라 work.ts, 몸통만 여기서 그린다
// 읽기는 main 이 pack.json 을 바로, 바꾸기는 코어 pack set-auto-merge. 바꿀 때마다 pack.json 을 다시 읽어 그린다(파일이 정본)
import { useCallback, useEffect, useRef, useState } from 'react'
import { createStore, mountIsland, showToast, useSay, useStore } from './bridge.ts'
import type { Say } from './bridge.ts'

// 앱 업데이트 상태 — main 이 보내는 값(onAppUpdate)을 바닐라가 넣는다. failure 는 방금 누른 [업데이트] 가 못 한 까닭(다음 상태가 오면 지운다)
// 좌측 하단 팝업(app-update-corner.tsx)도 이 값 · runAppUpdate · updateNote 를 같이 쓴다
export const appUpdateStore = createStore<{ status: AppUpdateView | null; failure: string | null }>({ status: null, failure: null })

export function setAppUpdate(next: AppUpdateView | null): void {
  appUpdateStore.set({ status: next, failure: null })
}

let unmount: (() => void) | null = null

// 팝업이 열릴 때 — 열 때마다 새로 그린다(읽는 중부터)
export function open(container: HTMLElement): void {
  close()
  unmount = mountIsland(container, <SettingsBody container={container} />)
  void studio.checkAppUpdate() // 상태는 onAppUpdate 로 온다
}

export function close(): void {
  if (!unmount) return
  unmount()
  unmount = null
}

type MergeValues = { auto?: AutoFlow; review?: boolean; merge?: MergeMode }

// rows: null — 읽는 중 · false — pack.json 을 못 읽음
type Rows = MergeRepo[] | null | false

function SettingsBody({ container }: { container: HTMLElement }) {
  const say = useSay()
  const [rows, setRows] = useState<Rows>(null)
  const [focusKey, setFocusKey] = useState<{ key: string | undefined } | null>(null)
  const saving = useRef(false)
  const alive = useRef(true)

  // 다시 읽어 그리고, 누르던 스위치에 포커스를 돌려준다(처음 열 때는 첫 버튼)
  const load = useCallback(async (key?: string) => {
    const result = await studio.mergeSettings()
    if (!alive.current) return // 그사이 팝업이 닫혔다
    setRows(result && result.ok ? result.repos : false)
    setFocusKey({ key })
  }, [])

  useEffect(() => {
    alive.current = true
    void load()
    return () => {
      alive.current = false
    }
  }, [load])

  useEffect(() => {
    if (!focusKey) return
    const target = [...container.querySelectorAll('button')].find((node) => !focusKey.key || node.dataset.key === focusKey.key)
    if (target) target.focus({ preventScroll: true })
  }, [focusKey, container])

  const save = async (repo: MergeRepo, values: MergeValues, key: string) => {
    if (saving.current) return
    saving.current = true
    const result = await studio.setAutoMerge(repo.name, values)
    saving.current = false
    if (!result || !result.ok) showToast(say('settings.saveFailed', { message: (result && result.text) || '' }))
    await load(key)
  }

  return (
    <>
      <MergeSection rows={rows} say={say} save={save} />
      <AppUpdate say={say} />
    </>
  )
}

type SaveMerge = (repo: MergeRepo, values: MergeValues, key: string) => void

function MergeSection({ rows, say, save }: { rows: Rows; say: Say; save: SaveMerge }) {
  if (rows === null) return <p className="work-empty">{say('work.loading')}</p>
  if (rows === false) return <p className="work-empty">{say('settings.unreadable')}</p>
  if (!rows.length) return <p className="work-empty">{say('settings.empty')}</p>
  return (
    <>
      {rows.map((repo) => <RepoSection key={repo.name} repo={repo} say={say} save={save} />)}
    </>
  )
}

// PR 끔 안내 — 머지 설정마다 다르다(자동 = 바로 · 확인 후 · 직접 = 브랜치까지만)
const PR_OFF_NOTES: Record<MergeMode, string> = { auto: 'settings.prOffAuto', confirm: 'settings.prOffConfirm', manual: 'settings.prOffManual' }

const MERGE_MODES: { mode: MergeMode; label: string }[] = [
  { mode: 'manual', label: 'settings.mergeManual' },
  { mode: 'confirm', label: 'settings.mergeConfirm' },
  { mode: 'auto', label: 'settings.mergeAuto' },
]

// 레포 묶음 — 자동 PR · 자동 리뷰 · 머지 3가지.
// 흐름은 셋: 자동 PR(pr) · PR 끔(direct — PR · 리뷰 없이 prBase 에 바로 머지, 머지 설정은 그대로) · 자동 흐름 없음(none — autoMerge 키 없음).
// PR 이 아니면 리뷰는 꺼진 채 고를 수 없다(저장된 값은 두고 표시만 끔). 자동 흐름 없음이면 머지도 고를 수 없다(직접)
// 레포 칸은 기본 접힘 — 이름 줄을 누르면 펴고 접는다. 펼친 레포 이름은 localStorage 에 두어 창을 다시 열어도 그대로
const OPEN_REPOS_KEY = 'studio.settingsOpenRepos'

function readOpenRepos(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_REPOS_KEY) || '[]')
    return Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string') : []
  } catch {
    return []
  }
}

function rememberOpen(name: string, open: boolean): void {
  const others = readOpenRepos().filter((saved) => saved !== name)
  localStorage.setItem(OPEN_REPOS_KEY, JSON.stringify(open ? [...others, name] : others))
}

// 접힌 줄 요약 — 켜진 것만(자동 PR · 자동 리뷰) + 머지 모드
function repoSummary(say: Say, flow: 'pr' | 'direct' | 'none', review: boolean, merge: MergeMode): string {
  const parts: string[] = []
  if (flow === 'pr') parts.push(say('settings.autoPr'))
  if (review) parts.push(say('settings.autoReview'))
  const mergeLabel = MERGE_MODES.find((item) => item.mode === merge)?.label || 'settings.mergeManual'
  parts.push(`${say('settings.merge')} ${say(mergeLabel)}`)
  return parts.join(' · ')
}

function RepoSection({ repo, say, save }: { repo: MergeRepo; say: Say; save: SaveMerge }) {
  const [open, setOpen] = useState(() => readOpenRepos().includes(repo.name))
  const flow: 'pr' | 'direct' | 'none' = !repo.autoMerge ? 'none' : repo.autoPr ? 'pr' : 'direct'
  const locked = flow === 'none'
  const review = flow === 'pr' && repo.review
  const merge: MergeMode = locked ? 'manual' : repo.mergeMode
  const toggle = () => {
    rememberOpen(repo.name, !open)
    setOpen(!open)
  }
  return (
    <section className="settings-repo">
      <button className="settings-repo-head" type="button" data-key={`${repo.name}:open`} aria-expanded={open} onClick={toggle}>
        <svg className="settings-repo-chevron" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M3.5 2l3 3-3 3" />
        </svg>
        <span className="settings-repo-name">{repo.name}</span>
        {!open && <span className="settings-repo-summary">{repoSummary(say, flow, review, merge)}</span>}
      </button>
      {open && <RepoBody repo={repo} say={say} save={save} flow={flow} review={review} merge={merge} />}
    </section>
  )
}

function RepoBody({ repo, say, save, flow, review, merge }: { repo: MergeRepo; say: Say; save: SaveMerge; flow: 'pr' | 'direct' | 'none'; review: boolean; merge: MergeMode }) {
  const locked = flow === 'none'
  return (
    <>
      <Switch id={`${repo.name}:auto`} kind="sub" label={say('settings.autoPr')} checked={flow === 'pr'} onClick={() => save(repo, { auto: flow === 'pr' ? 'direct' : 'on' }, `${repo.name}:auto`)} />
      <Switch id={`${repo.name}:review`} kind="sub" label={say('settings.autoReview')} checked={review} disabled={flow !== 'pr'} onClick={() => save(repo, { review: !repo.review }, `${repo.name}:review`)} />
      <div className="settings-merge sub" role="radiogroup" aria-label={say('settings.merge')}>
        <span className="settings-switch-label">{say('settings.merge')}</span>
        <span className="settings-merge-modes">
          {MERGE_MODES.map(({ mode, label }) => (
            <button key={mode} className="settings-merge-mode" type="button" data-key={`${repo.name}:merge:${mode}`} role="radio" aria-checked={String(merge === mode) as 'true' | 'false'} disabled={locked} onClick={() => save(repo, { merge: mode }, `${repo.name}:merge:${mode}`)}>
              {say(label)}
            </button>
          ))}
        </span>
      </div>
      {flow === 'none' && <p className="settings-note settings-flow-note">{say('settings.flowNone')}</p>}
      {flow === 'direct' && <p className="settings-note settings-flow-note">{say(PR_OFF_NOTES[repo.mergeMode], { base: repo.prBase || '-' })}</p>}
      {flow !== 'none' && !review && repo.mergeMode === 'auto' && <p className="settings-note settings-merge-warning">{say('settings.noReviewWarning')}</p>}
    </>
  )
}

function Switch({ id, kind, label, checked, disabled = false, onClick }: { id: string; kind: 'sub'; label: string; checked: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button className={`settings-switch ${kind}`} type="button" data-key={id} role="switch" aria-checked={String(checked) as 'true' | 'false'} disabled={disabled} onClick={onClick}>
      <span className="settings-switch-label">{label}</span>
      <span className="settings-switch-track" />
    </button>
  )
}

// ── 앱 업데이트(설정 맨 아래) — 개발 앱 체크아웃은 origin/main 보다 뒤처졌을 때 · 배포판은 공개 레포에 새 버전이 있을 때만 [업데이트] 가 켜진다(⚙ 의 점은 work.ts)
// 개발판: main 받기(빨리 감기만) → 필요하면 npm install → 앱 다시 켜기 / 배포판: .zip 받기(sha512) → 서명 확인 · 바꾸기 · 다시 켜기(main runAppUpdate). 못 하면 까닭을 회색 한 줄로
// outside — 배포판이 응용 프로그램 폴더 밖에서 켜졌다(설치 실패의 까닭)
function reasonText(say: Say, reason: string | null, branch: string | null, outside = false): string {
  if (reason === 'not-main') return say('settings.appUpdateNotMain', { branch: branch || '-' })
  if (reason === 'dirty') return say('settings.appUpdateDirty')
  if (reason === 'diverged') return say('settings.appUpdateDiverged')
  if (reason === 'fetch-failed') return say('settings.appUpdateFetchFailed')
  if (reason === 'ff-failed') return say('settings.appUpdateFfFailed')
  if (reason === 'restart-failed') return say('settings.appUpdateRestartFailed')
  // 설치(앱을 켠 채) — 강제 종료는 진짜 실패와 따로
  if (reason === 'install-gave-up') return say('settings.appUpdateInstallGaveUp')
  if (reason === 'install-killed') return say('settings.appUpdateInstallKilled')
  // 배포판(src/lib/release-update.mts)
  if (reason === 'check-failed') return say('settings.appUpdateCheckFailed')
  if (reason === 'download-failed') return say('settings.appUpdateDownloadFailed')
  if (reason === 'checksum-failed') return say('settings.appUpdateChecksumFailed')
  if (reason === 'install-failed') return say(outside ? 'settings.appUpdateInstallFailedOutside' : 'settings.appUpdateInstallFailed')
  return ''
}

export function updateNote(say: Say, status: AppUpdateView, failure: string | null): string {
  if (status.running && status.phase === 'waiting') return say('settings.appUpdateWaiting')
  if (status.running && status.phase === 'installing') return say('settings.appUpdateInstalling')
  if (status.running) return say('settings.appUpdateRunning')
  const outside = status.outsideApplications === true
  if (failure) return reasonText(say, failure, status.branch, outside) || say('settings.appUpdateCurrent')
  if (status.reason && status.state === 'behind') return reasonText(say, status.reason, status.branch, outside)
  if (status.phase === 'ready') return say('settings.appUpdateReady')
  if (status.installFailure) return reasonText(say, status.installFailure, status.branch)
  if (status.installPending) return say('settings.appUpdateInstallPending')
  // origin(개발판) · 피드(배포판)에서 못 받았으면 최신인지 모른다 — '최신이에요' 대신 까닭
  if (status.reason === 'fetch-failed' || status.reason === 'check-failed') return reasonText(say, status.reason, status.branch)
  // 응용 프로그램 폴더 밖에서 켠 배포판 — 새 버전이 있어도 그 자리에서는 설치하지 못한다
  if (outside && status.state === 'behind') return say('settings.appUpdateMoveFirst', { current: status.version || '-', next: status.latest || '-' })
  // origin/main 에 새 버전 태그가 있으면 '0.2.1 → 0.3.0' · 아직 없으면 커밋 수
  if (status.state === 'behind' && status.latest) return say('settings.appUpdateNewVersion', { current: status.version || '-', next: status.latest })
  if (status.state === 'behind') return say('settings.appUpdateBehind', { count: status.behind })
  return say('settings.appUpdateCurrent')
}

export async function runAppUpdate() {
  const { status } = appUpdateStore.get()
  if (!status || status.running) return
  const result = await studio.runAppUpdate()
  if (result && result.ok) return // 앱이 곧 꺼졌다 다시 켜진다
  appUpdateStore.set({ ...appUpdateStore.get(), failure: (result && result.reason) || 'ff-failed' })
}

// 설치가 끝났고(개발판) · 받아 둔 판이 준비됐을 때(배포판) — 다시 시작만 남는다(좌하단 팝업도 부른다)
export async function restartAppUpdate() {
  const result = await studio.restartAppUpdate()
  if (result && result.ok) return // 앱이 곧 꺼졌다 다시 켜진다
  appUpdateStore.set({ ...appUpdateStore.get(), failure: (result && result.reason) || 'restart-failed' })
}

function AppUpdate({ say }: { say: Say }) {
  const { status, failure } = useStore(appUpdateStore)
  if (!status || status.state === 'unavailable') return null
  return (
    <section className="settings-app-update">
      <div className="settings-app-row">
        <span className="settings-app-label">
          {say('settings.appUpdate')}
          {/* 지금 버전 — 늘 */}
          {status.version && <span className="settings-app-version">{say('settings.appUpdateVersion', { version: status.version })}</span>}
        </span>
        {status.phase === 'ready' && !status.running ? (
          <button className="settings-app-button" type="button" data-key="app-restart" onClick={restartAppUpdate}>
            {say('settings.appUpdateRestart')}
          </button>
        ) : (
          <button className="settings-app-button" type="button" data-key="app-update" disabled={(status.state !== 'behind' && !status.installPending) || status.running} onClick={runAppUpdate}>
            {say('settings.appUpdateButton')}
          </button>
        )}
      </div>
      <p className="settings-note settings-app-note">{updateNote(say, status, failure)}</p>
      {/* 설치 중에만 — npm install 은 진행률을 주지 않아 퍼센트 없이 좌우로 움직인다 */}
      {status.running && status.phase === 'installing' && <div className="settings-app-gauge" role="progressbar" aria-label={say('settings.appUpdateInstalling')} />}
    </section>
  )
}
