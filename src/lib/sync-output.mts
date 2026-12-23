// 동기 출력(DEC 2026)이 끝날 때 바뀐 줄만 다시 그리기 — xterm 6.0.0 은 끝 신호(CSI ? 2026 l)마다 화면 전체를 다시 그린다(InputHandler resetModePrivate).
// Claude Code 는 표시 한 줄만 바꿔도 이 신호로 감싸서, 일하는 pane 이 보이면 초당 수백 줄을 새로 만들어 렌더러 CPU 를 계속 썼다(2026-12-23 실측).
// 동기 출력 중에 바뀐 범위는 xterm 이 이미 모아 둔다(RenderService SynchronizedOutputHandler) — 모드만 끄고 커서 줄 하나를 다시 그리게 하면 모아 둔 범위가 함께 나간다.
type SyncTerminal = {
  parser: { registerCsiHandler(id: { prefix?: string; final: string }, callback: (params: (number | number[])[]) => boolean): unknown }
  buffer: { active: { cursorY: number; baseY: number; viewportY: number } }
  refresh(start: number, end: number): void
}
type SyncCore = { coreService?: { decPrivateModes?: { synchronizedOutput?: boolean } } }

const SYNC_OUTPUT_MODE = 2026
const ERASE_SCROLLBACK = 3

export function redrawChangedRowsOnly(term: SyncTerminal): void {
  // 지난 기록 지우기(CSI 3 J)는 보는 자리를 옮기면서 바뀐 줄을 알리지 않는다(스크롤 이벤트도 없다) — 있었으면 이번만 전체 다시 그리기에 맡긴다
  let scrollbackErased = false
  const noteScrollbackErase = (params: (number | number[])[]): boolean => {
    if (params[0] === ERASE_SCROLLBACK) scrollbackErased = true
    return false
  }
  // xterm 은 CSI ? 3 J 로도 지난 기록을 지운다
  term.parser.registerCsiHandler({ final: 'J' }, noteScrollbackErase)
  term.parser.registerCsiHandler({ prefix: '?', final: 'J' }, noteScrollbackErase)
  term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, (params) => {
    if (params.length !== 1 || params[0] !== SYNC_OUTPUT_MODE) return false
    const { cursorY, baseY, viewportY } = term.buffer.active
    // 위로 올려 본 동안 출력이 밀려 올라가면 xterm 이 모은 줄 번호가 보는 줄과 어긋난다 — 이때도 전체에 맡긴다
    const rowsUnreliable = scrollbackErased || viewportY !== baseY
    scrollbackErased = false
    if (rowsUnreliable) return false
    const modes = (term as unknown as { _core?: SyncCore })._core?.coreService?.decPrivateModes
    // xterm 안쪽 모양이 바뀌었으면 xterm 에 맡긴다(전체 다시 그리기 — 느릴 뿐 맞다)
    if (typeof modes?.synchronizedOutput !== 'boolean') return false
    modes.synchronizedOutput = false
    term.refresh(cursorY, cursorY)
    return true
  })
}
