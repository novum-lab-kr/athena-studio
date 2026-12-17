#!/usr/bin/env python3
"""긴 Bash 출력 줄이기 훅 (PostToolUse · Claude Bash · 위임 에이전트만).

왜: 명령 출력은 그 대화가 끝날 때까지 매 턴 다시 읽힌다 — 최근 4일 작업자 대화 457개에서 8,000자 넘는 출력이 Bash 의 10%(2,177번)인데
  글자로는 절반이 넘었다(2026-12-17 실측). 이미 Claude Code 가 자른 출력 703건에서 전문을 되읽은 것은 24~29% 였다.
무엇을: 성공한 명령의 출력이 LIMIT 자를 넘으면 전문을 이 대화의 tool-results 폴더에 파일로 남기고, 대화에는 앞 · 오류 줄 · 뒤 · 파일 경로만 싣는다
  (hookSpecificOutput.updatedToolOutput — 대화에 실리는 글만 바뀐다. 명령 · 종료 코드는 그대로).
  Claude Code 는 실패한 명령(종료 코드 0 아님)에는 이 훅을 부르지 않는다 — 실패 원문은 Claude Code 가 싣는 그대로다.
빼는 것: 전체를 읽으라는 문서(gotchas · judgment · rules · AGENTS.md · CLAUDE.md · 계획서 · 이슈) · 검증 · 커밋 · PR 스크립트 출력(보고에 그대로 붙인다) ·
  남긴 전문을 다시 읽는 명령 · 리뷰어가 코드를 읽는 명령(전체를 보는 것이 일이다) · 그림 출력 · 아테나 본체 세션(ATHENA_AGENT 없음).
  시험 실패가 보이는 출력도 그대로 둔다 — `npm test | tee` 처럼 파이프로 종료 0 이 되면 실패 원문이 이 훅까지 온다.
  Claude Code 가 먼저 자른 것(3만 자 넘음)이면 앞 · 뒤 FAILED_EDGE 자씩과 가운데 실패 줄 · 그 주변을 싣는다 — 그대로 돌려주면 앞 2KB 만 실린다(2026-12-17 실측).
비밀값: 전문 파일은 0600(대화 기록 .jsonl 과 같다) · 같은 대화 폴더라 Claude Code 가 대화 기록을 지울 때(기본 30일) 같이 지워진다.
  Claude Code 가 먼저 남긴 파일(3만 자 넘는 출력 · 0644)도 0600 으로 좁힌다. 값을 찍는 명령은 secret-guard.py 가 실행 전에 막는다.
끄기: ATHENA_BASH_TRIM=off. 전문을 남기지 못하면 줄이지 않는다. 오류는 조용히 넘긴다(항상 exit 0).
"""
import json
import os
import pathlib
import re
import stat
import sys

LIMIT = 8000          # 이보다 길면 줄인다
EDGE = 1800           # 앞 · 뒤에 남기는 글자
FAILED_EDGE = 7500    # 시험 실패가 보이는데 Claude Code 가 먼저 자른 출력이면 앞 · 뒤에 남기는 글자
FAILED_CHARS = 5000   # 그때 가운데에서 건지는 시험 실패 · 주변 줄의 전체 글자 — 앞 · 뒤와 합쳐 2만 자
FAILED_AROUND = (2, 20)  # 시험 실패 줄의 앞 · 뒤로 같이 싣는 줄 수
FAILED_LINE = 500     # 그 줄 하나의 글자
SCAN_LINE = 2000      # 오류 줄인지 볼 때 한 줄에서 보는 글자
ERROR_CHARS = 1000    # 가운데에서 건지는 오류 줄의 전체 글자
ERROR_LINE = 200      # 오류 줄 하나의 글자
MAX_FILE = 20_000_000  # 이보다 큰 전문은 읽지 않는다 — Claude Code 가 자른 그대로 둔다

# 전체를 읽으라는 문서 · 그대로 보고하는 스크립트 · 남긴 전문을 다시 읽는 명령
KEEP_COMMAND = re.compile(
    r'\b(?:gotchas|judgment|rules|AGENTS|CLAUDE)\.md\b|\bgotchas/|\b(?:plans|issues)/[^\n;|&]{0,300}\.md\b'
    r'|\bscripts/verify/|\b(?:commit|ship|review-wait|local-finish)\.(?:sh|mjs)\b|/tool-results/|\$\{?ATHENA_PLAN\b')
