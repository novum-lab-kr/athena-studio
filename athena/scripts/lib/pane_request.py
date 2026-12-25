"""pane 의 사람 확인 창(고르기 · 권한 확인)을 [작업] 요청으로 올리는 훅들이 같이 쓰는 곳 — ask-to-request.py · permission-to-request.py

- pane 알아내기 · 계획서 찾기 · 실패 흔적 (두 훅이 같은 규칙)
- 창이 떠 있나 읽기(menu_open · pane_menu) — 글은 scripts/lib/prompt-menu.json 한 곳(현황판 pane-delivery.mjs 와 같이 읽는다) · 데몬 agent_status 'waiting' 도 창으로 친다(합집합)
- 뒤에서 도는 지킴이(CLI `permission` · `close`) — 훅은 pane 의 창을 막지 않고 바로 끝나야 해서 요청 열기 · 닫기는 떨어져 나온 프로세스가 맡는다
    blocked <pane>           — auto mode 가 막은 명령의 「Run anyway?」 상자가 보이면 요청을 열고, 사라지면 거둔다(pane 마다 하나만 돈다)
    permission <json 파일>   — 몇 초 기다려도 권한 창이 그대로면 요청을 열고, 창이 닫히면 요청을 거둔다
    close <pane> <요청 id>…  — 이미 열린 요청을 pane 의 창이 닫힐 때 거둔다

요청은 알림 + 그 pane 으로 가는 길이다. 권한 창의 허용 · 거부를 [작업] 답으로 돌려주지 않는다 — 허용을 대신 누르는 길을 만들지 않는다.
"""
import contextlib
import fcntl
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import uuid

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
import screen  # noqa: E402 — 화면 계층 — pane 을 다루는 곳은 scripts/lib/screen.py 하나
import pane_owner  # noqa: E402 — 백그라운드 대화는 다른 pane 번호를 물려받는다 — 대화 번호로 실제 pane 찾기
from studio_lang import language, pick  # noqa: E402 — [작업] 요청 제목 · 본문은 사람이 본다 — 앱 언어로

PANE_ID = re.compile(r'^[\w-]{1,32}$')
# 질문 · 고르기 · 권한 창 표시 — scripts/lib/prompt-menu.json 한 곳(현황판 pane-delivery.mjs 와 같이 읽는다)
_MENU = json.loads((pathlib.Path(__file__).resolve().parent / 'prompt-menu.json').read_text(encoding='utf-8'))
PROMPT_MENU = re.compile(_MENU['pattern'], re.I)
BLOCKED_MENU = re.compile(_MENU['blockedPattern'], re.I)
MENU_TAIL_LINES = int(_MENU['tailLines'])
GRACE_SECONDS = 4      # 권한 창이 이 시간 안에 닫히면(분류기 자동 허용 · 빠른 응답) 요청을 열지 않는다
POLL_SECONDS = 2
GIVE_UP_SECONDS = 6 * 3600
CLOSED_READS = 2       # 창이 안 보이는 읽기가 이만큼 이어져야 닫힌 것으로(다시 그리는 순간을 닫힘으로 보지 않는다)
SEEN_WAIT_SECONDS = 20  # 창이 아직 안 그려졌을 수 있어 기다려 주는 시간
UNREADABLE_READS = GIVE_UP_SECONDS // POLL_SECONDS  # 확인한 상자를 보는 동안 화면을 이만큼 이어서 못 읽으면 데몬이 돌아오지 않는 것으로(횟수라 맥이 잔 시간은 안 센다)
BLOCKED_IDLE_SECONDS = 20  # 차례가 끝나고 이만큼 쉬어도 상자가 없으면 상자 없는 차단이다(실측 — 상자는 끝난 뒤 1초 안에 뜬다)
DETAIL_MAX = 300


def pack_state():
    pack_data = ATHENA_DIR / '.pack-data'
    return pack_data.resolve() / 'state' if pack_data.is_symlink() else None


def headless_claude() -> bool:
    """pane 안에서 다른 프로그램(플러그인 · 스크립트)이 띄운 headless claude(-p · SDK) 인가 — pane 환경을 물려받아 같은 pane 으로 보이지만
    그 pane 의 대화가 아니다(다른 본체의 훅을 부를 수도 있다). 요청을 열면 엉뚱한 본체 [작업] 에 뜬다(pane-session.py headless_claude 와 같은 판정)"""
    return os.environ.get('CLAUDE_CODE_ENTRYPOINT', '').startswith('sdk')


