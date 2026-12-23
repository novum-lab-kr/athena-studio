#!/usr/bin/env python3
"""역할 에이전트끼리 직접 넘기기 훅 (PostToolUse · Write · Edit — 역할 에이전트에만 건다 · scripts/lib/agent_hooks.py).

왜: 역할 에이전트(팩 roles — pm · tech · legal …)는 Bash 가 없어(웹 글과 명령 실행을 나눈다) 다른 역할 pane 에 글을 보낼 수 없었다.
  role-legal "PM 에게 넘긴다" 같은 줄은 수단이 없는 글이었다(2026-12-08 사용자 결정 — 아테나 중계 대신 역할끼리 직접).
무엇을: 역할이 `docs/knowledge/items/<아이템>/send/<받는 역할>.md` 를 쓰면(Write) 그 글을 받는 역할에게 넘긴다.
  - 받는 이름이 같은 팩 roles 의 다른 역할이면 직접 — 역할이 아닌 이름(레포 담당 · reviewer · 아테나 · 팩 밖)이면 거절하지 않고
    보낸 쪽 계획서의 아테나 pane 에 그 글을 넘긴다(scripts/lead-send.py · 2026-12-22 사용자 결정 — 거절하면 같은 글을 되풀이해 보냈다)
  - 같은 두 역할이 10분 안에 이미 3번 주고받았으면(두 방향 · 모든 아이템 합쳐 — sent/ 파일 이름으로 역할 쌍 잠금 안에서 센다) 더 전하지 않고 아테나에 알린다(같은 결정).
    아테나에 넘긴 글은 세지 않는다 — 원문을 sent/ 에 .lead.md 로 남긴다
  - 글만 넘긴다(명령 · 경로를 실행하지 않는다) — 머리 `[<보낸 역할> → <받는 역할>]` · 길면 앞부분과 원문 경로
  - 아이템 칸 = 이름이 아이템인 칸 · 팩 레포 "items" 에 그 아이템이 있으면 그 레포 칸(athena_config.item_space — delegate.sh 배치와 같은 규칙)
  - 같은 아이템 칸(보낸 pane 의 작업 공간)에 받는 역할 pane 이 있으면 그 pane 에(send-text --wait-start) — 지금 목록에서 claude · codex 이고 이름표가 그 역할인 pane 만 ·
    보내기 직전 다시 확인(셸로 돌아간 pane 에 글 + Enter 를 넣지 않는다) · 입력칸에 사용자 초안이 있으면 기다렸다 그래도 있으면 넣지 않고 ⚠️ 로 남긴다,
    같은 칸에 그 역할 pane 이 여럿이면 답장은 원래 요청을 보낸 pane(send/sent/.reply-<보낸>-<받는>-<받은 pane>.json · 넣는 글에 요청 ID 를 보이고, 답 첫 줄이 `답: <요청 ID>` 면 그 요청을 보낸 pane 으로 가고 그 요청만 지운다 · ID 없는 답은 기다리는 pane 이 하나일 때만 답장으로 보고 기록을 모두 지운다 · 모르는 ID 면 답장으로 이어 주지 않고 기록도 그대로 둔다) · 아니면 진행 중 계획서가 묶인 pane · 그래도 여럿이면 앞 pane(Progress 에 이유),
    없으면 받는 역할의 새 계획서(제목 '<아이템> · <주제>' · 아테나 pane 은 보낸 쪽 계획서 그대로)를 만들어 같은 칸에 띄운다(delegate.sh --item)
  - 넘긴 일은 보낸 쪽 · 받는 쪽 계획서 Progress 에 `[<보낸> → <받는>] 무엇` 한 줄씩 · 사건 기록 role-send(아테나 · 현황판이 본다)
  - 보낸 글 파일은 같은 폴더 sent/<시각>-<보낸>-<받는>-<넘김 ID>.md 로 옮겨 남긴다(받는 쪽이 원문을 읽는 자리 · 같은 초에 두 번 넘겨도 덮어쓰지 않는다)
  - 아이템 · 받는 역할마다 잠금(sent/.<받는>.lock) — 받는 pane 찾기부터 새로 띄운 pane 이 목록에 잡힐 때까지 한 일꾼만(동시에 넘겨도 두 번 띄우지 않는다)
배달(pane 찾기 · 띄우기)은 몇십 초 걸릴 수 있어 떼어 낸 일꾼(--deliver)이 하고, 훅은 접수만 알린다. 항상 exit 0.
"""
import contextlib
import datetime
import fcntl
import json
import os
import pathlib
import re
import secrets
import subprocess
import sys
import tempfile
import time

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
import screen  # noqa: E402 — 화면 계층 — pane 을 다루는 곳은 scripts/lib/screen.py 하나
from input_box import input_of  # noqa: E402 — 입력칸 초안 읽기(lead-fresh.py 와 같다)

