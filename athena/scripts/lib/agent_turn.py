"""에이전트 차례 상태 · 아테나 알림 받음 기록 — 끝 알림 훅 · 질문 · 권한 훅 · lead-send · 아테나 pane 기록 훅 · 현황판이 같이 쓴다.

차례 상태 — <팩 데이터>/state/agent-turn/<pane>.json (위임 에이전트 pane 마다 하나 · Claude · Codex 모두)
  state: working(입력을 받아 일하는 중) · done(차례를 끝냄) · asking(고르기 질문을 [작업] 요청으로 올림) · waiting-permission(권한 창)
  그 밖의 칸: pane · agent · plan · turn(입력마다 새 값) · background(도는 백그라운드 명령 수 — 도는지 확인하지 못한 것도 센다) · background_outputs(그 명령들의 출력 파일 — 현황판 · reviewer 감시가 background_now 로 다시 본다) · question(마지막 답 끝이 질문)
    · stop(⏸ 멈춤 이유) · requests(asking 때 연 요청 id) · first(pane 의 첫 차례) · quiet(끝 알림을 건너뛰는 차례 — 시작 안내 · 끝 알림 답) · at(ISO 시각) · ts(초)
    · done_notice(조용한 끝 알림 — 아테나 pane 에 넣지 않은 끝 줄 { id, turn, plan, line, summary, at, shown? } · 다음 입력에서 지운다)
    · done_missed(맡은 아테나에게 보이기 전에 다음 입력으로 지워진 done_notice 목록 — 아테나의 다음 입력에 붙이고 비운다)
    읽는 곳: 현황판 server.mjs withDoneNotice(카드 알약 · 앱 트레이 맥 알림) · 아테나 pane 입력 훅 pane-session.py(take_done_notices — 맡은 계획서 것만 한 줄씩)
  "끝났다" 는 이 파일의 state 하나로 정한다 — 쓰는 곳: agent-done-notify.py(prompt → working · stop → done/asking) ·
  ask-to-request.py(asking) · permission-to-request.py(waiting-permission) · pane_request.py 지킴이(「Run anyway?」 상자가 떠 있는 동안 done → waiting-permission · 닫히면 done). 읽는 곳: 현황판 server.mjs reconcileTurns

아테나 알림 받음 기록 — <팩 데이터>/state/lead-notices/<id>.json
  { id, kind(turn · unconfirmed · menu · idle), lead, text, plan, pane, from, turn, sent_at, pending?, received_at?, resent_at?, closed_at?, request?(연 요청 id · 받아서 거뒀으면 cancelled) }
  쓰는 곳: lead-send.py(넣기 **전에** pending 으로 만들고 결과로 고친다 — 넣은 끝 알림(--track)은 남기고, 전송을 확인하지 못한 글은 unconfirmed 로,
    넣지 못한 글 · 추적하지 않는 넣은 글은 지운다. 넣자마자 아테나 입력 훅이 돌아도 받음 표시를 놓치지 않게) · 현황판(선택 창 알림 · 다시 넣기 · 요청)
  고치기는 모두 파일별 잠금(<lead-notices>/.<id>.lock · reuse_link.pane_lock) 안에서 읽기 · 합치기 · 쓰기 — 현황판(node)은 `python3 agent_turn.py --patch` 로 같은 잠금을 쓴다
  에이전트가 lead-send.py 로 직접 넣은 보고(--track 없이)도 turn 으로 남긴다 — 그 차례의 끝 줄을 대신하기 때문(아래 직접 보고)
  받음 표시: 아테나 pane 의 UserPromptSubmit 훅(pane-session.py)이 받은 입력에 그 글이 들어 있으면 received_at 을 적는다
  다시 넣기(2분) · [작업] 요청(10분)은 현황판이 한다(계획서 결정 D1)
직접 보고 — <팩 데이터>/state/agent-notify/<pane>.json 의 reported = { turn, plan(plan_snapshot) }
  쓰는 곳: lead-send.py(에이전트가 직접 넣거나 모아 둔 보고) · 읽는 곳: agent-done-notify.py stop(같은 차례 · 같은 계획서 줄 · 멈춤/질문 아님이면 끝 줄을 넣지 않는다)
어떤 실패도 부르는 쪽을 막지 않게 — 쓰기 실패는 예외로 올리고 부르는 쪽이 삼킨다.
"""
import datetime
import json
import os
import pathlib
import re
import shutil
import subprocess
import time
import uuid

from reuse_link import pane_lock

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
STATES = ('working', 'done', 'asking', 'waiting-permission')
NOTICE_ID = re.compile(r'^[0-9a-f]{32}$')


def pack_state():
    """<팩 데이터>/state — 옛 구조(팩 데이터 없음)면 None"""
    pack_data = ATHENA_DIR / '.pack-data'
    return pack_data.resolve() / 'state' if pack_data.is_symlink() else None