def background_pane(env_pane: str, session: str = '') -> str:
    """백그라운드 대화의 실제 pane — 대화 번호(session · 없으면 환경 값)가 적힌 떠 있는 pane. 환경 pane 은 백그라운드 호스트를 띄운 남의 pane 일 수 있고
    그 기록도 물려받은 번호로 잘못 적혔을 수 있어(2026-12-20 p2mk) 이 대화가 적혀 있어도 근거로 치지 않는다.
    환경 pane 말고 하나로 좁혀지지 않으면 '' — 남의 pane 에 넣거나 적을 수 있어 고르지 않는다"""
    base = pack_state()
    if base is None:
        return ''
    alive = []
    for pane in pane_owner.panes_of_session(base, session or os.environ.get('CLAUDE_CODE_SESSION_ID') or ''):
        if pane == env_pane:
            continue
        try:
            screen.get_backend().get_pane(pane)
        except Exception:
            continue   # 닫혔거나 확인하지 못한 pane
        alive.append(pane)
    return alive[0] if len(alive) == 1 else ''


def caller_pane(session: str = '') -> str:
    """이 대화의 pane — 백그라운드 대화면 환경 pane 이 아니라 대화 번호(훅은 이벤트의 session_id)가 적힌 pane. 모르면 ''"""
    try:
        pane = str(screen.self_info().get('pane_id') or '')
        if pane and pane_owner.in_claude_background(os.getpid()):
            pane = background_pane(pane, session)
    except Exception:
        return ''
    return pane if PANE_ID.match(pane) else ''


def plan_of(pane: str) -> str:
    """계획서 — pane 기록(이어 보내기로 바뀐 계획서도 따라간다)을 먼저, 없으면 환경 ATHENA_PLAN (agent-done-notify.py 와 같은 순서)"""
    base = pack_state()
    if base and pane:
        try:
            plan = json.loads((base / 'pane-sessions' / f'{pane}.json').read_text(encoding='utf-8')).get('plan')
            if plan:
                return str(plan)
        except Exception:
            pass
    return os.environ.get('ATHENA_PLAN') or ''


def log_failure(reason: str) -> None:
    """훅이 요청을 못 열었다는 흔적 — 기존 사건 기록 진입점(scripts/lib/events.mjs)으로 한 줄 남긴다(pack · 시각 형식이 같다). 기록 실패는 무시"""
    try:
        subprocess.run(['node', str(ATHENA_DIR / 'scripts' / 'lib' / 'events.mjs'), 'request-hook-failed',
                        f"agent={os.environ.get('ATHENA_AGENT') or 'athena'}", f'reason={reason[:300]}'],
                       capture_output=True, text=True, timeout=10)
    except Exception:
        pass


def menu_open(text: str, status: str = '') -> bool:
    """화면 끝 12줄(빈 줄 빼고)에 질문 · 고르기 · 권한 창이 떠 있나 — 데몬이 입력 대기(agent_status 'waiting')로 본 것도 창으로 친다(합집합)"""
    if status == 'waiting':
        return True
    lines = [line.rstrip() for line in str(text or '').split('\n') if line.strip()]
    return any(PROMPT_MENU.search(line) for line in lines[-MENU_TAIL_LINES:]) or blocked_open(text)


def blocked_open(text: str) -> bool:
    """「Run anyway?」 상자가 떠 있나 — 맺음 줄 바로 아래가 입력칸일 때만(답에 옮겨 적은 같은 글은 아니다 · 데몬 screen-model.js blockedPrompt 와 같은 조건)"""
    lines = [line.rstrip() for line in str(text or '').split('\n') if line.strip()]
    return bool(BLOCKED_MENU.search('\n'.join(lines[-MENU_TAIL_LINES:])))


def pane_menu(pane: str):
    """True = 창이 떠 있음 · False = 없음 · None = 모름(읽기 실패). pane 이 사라졌으면 'gone'"""
    try:
        backend = screen.get_backend()
        info = backend.get_pane(pane)
    except Exception:
        return 'gone'
    if isinstance(info, dict) and info.get('agent_status') == 'waiting':
        return True
    try:
        return menu_open(backend.read(pane, ['--lines', '20', '--source', 'visible']))
    except Exception:
        return None


