// 폰 채팅 보기 — pane 에서 도는 Claude Code · Codex 대화 기록 한 줄을 말풍선 메시지로(맥 브리지 chat.open · chat.messages).
// 에이전트 모니터(agent-feed.mts)는 한 줄 요약이라 줄바꿈을 지우지만, 여기는 글을 그대로(마크다운 · 코드 블록) 둔다. 도구 사용만 한 줄 요약.
// Electron 없이 돌아 `npm test` 로 검사한다(test/pane-chat.test.js)
import { codexRecord, summarizeTool, toolIcon } from './agent-feed.mts'
import { maskText } from '../../athena/scripts/lib/mask.mjs'

// user = 사람이 pane 에 넣은 글 · agent = 에이전트 답 · tool = 도구 사용 한 줄 요약
export type ChatMessage = { id: string; role: 'user' | 'agent' | 'tool'; text: string; at: string | null; tool?: { name: string; icon: string }; cut?: true }

// 말풍선 하나의 글 길이 상한 — 망이 느려도 가볍게(넘으면 자르고 cut)
export const CHAT_TEXT_MAX = 16000

// 도구 줄 펼치기(chat.tool) — 결과는 앞 CHAT_TOOL_RESULT_LINES 줄만(넘으면 resultCut) · 명령 · 결과 모두 비밀값을 가린 뒤 보낸다
export const CHAT_TOOL_RESULT_LINES = 40
// 기록에서 찾은 도구 호출 — callId 로 뒤 줄의 결과를 찾는다(없으면 '') · command 는 셸(Bash · Codex exec_command 등)이면 명령 원문, 그 밖의 도구는 입력
export type ChatToolCall = { callId: string; command: string }
export type ChatToolResult = { text: string; error: boolean }
// 폰에 보내는 모양. result null = 아직 결과가 없다(도는 중이거나 기록에 안 남음)
export type ChatToolDetail = { command: string; commandCut?: true; result: string | null; resultCut?: true; resultError?: true }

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

const CODEX_SHELL_TOOLS = ['exec_command', 'shell_command', 'shell']

// 도구 입력 → 보여 줄 명령 글. 셸은 명령 원문 · 그 밖은 입력 JSON
function inputText(input: unknown): string {
  if (typeof input === 'string') return input
  return input === undefined || input === null ? '' : JSON.stringify(input, null, 2)
}

// 결과 content — 글이거나 블록 배열(Claude {type:'text'} · Codex {type:'input_text'}). 그림 블록은 뺀다
function blockText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is Loose => isLoose(block) && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
}

// 기록 한 줄의 index 번째 블록이 도구 호출이면 그 호출(메시지 id `<줄 위치>.<index>` 의 index) · 아니면 null
export function toolCallAt(record: unknown, index: number): ChatToolCall | null {
  if (!isLoose(record)) return null
  if (record.type === 'response_item') {
    // Codex — 줄 하나가 호출 하나(index 0). function_call 은 arguments(JSON 글) · custom_tool_call 은 input(글 그대로)
    const payload = record.payload
    if (index !== 0 || !isLoose(payload)) return null
    const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
    if (payload.type === 'custom_tool_call') return { callId, command: inputText(payload.input) }
    if (payload.type !== 'function_call') return null
    let args: unknown = payload.arguments
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args)
      } catch {
        return { callId, command: args as string }
      }
    }
    const shell = CODEX_SHELL_TOOLS.includes(String(payload.name || '').split('.').at(-1) || '')
    if (!shell || !isLoose(args)) return { callId, command: inputText(args) }
    const cmd = args.cmd || args.command || ''
    return { callId, command: Array.isArray(cmd) ? cmd.map(String).join(' ') : String(cmd) }
  }
  if (record.type !== 'assistant' || !isLoose(record.message) || !Array.isArray(record.message.content)) return null
  const block: unknown = record.message.content[index]
  if (!isLoose(block) || block.type !== 'tool_use') return null
  const callId = typeof block.id === 'string' ? block.id : ''
  const shell = block.name === 'Bash' && isLoose(block.input) && typeof block.input.command === 'string'
  return { callId, command: shell ? ((block.input as Loose).command as string) : inputText(block.input) }
}

// 기록 한 줄이 그 호출(callId)의 결과면 결과 글 · 아니면 null
export function toolResultIn(record: unknown, callId: string): ChatToolResult | null {
  if (!callId || !isLoose(record)) return null
  if (record.type === 'response_item') {
    const payload = record.payload
    if (!isLoose(payload) || payload.call_id !== callId) return null
    if (payload.type !== 'function_call_output' && payload.type !== 'custom_tool_call_output') return null
    return { text: blockText(payload.output), error: false }
  }
  if (record.type !== 'user' || !isLoose(record.message) || !Array.isArray(record.message.content)) return null
  const block = record.message.content.find((item): item is Loose => isLoose(item) && item.type === 'tool_result' && item.tool_use_id === callId)
  return block ? { text: blockText(block.content), error: block.is_error === true } : null
}

// 앞 limit 줄 — 긴 글을 통째로 나누지 않고 줄바꿈만 센다
function headLines(text: string, limit: number): { text: string; cut: boolean } {
  let end = -1
  for (let count = 0; count < limit; count += 1) {
    end = text.indexOf('\n', end + 1)
    if (end < 0) return { text, cut: false }
  }
  return { text: text.slice(0, end), cut: end < text.length - 1 }
}

// 가린 뒤 자른다 — 자른 뒤 가리면 상한에 걸려 잘린 비밀값이 모양이 안 맞아 남을 수 있다.
// 가리기 전에는 넉넉히(상한의 4배)만 줄여 아주 큰 결과에 정규식을 통째로 돌리지 않는다
function maskClip(text: string): { text: string; cut: boolean } {
  const room = CHAT_TEXT_MAX * 4
  const clipped = clip(maskText(text.slice(0, room)))
  return { text: clipped.text, cut: Boolean(clipped.cut) || text.length > room }
}

// 도구 호출 + 결과(아직 없으면 null) → 폰에 보내는 모양(가림 · 명령은 글 상한 · 결과는 앞 CHAT_TOOL_RESULT_LINES 줄 + 글 상한)
export function chatToolDetail(call: ChatToolCall, result: ChatToolResult | null): ChatToolDetail {
  const command = maskClip(call.command)
  const detail: ChatToolDetail = { command: command.text, ...(command.cut && { commandCut: true as const }), result: null }
  if (!result) return detail
  const head = headLines(result.text.trimEnd(), CHAT_TOOL_RESULT_LINES)
  const body = maskClip(head.text)
  return { ...detail, result: body.text, ...((head.cut || body.cut) && { resultCut: true as const }), ...(result.error && { resultError: true as const }) }
}