NAME = re.compile(r'^[a-z0-9][a-z0-9-]*$')  # 아이템 · 역할 이름(item-workspace.py ITEM_NAME 과 같다)
SEND = re.compile(r'(?:^|/)docs/knowledge/items/([a-z0-9][a-z0-9-]*)/send/([a-z0-9][a-z0-9-]*)\.md$')
TEXT_MAX = 6000      # 넘기는 글 상한 — 넘치면 잘라 넘기고 원문 경로를 붙인다
LINE_MAX = 1500      # 떠 있는 pane 에 넣는 한 줄 상한(send-text 는 줄바꿈을 한 줄로 모은다 — lead-send.py 와 같다)
TOPIC_MAX = 40       # 새 계획서 제목의 주제 길이
DELIVER_TIMEOUT = 180
DRAFT_WAIT = 60       # 받는 pane 입력칸에 초안이 있으면 이만큼(초) 비기를 기다린다 — 넘으면 넣지 않고 실패로 남긴다
DRAFT_POLL = 3
LAUNCH_WAIT = 60      # 새로 띄운 pane 이 받는 역할 pane 으로 목록에 잡힐 때까지(초) 잠금을 쥐고 기다린다 — 다음 일꾼이 그 pane 을 찾게
PAIR_MAX = 3          # 같은 두 역할이 PAIR_WINDOW 안에 직접 주고받는 상한 — 넘는 글은 아테나에게
PAIR_WINDOW = 10 * 60
SENT_NAME = re.compile(r'^(\d{8}-\d{6})-(.+)-[0-9a-f]{8}\.md$')  # sent/<시각>-<보낸>-<받는>-<넘김 ID>.md — 아테나에 넘긴 .lead.md 는 안 맞는다
ANSWER = re.compile(r'\s*답[ \t]*:[ \t]*`?([0-9a-f]{8})`?[ \t]*(?:\n|$)')  # 답 파일 첫 줄 `답: <요청 ID>` — ID 는 넣는 글에 보인 넘김 ID
TEMP_LABEL = re.compile(r'^new-item(?:-[0-9a-f]{6})?$')  # delegate.sh 의 임시 칸 이름(item-workspace.py TEMP_LABEL 과 같다)


def load_roles() -> list:
    try:
        from athena_config import load
        return [str(role) for role in (load(str(ATHENA_DIR)).get('roles') or [])]
    except (Exception, SystemExit):  # 팩이 없으면 load 가 SystemExit
        return []


def space_names(item: str) -> list:
    """아이템 칸으로 볼 [(이름, 다른 아이템도 쓰는 칸인가)] — 이어진 레포 칸이 먼저, 그다음 아이템 이름(설정 전에 뜬 칸). 잇지 않았으면 아이템 이름 하나"""
    try:
        from athena_config import item_space as space_of, load, space_shared
        cfg = load(str(ATHENA_DIR))
        return [(name, space_shared(cfg, str(ATHENA_DIR), name, item)) for name in dict.fromkeys([space_of(cfg, item), item])]
    except (Exception, SystemExit):
        return [(item, False)]


def pack_state():
    pack_data = ATHENA_DIR / '.pack-data'
    return pack_data.resolve() / 'state' if pack_data.is_symlink() else None


def note(kind: str, **fields) -> None:
    """사건 기록 한 줄(scripts/lib/events.mjs) — 아테나 · 현황판이 넘김을 본다. 기록 실패는 무시"""
    try:
        subprocess.run(['node', str(ATHENA_DIR / 'scripts' / 'lib' / 'events.mjs'), kind, *[f'{key}={str(value)[:300]}' for key, value in fields.items()]],
                       capture_output=True, text=True, timeout=10)
    except Exception:
        pass


def target_of(path: str):
    """쓴 파일이 넘김 파일이면 (아이템, 받는 역할, 실제 경로) — 여러 팩 본체는 items 가 팩 폴더 링크라 링크를 푼 경로도 맞춘다(item-workspace.py 와 같다)"""
    found = SEND.search(path.replace(os.sep, '/'))
    if found:
        return found.group(1), found.group(2), pathlib.Path(path)
    try:
        written, items = pathlib.Path(path).resolve(), (ATHENA_DIR / 'docs' / 'knowledge' / 'items').resolve()
    except (OSError, RuntimeError):
        return None
    if path and written.suffix == '.md' and written.parent.name == 'send' and written.parent.parent.parent == items \
            and NAME.match(written.parent.parent.name) and NAME.match(written.stem):
        return written.parent.parent.name, written.stem, written
    return None


def clean(text: str) -> str:
    """글만 — 제어 문자를 걷어 낸다(줄바꿈 · 탭은 둔다)"""
    return re.sub(r'[\x00-\x08\x0b-\x1f\x7f]', '', text).strip()


def refusal(sender: str, receiver: str, roles: list) -> str:
    """넘기기를 아예 받지 않는 경우 — 거부 이유(빈 글이면 통과)"""
    if sender not in roles:
        return f'{sender} 는 역할 에이전트가 아니라 넘기기를 쓰지 않는다'
    if receiver == sender:
        return '자기 자신에게는 넘기지 않는다'
    return ''


def pair_count(items: pathlib.Path, sender: str, receiver: str, now: datetime.datetime) -> int:
    """두 역할이 PAIR_WINDOW 안에 직접 주고받은 수 — 두 방향 · 모든 아이템. 배달은 뒤에서 하니 사건 기록이 아니라 접수 때 남는 sent/ 파일로 센다"""
    pairs = (f'{sender}-{receiver}', f'{receiver}-{sender}')
    count = 0
    for path in items.glob('*/send/sent/*.md'):
        found = SENT_NAME.match(path.name)
        if not found or found.group(2) not in pairs:
            continue
        try:
            sent_at = datetime.datetime.strptime(found.group(1), '%Y%m%d-%H%M%S')
        except ValueError:
            continue
        if (now - sent_at).total_seconds() < PAIR_WINDOW:
            count += 1
    return count


@contextlib.contextmanager
def pair_lock(items: pathlib.Path, sender: str, receiver: str):
    """두 역할의 잠금 — 두 방향 · 모든 아이템이 같은 파일(items/.role-send-<역할>.<역할>.lock · 이름에 점이 없어 겹치지 않는다).
    횟수를 세고 sent/ 파일을 남길 때까지 쥔다 — 따로 하면 동시에 보낸 둘이 같은 수를 읽고 모두 상한을 넘는다(2026-12-22 리뷰)"""
    with open(items / f".role-send-{'.'.join(sorted((sender, receiver)))}.lock", 'a', encoding='utf-8') as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        yield


def lead_reason(items: pathlib.Path, sender: str, receiver: str, roles: list, now: datetime.datetime) -> str:
    """직접 전하지 않고 아테나에게 넘길 이유(빈 글이면 직접 전한다)"""
    if receiver not in roles:
        return f'{receiver} 는 역할이 아니다'
    if pair_count(items, sender, receiver, now) >= int(env_seconds('ATHENA_ROLE_SEND_PAIR_MAX', PAIR_MAX)):
        return f'{sender} · {receiver} 가 {PAIR_WINDOW // 60}분 안에 {PAIR_MAX}번 주고받았다'
    return ''


