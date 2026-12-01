// 폰 채팅 보기 — pane 에서 도는 Claude Code · Codex 대화 기록 한 줄을 말풍선 메시지로(맥 브리지 chat.open · chat.messages).
// 에이전트 모니터(agent-feed.mts)는 한 줄 요약이라 줄바꿈을 지우지만, 여기는 글을 그대로(마크다운 · 코드 블록) 둔다. 도구 사용만 한 줄 요약.
// Electron 없이 돌아 `npm test` 로 검사한다(test/pane-chat.test.js)
import { codexRecord, summarizeTool, toolIcon } from './agent-feed.mts'

// user = 사람이 pane 에 넣은 글 · agent = 에이전트 답 · tool = 도구 사용 한 줄 요약
export type ChatMessage = { id: string; role: 'user' | 'agent' | 'tool'; text: string; at: string | null; tool?: { name: string; icon: string }; cut?: true }

// 말풍선 하나의 글 길이 상한 — 망이 느려도 가볍게(넘으면 자르고 cut)
export const CHAT_TEXT_MAX = 16000

type Loose = Record<string, unknown>
const isLoose = (value: unknown): value is Loose => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function clip(text: string): { text: string; cut?: true } {
  return text.length > CHAT_TEXT_MAX ? { text: text.slice(0, CHAT_TEXT_MAX), cut: true } : { text }
}

// 사람이 넣은 글인가 — 에이전트 알림을 붙여넣은 것(<pasted_content …> 로 감싸임)은 풀어서 보이고,
// 명령 · 알림 · 시스템 글(<command-name> · <task-notification> · <environment_context> …)과 Codex 가 넣는 AGENTS.md 안내는 뺀다
export function userText(raw: string): string | null {
  const text = raw.replace(/<pasted_content\b[^>]*>\n?/g, '').replace(/\n?<\/pasted_content>/g, '').trim()
  if (!text || text.startsWith('<') || text.startsWith('# AGENTS.md instructions')) return null
  return text
}

// Claude 모양(Codex 는 codexRecord 로 바꾼 뒤)의 assistant content 블록들 → 메시지
function assistantMessages(blocks: unknown[], at: string | null, idBase: string): ChatMessage[] {
  const messages: ChatMessage[] = []
  blocks.forEach((block, index) => {
    if (!isLoose(block)) return
    const id = `${idBase}.${index}`
    if (block.type === 'text' && typeof block.text === 'string') {
      const text = block.text.trim()
      if (text) messages.push({ id, role: 'agent', ...clip(text), at })
    } else if (block.type === 'tool_use') {
      const name = String(block.name || '')
      messages.push({ id, role: 'tool', ...clip(summarizeTool(name, block.input)), at, tool: { name, icon: toolIcon(name, block.input) } })
    }
  })
  return messages
}

// 기록 한 줄(JSON 으로 읽은 값) → 메시지 목록. idBase 는 같은 기록 파일 안에서 줄마다 다른 값(맥은 줄의 바이트 위치)
export function chatMessagesFromRecord(record: unknown, idBase: string): ChatMessage[] {
  if (!isLoose(record)) return []
  const at = typeof record.timestamp === 'string' ? record.timestamp : null
  // Codex — 사용자 글은 블록마다 걸러야 해서(AGENTS.md 안내 · environment_context 가 같은 메시지에 섞인다) 여기서 직접
  if (record.type === 'response_item') {
    const payload = record.payload
    if (isLoose(payload) && payload.type === 'message' && payload.role === 'user' && Array.isArray(payload.content)) {
      const parts = payload.content
        .filter((block): block is Loose => isLoose(block) && block.type === 'input_text' && typeof block.text === 'string')
        .map((block) => userText(block.text as string))
        .filter((text): text is string => Boolean(text))
      return parts.length ? [{ id: `${idBase}.0`, role: 'user', ...clip(parts.join('\n\n')), at }] : []
    }
    const normal = codexRecord(record)
    return normal.type === 'assistant' && isLoose(normal.message) && Array.isArray(normal.message.content) ? assistantMessages(normal.message.content, at, idBase) : []
  }
  // Claude — 대화 줄(user · assistant)만. 메타 · 압축 요약 · 도구 결과는 뺀다
  if (record.type !== 'user' && record.type !== 'assistant') return []
  if (record.isMeta || record.isCompactSummary || record.isSidechain) return []
  const content = isLoose(record.message) ? record.message.content : undefined
  if (record.type === 'assistant') return Array.isArray(content) ? assistantMessages(content, at, idBase) : []
  let raw: string | null = null
  let images = 0
  if (typeof content === 'string') raw = content
  else if (Array.isArray(content)) {
    // 그림을 붙인 글은 [text, image] 블록 — 그림 바이트는 보내지 않고 글 끝에 장 수만. tool_result 만 있는 줄은 글이 없어 빠진다
    const texts = content.filter((block): block is Loose => isLoose(block) && block.type === 'text' && typeof block.text === 'string').map((block) => block.text as string)
    images = content.filter((block) => isLoose(block) && block.type === 'image').length
    raw = texts.length ? texts.join('\n') : null
  }
  const text = raw === null ? null : userText(raw)
  // 글이 시스템 글이라 빠졌으면 그림도 같이 뺀다 · 글 없이 그림만이면 표시만
  if (raw !== null && text === null) return []
  if (!text && !images) return []
  const body = text ? clip(text) : { text: '' }
  const mark = images ? `🖼 그림 ${images}장` : ''
  return [{ id: `${idBase}.0`, role: 'user', ...body, text: [body.text, mark].filter(Boolean).join('\n\n'), at }]
}

// 기록 조각(바이트) → 메시지. start 는 조각의 파일 안 바이트 위치 · 끝의 덜 쓴 줄은 rest 로 돌려준다(다음 조각 앞에 붙인다).
// skipFirst — 파일 중간부터 읽었으면 첫 줄은 잘린 줄이라 버린다
export function chatMessagesFromChunk(chunk: Buffer, start: number, skipFirst = false): { messages: ChatMessage[]; rest: Buffer } {
  const messages: ChatMessage[] = []
  let lineStart = 0
  if (skipFirst) {
    const first = chunk.indexOf(10)
    if (first < 0) return { messages, rest: Buffer.alloc(0) }
    lineStart = first + 1
  }
  for (let newline = chunk.indexOf(10, lineStart); newline >= 0; newline = chunk.indexOf(10, lineStart)) {
    const line = chunk.subarray(lineStart, newline).toString('utf8')
    if (line.trim()) {
      let record: unknown = null
      try {
        record = JSON.parse(line)
      } catch {
        record = null
      }
      messages.push(...chatMessagesFromRecord(record, String(start + lineStart)))
    }
    lineStart = newline + 1
  }
  return { messages, rest: Buffer.from(chunk.subarray(lineStart)) }
}
