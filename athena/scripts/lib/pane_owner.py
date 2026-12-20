"""대화 번호로 pane 찾기 — 환경값 ATHENA_STUDIO_PANE_ID 를 그대로 믿을 수 없을 때(pane-session.py · lead-send.py caller_lead).

Claude Code 백그라운드 작업으로 옮긴 대화는 백그라운드 호스트(`claude bg-pty-host`) 아래에서 돈다. 그 호스트는 처음 띄운 pane 의
환경을 물려받아, 대화가 실제로 보이는 pane 이 아니라 그 pane 번호를 들고 있다(2026-12-20 — 나루 대화 p2mj 가 p2mk 번호를 들고
p2mk 기록 · Lead pane 을 덮음 · issues/20261220-athena-studio-백그라운드-대화가-다른-아테나-pane-번호로-기록됨.md).
그래서 대화 번호(session)가 묶인 pane 을 pane 기록(<팩 데이터>/state/pane-sessions/<pane>.json)에서 거꾸로 찾는다.
"""
import json
import pathlib
import os
import re
import subprocess

SESSION_ID = re.compile(r'^[0-9a-fA-F-]{8,64}$')
# 대화 기록 앞쪽만 본다 — derived-from 줄은 맨 앞 몇 줄 안에 있다(2026-12-20 실측 8번째 줄)
HEAD_LINES = 64


def in_claude_background(start: int, table=None) -> bool:
    """start 프로세스가 Claude Code 백그라운드 작업 안에서 도는가 — 조상에 백그라운드 호스트가 있으면 그렇다.
    2026-12-20 실측(Claude Code 2.1.353): 백그라운드 대화는 tty 없는(??) `~/.local/bin/claude` 데몬 아래에서 돈다 —
    그 아래 `claude bg-pty-host` → `claude bg-spare` 이거나 `claude.app/…/claude` 가 데몬 바로 아래. pane 안 claude 는 pane 의 tty 를 가진다.
    그래서 이름이 `claude bg-` 로 시작하거나, 실행 파일 이름(경로 끝)이 claude 인 tty 없는 조상이 있으면 백그라운드로 본다
    (경로 어딘가에 claude 가 든 것만으로는 아니다 — 예 `~/claude-tools/node`).
    table 은 {pid: (ppid, tty, 이름)} — 없으면 ps 로 읽고, 못 읽으면 False(옛 동작)"""
    if table is None:
        table = process_table()
    pid, seen = start, set()
    while pid > 1 and pid in table and pid not in seen:
        seen.add(pid)
        parent, tty, name = table[pid]
        if name.startswith('claude bg-') or (os.path.basename(name) == 'claude' and tty in ('??', '?', '-')):
            return True
        pid = parent
    return False


def process_table() -> dict:
    """{pid: (ppid, tty, 이름)} — 인자 · 환경은 읽지 않는다(comm 만). 못 읽으면 {}"""
    try:
        done = subprocess.run(['ps', '-axo', 'pid=,ppid=,tty=,comm='], capture_output=True, text=True, timeout=5)
    except Exception:
        return {}
    table = {}
    for line in done.stdout.splitlines():
        parts = line.split(None, 3)
        if len(parts) == 4 and parts[0].isdigit() and parts[1].isdigit():
            table[int(parts[0])] = (int(parts[1]), parts[2], parts[3].strip())
    return table


def panes_of_session(state: pathlib.Path, session: str) -> list:
    """이 대화가 적힌 pane 기록 — 가장 최근에 적힌(at) 것 먼저. 못 읽으면 []"""
    if not SESSION_ID.match(session or ''):
        return []
    found = []
    for path in (state / 'pane-sessions').glob('*.json'):
        try:
            text = path.read_text(encoding='utf-8')
            if session not in text:
                continue
            data = json.loads(text)
        except (OSError, ValueError):
            continue
        if isinstance(data, dict) and data.get('session') == session and data.get('pane') == path.stem:
            found.append((str(data.get('at') or ''), path.stem))
    return [pane for _at, pane in sorted(found, reverse=True)]


def parent_sessions(transcript: str) -> list:
    """대화 기록(transcript_path) 앞쪽의 derived-from 줄에 적힌 앞 대화들(fork · clear · compact 로 이어진 대화) — 가까운 것 먼저.
    Claude Code 대화 기록 형식(2026-12-20 실측: {"type":"derived-from","sessions":[{"id":…,"via":"fork"}, …]})이라 못 읽으면 []"""
    if not transcript:
        return []
    found = []
    try:
        with open(transcript, encoding='utf-8') as handle:
            for _index, line in zip(range(HEAD_LINES), handle):
                if '"derived-from"' not in line:
                    continue
                data = json.loads(line)
                for item in (data.get('sessions') or []) if isinstance(data, dict) else []:
                    session = str(item.get('id') or '') if isinstance(item, dict) else ''
                    if SESSION_ID.match(session) and session not in found:
                        found.append(session)
    except (OSError, ValueError):
        return []
    # 기록은 옛 것부터 적힌다(clear → compact → fork) — 가장 가까운 앞 대화부터 본다
    return list(reversed(found))
