#!/usr/bin/env python3
"""pane ↔ 대화 기록 훅 (SessionStart · UserPromptSubmit) — Claude Code 는 .claude/settings.json · 위임 에이전트는 delegate.sh · agent-context.py 가 건다.

화면 pane 안에서(화면 계층 screen.self_info() 의 pane_id) 세션이 시작 · 재개 · 압축 · 지우기로 바뀔 때와 메시지를 보낼 때마다(훅이 생기기 전에 켠 세션도 잡게)
<팩 데이터>/state/pane-sessions/<pane>.json 에 { pane, session, cwd, agent, plan, at } 를 적는다.
팩 백업(pack backup --with-work)이 이 기록으로 "어느 pane 에서 어느 대화를 하고 있었나" 를 담고, 되살릴 때 claude --resume 으로 잇는다(docs/pack.md).
pane 마다 파일 하나라 동시에 여러 세션이 시작돼도 서로 덮지 않는다. 본체는 이 파일 위치로 찾는다. 어떤 오류도 세션을 막지 않는다(항상 exit 0).
메시지를 보낼 때(입력에 prompt 가 있을 때)는 사람이 직접 쓴 글이면 이 pane 의 열린 질문을 대화 답으로 닫고 추가 문맥으로 알린다(lib/chat_answer.py).
아테나 pane(ATHENA_AGENT 없음)이면 그 입력에 든 에이전트 알림을 받음으로 표시한다(lib/agent_turn.py mark_received — Claude · Codex 아테나 모두 이 훅이 돈다).
아테나 pane 에서 대화를 지워 새로 시작하면(SessionStart source=clear — Claude /clear · Codex /new) 옛 대화를 가리키던 진행 중 계획서
"- Lead session:" · 모아 둔 lead-send 글을 새 대화로 옮긴다(lib/lead_rebind.py — 사용자가 손으로 지우면 아무도 안 옮겨 에이전트 보고가
"담당 대화가 바뀌었다" 로 막혔다 · 2026-11-11 p1m). lead-fresh.py 가 지운 때도 같은 일을 해서 두 번 돌아도 결과가 같다.
역할 에이전트 pane 에서 대화를 지우면 계획서 "- Item: <아이템> (<역할> · <대화 id>)" 줄을 새 대화에도 이어 적는다(옛 줄은 남긴다 — 그 대화를 다시 열 수 있다).
"""
import contextlib
import datetime
import json
import os
import pathlib
import re
import sys

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
import screen  # noqa: E402 — 화면 계층 — pane 을 묻는 곳은 scripts/lib/screen.py 하나
from reuse_link import pane_lock  # noqa: E402 — 이어 보내기와 같은 기록 잠금
import chat_answer  # noqa: E402 — 대화로 답한 질문 닫기
import agent_turn  # noqa: E402 — 아테나가 받은 알림 표시(state/lead-notices)
import pane_owner  # noqa: E402 — 대화 번호로 pane 찾기(백그라운드 대화가 물려받은 pane 번호)
SESSION_ID = re.compile(r'^[0-9a-fA-F-]{8,64}$')
PANE_ID = re.compile(r'^[\w-]{1,32}$')


def headless_claude() -> bool:
    """pane 안에서 다른 프로그램(플러그인 · 스크립트)이 띄운 headless claude(-p · SDK) 인가 — claude 가 진입점을 CLAUDE_CODE_ENTRYPOINT 로
    자식(훅)에 넘긴다(대화형 cli · headless sdk-cli — 2026-11-04 실측). pane 환경을 물려받아 같은 pane 으로 보이지만 그 pane 의 대화가 아니다.
    기록하면 담당 대화가 바뀐 것으로 보여 lead-send 가 막힌다(2026-11-04 px5)"""
    return os.environ.get('CLAUDE_CODE_ENTRYPOINT', '').startswith('sdk')