REVIEWERS = {'reviewer', 'security-reviewer'}
READ_CODE = re.compile(r'\b(?:cat|sed|head|tail|nl|awk|rg|[ef]?grep)\b|\bgit\b[^\n;|&]{0,300}\s(?:diff|show|log|blame)\b|\bgh\s+pr\s+diff\b')
# 되풀이(* · +)는 길이를 묶거나 줄 맨 앞에만 쓴다 — 긴 한 줄에서 느려지면 명령마다 훅 제한 시간까지 멈춘다
FAILED_TEST = re.compile(
    r'^(?:[ \t]|\x1b\[[\d;]{0,20}m)*(?:FAIL\b|--- FAIL\b|FAILED \(|not ok\b|[✖✗✘❌]|[ℹ#] fail [1-9])'
    r'|(?<![\d.])[1-9]\d{0,6} (?:failed|failing)\b|\b(?:TEST|result:) FAILED\b|\b[Ff]ailures: [1-9]|실패 [1-9]', re.M)
FAILED_CASE = re.compile(r'^ERROR: ')  # unittest 의 예외 머리 줄 — 빌드 로그에도 흔해 실패 판정에는 쓰지 않는다
# pytest 는 실패 절 안의 'E   ' 줄이 진단이다 — 절 밖(통과 사례의 출력 등)의 E 줄은 보지 않는다
PYTEST_SECTION = re.compile(r'^(?:\x1b\[[\d;]{0,20}m)*={3,} (?:(FAILURES|ERRORS)|PASSES|XFAILURES|XPASSES|warnings summary|short test summary info)\b')
PYTEST_CASE = re.compile(r'^(?:\x1b\[[\d;]{0,20}m)*E[ \t]')
ERROR_TEXT = re.compile(r'\b(?:error|errors|fail|failed|failure|exception|traceback|fatal|panic)\b|\wError\b|\bnot ok\b|[✖✗❌]|오류|실패', re.I)
NO_ERROR = re.compile(r'\b0 (?:errors?|failed|failures?)\b|\b(?:errors?|fail|failed|failures?)[:=]? 0\b|(?:오류|실패) 0', re.I)


def keep_whole(command: str, agent: str) -> bool:
    return bool(KEEP_COMMAND.search(command)) or (agent in REVIEWERS and bool(READ_CODE.search(command)))


def results_dir(payload: dict):
    """이 대화의 tool-results 폴더 — Claude Code 가 긴 출력을 남기는 자리와 같다. 대화 기록 자리를 모르면 None"""
    transcript = pathlib.Path(str(payload.get('transcript_path') or ''))
    if not transcript.is_absolute() or transcript.suffix != '.jsonl' or not transcript.parent.is_dir():
        return None
    return transcript.with_suffix('') / 'tool-results'


def saved_by_claude(response: dict, folder: pathlib.Path):
    """Claude Code 가 이미 남긴 전문 (경로, 글) — 권한을 0600 으로 좁힌다. 이 대화 폴더 밖 · 링크 · 너무 크면 None"""
    path = pathlib.Path(str(response['persistedOutputPath']))
    if path.parent.resolve() != folder.resolve():
        return None
    handle = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(handle, 'rb') as source:
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode):
            return None
        os.fchmod(handle, 0o600)
        if info.st_size > MAX_FILE:
            return None
        return path, source.read().decode('utf-8', errors='replace')


def save(folder: pathlib.Path, tool_use_id: str, text: str):
    """전문을 0600 새 파일로 — 이름은 도구 호출 id"""
    if not re.fullmatch(r'[\w-]{1,100}', tool_use_id):
        return None
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = folder / f'athena-{tool_use_id}.txt'
    handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(handle, 'w', encoding='utf-8', errors='replace') as out:
        out.write(text)
    return path