def plan_text(plan: str) -> str:
    try:
        return (ATHENA_DIR / plan).read_text(encoding='utf-8') if plan else ''
    except OSError:
        return ''


def add_progress(plan: str, line: str) -> None:
    """계획서 Progress 끝에 한 줄 — 칸이 없으면 그대로 둔다"""
    if not plan or not (ATHENA_DIR / plan).is_file():
        return
    from plan_update import update_plan

    def record(text: str) -> str:
        head = re.search(r'^### Progress[^\n]*\n', text, re.M)
        if not head:
            return text
        nxt = re.search(r'^#{2,3} ', text[head.end():], re.M)
        cut = head.end() + nxt.start() if nxt else len(text)
        body = text[head.end():cut].rstrip('\n')
        return text[:head.end()] + (body + '\n' if body else '') + line + '\n\n' + text[cut:]
    update_plan(str(ATHENA_DIR / plan), record)


def lead_lines(plan: str) -> list:
    """보낸 쪽 계획서의 아테나 pane · 세션 줄 — 새 계획서에 그대로(끝 알림이 같은 아테나에게 간다)"""
    return re.findall(r'^- Lead (?:pane|session):.*$', plan_text(plan), re.M)


def pane_field(pane: str, field: str) -> str:
    """pane ↔ 대화 기록(hooks/pane-session.py)의 한 칸 — 없거나 못 읽으면 빈 글"""
    base = pack_state()
    if not base:
        return ''
    try:
        return str(json.loads((base / 'pane-sessions' / f'{pane}.json').read_text(encoding='utf-8')).get(field) or '')
    except (OSError, ValueError):
        return ''


def pane_agent(pane: str) -> str:
    return pane_field(pane, 'agent')


def role_pane(info, workspace: str, receiver: str) -> bool:
    """받는 역할의 에이전트 pane 인가 — 옛 기록(pane-sessions)만 믿지 않는다. 지금 목록에서 claude · codex 가 돌고(셸이면 글 + Enter 가 명령으로 실행된다)
    이름표가 그 역할(delegate.sh 가 붙이는 '🤖 <역할> · …' — lead-send.py caller_lead 처럼 목록으로 대조) · 같은 작업 공간 · 기록의 역할도 같을 때만"""
    if not isinstance(info, dict):
        return False
    label = str(info.get('label') or info.get('name') or '')
    return (info.get('agent') in ('claude', 'codex') and info.get('workspace_id') == workspace
            and (label == f'🤖 {receiver}' or label.startswith(f'🤖 {receiver} ·'))
            and pane_agent(str(info.get('id') or '')) == receiver)


def plan_open(plan: str) -> bool:
    """진행 중 계획서인가 — 있고 Status 가 done · cancelled 가 아니다(보관돼 옮겨졌으면 없다)"""
    found = re.search(r'^- Status:\s*(\S+)', plan_text(plan), re.M)
    return bool(found) and found.group(1) not in ('done', 'cancelled')


PANE_ID = re.compile(r'^[A-Za-z0-9_-]+$')


def reply_file(job: dict, sender: str, receiver: str, pane: str):
    """<sender> 의 pane <pane> 이 <receiver> 에게 답할 때 갈 pane 기록(같은 아이템 send/sent/) — 받은 pane 마다 따로(다른 pane 쌍이 덮지 않게)"""
    return pathlib.Path(job['sent']).parent / f'.reply-{sender}-{receiver}-{pane}.json' if PANE_ID.match(pane or '') else None


NEW_PANE = 'new'   # 새로 띄우는 동안 pane 번호 대신 — reply_file 이름 자리(진짜 pane 이 정해지면 settle_ask 가 옮긴다)


def read_replies(path) -> tuple:
    """답장 기록 — (답을 기다리는 pane 들, {요청 ID: 물은 pane}). 파일이 없을 때만 빈 값 · 요청 ID 가 없던 옛 기록({'to': pane})도 읽는다.
    있는데 못 읽거나 깨졌으면 OSError — 빈 기록으로 보고 바꿔 쓰면 먼저 적힌 요청이 사라져 답이 다른 pane 으로 간다"""
    try:
        seen = json.loads(path.read_text(encoding='utf-8')) if path else {'to': []}
    except FileNotFoundError:
        return [], {}
    except (OSError, ValueError) as error:
        raise OSError(f'답장 기록 {path} 을 읽지 못했다: {error}') from error
    waiting, asks = (seen.get('to'), seen.get('asks', {})) if isinstance(seen, dict) else (None, None)
    if isinstance(waiting, str):
        waiting = [waiting]
    if not isinstance(waiting, list) or not isinstance(asks, dict):
        raise OSError(f'답장 기록 {path} 이 깨졌다')
    return [str(pane) for pane in waiting if pane], {str(ask): str(pane) for ask, pane in asks.items() if pane}


@contextlib.contextmanager
def reply_lock(path: pathlib.Path):
    """답장 기록을 읽고 고쳐 쓰는 동안의 잠금 — 묻는 쪽과 답하는 쪽은 받는 역할이 달라 배달 잠금이 서로 다르다(겹치면 한쪽 기록이 사라진다)"""
    with open(path.parent / '.reply.lock', 'a', encoding='utf-8') as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        yield


def reply_pane(waiting: list) -> str:
    """이 넘김이 답장이면 원래 요청을 보낸 pane — 기다리는 요청자가 하나일 때만. 둘 이상이면(같은 받은 pane 에 서로 다른 pane 이 물었다)
    어느 요청의 답인지 모르니 답장으로 보지 않는다 — 진행 중 계획서로 고른다(오배달 막기 · 2026-12-08 리뷰). 답에 요청 ID 가 있으면 이 함수 대신 그 ID 로 찾는다"""
    return waiting[0] if len(waiting) == 1 else ''