def blocked_pane(pane: str):
    """(상자, 쉬는 중) — 상자: True = 떠 있음 · False = 없음 · None = 모름(데몬 교체 같은 잠깐의 실패 · 다시 본다) · 'gone' = 데몬이 없는 pane 이라고 답함.
    다른 권한 창이 떠 있어도 상자로 치지 않는다"""
    try:
        backend = screen.get_backend()
        info = backend.get_pane(pane) or {}
        text = backend.read(pane, ['--lines', '20', '--source', 'visible'])
    except screen.ScreenError as error:
        return ('gone' if error.code == 'not_found' else None), False
    except Exception:
        return None, False
    # 같은 차례에서 다른 확인 창(waiting)이 떠 있어도 차례는 안 끝났다
    return blocked_open(text), (info.get('foreground_status') or info.get('agent_status')) not in ('working', 'waiting')


def athena(args, timeout=30):
    """bin/athena 요청 명령 — --json 마지막 줄을 읽어 돌려준다(실패면 {})"""
    done = subprocess.run([str(ATHENA_DIR / 'bin' / 'athena'), *args, '--json'], capture_output=True, text=True, timeout=timeout)
    lines = [line for line in done.stdout.strip().splitlines() if line.strip()]
    try:
        return json.loads(lines[-1]) if lines else {}
    except ValueError:
        return {}


def spawn(args) -> None:
    """떨어져 나온 프로세스로 지킴이를 띄운다 — 훅이 기다리지 않게 입출력을 모두 끊는다"""
    subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve()), *map(str, args)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)


def mask(text: str) -> str:
    """비밀값 가리기 — 규칙 정본 scripts/lib/mask.mjs. 가리지 못하면 글을 아예 쓰지 않는다(빈 글)"""
    try:
        script = ('const { maskText } = await import(process.argv[1]); let text = ""; for await (const chunk of process.stdin) text += chunk; '
                  'process.stdout.write(maskText(text))')
        done = subprocess.run(['node', '--input-type=module', '-e', script, str(ATHENA_DIR / 'scripts' / 'lib' / 'mask.mjs')],
                              input=text, capture_output=True, text=True, timeout=15)
        return done.stdout if done.returncode == 0 else ''
    except Exception:
        return ''


