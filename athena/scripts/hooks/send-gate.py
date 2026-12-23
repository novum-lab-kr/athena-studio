#!/usr/bin/env python3
"""시안 보내기 관문 (PreToolUse · 위임 에이전트만 — scripts/lib/agent_hooks.py 가 건다).

왜: 에이전트가 시안 · 화면 캡처를 열어 보지 않고 "끝" 으로 보냈다(2026-12-14 2주 점검 · 계획서 plans/refactor/20261214-에이전트-시니어화-…).
  경고는 무시돼 막는다(결정 D1).
무엇을 막나:
  - Bash 로 lead-send.py 를 부르는데 글에 그림 경로(.png · .jpg · .jpeg · .webp · .gif)가 있을 때
  - 본체의 역할 넘김 파일(docs/knowledge/items/<아이템>/send/<역할>.md)을 Write · Edit · MultiEdit 하는데 새 글에 그림 경로가 있을 때
Artifact 올리기는 막지 않는다 — Artifact 를 가진 pm · design 은 Bash 가 없어 자기 HTML 을 찍지 못하고, 실제 화면 확인은 앱 담당이 한다(결정 R1 · D2).
통과 조건은 scripts/lib/visual_check.py — 계획서 `- Visual check: <경로> — <전과 달라진 점>` 줄 · 그 파일을 고친 뒤 이 대화에서 Read.
막으면 이유와 푸는 법을 한 줄로 돌려준다(permissionDecision deny). 끄기: 환경 ATHENA_SEND_GATE=off.
묶인 계획서가 없는 세션 · 훅 오류는 막지 않는다(exit 0). 묶인 계획서(pane 기록 · ATHENA_PLAN)가 있는데 읽지 못하면 막고 고치는 법을 알린다.
"""
import json
import os
import pathlib
import re
import shlex
import sys

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
import visual_check  # noqa: E402

SHELL_BREAK = set(';|&()\n')
PYTHON = re.compile(r'^python(?:3(?:\.\d+)?)?$')
ENV_SET = re.compile(r'^[A-Za-z_]\w*=')
# 작은따옴표 글(그대로 둠) · 역슬래시 + 한 글자(줄바꿈이면 줄 연속) — 큰따옴표 안의 작은따옴표는 글자라 큰따옴표 글을 통째로 먼저 읽는다
QUOTED_OR_ESCAPE = re.compile(r"""'[^']*'|"(?:\\.|[^"\\])*"|\\.""", re.S)
ESCAPE = re.compile(r'\\.', re.S)


def plan_text():
    """묶인 계획서 (주어진 경로, 글) — pane 기록 → ATHENA_PLAN 순(pane_request.plan_of). 묶인 게 없으면 ('', ''),
    묶였는데 못 읽으면 (경로, None). pane_request 는 import 때 prompt-menu.json 을 읽으니 여기서 늦게 불러온다(athena-studio gotchas)"""
    import pane_request
    import agent_turn
    given = pane_request.plan_of(pane_request.caller_pane())
    if not given:
        return '', ''
    path = agent_turn.plan_path(given)
    try:
        return given, path.read_text(encoding='utf-8') if path else None
    except OSError:
        return given, None


def script_and_args(words: list) -> list:
    """python3 [-옵션…] <스크립트> <인자…> 의 스크립트부터 — 옵션만 있으면 []"""
    for index, word in enumerate(words):
        if not word.startswith('-'):
            return words[index:]
    return []


def join_lines(command: str) -> str:
    """줄 연속(역슬래시 + 줄바꿈)을 셸처럼 없앤다 — 작은따옴표 안과 겹 역슬래시(\\) 뒤 줄바꿈은 그대로"""
    def drop(match):
        return '' if match.group() == '\\\n' else match.group()

    def joined(match):
        return match.group() if match.group()[0] == "'" else ESCAPE.sub(drop, match.group())
    return QUOTED_OR_ESCAPE.sub(joined, command)