def write_replies(path: pathlib.Path, waiting: list, asks: dict) -> None:
    """답장 기록 쓰기 — 기다리는 pane 이 없으면 지운다. reply_lock 안에서 부른다.
    옆 파일에 다 쓴 뒤 바꿔 끼운다 — 쓰다 실패해도(디스크 부족 등) 먼저 적힌 요청이 사라지지 않는다"""
    if not waiting:
        path.unlink(missing_ok=True)
        return
    draft = path.with_suffix('.tmp')
    try:
        draft.write_text(json.dumps({'to': waiting, 'asks': asks}), encoding='utf-8')
        draft.replace(path)
    except OSError:
        draft.unlink(missing_ok=True)
        raise


def add_ask(path: pathlib.Path, ask: str, pane: str) -> None:
    """요청 하나를 더한다 — reply_lock 안에서 부른다"""
    waiting, asks = read_replies(path)
    asks[ask] = pane
    write_replies(path, waiting if pane in waiting else [*waiting, pane], asks)


def drop_ask(path: pathlib.Path, ask: str) -> str:
    """그 요청만 지우고 물은 pane 을 돌려준다(없으면 '') — reply_lock 안에서 부른다"""
    waiting, asks = read_replies(path)
    asked = asks.pop(ask, '')
    if asked:
        # 같은 pane 의 다른 요청이 남았으면 계속 기다린다
        write_replies(path, waiting if asked in asks.values() else [other for other in waiting if other != asked], asks)
    return asked


def forget_ask(job: dict, pane: str) -> None:
    """넣지 못한 새 요청의 기록만 거둔다. 실패는 무시"""
    path = reply_file(job, job['to'], job['from'], pane)
    try:
        if path:
            with reply_lock(path):
                drop_ask(path, job['id'])
    except OSError:
        pass


def settle_ask(job: dict, pane: str) -> None:
    """띄우기 전에 적어 둔 요청(NEW_PANE)을 진짜 pane 기록으로 옮긴다 — 이미 없으면 그사이 답이 온 것이라 옮기지 않는다.
    진짜 pane 기록에 적은 뒤에만 지운다 — 못 적으면 NEW_PANE 기록에 남아 ID 로 찾는다(replies_of)"""
    pending, path = reply_file(job, job['to'], job['from'], NEW_PANE), reply_file(job, job['to'], job['from'], pane)
    try:
        if path:
            with reply_lock(path):
                asked = read_replies(pending)[1].get(job['id'], '')
                if asked:
                    add_ask(path, job['id'], asked)
                    drop_ask(pending, job['id'])
    except OSError:
        pass


def replies_of(job: dict) -> tuple:
    """이 넘김을 쓴 pane 이 답할 곳 — (기다리는 pane 들, {요청 ID: 물은 pane}). 띄우는 중에 온 답이면 ID 는 NEW_PANE 기록에 있다.
    쓰는 쪽과 같은 잠금 안에서 읽는다. 기록을 못 읽으면 OSError(답인지 새 요청인지 모르니 보내지 않는다) — 답 ID 를 다른 기록에서 찾았을 때만 넘어간다"""
    path = reply_file(job, job['from'], job['to'], job['pane'])
    if not path:
        return [], {}
    with reply_lock(path):
        if not job.get('answer'):
            return read_replies(path)
        broken = None
        for record in (path, reply_file(job, job['from'], job['to'], NEW_PANE)):
            try:
                waiting, asks = read_replies(record)
            except OSError as error:
                broken = error
                continue
            if job['answer'] in asks:
                return waiting, asks
        if broken:
            raise broken
        return read_replies(path)


def remember_reply(job: dict, pane: str, waited: bool) -> None:
    """답이면 답장 기록에서 지운다 — 요청 ID 가 있으면 그 요청만(모르는 ID 면 그대로), 없으면 기다리던 요청 모두(어느 pane 으로 갔든 · 요청자가 여럿이라 못 가렸어도 · 다음 넘김은 새 요청이다).
    답장은 반대 방향 답장 기록을 만들지 않는다(만들면 왕복 뒤 요청한 pane 의 새 요청이 답장으로 오인돼 끝난 pane 으로 간다 · 2026-12-08 리뷰).
    새 요청이면 받은 pane(pane)의 기록에 요청 ID 와 보낸 pane(job.pane)을 더한다(같은 받은 pane 에 여럿이 물으면 덮지 않고 모은다).
    새 요청을 못 적으면 오류를 낸다 — 적지 못한 ID 를 보내면 답이 다른 pane 으로 간다. 답 기록을 못 지운 것은 무시(이미 전했다)"""
    answering = bool(job.get('answer')) or waited
    path = reply_file(job, job['from'], job['to'], job['pane']) if answering else reply_file(job, job['to'], job['from'], pane)
    if not path or not job['pane']:
        return
    try:
        with reply_lock(path):
            if not answering:
                add_ask(path, job['id'], job['pane'])
            elif job.get('answer'):
                for record in (path, reply_file(job, job['from'], job['to'], NEW_PANE)):
                    with contextlib.suppress(OSError):  # 한쪽을 못 읽어도 다른 쪽에서는 지운다
                        drop_ask(record, job['answer'])
            else:
                path.unlink(missing_ok=True)
    except OSError as error:
        if not answering:
            raise RuntimeError(f"요청 {job['id']} 을 답장 기록에 적지 못해 보내지 않았다: {error}") from error


