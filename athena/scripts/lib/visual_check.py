"""시안 근거 줄 검사 — 시안 · 화면 캡처를 보내기 전에 에이전트가 그 그림을 직접 열어 봤는지(scripts/hooks/send-gate.py 가 쓴다).

근거 줄(계획서 Checkpoint · 보낼 때마다 한 줄): `- Visual check: <직접 연 캡처 경로> — <전과 달라진 점>`
통과 조건(모두):
  1. 근거 줄이 있고 경로 · 달라진 점이 둘 다 비지 않았다
  2. 경로의 파일이 있다(상대 경로는 작업 폴더 · 본체 기준)
  3. 이 대화(transcript)에서 그 파일을 Read 해 그림을 받았고(성공한 tool_result — 오류 · 결과 없음은 안 친다),
     그 Read 가 그 파일을 마지막으로 Write · Edit 한 뒤다(고친 뒤 다시 봤다)
  4. 그 Read 뒤에 파일이 바뀌지 않았다 — 캡처는 보통 Bash 로 다시 찍어 덮으니 파일 수정 시각이 마지막 Read 시각보다 뒤면 안 본 것으로 친다(시각이 없는 Read 는 근거로 안 친다)
근거 줄은 계획서 Checkpoint 절(코드 블록 밖 제목)의 코드 블록 밖 줄만 친다(완료 조건 · 예시로 적은 줄은 근거가 아니다).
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
EXT = r'\.(?:png|jpe?g|webp|gif)'
IMAGE = re.compile(r'[\w./~@%+-]+' + EXT + r'\b', re.I)
# 공백이 든 경로도 통째로 — Markdown 링크 대상 · 따옴표 · 백틱 · <…> 안
def _wrapped(left: str, right: str) -> str:
    """감싼 경로 한 갈래 — 공백이 들면 / · ~/ · ./ · ../ 로 시작해야 한다(따옴표 안 문장을 경로로 읽지 않게)"""
    stop = re.escape(left + right) + r'\n'
    # Markdown 링크 대상은 짝이 맞는 괄호 한 겹까지 경로 글자다 — [시안](/tmp/화면 (1).png)
    pair = r'|\([^()\n]*\)' if right == ')' else ''
    return (re.escape(left) + r'((?:[~.]{0,2}/(?:[^' + stop + r']' + pair + r')*?|(?:[^' + stop + r'\s]' + pair + r')+?)'
            + EXT + r')' + re.escape(right))


WRAPPED = re.compile('|'.join(_wrapped(left, right) for left, right in (('](', ')'), ('`', '`'), ('"', '"'), ("'", "'"), ('<', '>'))), re.I)
# 펜스 줄 — 여는 펜스의 글자(` · ~)와 길이를 기억하고, 같은 글자로 그 길이 이상인 펜스(뒤에 글 없음)에서 닫는다. 앞 공백은 3칸까지 — 네 칸부터는 들여쓴 예시다(CommonMark)
FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')
HEADING = re.compile(r'^## ')
BLOCK_BYTES = 8 * 1024 * 1024
EDIT_TOOLS = {'Write', 'Edit', 'MultiEdit', 'NotebookEdit'}


def checkpoint_text(plan_text: str) -> str:
    """Checkpoint 절에서 코드 블록 밖의 줄만 — 문서 처음부터 펜스를 따라가 코드 블록 밖의 `## ` 제목으로만 절의 시작 · 끝을 정한다
    (코드 블록 안 예시 제목 · 근거 줄은 치지 않는다 · lib/live-check.mjs checkpointText 와 같은 규칙)"""
    kept, fence, inside = [], '', False
    for row in (plan_text or '').split('\n'):
        mark = FENCE.match(row)
        if fence:
            if mark and mark.group(1)[0] == fence[0] and len(mark.group(1)) >= len(fence) and not mark.group(2).strip():
                fence = ''
            continue
        if mark:
            fence = mark.group(1)
            continue
        if HEADING.match(row):
            if inside:
                break
            inside = row.rstrip() == '## Checkpoint'
            continue
        if inside:
            kept.append(row)
    return '\n'.join(kept)


def lines(plan_text: str) -> list:
    """Checkpoint 의 근거 줄 → [(경로, 달라진 점)] — 줄 안 ` 는 걷는다"""
    found = []
    for raw in LINE.findall(checkpoint_text(plan_text)):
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


def rows_backward(transcript: str):
    """대화 기록 줄을 끝에서부터 — BLOCK_BYTES 씩 앞으로 읽어 오래된 Read 도 찾는다(필요한 만큼만 읽는다)"""
    try:
        handle = open(transcript, 'rb')
    except (OSError, TypeError):
        return
    with handle:
        handle.seek(0, os.SEEK_END)
        position, rest = handle.tell(), b''
        while position > 0:
            step = min(BLOCK_BYTES, position)
            position -= step
            handle.seek(position)
            chunk = handle.read(step) + rest
            parts = chunk.split(b'\n')
            rest = parts.pop(0) if position > 0 else b''
            for row in reversed(parts):
                yield row
        if rest:
            yield rest


def image_ok(item: dict) -> bool:
    """Read 의 tool_result 가 그림을 받은 성공인가 — 오류(is_error) · 글자만 온 결과는 아니다"""
    content = item.get('content')
    return not item.get('is_error') and isinstance(content, list) and any(isinstance(part, dict) and part.get('type') == 'image' for part in content)


def given_path(tool_input) -> str:
    """도구 입력의 파일 경로(실제 경로) · 없으면 ''"""
    given = (tool_input.get('file_path') or tool_input.get('notebook_path')) if isinstance(tool_input, dict) else None
    return os.path.realpath(os.path.expanduser(given)) if isinstance(given, str) and given else ''


def last_reads(transcript: str, targets: set) -> dict:
    """그림마다 마지막 판정 {실제 경로: Read 시각(초) · 고친 뒤 안 봤으면 None} — 끝에서부터 읽어 그림마다 처음 만난 것이 마지막.
    성공한 Read 를 만나면 그 시각 · Write · Edit 를 먼저 만나면 None(고친 뒤 안 봄) · 실패한 Read · 시각을 모르는 Read 는 건너뛴다
    (시각을 모르면 그 뒤에 다시 찍었는지 가를 수 없다). 끝까지 못 찾으면 None"""
    decided, results = {}, {}
    for row in rows_backward(transcript):
        if len(decided) == len(targets):
            break
        try:
            entry = json.loads(row.decode('utf-8', errors='replace'))
        except ValueError:
            continue
        content = ((entry.get('message') or {}).get('content')) if isinstance(entry, dict) else None
        for item in reversed(content) if isinstance(content, list) else []:
            if not isinstance(item, dict):
                continue
            if item.get('type') == 'tool_result':
                results[item.get('tool_use_id')] = image_ok(item)
                continue
            if item.get('type') != 'tool_use':
                continue
            path = given_path(item.get('input'))
            if path not in targets or path in decided:
                continue
            name = str(item.get('name') or '')
            if name in EDIT_TOOLS:
                decided[path] = None
            elif name == 'Read' and results.get(item.get('id')) and when(entry) is not None:
                decided[path] = when(entry)
    return decided


def seen_after_edit(path: pathlib.Path, read_at) -> bool:
    """마지막 Write · Edit 뒤에 그림을 받은 Read 가 있고(시각을 안다), 그 Read 뒤에 파일이 다시 바뀌지 않았나(Bash 로 다시 찍기 — 수정 시각)"""
    if read_at is None:
        return False
    try:
        return os.path.getmtime(path) <= read_at
    except OSError:
        return False


def problem(plan_text: str, transcript: str, bases: list, images: list = None) -> str:
    """막을 이유 한 줄 · 통과면 '' — images 는 보낼 글에 든 그림 경로(없으면 근거 줄 아무거나 하나가 통과하면 된다)"""
    how = '그림을 Read 로 직접 열어 본 뒤 계획서 Checkpoint 에 `- Visual check: <그 경로> — <전과 달라진 점>` 한 줄을 적고 다시 보낸다'
    found = lines(plan_text)
    if not found:
        return f'시안 근거 줄이 없다 — {how}'
    reads = last_reads(transcript, {os.path.realpath(resolve(path, bases)) for path, _ in found if path})
    checked = {}
    for path, change in found:
        real = resolve(path, bases)
        if not path or not change:
            reason = f'근거 줄 `{path or "(빈 경로)"}` 에 전과 달라진 점이 없다'
        elif not real.exists():
            reason = f'근거 줄의 `{path}` 파일이 없다'
        elif not seen_after_edit(real, reads.get(os.path.realpath(real))):
            reason = f'`{path}` 를 이 대화에서 (마지막으로 고치거나 다시 찍은 뒤) Read 로 열어 그림을 받은 적이 없다'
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


def images_in(text: str, known: list = None) -> list:
    """글 안의 그림 경로(.png · .jpg · .jpeg · .webp · .gif) — 주소(http)는 뺀다.
    공백이 든 경로는 Markdown 링크 대상 · 따옴표 · 백틱 · <…> 안이거나 known(근거 줄 경로)과 글자 그대로 같을 때 통째로 읽는다"""
    rest = text or ''
    # 감싼 경로를 먼저 끝까지 읽는다 — known 을 먼저 빼면 "<원본>.png (1).png" 처럼 근거 줄 경로로 시작하는 다른 파일을 놓친다
    found = [next(group for group in match.groups() if group).strip() for match in WRAPPED.finditer(rest)]
    rest = WRAPPED.sub(' ', rest)
    for path in sorted({path for path in known or [] if path and ' ' in path}, key=len, reverse=True):
        # 경로 전체가 맞을 때만 — 앞뒤에 경로 글자가 붙으면(/tmp/주문 화면.png.webp) 다른 파일이다(문장 끝 마침표는 허용)
        whole = re.compile(r'(?<![\w./~@%+-])' + re.escape(path) + r'(?![\w/~@%+-]|\.[\w./~@%+-])')
        if whole.search(rest):
            found.append(path)
            rest = whole.sub(' ', rest)
    found.extend(IMAGE.findall(rest))
    return [path for path in found if '://' not in path and not path.startswith('//')]
