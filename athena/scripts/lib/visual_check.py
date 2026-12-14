"""시안 근거 줄 검사 — 시안 · 화면 캡처를 보내기 전에 에이전트가 그 그림을 직접 열어 봤는지(scripts/hooks/send-gate.py 가 쓴다).

근거 줄(계획서 Checkpoint · 보낼 때마다 한 줄): `- Visual check: <직접 연 캡처 경로> — <전과 달라진 점>`
통과 조건(모두):
  1. 근거 줄이 있고 경로 · 달라진 점이 둘 다 비지 않았다
  2. 경로의 파일이 있다(상대 경로는 작업 폴더 · 본체 기준)
  3. 이 대화(transcript)에서 그 파일을 Read 했고, 그 Read 가 그 파일을 마지막으로 Write · Edit 한 뒤다(고친 뒤 다시 봤다)
  4. 그 Read 뒤에 파일이 바뀌지 않았다 — 캡처는 보통 Bash 로 다시 찍어 덮으니 파일 수정 시각이 마지막 Read 시각보다 뒤면 안 본 것으로 친다
보낼 글에 그림 경로가 있으면 그 그림마다 근거 줄이 있어야 한다.
"""
import datetime
import json
import os
import pathlib
import re

LINE = re.compile(r'^- Visual check:\s*(.*)$', re.M)
# 경로와 달라진 점을 가르는 줄표 — ' — ' (앞뒤 공백)
SPLIT = re.compile(r'\s+[—–-]{1,2}\s+')
IMAGE = re.compile(r'[\w./~@%+-]+\.(?:png|jpe?g|webp|gif)\b', re.I)
TAIL_BYTES = 8 * 1024 * 1024
EDIT_TOOLS = {'Write', 'Edit', 'MultiEdit', 'NotebookEdit'}


def lines(plan_text: str) -> list:
    """근거 줄 → [(경로, 달라진 점)] — 줄 안 ` 는 걷는다"""
    found = []
    for raw in LINE.findall(plan_text or ''):
        parts = SPLIT.split(raw.replace('`', '').strip(), maxsplit=1)
        found.append((parts[0].strip(), parts[1].strip() if len(parts) > 1 else ''))
    return found


def resolve(path: str, bases: list) -> pathlib.Path:
    """경로 → 실제 파일(없으면 첫 후보) — ~ · 절대 · 작업 폴더 · 본체 기준 상대"""
    expanded = pathlib.Path(os.path.expanduser(path))
    if expanded.is_absolute():
        return expanded
    for base in bases:
        if base and (pathlib.Path(base) / expanded).exists():
            return pathlib.Path(base) / expanded
    return pathlib.Path(bases[0] or '.') / expanded


def when(entry: dict):
    """대화 기록 줄의 시각(초) · 없거나 못 읽으면 None — '2026-12-14T11:14:41.432Z' 꼴"""
    stamp = entry.get('timestamp')
    if not isinstance(stamp, str):
        return None
    try:
        return datetime.datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp()
    except ValueError:
        return None


def tool_uses(transcript: str) -> list:
    """대화 기록의 도구 호출 [(이름, 입력, 시각 · 없으면 None)] — 시간 순 · 끝부분 TAIL_BYTES 만 읽는다"""
    found = []
    try:
        with open(transcript, 'rb') as handle:
            handle.seek(0, os.SEEK_END)
            handle.seek(max(0, handle.tell() - TAIL_BYTES))
            raw = handle.read().decode('utf-8', errors='replace')
    except (OSError, TypeError):
        return found
    for row in raw.splitlines():
        try:
            entry = json.loads(row)
        except ValueError:
            continue
        content = ((entry.get('message') or {}).get('content')) if isinstance(entry, dict) else None
        for item in content if isinstance(content, list) else []:
            if isinstance(item, dict) and item.get('type') == 'tool_use':
                found.append((str(item.get('name') or ''), item.get('input') or {}, when(entry)))
    return found


def seen_after_edit(path: pathlib.Path, uses: list) -> bool:
    """이 대화에서 마지막 Write · Edit 뒤에 Read 했고, 그 Read 뒤에 파일이 다시 바뀌지 않았나(Bash 로 다시 찍기 — 수정 시각)"""
    target = os.path.realpath(path)
    last_read = last_edit = -1
    read_at = None
    for index, (name, tool_input, at) in enumerate(uses):
        given = tool_input.get('file_path') or tool_input.get('notebook_path') if isinstance(tool_input, dict) else None
        if not isinstance(given, str) or os.path.realpath(os.path.expanduser(given)) != target:
            continue
        if name == 'Read':
            last_read, read_at = index, at
        elif name in EDIT_TOOLS:
            last_edit = index
    if last_read <= last_edit:
        return False
    try:
        changed_at = os.path.getmtime(path)
    except OSError:
        return False
    return read_at is None or changed_at <= read_at


def problem(plan_text: str, transcript: str, bases: list, images: list = None) -> str:
    """막을 이유 한 줄 · 통과면 '' — images 는 보낼 글에 든 그림 경로(없으면 근거 줄 아무거나 하나가 통과하면 된다)"""
    how = '그림을 Read 로 직접 열어 본 뒤 계획서 Checkpoint 에 `- Visual check: <그 경로> — <전과 달라진 점>` 한 줄을 적고 다시 보낸다'
    found = lines(plan_text)
    if not found:
        return f'시안 근거 줄이 없다 — {how}'
    uses = tool_uses(transcript)
    checked = {}
    for path, change in found:
        real = resolve(path, bases)
        if not path or not change:
            reason = f'근거 줄 `{path or "(빈 경로)"}` 에 전과 달라진 점이 없다'
        elif not real.exists():
            reason = f'근거 줄의 `{path}` 파일이 없다'
        elif not seen_after_edit(real, uses):
            reason = f'`{path}` 를 이 대화에서 (마지막으로 고치거나 다시 찍은 뒤) Read 로 열어 본 적이 없다'
        else:
            reason = ''
        checked[os.path.realpath(real)] = reason
    if images:
        for image in images:
            real = os.path.realpath(resolve(image, bases))
            if real not in checked:
                return f'보낼 그림 `{image}` 의 근거 줄이 없다 — {how}'
            if checked[real]:
                return f'{checked[real]} — {how}'
        return ''
    if any(not reason for reason in checked.values()):
        return ''
    return f'{next(iter(checked.values()))} — {how}'


def images_in(text: str) -> list:
    """글 안의 그림 경로(.png · .jpg · .jpeg · .webp · .gif) — 주소(http)는 뺀다"""
    return [match for match in IMAGE.findall(text or '') if '://' not in match and not match.startswith('//')]
