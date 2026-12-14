#!/usr/bin/env python3
"""계획서 done 쓰기 관문 (PreToolUse · Write|Edit|MultiEdit · reviewer 를 뺀 위임 에이전트 — scripts/lib/agent_hooks.py 가 건다).

왜: 서버 · 데이터 작업은 운영 응답을 보지 않고 끝으로 올렸다(2026-12-14 2주 점검 · 결정 D1). 현황판 이동 · 자동 완료 · local-finish 는
  scripts/lib/live-check.mjs 로 막지만, 레포 변경 없는 일은 에이전트가 계획서에 `- Status: done` 을 직접 쓴다 — 그 길도 같은 판정으로 막는다.
무엇을 막나: 본체 plans/ 아래 .md 를 지금 done 이 아닌데 done 으로 바꾸는 쓰기 · 서버 · 데이터 계획서인데 `- Live check: 전 … · 후 …` 줄이 없거나 빈 칸일 때.
판정은 live-check.mjs CLI 한 곳(이 파일은 바뀔 글만 만든다). 끄기: 팩 `"liveCheck": { "off": true }`.
Bash(sed 등)로 계획서를 고치는 길은 보지 않는다. 훅이 망가지거나 node 가 없으면 막지 않는다(exit 0).
"""
import json
import os
import pathlib
import subprocess
import sys

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
PLANS_DIR = os.path.realpath(ATHENA_DIR / 'plans')


def plan_file(tool_input: dict):
    """고치는 파일이 본체 계획서면 그 경로 · 아니면 None"""
    given = tool_input.get('file_path')
    if not isinstance(given, str) or not given.endswith('.md'):
        return None
    real = os.path.realpath(os.path.expanduser(given))
    return real if real.startswith(PLANS_DIR + os.sep) else None


def replaced(text: str, old: str, new: str, every: bool) -> str:
    """Edit 한 번을 글에 적용 — 못 찾으면 그대로(그 Edit 는 어차피 실패한다)"""
    if not old:
        return text
    return text.replace(old, new) if every else text.replace(old, new, 1)


def after_text(name: str, tool_input: dict, before: str):
    """이 쓰기 뒤의 계획서 글 · 모르면 None"""
    if name == 'Write':
        content = tool_input.get('content')
        return content if isinstance(content, str) else None
    if name == 'Edit':
        return replaced(before, str(tool_input.get('old_string') or ''), str(tool_input.get('new_string') or ''), bool(tool_input.get('replace_all')))
    edits = tool_input.get('edits') if name == 'MultiEdit' else None
    if not isinstance(edits, list):
        return None
    text = before
    for edit in edits:
        if isinstance(edit, dict):
            text = replaced(text, str(edit.get('old_string') or ''), str(edit.get('new_string') or ''), bool(edit.get('replace_all')))
    return text


def main() -> None:
    if not os.environ.get('ATHENA_AGENT'):
        return
    data = json.load(sys.stdin)
    name = str(data.get('tool_name') or '')
    tool_input = data.get('tool_input') or {}
    path = plan_file(tool_input) if isinstance(tool_input, dict) else None
    if not path:
        return
    try:
        before = pathlib.Path(path).read_text(encoding='utf-8')
    except OSError:
        before = ''
    after = after_text(name, tool_input, before)
    if after is None:
        return
    result = subprocess.run(['node', str(ATHENA_DIR / 'scripts/lib/live-check.mjs'), path], input=after, text=True,
                            capture_output=True, timeout=20)
    reason = result.stdout.strip()
    if result.returncode != 0 or not reason:
        return
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'permissionDecision': 'deny',
                                             'permissionDecisionReason': f'🚧 계획서 done 막힘 — {reason}'}}, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass  # 관문이 망가져도 일을 막지 않는다
    sys.exit(0)
