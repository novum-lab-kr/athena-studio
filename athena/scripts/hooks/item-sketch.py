#!/usr/bin/env python3
"""pm 이 쓴 흐름 그림 원본(flow.json)을 archify 로 HTML 그림으로 만드는 훅 (PostToolUse · Write · Edit — 역할 pm 에만 건다 · scripts/lib/agent_hooks.py).

왜: pm 은 Bash · Skill 이 없어 그림 도구를 직접 못 돌린다. 시안 전 단계의 사용자 흐름은 archify 형식 JSON 만 쓰고, 그리기 · 검사는 이 훅이 맡는다(2026-12-08 사용자 결정).
무엇을: 쓴 파일이 docs/knowledge/items/<아이템>/sketches/<이름>.flow.json 일 때만
  node <archify>/bin/archify.mjs deliver <diagram_type> <json> <같은 자리 <이름>.flow.html> --quality showcase --json
  을 인자 목록으로 부른다(셸을 거치지 않는다). 결과는 additionalContext 로 pm 에 돌려준다 — 성공이면 HTML 경로, 실패면 검사 결과(이유 줄).
  - 경로는 링크를 푼 실제 경로가 본체 docs/knowledge/items(여러 팩이면 팩 폴더로 가는 링크)를 푼 자리 안일 때만 — 다른 곳은 아무것도 하지 않는다
  - archify(~/.agents/skills/archify · ~/.claude/skills/archify)나 node 가 없으면 그리지 않고 한 줄만 준다
항상 exit 0(에이전트 일을 막지 않는다).
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
from typing import Optional, Tuple

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
ITEM_NAME = re.compile(r'^[a-z0-9][a-z0-9-]*$')  # item-workspace.py 의 아이템 이름과 같다
SKETCH_NAME = re.compile(r'^[a-z0-9][a-z0-9-]*\.flow\.json$')
DIAGRAM_TYPES = ('architecture', 'workflow', 'sequence', 'dataflow', 'lifecycle')  # archify 2.x 가 그리는 종류
MAX_BYTES = 1_000_000  # 흐름 원본은 몇 KB — 이보다 크면 그리지 않는다
TIMEOUT = 60  # deliver 실측 0.2초 · 넉넉히
MAX_REASONS = 8
MAX_TEXT = 2000


def archify_dir() -> Optional[pathlib.Path]:
    """archify 스킬 폴더 — 시험은 ATHENA_ARCHIFY_DIR 로 가짜를 준다"""
    home = pathlib.Path.home()
    candidates = [os.environ.get('ATHENA_ARCHIFY_DIR') or '', home / '.agents/skills/archify', home / '.claude/skills/archify']
    for candidate in candidates:
        if candidate and (pathlib.Path(candidate) / 'bin' / 'archify.mjs').is_file():
            return pathlib.Path(candidate)
    return None


def sketch_of(event: dict) -> Tuple[Optional[pathlib.Path], str]:
    """(쓴 flow.json 의 실제 경로, 이름 규칙 밖이면 안내 한 줄) — 대상이 아니면 (None, '')"""
    path = str((event.get('tool_input') or {}).get('file_path') or '')
    if not path.endswith('.flow.json'):
        return None, ''
    try:
        written, items = pathlib.Path(path).resolve(), (ATHENA_DIR / 'docs' / 'knowledge' / 'items').resolve()
    except (OSError, RuntimeError):
        return None, ''
    folder = written.parent
    if folder.name != 'sketches' or folder.parent.parent != items or not ITEM_NAME.match(folder.parent.name):
        return None, ''
    if not SKETCH_NAME.match(written.name):
        return None, f'흐름 그림 못 만듦 — 파일 이름은 소문자 · 숫자 · - 만(<이름>.flow.json): {written.name}'
    return written, ''


def remote_brands(value, where: str = '') -> 'list[str]':
    """바깥 주소를 가리키는 brand 자리 — archify 는 {url, sha256} brand 를 그리다 말고 받아 온다(권한 확인 없는 바깥 GET · 보안 검토 2026-12-08).
    pm 의 흐름 그림에는 바깥 로고가 필요 없어 문자열이 아닌 brand 와 http(s) 문자열 brand 를 모두 거절한다"""
    found = []
    if isinstance(value, dict):
        for key, child in value.items():
            path = f'{where}/{key}'
            if key == 'brand' and (not isinstance(child, str) or child.lower().startswith(('http:', 'https:'))):
                found.append(path)
            else:
                found += remote_brands(child, path)
    elif isinstance(value, list):
        for index, child in enumerate(value):
            found += remote_brands(child, f'{where}/{index}')
    return found


def archify_env() -> dict:
    """archify 에 넘길 환경 — ARCHIFY_ 로 시작하는 값(사설 주소 허용 등 동작을 바꾸는 스위치)은 뺀다"""
    return {key: value for key, value in os.environ.items() if not key.startswith('ARCHIFY_')}


def reasons_of(result: dict) -> 'list[str]':
    """archify 실패 결과 → 이유 줄. diagnostics 가 없으면 error 글"""
    lines = []
    for diagnostic in result.get('diagnostics') or []:
        if isinstance(diagnostic, dict) and diagnostic.get('message'):
            lines.append(f"- [{diagnostic.get('code') or diagnostic.get('severity') or '오류'}] {diagnostic['message']}")
    if not lines and result.get('error'):
        lines = [f'- {line}' for line in str(result['error']).splitlines() if line.strip()]
    if len(lines) > MAX_REASONS:
        lines = lines[:MAX_REASONS] + [f'- … 외 {len(lines) - MAX_REASONS}개']
    return lines


def draw(sketch: pathlib.Path) -> str:
    """그림을 만들고 pm 에 돌려줄 글"""
    if sketch.stat().st_size > MAX_BYTES:
        return f'흐름 그림 못 만듦 — 파일이 너무 큼({sketch.stat().st_size} 바이트 · 1MB 까지): {sketch}'
    try:
        data = json.loads(sketch.read_text(encoding='utf-8'))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        return f'흐름 그림 검사 실패 — JSON 을 읽지 못함: {error}\n파일: {sketch}'
    diagram_type = data.get('diagram_type') if isinstance(data, dict) else None
    if diagram_type not in DIAGRAM_TYPES:
        return f"흐름 그림 검사 실패 — diagram_type 은 {' · '.join(DIAGRAM_TYPES)} 중 하나(지금: {diagram_type!r})\n파일: {sketch}"
    remote = remote_brands(data)
    if remote:
        return f"흐름 그림 검사 실패 — brand 는 이름 글자만(바깥 주소 · {{url, sha256}} 금지): {' · '.join(remote[:MAX_REASONS])}\n파일: {sketch}"
    archify, node = archify_dir(), shutil.which('node')
    if not archify:
        return '그림 못 만듦(archify 없음) — flow.json 은 그대로 두고 화면 틀로 넘어간다'
    if not node:
        return '그림 못 만듦(node 없음) — flow.json 은 그대로 두고 화면 틀로 넘어간다'
    html = sketch.with_name(sketch.name[:-len('.json')] + '.html')
    if html.is_symlink():
        return f'흐름 그림 못 만듦 — 결과 자리가 링크라 쓰지 않는다: {html}'
    try:
        finished = subprocess.run([node, str(archify / 'bin' / 'archify.mjs'), 'deliver', diagram_type, str(sketch), str(html), '--quality', 'showcase', '--json'],
                                  cwd=str(archify), env=archify_env(), capture_output=True, text=True, timeout=TIMEOUT)
    except subprocess.TimeoutExpired:
        return f'흐름 그림 못 만듦 — archify 가 {TIMEOUT}초 안에 끝나지 않음'
    except OSError as error:
        return f'흐름 그림 못 만듦 — archify 를 부르지 못함: {error}'
    try:
        result = json.loads(finished.stdout)
    except json.JSONDecodeError:
        result = {}
    if finished.returncode == 0 and result.get('ok'):
        return f'흐름 그림 만듦: {html} — 파일을 열어 읽지 말고(그림 도구가 만든 완성본 · 크다) 이 경로로 바로 Artifact 를 불러 링크를 사용자에게 준다'
    reasons = reasons_of(result) or [f'- {line}' for line in (finished.stderr or '').strip().splitlines()[-3:]] or [f'- 종료 코드 {finished.returncode}']
    stale = ' · 같은 자리의 옛 HTML 은 이번 내용이 아니다' if html.exists() else ''
    return f"흐름 그림 검사 실패({result.get('stage') or '알 수 없음'}) — flow.json 을 고쳐 다시 쓴다{stale}\n파일: {sketch}\n" + '\n'.join(reasons)


def main() -> None:
    if not os.environ.get('ATHENA_AGENT'):
        return
    try:
        event = json.load(sys.stdin)
    except Exception:
        return
    sketch, notice = sketch_of(event)
    if not sketch and not notice:
        return
    try:
        text = notice or draw(sketch)
    except Exception as error:  # 훅이 깨져도 pm 일은 이어 간다
        text = f'흐름 그림 못 만듦 — 훅 오류: {error}'
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PostToolUse', 'additionalContext': text[:MAX_TEXT]}}, ensure_ascii=False))


if __name__ == '__main__':
    main()