def closed_lead_heir(pane: str):
    """담당 아테나가 닫힌 계획서의 끝난 작업을 이 pane 이 대신 집어도 되는가를 답하는 함수(H9 · lead-send.py floating_leads 와 같은 판정 —
    이 pane 이 claude · codex · cwd 가 본체 · 위임 이름표 🤖 아님). pane 목록은 처음 물을 때 한 번만 읽고, 못 읽으면 대신 집지 않는다"""
    seen = {}

    def heir(owner: str) -> bool:
        if 'panes' not in seen:
            try:
                seen['panes'] = screen.get_backend().list_panes(timeout=5)
            except Exception:
                seen['panes'] = None
        panes = seen['panes']
        if panes is None or any(str(row.get('id') or '') == owner for row in panes):
            return False
        me = next((row for row in panes if str(row.get('id') or '') == pane), None)
        if not me or me.get('agent') not in ('claude', 'codex') or not me.get('cwd'):
            return False
        name = str(me.get('label') or me.get('name') or me.get('pane_title') or '')
        return not name.startswith('🤖') and os.path.realpath(str(me.get('cwd'))) == str(ATHENA_DIR)
    return heir


DONE_HEAD = '맡은 작업 중 끝난 것(이 pane 에 따로 넣지 않은 끝 알림 — 사용자가 물으면 이 요약과 계획서 Checkpoint 로 답하고 pane 화면을 다시 읽지 않는다):'


def plan_lead(plan: str) -> str:
    """계획서(본체 기준 논리 경로)의 "- Lead pane:" 첫 낱말 — 못 읽으면 ''"""
    path = agent_turn.plan_path(plan)
    if path is None:
        return ''
    try:
        found = re.search(r'^- Lead pane:[ \t]*(\S+)', path.read_text(encoding='utf-8'), re.M)
    except OSError:
        return ''
    return found.group(1) if found else ''


def main() -> None:
    if '--tool=codex' not in sys.argv and headless_claude():
        return
    env_pane = str(screen.self_info().get('pane_id') or '')
    if not PANE_ID.match(env_pane):
        return
    try:
        event = json.load(sys.stdin)
    except Exception:
        return
    if not isinstance(event, dict):
        return
    pane, parents, basis = owner_pane(env_pane, event)
    if not pane:
        return  # 어느 pane 의 대화인지 모른다 — 남의 pane 기록 · 알림을 건드리지 않는다
    if not basis:
        handle(pane, parents, event, locked=False)
        return
    # 기록으로 고른 pane — 고른 뒤 그 pane 에 다른 대화가 먼저 적혔으면 그 대화의 알림 · 기록을 건드리지 않는다.
    # 다시 보기와 알림 · 기록 바꾸기를 같은 잠금 안에서 한다(record 는 locked=True 로 잠금을 다시 잡지 않는다)
    folder = (ATHENA_DIR / '.pack-data').resolve() / 'state' / 'pane-sessions'
    with pane_lock(folder, pane):
        if recorded_session(folder.parent, pane) != basis:
            return
        previous = handle(pane, parents, event, locked=True)
    rebind_after(pane, parents, event, previous)


def handle(pane: str, parents: list, event: dict, locked: bool) -> str:
    """이 pane 의 질문 닫기 · 받은 알림 표시 · 끝난 작업 붙이기 · pane 기록 — 그 전에 적혀 있던 대화를 돌려준다.
    locked=False 면 기록 뒤 계획서 옮기기까지 여기서, True 면 잠금을 푼 뒤 main 이 rebind_after 를 부른다"""
    try:
        notice = chat_answer.close_by_chat(pane, event['prompt']) if isinstance(event.get('prompt'), str) else ''
    except Exception:
        notice = ''
    if isinstance(event.get('prompt'), str) and not os.environ.get('ATHENA_AGENT'):
        try:
            # 아테나 pane 이 받은 입력 — 그 안에 든 에이전트 알림을 받음으로 표시한다(현황판이 안 받은 알림만 다시 넣는다 · lib/agent_turn.py)
            agent_turn.mark_received(pane, event['prompt'])
        except Exception:
            pass
        try:
            # 맡은 계획서(Lead pane 이 이 pane)의 끝난 작업 — 아테나 pane 에 넣지 않은 끝 줄을 이 입력에 한 줄씩 붙인다(깨우지 않고도 알게 · 토큰 절감 F1)
            done = agent_turn.take_done_notices(pane, plan_lead, closed_lead_heir(pane))
            if done:
                notice = '\n'.join(filter(None, [notice, DONE_HEAD, *done]))
        except Exception:
            pass
    previous = ''
    try:
        previous = record(pane, event, locked=locked)
        if not locked:
            rebind_after(pane, parents, event, previous)
    finally:
        if notice:
            print(json.dumps({'hookSpecificOutput': {'hookEventName': 'UserPromptSubmit', 'additionalContext': notice}}, ensure_ascii=False))
    return previous