# 권한 창이 묻는 일 — 도구 이름 → 쉬운 말(언어별)
WHAT = {
    'ko': {'Bash': '명령 실행', 'Write': '파일 쓰기', 'Edit': '파일 수정', 'MultiEdit': '파일 수정', 'NotebookEdit': '노트북 수정',
           'Read': '파일 읽기', 'WebFetch': '웹 페이지 fetch', 'WebSearch': '웹 검색'},
    'en': {'Bash': 'Run a command', 'Write': 'Write a file', 'Edit': 'Edit a file', 'MultiEdit': 'Edit a file', 'NotebookEdit': 'Edit a notebook',
           'Read': 'Read a file', 'WebFetch': 'Fetch a web page', 'WebSearch': 'Web search'},
    'ja': {'Bash': 'コマンド実行', 'Write': 'ファイル書き込み', 'Edit': 'ファイル編集', 'MultiEdit': 'ファイル編集', 'NotebookEdit': 'ノートブック編集',
           'Read': 'ファイル読み込み', 'WebFetch': 'Web ページ取得', 'WebSearch': 'Web 検索'},
    'zh': {'Bash': '运行命令', 'Write': '写入文件', 'Edit': '修改文件', 'MultiEdit': '修改文件', 'NotebookEdit': '修改笔记本',
           'Read': '读取文件', 'WebFetch': '获取网页', 'WebSearch': '网页搜索'},
}
DETAIL_KEYS = ('command', 'file_path', 'notebook_path', 'url', 'query', 'path', 'pattern')
PERMISSION = {
    'ko': {'tool': '도구', 'use': '{tool} 사용', 'lead': '아테나', 'where': '어디서: {pane} ({who})', 'plan': '작업: {plan}', 'asks': '묻는 일: {what}',
           'waits': '그 pane 이 권한 프롬프트를 띄우고 기다려요. 허용하면 그대로 진행하고, 거부하면 멈춰요.',
           'notice': '이 요청은 알림이에요 — 여기서는 허용 · 거부를 할 수 없어요. [pane 으로 가기] 로 가서 그 창에서 고르세요. 고르면 이 요청은 저절로 닫혀요.',
           'title': '{pane} 에서 권한 승인 대기 — {what}'},
    'en': {'tool': 'tool', 'use': 'Use {tool}', 'lead': 'Athena', 'where': 'Where: {pane} ({who})', 'plan': 'Task: {plan}', 'asks': 'Asking: {what}',
           'waits': 'That pane is showing a permission prompt and waiting. Allow and it continues; deny and it stops.',
           'notice': 'This request is just a notice — you can\'t allow or deny here. Use [Go to pane] and choose in that prompt. Once you choose, this request closes by itself.',
           'title': 'Waiting for permission in {pane} — {what}'},
    'ja': {'tool': 'ツール', 'use': '{tool} の使用', 'lead': 'アテナ', 'where': '場所: {pane} ({who})', 'plan': '作業: {plan}', 'asks': '確認内容: {what}',
           'waits': 'その pane が権限プロンプトを表示して待っています。許可するとそのまま進み、拒否すると止まります。',
           'notice': 'このリクエストは通知です — ここでは許可 · 拒否できません。[pane へ移動] で移動し、そのプロンプトで選んでください。選ぶとこのリクエストは自動で閉じます。',
           'title': '{pane} で権限の承認待ち — {what}'},
    'zh': {'tool': '工具', 'use': '使用 {tool}', 'lead': '雅典娜', 'where': '位置：{pane}（{who}）', 'plan': '任务：{plan}', 'asks': '请求：{what}',
           'waits': '该 pane 正显示权限提示并在等待。允许则继续，拒绝则停止。',
           'notice': '此请求只是通知 — 这里无法允许或拒绝。请点 [前往 pane]，在那个提示中选择。选择后此请求会自动关闭。',
           'title': '{pane} 正在等待权限批准 — {what}'},
}
# auto mode 가 막은 명령의 「Run anyway?」 상자 — 권한 창과 달리 차례가 이미 끝났다. 나머지 줄은 PERMISSION 을 같이 쓴다
BLOCKED = {
    'ko': {'waits': "auto mode 가 명령을 막았고, 그 pane 이 「Run anyway?」 상자를 띄우고 있어요. 차례는 이미 끝나서 고르지 않으면 이 명령은 실행되지 않은 채로 남아요.",
           'title': '{pane} 에서 막힌 명령 확인 대기 — {what}'},
    'en': {'waits': "Auto mode blocked the command, and that pane is showing a \"Run anyway?\" box. The turn has already ended, so the command stays unrun unless you choose.",
           'title': 'Blocked command waiting in {pane} — {what}'},
    'ja': {'waits': "auto mode がコマンドをブロックし、その pane に「Run anyway?」が表示されています。ターンはすでに終わっているため、選ばなければこのコマンドは実行されません。",
           'title': '{pane} でブロックされたコマンドの確認待ち — {what}'},
    'zh': {'waits': "auto mode 阻止了该命令，该 pane 正显示「Run anyway?」提示。本轮已结束，不选择则该命令不会执行。",
           'title': '{pane} 中被阻止的命令等待确认 — {what}'},
}
# pane 에서 이미 골라 요청을 거둘 때의 사유([작업] 기록에 보인다)
ANSWERED_IN_PANE = {'ko': 'pane 에서 이미 답했어요', 'en': 'Already answered in the pane', 'ja': 'pane ですでに回答しました', 'zh': '已在 pane 中回答'}


def detail_of(event: dict) -> str:
    """도구 입력의 한 줄 요약 — 비밀값을 가린 것(가리지 못하면 빈 글)"""
    tool_input = event.get('tool_input') if isinstance(event.get('tool_input'), dict) else {}
    for key in DETAIL_KEYS:
        if tool_input.get(key):
            return mask(str(tool_input[key]).strip().replace('\n', ' '))[:DETAIL_MAX]
    return ''


def permission_text(event: dict, pane: str, blocked: bool = False):
    """권한 요청 → (제목, 본문). 내용은 한 줄 요약만 싣고(파일 쓰기의 content 같은 긴 글은 싣지 않는다) 비밀값은 가린다"""
    lang = language()
    say = PERMISSION.get(lang, PERMISSION['ko'])
    if blocked:
        say = {**say, **BLOCKED.get(lang, BLOCKED['ko'])}
    tool = str(event.get('tool_name') or say['tool'])
    what = WHAT.get(lang, WHAT['ko']).get(tool) or say['use'].format(tool=tool)
    detail = event['detail'] if 'detail' in event else detail_of(event)   # 상자 알림은 이미 가린 요약을 들고 온다
    who = os.environ.get('ATHENA_AGENT') or say['lead']
    lines = [say['where'].format(pane=pane, who=who)]
    plan = plan_of(pane)
    if plan:
        lines.append(say['plan'].format(plan=plan))
    lines.append(say['asks'].format(what=what) + (f' — {detail}' if detail else ''))
    lines += ['', say['waits'], say['notice']]
    return say['title'].format(pane=pane, what=what), '\n'.join(lines)


