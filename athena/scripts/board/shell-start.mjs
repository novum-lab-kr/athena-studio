// @ts-check
// 현황판이 연 pane 에서 셸 시작 질문(oh-my-zsh 업데이트 등)이 실행 줄을 먹었으면 한 번만 다시 넣는다 — delegate.sh "셸 시작 때의 질문" 과 같은 규칙.
// DISABLE_AUTO_UPDATE 를 넘겨도 사용자가 .zshrc 의 zstyle 로 질문을 켜 두면 나온다(PR #456 리뷰).

const EVERY_MS = 500
const LIMIT_MS = 10_000
const SETTLE_MS = 1000

/**
 * 실행기가 돌거나 질문이 보일 때까지 화면 끝줄을 읽는다
 * @param {{
 *   started: () => boolean,
 *   readPane: () => Promise<string | null>,
 *   sendKeys: (keys: string) => Promise<unknown>,
 *   sendText: (text: string) => Promise<unknown>,
 *   rerun: () => Promise<unknown>,
 *   wait?: (ms: number) => Promise<void>,
 *   limitMs?: number,
 *   now?: () => number,
 * }} deps
 * started — 실행기가 돌았나(돌고 끝났어도 true). 돌았으면 화면에 무엇이 보여도 건드리지 않는다
 * rerun — 넣지 못했으면 null(pane 이 닫힘 등)
 * limitMs — 실제로 흐른 시간 기준(화면 읽기에 걸린 시간도 센다). 지나면 사용자가 쓰는 중일 수 있어 아무것도 넣지 않는다
 * @returns {Promise<boolean>} 다시 넣었나
 */
export const recoverShellStart = async ({ started, readPane, sendKeys, sendText, rerun, wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), limitMs = LIMIT_MS, now = () => performance.now() }) => {
  const deadline = now() + limitMs
  while (now() < deadline && !started()) {
    const last = String((await readPane()) ?? '').split('\n').map((line) => line.trimEnd()).filter(Boolean).at(-1) ?? ''
    const isQuote = last.endsWith('quote>')
    if ((isQuote || last.endsWith('[Y/n]')) && !started()) {
      // 답만 하고 다시 넣지 못하면 빈 셸이 남는다 — 둘 다 할 시간이 있을 때만
      if (now() + SETTLE_MS >= deadline) return false
      // [Y/n] 에 C-c 를 넣으면 읽던 .zshrc 까지 끊는다
      await (isQuote ? sendKeys('C-c') : sendText('n'))
      // 넣는 데 오래 걸려 1초를 다 못 기다리면 다시 넣지 않는다 — 마감까지만 기다린다
      const settle = Math.min(SETTLE_MS, deadline - now())
      if (settle > 0) await wait(settle)
      if (settle < SETTLE_MS || started() || now() >= deadline) return false
      return (await rerun()) !== null
    }
    const left = deadline - now()
    if (left <= 0) return false
    await wait(Math.min(EVERY_MS, left))
  }
  return false
}
