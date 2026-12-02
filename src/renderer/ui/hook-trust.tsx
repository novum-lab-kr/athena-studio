// Codex 훅 믿음 띠(#hook-trust — 탭 줄 아래 · 작업 창 위)
// 이 창의 아테나가 codex 인데 Codex 가 본체 .codex/hooks.json 훅을 아직 믿지 않으면(프로젝트 신뢰 전 포함) 보호 훅 · 첫 실행 안내 · 언어 설정이 돌지 않는다.
// 확인은 main(src/main/athena-agent.mts codexHookTrust → 코어 scripts/codex-hook-trust.py)이 하고 여기는 보여 주기만 — ~/.codex/config.toml 은 앱이 고치지 않는다
import { createStore, mountIsland, showToast, say, useSay, useStore } from './bridge.ts'

type View = 'hidden' | 'untrusted' | 'checking'
const view = createStore<View>('hidden')
let box: HTMLElement | null = null
// 확인할 때마다 1 씩 — 팩을 바꾸는 사이 늦게 온 옛 답이 띠를 덮지 않게
let seq = 0
// 마지막으로 확인한 도구 — [다시 확인] 도 같은 도구로(로그아웃 대체로 이번만 codex 로 켰을 때 기억한 도구로 바뀌지 않게)
let lastEngine: string | undefined

const CLOSE_ICON = ['M6 6l12 12', 'M18 6L6 18']

// 켤 때 한 번(main.ts) — 칸에 띄워 두고 내리지 않는다
export function mount(container: HTMLElement): void {
  box = container
  mountIsland(container, <HookTrust />)
}

function show(next: View): void {
  view.set(next)
  if (box) box.hidden = next === 'hidden'
}

// 아테나를 켠 뒤(screen.ts openAgent) — engine 은 이번에 켠 도구(없으면 main 이 기억한 주 도구로 본다)
// recheck — [다시 확인] 으로 불렀으면 믿음이 확인될 때 알림 한 줄
export async function check(engine?: string, recheck = false): Promise<void> {
  const mine = ++seq
  if (!recheck) lastEngine = engine
  if (recheck) show('checking')
  const { trust } = await studio.codexHookTrust(recheck ? lastEngine : engine).catch(() => ({ trust: 'unknown' as const }))
  if (mine !== seq) return
  // 점검 못 함(codex 없음 · 시간 초과)은 띠를 바꾸지 않는다 — 다시 확인 중이었으면 띠를 되돌린다
  if (trust === 'unknown') return show(recheck ? 'untrusted' : view.get())
  show(trust === 'untrusted' ? 'untrusted' : 'hidden')
  if (recheck && trust === 'trusted') showToast(say('hookTrust.trusted'), 'success')
}

function close(): void {
  seq++
  show('hidden')
}

function HookTrust() {
  const say = useSay()
  const current = useStore(view)
  if (current === 'hidden') return null
  return (
    <>
      <span className="hook-trust-icon" aria-hidden="true">
        !
      </span>
      <span className="hook-trust-text">{say('hookTrust.banner')}</span>
      <button className="hook-trust-recheck" type="button" disabled={current === 'checking'} onClick={() => void check(lastEngine, true)}>
        {current === 'checking' ? say('hookTrust.checking') : say('hookTrust.recheck')}
      </button>
      <button className="hook-trust-close" type="button" aria-label={say('common.close')} onClick={close}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {CLOSE_ICON.map((shape) => (
            <path key={shape} d={shape} />
          ))}
        </svg>
      </button>
    </>
  )
}