def rebind_after(pane: str, parents: list, event: dict, previous: str) -> None:
    """기록한 뒤 — 옛 대화가 맡던 아이템 · 계획서 Lead session · lead-send 대기열을 새 대화로 옮긴다"""
    session = str(event.get('session_id') or '')
    if event.get('source') == 'clear' and os.environ.get('ATHENA_AGENT') and previous and previous != session:
        try:
            carry_item(previous, session)
        except Exception:
            pass
    # 대화를 지웠거나(clear) 앞 대화에서 이어진 백그라운드 대화(derived-from)가 이 pane 의 옛 대화를 대신한다
    moved_on = event.get('source') == 'clear' or previous in parents
    if moved_on and not os.environ.get('ATHENA_AGENT') and previous and previous != session:
        try:
            # 여기서 늦게 부른다 — lead_rebind(→ pane_request → prompt-menu.json)를 못 불러도 pane 기록은 그대로 남게
            import lead_rebind  # 대화를 지운 뒤 계획서 Lead session · lead-send 대기열 옮기기
            lead_rebind.rebind(pane, previous, session)
        except Exception:
            pass


def recorded_session(state: pathlib.Path, pane: str) -> str:
    try:
        return str(json.loads((state / 'pane-sessions' / f'{pane}.json').read_text(encoding='utf-8')).get('session') or '')
    except (OSError, ValueError, AttributeError):
        return ''


def living_panes():
    """떠 있는 claude · codex pane 번호 — 못 읽으면 None(거르지 않는다)"""
    try:
        return {str(row.get('id') or '') for row in screen.get_backend().list_panes(timeout=5) if row.get('agent') in ('claude', 'codex')}
    except Exception:
        return None


def owner_pane(env_pane: str, event: dict) -> tuple:
    """(pane, 앞 대화들, 근거 대화) — 이 대화가 실제로 쓰는 pane · (백그라운드면) 앞 대화들 · 그 pane 을 고른 근거로 그 pane 기록에 적혀 있던 대화.
    pane 이 '' 면 어느 pane 인지 몰라 기록 · 알림을 건너뛴다. 근거 대화가 있으면 main 이 그 pane 의 잠금 안에서 기록이 아직 그 대화인지
    다시 보고 맞을 때만 알림 · 기록을 바꾼다(고른 뒤 그 pane 에 새 대화가 먼저 적히면 덮지 않게). '' 면 환경 pane 을 그대로 믿은 것.
    환경의 pane 번호(ATHENA_STUDIO_PANE_ID)는 Claude Code 백그라운드 호스트가 처음 띄운 pane 의 것을 물려준다(2026-12-20 나루 p2mj 가
    p2mk 번호로 p2mk 기록을 덮음 · lib/pane_owner.py). 그래서
    - 백그라운드 대화: 대화 번호 · 팩 데이터 · pane 목록 중 하나라도 없으면 '' — 그다음 ① 이 대화가 적힌 다른 살아 있는 pane
      ② 살아 있는 환경 pane 에 이미 이 대화가 적혀 있으면 환경 pane(처음부터 그 pane 에서 백그라운드로 옮긴 대화)
      ③ 이 대화가 어디에도 없을 때만 앞 대화(derived-from — fork · clear · compact)가 적힌 살아 있는 pane — 셋 다 아니면 ''
    - 그 밖: 환경 pane 에 다른 대화가 적혀 있고 이 대화가 다른 살아 있는 pane 에 적혀 있으면 그 pane(환경 pane 을 덮지 않는다)"""
    session = str(event.get('session_id') or '')
    pack_data = ATHENA_DIR / '.pack-data'
    background = '--tool=codex' not in sys.argv and pane_owner.in_claude_background(os.getpid())
    if not SESSION_ID.match(session) or not pack_data.is_symlink():
        # 백그라운드는 대화 번호로만 pane 을 찾는다 — 못 찾으면 환경 pane(남의 pane 일 수 있다)의 질문 · 알림을 건드리지 않는다
        return ('', [], '') if background else (env_pane, [], '')
    state = pack_data.resolve() / 'state'
    recorded = recorded_session(state, env_pane)
    if not background and recorded in ('', session):
        return env_pane, [], ''
    living = living_panes()
    if background and living is None:
        return '', [], ''  # 살아 있는지 모르면 닫힌 pane 의 기록을 덮을 수 있다 — 건너뛴다
    others = [pane for pane in pane_owner.panes_of_session(state, session)
              if pane != env_pane and (living is None or pane in living)]
    if not background:
        # 백그라운드가 아니면 살아 있음을 확인한 pane 으로만 돌린다 — 목록을 못 읽으면 옛 동작(환경 pane)
        if others and living is not None:
            return others[0], [], session
        return env_pane, [], ''
    parents = pane_owner.parent_sessions(str(event.get('transcript_path') or ''))
    if others:
        return others[0], parents, session
    if recorded == session and env_pane in living:
        return env_pane, parents, session  # 닫힌 환경 pane 이면 그 기록을 갱신하지 않고 앞 대화로 계속 찾는다
    for parent in parents:
        found = [pane for pane in pane_owner.panes_of_session(state, parent) if pane in living]
        if found:
            return found[0], parents, parent
    return '', parents, ''


