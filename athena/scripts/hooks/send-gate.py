#!/usr/bin/env python3
"""시안 보내기 관문 (PreToolUse · 위임 에이전트만 — scripts/lib/agent_hooks.py 가 건다).

왜: 에이전트가 시안 · 화면 캡처를 열어 보지 않고 "끝" 으로 보냈다(2026-12-14 2주 점검 · 계획서 plans/refactor/20261214-에이전트-시니어화-…).
  경고는 무시돼 막는다(결정 D1).
무엇을 막나:
  - Bash 로 lead-send.py 를 부르는데 글에 그림 경로(.png · .jpg · .jpeg · .webp · .gif)가 있을 때
  - 역할 넘김 파일(docs/knowledge/items/<아이템>/send/<역할>.md)을 Write · Edit · MultiEdit 하는데 새 글에 그림 경로가 있을 때
Artifact 올리기는 막지 않는다 — Artifact 를 가진 pm · design 은 Bash 가 없어 자기 HTML 을 찍지 못하고, 실제 화면 확인은 앱 담당이 한다(결정 R1 · D2).
통과 조건은 scripts/lib/visual_check.py — 계획서 `- Visual check: <경로> — <전과 달라진 점>` 줄 · 그 파일을 고친 뒤 이 대화에서 Read.
막으면 이유와 푸는 법을 한 줄로 돌려준다(permissionDecision deny). 끄기: 환경 ATHENA_SEND_GATE=off.
계획서를 못 찾거나 훅이 망가지면 막지 않는다(묶인 계획서 없는 세션 · 오류는 통과 — exit 0).
"""
import json
import os
import pathlib
import re
import sys

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
import visual_check  # noqa: E402

SEND_FILE = re.compile(r'/send/[^/]+\.md$')
LEAD_SEND = re.compile(r'lead-send\.py')


def plan_text() -> str:
    """묶인 계획서 글 — pane 기록 → ATHENA_PLAN 순(pane_request.plan_of). 못 찾으면 ''.
    pane_request 는 import 때 prompt-menu.json 을 읽으니 여기서 늦게 불러온다(athena-studio gotchas)"""
    try:
        import pane_request
        import agent_turn
        path = agent_turn.plan_path(pane_request.plan_of(pane_request.caller_pane()))
    except Exception:
        path = None
    if path is None:
        return ''
    try:
        return path.read_text(encoding='utf-8')
    except OSError:
        return ''


def written_text(name: str, tool_input: dict) -> str:
    """Write · Edit · MultiEdit 가 새로 쓰는 글(고치는 부분만 — 그림 경로를 새로 넣는지 보려고)"""
    if name == 'Write':
        return str(tool_input.get('content') or '')
    if name == 'Edit':
        return str(tool_input.get('new_string') or '')
    edits = tool_input.get('edits') if name == 'MultiEdit' else None
    return '\n'.join(str(edit.get('new_string') or '') for edit in edits if isinstance(edit, dict)) if isinstance(edits, list) else ''


def target(data: dict):
    """막을 대상이면 (무엇, 그림 경로 목록) · 아니면 None"""
    name = str(data.get('tool_name') or '')
    tool_input = data.get('tool_input') or {}
    if name == 'Bash':
        command = str(tool_input.get('command') or '')
        images = visual_check.images_in(command) if LEAD_SEND.search(command) else []
        return ('아테나에게 그림 보내기', images) if images else None
    if name in ('Write', 'Edit', 'MultiEdit') and SEND_FILE.search(str(tool_input.get('file_path') or '')):
        images = visual_check.images_in(written_text(name, tool_input))
        return ('다른 역할에게 그림 넘기기', images) if images else None
    return None


def main() -> None:
    if not os.environ.get('ATHENA_AGENT') or os.environ.get('ATHENA_SEND_GATE') == 'off':
        return
    data = json.load(sys.stdin)
    found = target(data)
    if not found:
        return
    text = plan_text()
    if not text:
        return
    what, images = found
    bases = [data.get('cwd') or os.getcwd(), str(ATHENA_DIR)]
    reason = visual_check.problem(text, str(data.get('transcript_path') or ''), bases, images)
    if not reason:
        return
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny',
                                             'permissionDecisionReason': f'🚧 {what} 막힘 — {reason}'}}, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass  # 관문이 망가져도 일을 막지 않는다
    sys.exit(0)