def lead_send_args(command: str):
    """Bash 명령에서 실제 lead-send.py 호출들의 인자 — 호출이 없으면 []. 같은 줄의 다른 명령(rg 'lead-send.py' …)은 보지 않는다.
    따옴표 밖 줄바꿈은 명령 구분(셸과 같다) · 따옴표 안 줄바꿈은 인자에 남는다. # 는 주석으로 보지 않는다(주석이 줄바꿈까지 먹어 다음 줄 명령을 놓치지 않게).
    역슬래시 줄 연속은 먼저 이어 붙인다(나눠 쓴 전송도 한 줄과 같게 본다).
    셸 글로 못 나누면(따옴표가 안 닫힘 등) 명령 전체를 한 인자로 본다(이름이 들었을 때만)"""
    try:
        lexer = shlex.shlex(join_lines(command), posix=True, punctuation_chars=';|&()\n')
        lexer.whitespace_split = True
        lexer.whitespace = ' \t\r'
        lexer.commenters = ''
        tokens = list(lexer)
    except ValueError:
        return [command] if 'lead-send.py' in join_lines(command) else []
    found, segment = [], []
    for token in tokens + [';']:
        if token and set(token) <= SHELL_BREAK:
            words = [word for word in segment if not ENV_SET.match(word)]
            if words and PYTHON.match(os.path.basename(words[0])):
                words = script_and_args(words[1:])
            if words and os.path.basename(words[0]) == 'lead-send.py':
                found.extend(words[1:])
            segment = []
        else:
            segment.append(token)
    return found


def written_text(name: str, tool_input: dict) -> str:
    """Write · Edit · MultiEdit 가 새로 쓰는 글(고치는 부분만 — 그림 경로를 새로 넣는지 보려고)"""
    if name == 'Write':
        return str(tool_input.get('content') or '')
    if name == 'Edit':
        return str(tool_input.get('new_string') or '')
    edits = tool_input.get('edits') if name == 'MultiEdit' else None
    return '\n'.join(str(edit.get('new_string') or '') for edit in edits if isinstance(edit, dict)) if isinstance(edits, list) else ''


def send_file(path: str, cwd: str = '') -> bool:
    """역할 넘김 파일인가 — 본체 docs/knowledge/items 의 실제 경로 아래 <아이템>/send/<역할>.md 만(레포의 같은 하위 경로 · docs/send/… 는 아니다).
    경로 · items 모두 링크를 풀어 본다(여러 팩 본체는 items 가 팩 폴더 링크 — role-send.py 와 같다)"""
    if not path:
        return False
    written = pathlib.Path(os.path.realpath(os.path.join(cwd or os.getcwd(), os.path.expanduser(path))))
    items = pathlib.Path(os.path.realpath(ATHENA_DIR / 'docs' / 'knowledge' / 'items'))
    try:
        parts = written.relative_to(items).parts
    except ValueError:
        return False
    return len(parts) == 3 and parts[1] == 'send' and parts[2].endswith('.md')


def target(data: dict, known: list):
    """막을 대상이면 (무엇, 그림 경로 목록) · 아니면 None — known 은 근거 줄 경로(공백 든 경로를 통째로 읽으려고)"""
    name = str(data.get('tool_name') or '')
    tool_input = data.get('tool_input') or {}
    if name == 'Bash':
        images = [image for arg in lead_send_args(str(tool_input.get('command') or '')) for image in visual_check.images_in(arg, known)]
        return ('아테나에게 그림 보내기', images) if images else None
    if name in ('Write', 'Edit', 'MultiEdit') and send_file(str(tool_input.get('file_path') or ''), str(data.get('cwd') or '')):
        images = visual_check.images_in(written_text(name, tool_input), known)
        return ('다른 역할에게 그림 넘기기', images) if images else None
    return None


def deny(what: str, reason: str) -> None:
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny',
                                             'permissionDecisionReason': f'🚧 {what} 막힘 — {reason}'}}, ensure_ascii=False))


def main() -> None:
    if not os.environ.get('ATHENA_AGENT') or os.environ.get('ATHENA_SEND_GATE') == 'off':
        return
    data = json.load(sys.stdin)
    if not target(data, []):
        return  # 그림을 보내지 않는 호출은 계획서도 읽지 않는다(근거 줄 경로는 공백 든 그림을 더 찾을 뿐 대상을 넓히지 않는다)
    given, text = plan_text()
    found = target(data, [path for path, _ in visual_check.lines(text or '')])
    if not found or not given:
        return
    what, images = found
    if text is None:
        deny(what, f'묶인 계획서 `{given}` 를 읽지 못한다(옮겨졌거나 지워짐) — ATHENA_PLAN 을 지금 계획서 경로로 고치거나 아테나에 계획서를 다시 묶어 달라고 한 뒤 다시 보낸다')
        return
    bases = [data.get('cwd') or os.getcwd(), str(ATHENA_DIR)]
    reason = visual_check.problem(text, str(data.get('transcript_path') or ''), bases, images)
    if reason:
        deny(what, reason)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass  # 관문이 망가져도 일을 막지 않는다
    sys.exit(0)