def request_state(request_id: str):
    return (athena(['request', 'show', request_id]).get('request') or {}).get('state')


def close_when_gone(pane: str, ids, seen: bool = False) -> None:
    """pane 의 창이 닫히면(또는 pane 이 없어지면) 아직 열린 요청을 거둔다. 사람이 [작업] 에서 먼저 답했거나 닫혔으면 그대로 둔다.
    seen — 창이 떠 있는 것을 이미 봤나. 훅이 도구 실행 전에 불리면 창이 아직 안 그려졌을 수 있어, 한 번 보기 전의 빈 화면은 닫힘으로 세지 않는다(SEEN_WAIT_SECONDS 까지)"""
    started = time.time()
    deadline = started + GIVE_UP_SECONDS
    closed = 0
    while time.time() < deadline:
        time.sleep(POLL_SECONDS)
        if all(request_state(request_id) != 'open' for request_id in ids):
            return  # 모두 [작업] 에서 답했거나 닫혔다 — 거둘 것이 없다
        state = pane_menu(pane)
        if state is None:
            continue
        if state is True:
            seen = True
        if not seen and state is False and time.time() - started < SEEN_WAIT_SECONDS:
            continue
        closed = closed + 1 if state is False or state == 'gone' else 0
        if closed >= CLOSED_READS or state == 'gone':
            break
    for request_id in ids:
        if request_state(request_id) == 'open':
            athena(['request', 'cancel', request_id, '--reason', pick(ANSWERED_IN_PANE)])


def open_notice(pane: str, event: dict, blocked: bool = False) -> str:
    """[작업] 요청을 연다 → 요청 id(못 열면 '')"""
    title, body = permission_text(event, pane, blocked)
    command = ['request', 'open', '--kind', 'question', '--title', title, '--body', body, '--pane', pane, '--key', f'perm:{pane}']
    plan = plan_of(pane)
    if plan:
        command += ['--plan', plan]
    result = athena(command)
    if not result.get('ok'):
        log_failure(result.get('message') or '권한 확인 요청을 열지 못했다')
        return ''
    return result['request']['id']


def watch_permission(payload_path: str) -> None:
    """권한 요청 지킴이 — 잠깐 기다려 창이 그대로면 요청을 열고, 창이 닫히면 거둔다"""
    payload = json.loads(pathlib.Path(payload_path).read_text(encoding='utf-8'))
    pathlib.Path(payload_path).unlink(missing_ok=True)
    pane = payload['pane']
    time.sleep(GRACE_SECONDS)
    if pane_menu(pane) is not True:
        return  # 이미 닫혔거나 pane 이 없다 — 빠르게 지나간 창은 올리지 않는다
    request_id = open_notice(pane, payload['event'])
    if request_id:
        close_when_gone(pane, [request_id], seen=True)


def blocked_file(pane: str):
    base = pack_state()
    return base / 'blocked-prompts' / f'{pane}.json' if base and PANE_ID.match(pane) else None