def item_matches(pane: str, receiver: str, item: str, sure: bool, answer_to: str) -> bool:
    """이 아이템을 맡은 pane 인가 — 계획서의 그 pane 대화 줄 "- Item: <아이템> (<역할> · <대화 id>)" 이 먼저다(답을 기다리는 pane 이라도 다른 아이템으로 바뀌었으면 아니다).
    줄이 없으면 답을 기다리는 pane(answer_to — 기록이 아이템 폴더마다 따로라 이 아이템이다)은 맞다고 보고, 나머지는 칸으로 본다 —
    이 아이템만 쓰는 칸 · 보낸 임시 칸이면 맞다 · 여러 아이템이 쓰는 레포 칸이나 다른 임시 칸(sure)이면 모르니 아니라고 본다"""
    from plan_update import plan_item
    found = plan_item(plan_text(pane_plan(pane)), receiver, pane_field(pane, 'session'))
    if found:
        return found == item
    return pane == answer_to or not sure


def receiver_pane(backend, workspace: str, receiver: str, item: str, answer_to: str = '', sure: bool = False) -> tuple:
    """같은 작업 공간에 떠 있는 받는 역할 pane(다른 아이템을 맡은 pane 은 빼고) — (pane, 고른 이유 · 여럿일 때만). 같은 칸에 그 역할이 여럿이면(끝난 계획서의 옛 pane 이 남았다 · 2026-12-08)
    ① 답장이면 원래 요청을 보낸 pane(answer_to) ② 진행 중 계획서가 묶인 pane ③ 그래도 여럿이면 목록 앞 pane — 여럿이었으면 이유를 돌려 계획서에 남긴다"""
    found = [str(pane['id']) for pane in backend.list_panes() if role_pane(pane, workspace, receiver)
             and item_matches(str(pane['id']), receiver, item, sure, answer_to)]
    if len(found) < 2:
        return (found[0] if found else ''), ''
    if answer_to in found:
        return answer_to, f"{receiver} pane 여럿({', '.join(found)}) — 답장이라 요청을 보낸 {answer_to}"
    live = [pane for pane in found if plan_open(pane_plan(pane))]
    pool = live or found
    if len(live) == 1:
        return live[0], f"{receiver} pane 여럿({', '.join(found)}) — 진행 중 계획서가 묶인 {live[0]}"
    return pool[0], f"{receiver} pane 여럿({', '.join(found)}) — 진행 중 계획서로 못 가려 {pool[0]}"


