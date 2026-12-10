// @ts-check
// Codex 로컬 자리. 토큰 사용량 · 개인 메모리를 읽을 때만 쓴다(아테나 · 위임 작업은 Claude 로만 켠다 — Codex 는 PR 자동 리뷰만).
import { homedir } from 'node:os'
import { join } from 'node:path'

export const codexHome = () => process.env.CODEX_HOME || join(homedir(), '.codex')
