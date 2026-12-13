#!/usr/bin/env python3
"""큰 파일 통째 읽기 알림 훅 (PreToolUse · Claude Read · 위임 에이전트만).

왜: 작업자 세션 문맥이 턴마다 커진다 — 2만 자 넘는 파일을 범위 없이 읽은 것이 한 달에 550번(2026-11-29 아테나 실측 · 작업자 세션 1,137개).
  한 번 읽은 글은 그 대화가 끝날 때까지 매 턴 다시 읽힌다.
무엇을: 2만 자 넘는 파일을 offset · limit 없이 열면 막지 않고 한 줄 알림(additionalContext)만 — md 면 scripts/doc-section.mjs 로 절만,
  코드면 grep -n 으로 위치를 찾고 범위로. 전체가 필요하면 그대로 읽어도 된다(규칙을 빼거나 막지 않는다).
빼는 것: gotchas.md · gotchas/*.md(AGENTS.md 2.2 — 전체를 읽는 규칙) · 이미지 · PDF · 노트북 · pages 를 준 읽기 · 아테나 본체 세션(ATHENA_AGENT 없음).
  훅은 scripts/lib/agent_hooks.py 가 위임 세션에만 건다 — ATHENA_AGENT 검사는 같은 설정이 다른 곳에 실려도 아테나에 뜨지 않게 한 번 더.
무슨 일이 있어도 읽기를 막지 않는다(항상 exit 0 · 오류는 조용히 넘긴다).
"""
import json
import os
import pathlib
import shlex
import sys

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
LIMIT = 20000  # 글자 수 — 이보다 크면 알린다
SKIP_SUFFIX = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.pdf', '.ipynb'}
DOC_SUFFIX = {'.md', '.markdown'}


def whole_read_rule(path: pathlib.Path) -> bool:
    """AGENTS.md 2.2 가 전체를 읽으라고 한 지식 베이스 — gotchas.md · gotchas/<폴더>.md"""
    return path.name == 'gotchas.md' or (path.parent.name == 'gotchas' and path.suffix == '.md')


def big_chars(path: pathlib.Path):
    """2만 자 넘으면 글자 수, 아니면 None — 바이트가 2만 이하면 글자도 2만 이하라 읽지 않는다"""
    if not path.is_file() or path.stat().st_size <= LIMIT:
        return None
    chars = len(path.read_text(encoding='utf-8', errors='replace'))
    return chars if chars > LIMIT else None


def notice(path: pathlib.Path, chars: int) -> str:
    quoted = shlex.quote(str(path))
    head = f'📏 {path.name} 은 {chars:,}자다 — 범위 없이 읽으면 이 대화가 끝날 때까지 매 턴 다시 읽힌다.'
    if path.suffix.lower() in DOC_SUFFIX:
        tool = shlex.quote(str(ATHENA_DIR / 'scripts' / 'doc-section.mjs'))
        how = (f' 필요한 절만 읽으려면 `node {tool} {quoted} --list` 로 제목을 보고 `node {tool} {quoted} "<절 제목>"` 으로 그 절만 찍는다'
               '(규칙이 가리키는 절 이름을 그대로 넣는다).')
    else:
        how = f' 필요한 곳만 읽으려면 `grep -n "<찾을 글>" {quoted}` 로 줄 번호를 찾고 Read 의 offset · limit 으로 그 범위만 읽는다.'
    return head + how + ' 전체가 필요하면(사용자가 전체를 요구했거나 · 규칙이 전체 읽기를 시키는 문서) 그대로 읽어도 된다.'


def main() -> None:
    if not os.environ.get('ATHENA_AGENT'):
        return
    data = json.load(sys.stdin)
    if data.get('tool_name') != 'Read':
        return
    tool_input = data.get('tool_input') or {}
    if any(tool_input.get(key) not in (None, '') for key in ('offset', 'limit', 'pages')):
        return
    raw = tool_input.get('file_path')
    if not isinstance(raw, str) or not raw:
        return
    path = pathlib.Path(raw)
    if not path.is_absolute():
        path = pathlib.Path(data.get('cwd') or os.getcwd()) / path
    if path.suffix.lower() in SKIP_SUFFIX or whole_read_rule(path):
        return
    chars = big_chars(path)
    if chars is None:
        return
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PreToolUse', 'additionalContext': notice(path, chars)}}, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass  # 알림일 뿐 — 어떤 오류도 읽기를 막지 않는다
    sys.exit(0)