def plan_path(plan: str):
    """계획서 실제 파일 — 본체 기준 논리 경로(plans/…md) · 절대 경로 모두. 링크를 푼 경로가 이 본체의 계획서 폴더(plans — 팩 데이터 링크) 아래인
    .md 파일일 때만 돌려준다(에이전트가 넘긴 값으로 폴더 밖 파일을 읽거나 고쳐 쓰지 않게 — 2026-11-26 보안 검토). 아니면 None"""
    if not plan or not str(plan).endswith('.md'):
        return None
    try:
        root = (ATHENA_DIR / 'plans').resolve()
        path = (pathlib.Path(plan) if os.path.isabs(plan) else ATHENA_DIR / plan).resolve()
    except (OSError, RuntimeError, ValueError):
        return None
    return path if path.is_relative_to(root) and path.is_file() else None


NOTICE_MAX = 600   # 다음 입력에 붙이는 끝난 작업 한 줄 상한 — 끝 줄(이유 120자) + 요약(summary_lines 480자) 관례


def _load(path: pathlib.Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save(path: pathlib.Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.stem}.{os.getpid()}.tmp')
    temp.write_text(json.dumps(data, ensure_ascii=False) + '\n', encoding='utf-8')
    os.replace(temp, path)


def read_turn(pane: str) -> dict:
    base = pack_state()
    return _load(base / 'agent-turn' / f'{pane}.json') if base else {}


def write_turn(pane: str, **fields) -> dict:
    """차례 상태를 고쳐 쓴다(주지 않은 칸은 그대로). 옛 구조면 아무것도 안 한다"""
    base = pack_state()
    if base is None:
        return {}
    if fields.get('state') not in STATES:
        raise ValueError(f'알 수 없는 차례 상태: {fields.get("state")}')
    folder = base / 'agent-turn'
    folder.mkdir(parents=True, exist_ok=True)
    with pane_lock(folder, pane):
        data = _load(folder / f'{pane}.json')
        data.update(fields)
        data['pane'] = pane
        data['at'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        data['ts'] = time.time()
        _save(folder / f'{pane}.json', data)
    return data


def swap_state(pane: str, turn: str, before: str, after: str) -> bool:
    """같은 차례(turn)가 아직 before 일 때만 after 로 — 그 사이 새 입력으로 바뀐 상태를 지킴이가 덮지 않게 잠금 안에서 견준다"""
    base = pack_state()
    if base is None or not turn or after not in STATES:
        return False
    folder = base / 'agent-turn'
    with pane_lock(folder, pane):
        data = _load(folder / f'{pane}.json')
        if data.get('turn') != turn or data.get('state') != before:
            return False
        data.update(state=after, at=datetime.datetime.now(datetime.timezone.utc).isoformat(), ts=time.time())
        _save(folder / f'{pane}.json', data)
    return True


def keep_missed(pane: str) -> list:
    """새 입력으로 done_notice 를 지우기 전에 — 아직 맡은 아테나에게 안 보인 조용한 끝 알림을 done_missed 로 옮긴 목록(최근 10개).
    아테나가 그 사이 한 번도 입력을 받지 않았어도 끝난 작업 줄이 사라지지 않게(take_done_notices 가 같이 읽는다)"""
    before = read_turn(pane)
    missed = [item for item in (before.get('done_missed') or []) if isinstance(item, dict)]
    notice = before.get('done_notice')
    if isinstance(notice, dict) and notice.get('id') and not notice.get('shown'):
        missed.append(notice)
    return missed[-10:]


def take_done_notices(lead: str, lead_of, heir=None) -> list:
    """아테나 pane(lead)이 맡은 계획서의 조용한 끝 알림 중 아직 안 보인 것 — "<끝 줄> — 요약: …" 줄 목록. 돌려준 것은 보였다고 표시한다.
    출처는 차례 상태 파일 하나(done_notice · done_missed — 새 기록 파일을 만들지 않는다). lead_of(계획서) = 그 계획서의 Lead pane.
    done_notice 는 지우지 않고 shown 만 적는다(현황판 카드 · 트레이는 다음 입력까지 그대로 읽는다).
    heir(담당 pane) = 그 담당이 닫혀 이 아테나(lead)가 대신 집어도 되는가(H9 — 담당 아테나가 닫히면 끝난 작업 줄이 영영 안 보인다 ·
    기준은 lead-send F4 와 같이 떠 있는 이 본체의 아테나). 대신 집은 줄에는 "[원래 담당 <pane> 닫힘]" 을 앞에 붙인다"""
    owners = {}

    def owner_of(item) -> str:
        plan = str(item.get('plan') or '')
        if plan not in owners:
            owners[plan] = lead_of(plan)
        # 계획서가 보관돼 못 읽으면 남길 때 적어 둔 담당(현황판의 남은 빈 칸 줄 — server.mjs noteLeftoverForLead)
        return owners[plan] or str(item.get('lead') or '')
    heirs = {}

    def mine(item) -> bool:
        owner = owner_of(item)
        if owner == lead:
            return True
        if not owner or heir is None:
            return False
        if owner not in heirs:
            heirs[owner] = bool(heir(owner))
        return heirs[owner]
    base = pack_state()
    folder = base / 'agent-turn' if base else None
    if folder is None or not folder.is_dir():
        return []
    lines = []
    for path in sorted(folder.glob('*.json')):
        data = _load(path)
        current = data.get('done_notice') if isinstance(data.get('done_notice'), dict) else None
        waiting = [item for item in (data.get('done_missed') or []) if isinstance(item, dict)]
        if current and not current.get('shown'):
            waiting.append(current)
        if not any(mine(item) for item in waiting):
            continue
        with pane_lock(folder, path.stem):
            data = _load(path)
            kept, taken = [], []
            for item in (data.get('done_missed') or []):
                (taken if isinstance(item, dict) and mine(item) else kept).append(item)
            current = data.get('done_notice') if isinstance(data.get('done_notice'), dict) else None
            if current and not current.get('shown') and mine(current):
                current['shown'] = True
                taken.append(current)
            if not taken:
                continue
            data['done_missed'] = kept
            _save(path, data)
        lines += [notice_line(item) if owner_of(item) == lead else f'[원래 담당 {owner_of(item)} 닫힘] {notice_line(item)}' for item in taken]
    return lines


def notice_line(item: dict) -> str:
    """끝난 작업 한 줄 — 줄바꿈 · 연속 공백을 한 칸으로 펴고 NOTICE_MAX 자로 자른다(차례 상태 파일의 글이 아테나 입력에 여러 줄로 끼어들지 않게)"""
    text = ' '.join(f'{item.get("line") or ""} — 요약: {item.get("summary") or ""}'.split())
    return text if len(text) <= NOTICE_MAX else text[:NOTICE_MAX - 1] + '…'



QUESTION_END = re.compile(r'[?？]\s*$')


def ends_with_question(reply: str) -> bool:
    """마지막 답의 끝(빈 줄 · 꾸밈 글자 빼고 마지막 줄)이 물음표로 끝나나 — '커밋할까요?' 처럼 글로 묻고 끝낸 차례"""
    lines = [re.sub(r'[*_`>\s]+$', '', line) for line in str(reply or '').split('\n')]
    lines = [line for line in lines if line.strip()]
    return bool(lines) and bool(QUESTION_END.search(lines[-1]))


def plan_snapshot(text: str) -> str:
    """끝 알림에 실리는 계획서 줄(Status · PR · Auto merge)만 모은 것 — 직접 보고 뒤 이것이 바뀌었으면 끝 줄을 따로 넣는다"""
    return '\n'.join(re.findall(r'^- (?:Status|PR|Auto merge):[^\n]*$', str(text or ''), re.M))


def mark_reported(pane: str, plan_text: str) -> bool:
    """에이전트 pane 이 지금 차례에 아테나에 직접 보고했다고 적는다(끝 알림 훅의 상태 파일 · 같은 잠금). 차례가 없으면 False"""
    base = pack_state()
    if base is None or not pane:
        return False
    folder = base / 'agent-notify'
    with pane_lock(folder, pane):
        state = _load(folder / f'{pane}.json')
        if not state.get('turn'):
            return False
        state['reported'] = {'turn': state['turn'], 'plan': plan_snapshot(plan_text)}
        _save(folder / f'{pane}.json', state)
    return True


def record_notice(kind: str, lead: str, text: str, plan: str = '', pane: str = '', sender: str = '', turn: str = '', pending: bool = False) -> str:
    """아테나에 넣은(또는 넣었는지 모르는) 글을 받음 확인 대상으로 남긴다 — id. 옛 구조면 ''"""
    base = pack_state()
    if base is None:
        return ''
    notice_id = uuid.uuid4().hex
    _save(base / 'lead-notices' / f'{notice_id}.json',
          {'id': notice_id, 'kind': kind, 'lead': lead, 'text': text, 'plan': plan, 'pane': pane, 'from': sender, 'turn': turn, 'sent_at': time.time(),
           **({'pending': True} if pending else {})})
    return notice_id


def patch_notice_file(folder: pathlib.Path, notice_id: str, fields: dict) -> bool:
    """알림 기록 한 칸씩 고치기 — 파일별 잠금 안에서 다시 읽고 합쳐 쓴다. 받음 표시(received_at)는 지우지 않는다. 기록이 없으면 False"""
    if not NOTICE_ID.match(notice_id):
        raise ValueError(f'알림 id 가 아니다: {notice_id}')
    path = folder / f'{notice_id}.json'
    with pane_lock(folder, notice_id):
        notice = _load(path)
        if not notice:
            return False
        received = notice.get('received_at')
        notice.update(fields)
        if received:
            notice['received_at'] = received
        _save(path, notice)
    return True


def update_notice(notice_id: str, **fields) -> bool:
    base = pack_state()
    return bool(base and notice_id) and patch_notice_file(base / 'lead-notices', notice_id, fields)


def drop_notice(notice_id: str) -> None:
    """넣지 못한 글 · 추적하지 않는 넣은 글의 pending 기록을 지운다"""
    base = pack_state()
    if not (base and notice_id and NOTICE_ID.match(notice_id)):
        return
    folder = base / 'lead-notices'
    with pane_lock(folder, notice_id):
        (folder / f'{notice_id}.json').unlink(missing_ok=True)


def outputs_state(outputs: list) -> str:
    """백그라운드 명령 출력 파일을 쥔 프로세스가 있나 — used(있다) · idle(모두 조회했고 없다) · unknown(확인 실패).
    파일이 하나라도 없으면 unknown — 도는 중에 지워지거나 이름이 바뀌어도 프로세스는 산다. lsof 를 못 돌리거나 오류를 낸 것도 unknown"""
    lsof = shutil.which('lsof', path=f"{os.environ.get('PATH', '')}:/usr/sbin:/usr/bin")
    if not lsof:
        return 'unknown'
    files = [str(output) for output in outputs]
    found = [file for file in files if os.path.exists(file)]
    if not found:
        return 'unknown'
    try:
        result = subprocess.run([lsof, '-w', '-t', '--', *found], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return 'unknown'
    if result.stdout.strip():
        return 'used'
    # 쥔 프로세스가 없으면 아무 출력 없이 1 로 끝난다 — 조회 오류도 1 이지만 오류 글이 있다
    clean = result.returncode == 1 and not result.stderr.strip()
    return 'idle' if clean and len(found) == len(files) else 'unknown'


def background_now(path: pathlib.Path) -> int:
    """차례 기록의 background 를 지금 다시 본 수 — 닫기 판정(현황판 · reviewer 감시)이 같이 쓴다.
    적힌 수는 차례가 끝날 때 센 값이라, 사용자가 화면(/tasks)에서 명령을 끄면 새 차례가 돌지 않아 남는다(2026-12-25 실측).
    출력 파일을 모두 조회해 쥔 프로세스가 없을 때만 0 · 확인 실패나 경로가 없는 옛 기록은 적힌 수 그대로"""
    turn = _load(path)
    count = turn.get('background')
    if not isinstance(count, int) or count <= 0:
        return 0
    outputs = turn.get('background_outputs')
    return 0 if isinstance(outputs, list) and outputs and outputs_state(outputs) == 'idle' else count


def _squash(text: str) -> str:
    return re.sub(r'\s+', ' ', str(text or '')).strip()


def mark_received(lead: str, prompt: str) -> list:
    """아테나 pane(lead)이 받은 입력에 든 알림을 받음으로 표시한다 — 표시한 id 목록. 줄바꿈 · 공백 차이는 무시한다(대기 입력이 여러 개 이어 붙어 와도)"""
    base = pack_state()
    if base is None:
        return []
    folder = base / 'lead-notices'
    if not folder.is_dir():
        return []
    received = _squash(prompt)
    if not received:
        return []
    marked = []
    for path in folder.glob('*.json'):
        if not NOTICE_ID.match(path.stem):
            continue
        notice = _load(path)
        if notice.get('lead') != lead or notice.get('received_at'):
            continue
        text = _squash(notice.get('text'))
        if not text or text not in received:
            continue
        with pane_lock(folder, path.stem):
            notice = _load(path)
            if notice and not notice.get('received_at'):
                notice['received_at'] = time.time()
                _save(path, notice)
                marked.append(path.stem)
    return marked


if __name__ == '__main__':
    # 현황판(node)이 같은 잠금으로 고칠 때: python3 agent_turn.py --patch <lead-notices 폴더> <id> '<json 칸>' — 없으면 종료 3
    import sys
    if len(sys.argv) == 5 and sys.argv[1] == '--patch':
        sys.exit(0 if patch_notice_file(pathlib.Path(sys.argv[2]), sys.argv[3], json.loads(sys.argv[4])) else 3)
    # 닫기 판정: python3 agent_turn.py --background <agent-turn/pane.json> — 지금 도는(또는 확인 못 한) 백그라운드 명령 수
    if len(sys.argv) == 3 and sys.argv[1] == '--background':
        print(background_now(pathlib.Path(sys.argv[2])))
        sys.exit(0)
    print("사용: agent_turn.py --patch <lead-notices 폴더> <id> '<json>' | --background <차례 기록 파일>", file=sys.stderr)
    sys.exit(2)