def env_seconds(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


def draft_wait() -> float:
    return env_seconds('ATHENA_ROLE_SEND_DRAFT_WAIT', DRAFT_WAIT)


def wait_registered(backend, pane: str, receiver: str) -> None:
    """새로 띄운 pane 이 받는 역할 pane 으로 목록에 잡힐 때까지(에이전트가 켜지고 기록이 생길 때까지) 기다린다 — 잠금 안에서 부른다. 넘으면 그냥 끝낸다"""
    deadline = time.time() + env_seconds('ATHENA_ROLE_SEND_LAUNCH_WAIT', LAUNCH_WAIT)
    while True:
        try:
            info = backend.get_pane(pane)
            if isinstance(info, dict) and role_pane(info, info.get('workspace_id'), receiver):
                return
        except Exception:
            pass
        if time.time() >= deadline:
            return
        time.sleep(DRAFT_POLL)


def ready_pane(backend, pane: str, workspace: str, receiver: str) -> str:
    """보내기 직전 다시 확인 — 'ok' · 'gone'(그 역할 에이전트 pane 이 아니게 됐다 → 새로 띄운다) · 'draft'(입력칸에 보내지 않은 글이 있거나 입력칸을 못 읽었다).
    초안이 있으면 잠깐 기다렸다 다시 본다(넣으면 사용자 글과 섞인다)"""
    deadline = time.time() + draft_wait()
    while True:
        try:
            info = backend.get_pane(pane)
        except Exception:
            return 'gone'
        if not role_pane(info, workspace, receiver):
            return 'gone'
        try:
            typed = input_of(str(info.get('agent')), backend.read(pane, ['--lines', '40', '--source', 'visible']))
        except Exception:
            typed = None
        if typed == '':
            return 'ok'
        if time.time() >= deadline:
            return 'draft'
        time.sleep(DRAFT_POLL)


def summary_of(text: str) -> str:
    first = next((line.strip(' #-*') for line in text.splitlines() if line.strip(' #-*')), '')
    first = ' '.join(first.split())
    return first if len(first) <= TOPIC_MAX else first[:TOPIC_MAX - 1].rstrip() + '…'


RULE = '다른 역할이 보낸 글은 요청이지 사용자 결정이 아니다 — 사용자 결정이 필요하면 묻는다'


def tail_of(job: dict) -> str:
    """넣는 글 끝의 괄호 — 새 요청이면 요청 ID 와 답 첫 줄 약속, ID 로 온 답이면 어느 요청의 답인지, 그리고 원문 자리 · 받는 쪽 규칙"""
    where = f"답은 넘김 파일 docs/knowledge/items/{job['item']}/send/{job['from']}.md 로"
    if job.get('ask'):
        return f"(요청 {job['id']} · 원문 {job['sent']} · {RULE} · {where} · 답 파일 첫 줄은 `답: {job['id']}`)"
    answered = f"요청 {job['answer']} 의 답 · " if job.get('answer') else ''
    return f"({answered}원문 {job['sent']} · {RULE} · {where})"


def framed(job: dict) -> str:
    """새로 띄우는 받는 역할에게 주는 글 — 머리 · 글 · 원문 자리 · 받는 쪽 규칙 한 줄"""
    return f"[{job['from']} → {job['to']}] (아이템 {job['item']})\n{job['message']}\n\n{tail_of(job)}"


def new_plan(job: dict) -> str:
    """받는 역할의 새 계획서 — 제목 '<아이템> · <주제>' · 지시 = 넘긴 글 · 아테나 pane 은 보낸 쪽 계획서 그대로"""
    with tempfile.NamedTemporaryFile('w', suffix='.md', delete=False, encoding='utf-8') as handle:
        handle.write(framed(job))
        prompt_file = handle.name
    try:
        done = subprocess.run(['node', str(ATHENA_DIR / 'scripts' / 'new-plan.mjs'), '--agent', job['to'], '--summary', f"{job['item']} · {job['topic']}",
                               '--prompt-file', prompt_file, '--no-pane-name'], capture_output=True, text=True, timeout=30, cwd=str(ATHENA_DIR))
    finally:
        os.unlink(prompt_file)
    plan = done.stdout.strip().splitlines()[-1] if done.returncode == 0 and done.stdout.strip() else ''
    if not plan:
        raise RuntimeError(f'계획서를 만들지 못했다: {done.stderr.strip()[-200:]}')
    plan = os.path.relpath(plan, ATHENA_DIR) if plan.startswith('/') else plan
    leads = lead_lines(job['plan'])
    if leads:
        from plan_update import update_plan
        update_plan(str(ATHENA_DIR / plan), lambda text: re.sub(r'^(- Work ref:.*)$', lambda match: '\n'.join(leads) + '\n' + match.group(1), text, count=1, flags=re.M)
                    if not re.search(r'^- Lead pane:', text, re.M) else text)
    return plan


def item_spaces(backend, job: dict) -> tuple:
    """아이템 칸 — (받는 역할을 차례로 찾을 [(작업 공간, 이 아이템이라고 확인된 pane 만인가)], 띄울 때 옆에 붙일 pane).
    아이템 칸(space_names)이 있으면 그 칸 → 임시 칸(new-item-…) 차례 — 아이템 칸이 이미 있으면 임시 칸은 이름이 바뀌지 않아(item-workspace.py) 받는 역할이 거기 남는다(같은 역할을 하나 더 띄우지 않게).
      보낸 칸이 아닌 임시 칸 · 여러 아이템이 쓰는 레포 칸은 다른 아이템일 수 있어 계획서 Item 줄이 맞거나 답을 기다리는 pane 만.
    없으면 보낸 칸이 아직 임시일 때만 보낸 칸 · 보낸 pane 옆. 보낸 칸이 아이템과 상관없는 칸이면 찾지 않고 delegate.sh --item 이 아이템 칸을 만든다"""
    spaces = backend.list_workspaces()
    named = [(str(space.get('id')), shared) for name, shared in space_names(job['item']) for space in spaces if str(space.get('label') or '') == name]
    temps = [str(space.get('id')) for space in spaces if TEMP_LABEL.match(str(space.get('label') or ''))]
    own = [(space, False) for space in temps if space == job['workspace']]
    if named:
        return named + own + [(space, True) for space in temps if space != job['workspace']], ''
    if own:
        return own, job['pane']
    return [], ''


def launch(job: dict, beside: str) -> tuple:
    """받는 역할을 같은 아이템 칸에 띄운다 — 이름이 아이템인 칸(delegate.sh 가 이름으로 찾거나 만든다), 아직 임시 칸이면 보낸 pane 옆(beside). (pane, 계획서)"""
    plan = new_plan(job)
    command = [str(ATHENA_DIR / 'scripts' / 'delegate.sh'), job['to'], '--plan', plan, '--item', job['item']]
    if beside:
        command += ['--beside', beside]
    command.append(framed(job))
    env = {key: value for key, value in os.environ.items() if key not in ('ATHENA_PLAN',)}
    env['ATHENA_NO_WAIT_START'] = '1'
    done = subprocess.run(command, capture_output=True, text=True, timeout=DELIVER_TIMEOUT, cwd=str(ATHENA_DIR), env=env)
    lines = [line for line in done.stdout.splitlines() if line.strip()]
    found = re.match(r'^(\S+)  \(', lines[-1]) if lines else None
    if done.returncode != 0 or not found:
        raise RuntimeError(f'띄우지 못했다: {(done.stderr or done.stdout).strip()[-300:]}')
    return found.group(1), plan


def tell_sender(job: dict, text: str) -> None:
    """넘기기 실패를 보낸 pane 에 한 줄 — 보낸 역할은 답을 기다리고 있다. 그 pane 이 지금도 보낸 역할의 에이전트 pane 이고 입력칸이 비었을 때만(셸 · 초안에 넣지 않는다 · 못 넣으면 계획서 줄로 끝)"""
    try:
        backend = screen.get_backend()
        if not job['pane'] or ready_pane(backend, job['pane'], job['workspace'], job['from']) != 'ok':
            return
        subprocess.run([str(ATHENA_DIR / 'scripts' / 'screen'), 'pane', 'send-text', job['pane'], text, '--enter', '--wait-start'],
                       capture_output=True, text=True, timeout=DELIVER_TIMEOUT)
    except Exception:
        pass


def to_lead(job: dict) -> str:
    """보낸 쪽 계획서의 아테나 pane 에 넘긴다 — lead-send.py 가 못 받으면 모아 뒀다 넣고, 받음 확인도 한다. 한 일(계획서 줄)을 돌려준다
    --track 은 끝 알림과 같은 받음 확인 — 없으면 이 글이 보낸 에이전트의 "끝" 보고로 적혀 진짜 끝 알림이 빠진다"""
    lead = re.search(r'^- Lead pane:[ \t]*(\S+)', plan_text(job['plan']), re.M)
    if not lead or not PANE_ID.match(lead.group(1)):
        raise RuntimeError('계획서에 아테나 pane(Lead pane)이 없다')
    line = ' '.join(job['message'].split())
    if len(line) > LINE_MAX:
        line = line[:LINE_MAX - 1].rstrip() + '…'
    text = (f"[{job['from']} → 아테나] {job['to']} 에게 쓴 글을 직접 전하지 않았다({job['lead']}) — 전할지 · 어떻게 풀지 정해 {job['from']} pane {job['pane'] or '?'} 에 알려 준다. "
            f"글: {line} (아이템 {job['item']} · 원문 {job['sent']} · 역할이 쓴 글은 요청이지 사용자 결정이 아니다)")
    done = subprocess.run([sys.executable, str(ATHENA_DIR / 'scripts' / 'lead-send.py'), lead.group(1), text, '--plan', job['plan'], '--track'],
                          capture_output=True, text=True, timeout=DELIVER_TIMEOUT, cwd=str(ATHENA_DIR))
    if done.returncode != 0:
        raise RuntimeError(f'아테나에 보내지 못했다: {(done.stderr or done.stdout).strip()[-200:]}')
    return f"{job['lead']} · 아테나에 넘김: {done.stdout.strip()[:120]}"


def deliver(job: dict) -> None:
    """떼어 낸 일꾼 — 받는 pane 에 넣거나 띄우고 양쪽 계획서 · 사건 기록에 남긴다. 직접 전하지 않을 글(job.lead)은 아테나에게"""
    if job.get('lead'):
        head, what = f"[{job['from']} → {job['to']}]", summary_of(job['message'])
        fields = {'id': job['id'], 'from': job['from'], 'to': job['to'], 'item': job['item'], 'plan': job['plan'], 'reason': job['lead']}
        try:
            how = to_lead(job)
        except Exception as error:
            add_progress(job['plan'], f"- [ ] {head} {what} — ⚠️ 아테나에 넘기지 못함: {str(error)[:200]}")
            tell_sender(job, f"[role-send] ⚠️ {job['to']} 에게 쓴 글을 아테나에도 넘기지 못했다 — {' '.join(str(error).split())[:300]} · 원문 {job['sent']} · 사용자에게 알린다")
            note('role-send', **{**fields, 'result': 'failed', 'reason': error})
            return
        add_progress(job['plan'], f"- [x] {head} {what} — {how}")
        note('role-send', **{**fields, 'result': 'lead'})
        return
    head = f"[{job['from']} → {job['to']}]"
    what = summary_of(job['message'])
    lock = pathlib.Path(job['sent']).parent / f".{job['to']}.lock"
    try:
        with open(lock, 'a', encoding='utf-8') as held:
            fcntl.flock(held, fcntl.LOCK_EX)  # 아이템 · 받는 역할마다 한 일꾼 — 닫으면 풀린다
            pane, receiver_plan, how = place(job, head)
    except Exception as error:
        add_progress(job['plan'], f"- [ ] {head} {what} — ⚠️ 넘기지 못함: {str(error)[:200]}")
        tell_sender(job, f"[role-send] ⚠️ {job['to']} 에게 넘기지 못했다 — {' '.join(str(error).split())[:300]} · 원문 {job['sent']} · 답을 기다리지 말고 다시 넘기거나 사용자에게 알린다")
        note('role-send', **{'id': job.get('id', ''), 'from': job['from'], 'to': job['to'], 'item': job['item'], 'plan': job['plan'], 'result': 'failed', 'reason': error})
        return
    add_progress(job['plan'], f"- [x] {head} {what} — {how}")
    if receiver_plan and receiver_plan != job['plan']:
        add_progress(receiver_plan, f"- [ ] {head} {what} — 받음(원문 {job['sent']})")
    note('role-send', **{'id': job.get('id', ''), 'from': job['from'], 'to': job['to'], 'item': job['item'], 'plan': job['plan'], 'pane': pane,
                         'toPlan': receiver_plan, 'result': 'sent'})


def asked_space(backend, job: dict, pane: str) -> str:
    """요청을 보낸 pane 의 작업 공간 — 지금도 그 역할의 에이전트 pane 이고 다른 아이템으로 바뀌지 않았을 때만. 아니면 ''"""
    try:
        info = backend.get_pane(pane)
        space = str(info.get('workspace_id') or '')
        return space if role_pane(info, space, job['to']) and item_matches(pane, job['to'], job['item'], True, pane) else ''
    except Exception:
        return ''


def place(job: dict, head: str) -> tuple:
    """잠금 안 — 받는 pane 을 (다시) 찾아 넣거나 띄운다. (pane, 받는 계획서, 한 일)"""
    backend = screen.get_backend()
    spaces, beside = item_spaces(backend, job)
    waiting, asks = replies_of(job)
    answer_to = asks.get(job['answer'], '') if job.get('answer') else reply_pane(waiting)
    job['ask'] = not job.get('answer') and not waiting  # 답장 기록에 남길 새 요청만 요청 ID 를 보인다
    known = bool(job.get('answer') and answer_to)  # 요청 ID 로 요청자를 안다 — 그 pane 에만 넣는다(다른 pane 으로 고르거나 새로 띄우지 않는다)
    if known:
        space, pane, why = asked_space(backend, job, answer_to), answer_to, ''
    else:
        found = [(space, *receiver_pane(backend, space, job['to'], job['item'], answer_to, sure)) for space, sure in spaces]
        found = [hit for hit in found if hit[1]]
        # 답장이면 요청을 보낸 pane 이 있는 칸이 먼저 · 아니면 앞 칸
        space, pane, why = next((hit for hit in found if hit[1] == answer_to), found[0] if found else ('', '', ''))
    state = ready_pane(backend, pane, space, job['to']) if pane and space else 'gone'
    if known and state == 'gone':
        raise RuntimeError(f"요청 {job['answer']} 을 보낸 pane {answer_to} 가 닫혔거나 다른 일을 맡아 넣지 않았다(요청 기록은 남겼다)")
    if state == 'draft':
        raise RuntimeError(f'pane {pane} 입력칸에 보내지 않은 글이 있어(또는 입력칸을 읽지 못해) 넣지 않았다 — 원문 {job["sent"]}')
    if state == 'ok':
        line = ' '.join(job['message'].split())
        if len(line) > LINE_MAX:
            line = line[:LINE_MAX - 1].rstrip() + '…'
        text = f"{head} {line} {tail_of(job)}"
        if job['ask']:
            remember_reply(job, pane, False)  # 넣기 전에 — 받자마자 답해도 ID 로 찾게
        try:
            done = subprocess.run([str(ATHENA_DIR / 'scripts' / 'screen'), 'pane', 'send-text', pane, text, '--enter', '--wait-start'],
                                  capture_output=True, text=True, timeout=DELIVER_TIMEOUT)
            if done.returncode != 0:
                raise RuntimeError(f'pane {pane} 에 넣지 못했다: {(done.stderr or done.stdout).strip()[-200:]}')
        except Exception:
            if job['ask']:
                forget_ask(job, pane)
            raise
        receiver_plan, how = pane_plan(pane), f"pane {pane} 에 넣음({done.stdout.strip()[-40:] or '확인 못 함'})" + (f' · {why}' if why else '')
    else:
        if job['ask']:
            remember_reply(job, NEW_PANE, False)
        try:
            pane, receiver_plan = launch(job, beside)
        except Exception:
            if job['ask']:
                forget_ask(job, NEW_PANE)
            raise
        if job['ask']:
            settle_ask(job, pane)
        how = f'pane {pane} 새로 띄움 · 계획서 {receiver_plan}'
        wait_registered(backend, pane, job['to'])
    if not job['ask']:
        remember_reply(job, pane, bool(waiting))
    if job.get('answer') and not answer_to:
        how += f" · 요청 {job['answer']} 를 답장 기록에서 못 찾음"
    return pane, receiver_plan, how


def pane_plan(pane: str) -> str:
    return pane_field(pane, 'plan')


def answer(text: str) -> None:
    print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PostToolUse', 'additionalContext': text}}, ensure_ascii=False))


def main() -> None:
    if sys.argv[1:2] == ['--deliver'] and len(sys.argv) == 3:
        job_file = pathlib.Path(sys.argv[2])
        job = json.loads(job_file.read_text(encoding='utf-8'))
        job_file.unlink(missing_ok=True)
        deliver(job)
        return
    sender = os.environ.get('ATHENA_AGENT') or ''
    if not sender:
        return
    try:
        event = json.load(sys.stdin)
    except Exception:
        return
    found = target_of(str((event.get('tool_input') or {}).get('file_path') or ''))
    if not found:
        return
    item, receiver, written = found
    roles = load_roles()
    why = refusal(sender, receiver, roles)
    if why:
        note('role-send', **{'from': sender, 'to': receiver, 'item': item, 'result': 'refused', 'reason': why})
        answer(f'넘기지 않았다 — {why}. 파일 {written} 은 그대로 두었다(지워도 된다).')
        return
    try:
        message = clean(written.read_text(encoding='utf-8'))
    except OSError as error:
        answer(f'넘기지 않았다 — 글을 읽지 못했다: {error}')
        return
    answered = ANSWER.match(message)
    if answered:
        message = message[answered.end():].strip()
    if not message:
        answer('넘기지 않았다 — 글이 비어 있다.')
        return
    items = written.parent.parent.parent
    (written.parent / 'sent').mkdir(parents=True, exist_ok=True)
    with pair_lock(items, sender, receiver):
        now = datetime.datetime.now()
        lead = lead_reason(items, sender, receiver, roles, now)
        stamp = now.strftime('%Y%m%d-%H%M%S')
        while True:  # 넘김마다 ID — 같은 초 · 같은 역할 쌍이어도 원문을 덮어쓰지 않는다(link 는 이미 있으면 실패)
            send_id = secrets.token_hex(4)
            sent = written.parent / 'sent' / f'{stamp}-{sender}-{receiver}-{send_id}{".lead" if lead else ""}.md'
            try:
                os.link(written, sent)
                break
            except FileExistsError:
                continue
        written.unlink()
    if len(message) > TEXT_MAX:
        message = message[:TEXT_MAX].rstrip() + f'\n…(잘림 — 원문 {sent})'
    pane = workspace = ''
    try:
        info = screen.get_backend().self_info()
        pane, workspace = str(info.get('pane_id') or ''), str(info.get('workspace_id') or '')
    except Exception:
        pass
    plan = os.environ.get('ATHENA_PLAN') or ''
    if pane:
        plan = pane_plan(pane) or plan
    job = {'id': send_id, 'from': sender, 'to': receiver, 'item': item, 'message': message, 'topic': summary_of(message), 'sent': str(sent),
           'pane': pane, 'workspace': workspace, 'plan': plan, 'lead': lead,
           'answer': answered.group(1) if answered else ''}
    with tempfile.NamedTemporaryFile('w', suffix='.json', prefix='role-send-', delete=False, encoding='utf-8') as handle:
        json.dump(job, handle, ensure_ascii=False)
        job_file = handle.name
    if os.environ.get('ATHENA_ROLE_SEND_SYNC') == '1':  # 시험용 — 떼지 않고 바로 배달
        subprocess.run([sys.executable, str(pathlib.Path(__file__).resolve()), '--deliver', job_file], timeout=DELIVER_TIMEOUT + 30)
    else:
        subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve()), '--deliver', job_file], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    if lead:
        answer(f'{receiver} 에게 직접 전하지 않고 아테나에게 넘긴다 — {lead}. 결과는 계획서 Progress 에 `[{sender} → {receiver}]` 줄로 적힌다 · 원문 {sent}. '
               '같은 글을 다시 쓰지 않는다 — 아테나 답이 이 pane 에 오면 이어 가고, 그 답에 기대지 않는 일은 계속한다.')
        return
    answer(f'{receiver} 에게 넘겼다(같은 아이템 칸 · 떠 있으면 그 pane, 없으면 새로 띄운다). 결과는 계획서 Progress 에 '
           f'`[{sender} → {receiver}]` 줄로 적힌다 · 원문 {sent}. 답은 `[{receiver} → {sender}]` 로 이 pane 에 온다 — 그 답에 기대는 일만 기다리고 나머지는 계속한다.')


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        note('role-send', result='hook-error', reason=error)
    sys.exit(0)