def edges(text: str, edge: int):
    """앞 · 뒤 글이 끝나고 시작하는 자리 — 되도록 줄 끝에 맞춘다(한 줄이 아주 길면 글자로 자른다)"""
    head = text.rfind('\n', edge // 2, edge) + 1 or edge
    start = len(text) - edge
    newline = text.find('\n', start, start + edge // 2)
    return head, newline + 1 if newline >= 0 else start


def error_lines(text: str, first_line: int) -> list:
    found, used = [], 0
    for number, line in enumerate(text.split('\n'), first_line):
        # '0 errors' 같은 구절만 지우고 본다 — 같은 줄의 진짜 중단 사유는 남긴다
        if not ERROR_TEXT.search(NO_ERROR.sub(' ', line[:SCAN_LINE])):
            continue
        shown = f'{number}: {line.strip()[:ERROR_LINE]}'
        if used + len(shown) > ERROR_CHARS:
            found.append('(오류 줄이 더 있다 — 전문에서 찾는다)')
            break
        found.append(shown)
        used += len(shown)
    return found


def failed_blocks(text: str, first: int, last: int, path: pathlib.Path) -> list:
    """생략한 first~last 줄의 시험 실패와 그 주변(Expected · Received · traceback) — 겹치면 한 덩어리로, FAILED_CHARS 자까지"""
    lines = text.split('\n')
    before, after = FAILED_AROUND
    found, used, shown_to, full, missed = [], 0, first - 1, False, 0
    in_pytest = False
    for index, line in enumerate(lines):
        scanned = line[:SCAN_LINE]
        section = PYTEST_SECTION.match(scanned)
        if section:
            in_pytest = bool(section[1])
        diagnosis = in_pytest and PYTEST_CASE.match(scanned)
        if not diagnosis and not FAILED_TEST.search(scanned) and not FAILED_CASE.search(scanned):
            continue
        if full:
            missed += shown_to <= index < last
            continue
        start, end = max(shown_to, index - before), min(last, index + after + 1)
        if found and shown_to < start < end:
            found.append('…')
        for number in range(start, end):
            shown = f'{number + 1}: {lines[number][:FAILED_LINE]}'
            if used + len(shown) > FAILED_CHARS:
                full, missed = True, int(number <= index)
                break
            found.append(shown)
            used += len(shown) + 1
            shown_to = number + 1
    if full:
        found.append(f'(글자 상한으로 실패 줄 {missed}개와 주변을 더 싣지 못했다 — 전문: {path})')
    return found


def trimmed(text: str, path: pathlib.Path, edge: int) -> str:
    head, tail = edges(text, edge)
    first = text.count('\n', 0, head) + 1
    last = text.count('\n', 0, tail) + 1
    errors = error_lines(text[head:tail], first)
    failures = failed_blocks(text, first, last, path) if edge == FAILED_EDGE else []
    parts = [f'✂ 출력이 길어({len(text):,}자) 앞 · 뒤와 오류로 보이는 줄만 실었다. 전문: {path}',
             "빠진 곳이 필요하면 전문에서 grep -n 이나 sed -n '시작,끝p' 로 그 부분만 본다(명령을 다시 돌리지 않는다).",
             '', text[:head].rstrip('\n'), '', f'… {first}~{last}줄 사이 {tail - head:,}자 생략 …']
    if failures:
        parts += ['생략한 곳의 시험 실패와 그 주변(줄 번호: 글):', *failures]
    if errors:
        parts += ['생략한 곳의 오류로 보이는 줄(줄 번호: 글):', *errors]
    return '\n'.join([*parts, '', text[tail:]])


def main() -> None:
    agent = os.environ.get('ATHENA_AGENT', '')
    if not agent or os.environ.get('ATHENA_BASH_TRIM', '').strip().lower() == 'off':
        return
    payload = json.load(sys.stdin)
    response = payload.get('tool_response')
    if payload.get('tool_name') != 'Bash' or not isinstance(response, dict) or response.get('isImage'):
        return
    folder = results_dir(payload)
    if folder is None:
        return
    # Claude Code 가 남긴 파일은 줄이지 않는 명령이어도 권한은 좁힌다
    saved = saved_by_claude(response, folder) if response.get('persistedOutputPath') else None
    if response.get('persistedOutputPath') and saved is None:
        return
    command = str((payload.get('tool_input') or {}).get('command') or '')
    if keep_whole(command, agent):
        return
    if saved:
        path, text = saved
        edge = FAILED_EDGE if len(text) > 2 * FAILED_EDGE and FAILED_TEST.search(text) else EDGE
    else:
        text = '\n'.join(part for part in (response.get('stdout'), response.get('stderr')) if isinstance(part, str) and part)
        if len(text) <= LIMIT or FAILED_TEST.search(text):
            return
        edge = EDGE
        path = save(folder, str(payload.get('tool_use_id') or ''), text)
        if path is None:
            return
    output = {key: value for key, value in response.items() if not key.startswith('persisted')}
    output.update(stdout=trimmed(text, path, edge), stderr='')
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PostToolUse', 'updatedToolOutput': output}}, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass  # 오류가 나면 줄이지 않는다
    sys.exit(0)