@contextlib.contextmanager
def blocked_lock(path):
    """막힌 명령 파일의 쓰기 · 지우기를 차례로 — 견주고 지우는 사이에 새 차단이 끼지 않게(지킴이 하나만 돌게 하는 .lock 과 따로)"""
    with open(path.with_name(f'.{path.stem}.write.lock'), 'w') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def save_blocked(pane: str, event: dict) -> bool:
    """막힌 명령을 pane 마다 파일 하나에(최신 것만 · 본인만 읽기 · 비밀값을 가린 요약만) — 지킴이가 읽고 지운다. id 는 차단마다 새로. 옛 구조(팩 데이터 없음)면 False"""
    path = blocked_file(pane)
    if path is None:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    data = {'id': uuid.uuid4().hex, 'tool_name': event.get('tool_name'), 'detail': detail_of(event)}
    temp = path.with_name(f'.{pane}.{os.getpid()}.tmp')
    with blocked_lock(path):
        with open(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w', encoding='utf-8') as handle:
            json.dump(data, handle, ensure_ascii=False)
        os.replace(temp, path)
    return True


def read_blocked(pane: str) -> dict:
    """적어 둔 막힌 명령 — 없거나 못 읽으면 {}"""
    try:
        data = json.loads(blocked_file(pane).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def drop_blocked(pane: str, event: dict) -> None:
    """다 본 차단만 지운다 — 그 사이 새 차단이 적혔으면 남겨 지킴이가 이어 본다"""
    path = blocked_file(pane)
    with blocked_lock(path):
        if read_blocked(pane).get('id') == event.get('id'):
            path.unlink(missing_ok=True)


def wait_blocked(pane: str):
    """(상자가 떴나, 본 차단). 상자는 차례가 끝난 뒤에 뜨니 일하는 동안은 기다리고, 끝난 채로 쉬는데도 없으면(상자 없는 차단) False.
    기다리는 사이 또 막히면 마지막 것을 새로 기다린다"""
    deadline = time.time() + GIVE_UP_SECONDS
    event = read_blocked(pane)
    idle_since = 0.0
    while time.time() < deadline:
        state, idle = blocked_pane(pane)
        latest = read_blocked(pane)
        if latest.get('id') != event.get('id'):
            event, idle_since = latest, 0.0
            continue   # 읽는 사이 또 막혔다 — 이 화면은 앞 차단의 것일 수 있어 버리고 다시 읽는다
        if state is True:
            return True, event
        if state == 'gone':
            return False, event
        if state is None or not idle:
            idle_since = 0.0
        elif not idle_since:
            idle_since = time.time()
        elif time.time() - idle_since >= BLOCKED_IDLE_SECONDS:
            return False, event
        time.sleep(POLL_SECONDS)
    return False, event


def wait_box_gone(pane: str, event: dict) -> None:
    """상자가 사라질 때까지 — [작업] 에서 요청을 먼저 닫아도 상자는 그대로 떠 있으니 화면으로만 본다.
    새 차단이 적혔으면 이 상자는 끝난 것이다(새 차례가 시작돼야 또 막힌다 — 두 상자 사이의 빈 화면을 못 봤어도 여기서 가른다).
    상자는 답할 때까지 남으니 지난 시간으로는 끝내지 않는다 — 화면을 계속 못 읽을 때만(UNREADABLE_READS) 그만둔다"""
    closed = unreadable = 0
    while closed < CLOSED_READS and unreadable < UNREADABLE_READS:
        time.sleep(POLL_SECONDS)
        if read_blocked(pane).get('id') != event.get('id'):
            return
        state, _ = blocked_pane(pane)
        if state == 'gone':
            return
        if state is None:
            unreadable += 1
            continue
        unreadable = 0
        closed = 0 if state else closed + 1


def show_blocked(pane: str, event: dict) -> None:
    """상자가 떠 있는 동안 — 요청 하나 + 차례 상태 waiting-permission, 사라지면 둘 다 되돌린다"""
    import agent_turn  # 늦게 — 못 불러와도 이 모듈을 쓰는 다른 훅은 그대로 돈다
    turn = str(agent_turn.read_turn(pane).get('turn') or '') if os.environ.get('ATHENA_AGENT') else ''
    waiting = agent_turn.swap_state(pane, turn, 'done', 'waiting-permission')
    request_id = ''
    try:
        request_id = open_notice(pane, event, blocked=True)
        wait_box_gone(pane, event)
    finally:
        if waiting:
            agent_turn.swap_state(pane, turn, 'waiting-permission', 'done')
        if request_id and request_state(request_id) == 'open':
            athena(['request', 'cancel', request_id, '--reason', pick(ANSWERED_IN_PANE)])


def notice_blocked(pane: str) -> None:
    """막힌 명령 하나 — 상자가 보이면 알리고, 끝나면 본 차단만 지운다"""
    shown, event = wait_blocked(pane)
    try:
        if shown:
            show_blocked(pane, event)
    finally:
        drop_blocked(pane, event)


def watch_blocked(pane: str) -> None:
    """pane 마다 지킴이 하나 — 이미 돌면 적어 둔 파일을 그 지킴이가 이어 본다. 잠금을 놓은 뒤 파일을 다시 봐서 그 사이 온 차단을 놓치지 않는다"""
    path = blocked_file(pane)
    while path is not None and path.exists():
        with open(path.with_name(f'.{pane}.lock'), 'w') as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                return
            if path.exists():
                notice_blocked(pane)


def main(argv) -> None:
    mode = argv[0] if argv else ''
    if mode == 'permission' and len(argv) == 2:
        watch_permission(argv[1])
    elif mode == 'blocked' and len(argv) == 2:
        watch_blocked(argv[1])
    elif mode == 'close' and len(argv) >= 3:
        close_when_gone(argv[1], argv[2:])


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except Exception as error:
        log_failure(f'지킴이 오류: {error}')
    sys.exit(0)