def carry_item(previous: str, session: str) -> None:
    """대화를 지운 역할 pane — 옛 대화가 맡던 아이템을 새 대화 줄로도(lib/plan_update.py plan_item)"""
    from plan_update import plan_item, update_plan, with_plan_item
    plan, agent = os.environ.get('ATHENA_PLAN') or '', os.environ['ATHENA_AGENT']
    if not plan or not (ATHENA_DIR / plan).is_file():
        return
    item = plan_item((ATHENA_DIR / plan).read_text(encoding='utf-8'), agent, previous)
    if item:
        update_plan(str(ATHENA_DIR / plan), lambda text: with_plan_item(text, agent, item, session))


def record(pane: str, event: dict, locked: bool = False) -> str:
    """pane 기록을 새로 적고 그 전에 적혀 있던 대화(session)를 돌려준다(없으면 '') — locked 면 부른 쪽이 이미 그 pane 잠금을 쥐고 있다"""
    session = str(event.get('session_id') or '')
    if not SESSION_ID.match(session):
        return ''
    pack_data = ATHENA_DIR / '.pack-data'
    if not pack_data.is_symlink():
        return ''  # 옛 구조 본체 — 팩 데이터가 없다
    record = {
        'pane': pane,
        'session': session,
        'cwd': os.path.realpath(str(event.get('cwd') or os.getcwd())),
        # 위임 에이전트는 delegate.sh 가 ATHENA_AGENT · ATHENA_PLAN 을 넘긴다 — 없으면 본체에서 켠 아테나
        'agent': os.environ.get('ATHENA_AGENT') or 'athena',
        'engine': 'codex' if '--tool=codex' in sys.argv else (os.environ.get('ATHENA_ENGINE') or 'claude'),
        'role': os.environ.get('ATHENA_ROLE') or ('agent' if os.environ.get('ATHENA_AGENT') else 'lead'),
        'plan': os.environ.get('ATHENA_PLAN') or None,
        'at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    folder = pack_data.resolve() / 'state' / 'pane-sessions'
    folder.mkdir(parents=True, exist_ok=True)
    # 이어 보내기(delegate.sh --reuse-pane)로 다른 계획서를 받은 pane — 기록의 plan 은 새 계획서고 envPlan 은 처음 띄울 때의 환경 값이다.
    # 환경 값이 envPlan 과 같으면(같은 실행 pane — /clear 로 session 이 바뀌어도) 옛 계획서로 되돌리지 않고 plan · envPlan 을 이어 받는다
    # (되돌리면 끝난 계획서가 다시 진행 중으로 묶인다). 읽기 · 쓰기는 delegate.sh 의 기록 갱신과 같은 잠금으로 직렬화한다
    old_session = ''
    with (contextlib.nullcontext() if locked else pane_lock(folder, pane)):
        try:
            previous = json.loads((folder / f'{pane}.json').read_text(encoding='utf-8'))
            old_session = str(previous.get('session') or '')
            if previous.get('envPlan') and previous.get('envPlan') == record['plan'] and previous.get('plan'):
                record['plan'] = previous['plan']
                record['envPlan'] = previous['envPlan']
        except Exception:
            pass
        temp = folder / f'.{pane}.{os.getpid()}.tmp'
        temp.write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        os.replace(temp, folder / f'{pane}.json')
    return old_session


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
