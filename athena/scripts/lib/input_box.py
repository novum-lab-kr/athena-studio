"""에이전트 입력칸 읽기 — 입력칸에 보내지 않은 글(사용자 초안)이 있나. 규칙 글은 input-box.json 한 곳
(scripts/board/pane-close.mjs inputOf 와 같다 · 앱 src/lib/pane-submit.mts 는 같은 글을 따로 둔다).
부르는 곳: scripts/lead-fresh.py(쉴 때 /clear) · scripts/hooks/role-send.py(역할끼리 넘기기 — 초안이 있으면 넣지 않는다)."""
import json
import pathlib
import re

# 입력칸 끝 판정 글 — JS \w 와 같게 re.ASCII
BOX = json.loads((pathlib.Path(__file__).resolve().parent / 'input-box.json').read_text(encoding='utf-8'))
CLAUDE_END = re.compile(BOX['claudeEnd'], re.ASCII)
CODEX_SHORTCUTS = re.compile(BOX['codexShortcuts'], re.ASCII)
CODEX_STATUS = re.compile(BOX['codexStatus'], re.ASCII)


def input_of(agent: str, text: str):
    """입력칸 글 — 못 찾으면 None · 비었으면 ''. 규칙은 input-box.json(pane-close.mjs inputOf 와 같다):
    Claude 는 가로선까지, Codex 는 맨 아래 상태줄 · 단축키 줄을 떼고 남은 것 전부 — 입력칸 안의 빈 줄은 경계가 아니다(그 경계를 못 찾으면 None)"""
    lines = [line.rstrip() for line in str(text or '').split('\n')]
    mark = {'codex': '›', 'claude': '❯'}.get(agent)
    if not mark:
        return None
    starts = [index for index, line in enumerate(lines) if line.lstrip().startswith(mark)]
    if not starts:
        return None
    index = starts[-1]
    first = lines[index].lstrip()[1:]
    rest = lines[index + 1:]
    if agent == 'codex':
        while rest and not rest[-1].strip():
            rest.pop()
        shortcuts = bool(rest) and bool(CODEX_SHORTCUTS.match(rest[-1]))
        if shortcuts:
            rest.pop()
        status = bool(rest) and bool(CODEX_STATUS.match(rest[-1]))
        if status:
            rest.pop()
        if not shortcuts and not status:
            return None
        body = '\n'.join([first, *rest]).strip()
        # 빈 입력칸의 자리 글 — 초안이 아니다
        return '' if body == BOX['codexPlaceholder'] else body
    ends = [offset for offset, line in enumerate(rest) if CLAUDE_END.match(line)]
    if not ends:
        return None
    body = '\n'.join([first, *rest[:ends[0]]]).strip()
    # Claude 가 일하는 중 받은 글을 큐로 옮기고 빈 입력칸에 그리는 안내 — 초안이 아니다(pane-submit.mts 와 같다)
    if body == BOX['claudeQueued'] and any(re.search(BOX['claudeQueuedHint'], line.strip()) for line in lines):
        return ''
    return body
