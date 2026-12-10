// Claude Code 설치 띠(#claude-install — 탭 줄 아래 · 작업 창 위)
// 아테나는 Claude Code 로만 켠다(Codex 는 PR 자동 리뷰만 · 2026-12-10). 이 맥에 claude 가 없으면 main(src/main/athena-agent.mts openAthenaAgent)이
// 켜지 않고 { needClaude } 를 돌려주고, 화면은 이 띠로 [Claude Code 설치] 를 보인다. 누르면 아테나 작업 공간 pane 에서 공식 설치 명령 → claude(로그인) → 첫 실행
import { createStore, mountIsland, showToast, useSay, useStore } from './bridge.ts'

type View = 'hidden' | 'need' | 'installing'
const view = createStore<View>('hidden')
let box: HTMLElement | null = null
// 누를 때 칸 크기를 재는 함수(screen.ts estimateCells) — mount 때 받는다
let measure: () => CellSize | null = () => null

const CLOSE_ICON = ['M6 6l12 12', 'M18 6L6 18']

// 켤 때 한 번(main.ts) — 칸에 띄워 두고 내리지 않는다
export function mount(container: HTMLElement, size: () => CellSize | null): void {
  box = container
  measure = size
  mountIsland(container, <ClaudeInstall />)
}

function show(next: View): void {
  view.set(next)
  if (box) box.hidden = next === 'hidden'
}

// 아테나를 켠 뒤(screen.ts openAgent) — claude 가 없을 때만 띠를 띄우고, 켜졌으면 내린다
export function update(needClaude: boolean): void {
  if (needClaude) show('need')
  else if (view.get() === 'need') show('hidden')
}

async function install(): Promise<void> {
  show('installing')
  const result = (await studio.installClaude(measure()).catch((error: unknown) => ({ error: String(error) }))) as { error?: string }
  if (result.error) {
    showToast(result.error)
    show('need')
    return
  }
  show('hidden')
}

function ClaudeInstall() {
  const say = useSay()
  const current = useStore(view)
  if (current === 'hidden') return null
  return (
    <>
      <span className="claude-install-icon" aria-hidden="true">
        !
      </span>
      <span className="claude-install-text">{say('claudeInstall.banner')}</span>
      <button className="claude-install-run" type="button" disabled={current === 'installing'} onClick={() => void install()}>
        {say('claudeInstall.button')}
      </button>
      <button className="claude-install-close" type="button" aria-label={say('common.close')} onClick={() => show('hidden')}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {CLOSE_ICON.map((shape) => (
            <path key={shape} d={shape} />
          ))}
        </svg>
      </button>
    </>
  )
}
