#!/usr/bin/env python3
"""위임 에이전트 끝 알림 훅 (UserPromptSubmit · Stop) — delegate.sh · agent-context.py 가 위임 에이전트 세션(ATHENA_AGENT · reviewer 포함)에만 건다.

차례 상태 파일(state/agent-turn/<pane>.json — scripts/lib/agent_turn.py)을 먼저 적는다: 입력(prompt) → working · 끝(stop) → done
  (같은 차례에 고르기 질문을 요청으로 올렸으면 asking 그대로) · 도는 백그라운드 명령 수 · 마지막 답 끝이 질문인지. "끝났다" 는 이 파일로 정한다.
  알림은 그 상태로 만든다 — 넣은 알림은 받음 확인 대상으로 남아(lead-send.py --track) 아테나가 안 받으면 현황판이 다시 넣고 요청을 연다.

에이전트가 한 차례(턴)를 끝내면(Stop) 그 pane 을 띄운 아테나 pane 에 한 줄을 입력한다:
  [<에이전트> → 아테나] 끝 · <pane> · 계획서 <경로> · Status <값> · PR <번호 · 상태>(있을 때만 · 상태는 gh 로 물은 실제 값, 못 물으면 계획서 값 + "(기록 기준)") · 머지 <레포 브랜치 결과>(PR 끔 레포의 바로 머지 — "- Auto merge:" 줄이 있을 때만)
  + " — 요약: a / b / c"(마지막 답에서 최대 5줄 · 480자 — summary_lines. 중복 막기 · 직접 보고 판정은 요약을 뺀 줄로)
계획서 지시의 "멈춤:" 에서 멈춘 차례(마지막 답에 "⏸ 멈춤: <기다리는 것>" 으로 시작하는 줄 — delegate.sh 머리말이 그렇게 쓰게 한다)는 "끝" 대신
  [<에이전트> → 아테나] ⏸ 멈춤 · <pane> · 계획서 <경로> · Status <값> · <기다리는 것> 으로 알리고 사건 plan.stop 을 남긴다(현황판 [지표] 탭이 센다).
멈춤 표시 없이 질문으로 끝낸 차례(마지막 줄이 물음표 — "커밋할까요?" · 또는 고르기 질문을 요청으로 올린 차례)는 "끝" 대신 "질문으로 멈춤"(결정 D3).
  마지막 답은 훅 입력 last_assistant_message 가 있으면 그것, 없으면 대화 기록(transcript_path) 끝의 마지막 assistant 글
아테나 pane 은 계획서 Checkpoint 의 "- Lead pane:" 줄(delegate.sh 가 적는다)에서 읽는다 — 새 기록을 만들지 않는다.
계획서는 pane 기록(state/pane-sessions/<pane>.json — 이어 보내기로 바뀐 계획서도 따라간다)을 먼저, 없으면 환경 ATHENA_PLAN.

무한 왕복 막기 — 상태는 <팩 데이터>/state/agent-notify/<pane>.json
  - 첫 입력 전 Stop · 지시 없이 띄운 시작 안내(ATHENA_NOTIFY_BOOTSTRAP)는 알리지 않는다
  - 같은 줄은 사용자 입력이 새로 오기 전에는 다시 보내지 않는다(새 입력이 오면 같은 내용도 다시 알린다 — 같은 계획서에 요청을 이어 받는 경우)
  - 아테나가 이 알림에 답한 입력(첫 줄에 "[ack]" — 언어와 무관 · 옛 "[아테나 …] … 끝 알림 …")으로 시작한 차례는 알리지 않는다
  - 같은 차례에 에이전트가 lead-send.py 로 직접 보고했으면(reported — scripts/lib/agent_turn.py) "끝" 줄은 넣지 않는다 — 한 차례에 아테나를 두 번 깨웠다(2026-11-11).
    보고 뒤 Status · PR · Auto merge 줄이 바뀌었거나 멈춤 · 질문으로 끝난 차례는 그대로 알린다. 받음 확인 · 다시 넣기는 그 보고 기록이 맡는다
백그라운드 명령이 아직 돌아도 그 차례는 알리고 줄 끝에 "(백그라운드 명령 N개 도는 중)" 을 붙인다 — 미루면 다음 Stop 이 안 와 알림이 영영 안 갔다.
  명령이 끝나 다음 Stop 이 오면 줄이 달라져 한 번 더 간다(같은 줄 중복 막기는 그대로).
  대기 목록 = 대화 기록(transcript_path)의 시작 기록(backgroundTaskId · /clear 뒤에는 task_status · 출력 파일) − 끝 기록(task-notification · TaskStop). 끝 기록이 영영 안 남는 경우가 있어
  기록만 믿지 않고 출력 파일을 쥔 프로세스(lsof)가 있는 것만 "도는 중" 으로 센다. 확인하지 못하면 0개로 본다(개수 없이 알린다).
아테나 pane 이 선택 창(waiting)을 띄웠으면 뒤에서 닫힐 때까지 기다린다. 새 사용자 입력이 오면 옛 턴의 대기 알림은 버린다.
넣기는 scripts/lead-send.py 와 같은 길(pane run · 대기열 · 담당 대화 확인) — Claude · Codex 아테나 창 모두.
아테나 pane 이 닫혔으면 lead-send.py 가 떠 있는 아테나에게 넘기거나(계획서 Lead pane 을 바꾼다) 모아 둔다 — 계획서에 Lead pane 이 없으면 조용히 넘어간다. 어떤 오류도 세션을 막지 않는다(항상 exit 0).

사용: agent-done-notify.py prompt|stop   (훅 입력은 표준 입력 JSON)
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import time
import uuid

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
from reuse_link import pane_lock
import screen  # noqa: E402 — 화면 계층 — pane 을 다루는 곳은 scripts/lib/screen.py 하나
import agent_turn  # noqa: E402 — 차례 상태 파일 · 받음 확인
import pane_request  # noqa: E402 — 선택 창 판정(prompt-menu.json · 데몬 waiting 합집합)

PANE_ID = re.compile(r'^[\w-]{1,32}$')
# 아테나가 끝 알림에 답하는 글의 표식 — 언어 설정과 무관하게 이 글자 그대로(docs/dispatch.md "결과 수신")
ACK_TAG = '[ack]'
# 옛 한국어 답(표식 없이 '[아테나 …] … 끝 알림 …') — 이미 떠 있는 아테나가 옛 규칙대로 보내도 왕복하지 않게 같이 본다
ACK_MARK = '끝 알림'


def is_ack(prompt: str) -> bool:
    """아테나가 끝 알림에 답한 입력인가 — 첫 줄에 [ack] 표식이 있거나 '[아테나 …' 로 시작하고 '끝 알림' 이 들어 있다"""
    text = prompt.lstrip()
    if ACK_TAG in text.split('\n', 1)[0].lower():
        return True
    return text.startswith('[아테나') and ACK_MARK in prompt


GH_TIMEOUT = 3   # 초 — 훅이 느려지거나 네트워크가 없을 때 막히지 않게
# 답 줄 — 앱 · 현황판 · 아테나의 대화 답이 pane 에 넣는 `[요청 <id>] <제목> — 답: …`(scripts/lib/requests.mjs deliveryLine) · 결정 콘솔 지시 앞 `[요청 <id>]`. 줄 맨 앞만 본다
ANSWER_LINE = re.compile(r'^\[요청 (r-\d{8}-\d{6}-[0-9a-f]{4})\]', re.M)
ACK_TIMEOUT = 10   # 초


ONE_LINE = re.compile(r'\s*\n\s*')  # 현황판 sendToPane 과 같은 규칙 — 답은 pane 에 한 줄로 들어온다
PLAN_DATA = re.compile(r'<script id="plan-data">\nconst PLAN = ([\s\S]*?)\n</script>')
UNDECIDED = '(미결정)'


def is_role(agent: str) -> bool:
    """역할 에이전트(팩 pack.json roles — pm · strategy · growth · legal · tech · design)인가. 설정을 못 읽으면 거짓"""
    try:
        from athena_config import load
        return bool(agent) and agent in (load(str(ATHENA_DIR)).get('roles') or [])
    except (Exception, SystemExit):  # 팩이 없으면 load 가 SystemExit
        return False


def console_picks(prompt: str, decisions: list) -> list:
    """결정 콘솔 지시(docs/plan-template.html buildPrompt — `N. <결정 제목>: <값>` 이 PLAN.decisions 순서 · 끝에 `추가 메모:`)에서 안 정한 결정의 고른 값 → ['r1=값', …].
    현황판이 줄바꿈을 공백으로 합쳐 한 줄로 넣으니(server.mjs sendToPane) 줄이 아니라 표식으로 읽는다 — 값은 그 표식 뒤부터 다음 결정 표식 · ' 추가 메모:' 앞까지.
    표식(번호 + 제목)이 html 의 결정과 같은 것만 · (미결정) · 이미 확정된 결정은 건드리지 않는다"""
    text = ONE_LINE.sub(' ', prompt)
    marks = []  # (결정 위치, 표식 시작, 값 시작) — 결정 순서대로 앞에서부터 찾는다
    start = 0
    for index, decision in enumerate(decisions):
        if not isinstance(decision, dict):
            continue
        mark = f"{index + 1}. {ONE_LINE.sub(' ', str(decision.get('title') or '')).strip()}: "
        found = text.find(mark, start)
        if found >= 0:
            marks.append((index, found, found + len(mark)))
            start = found + len(mark)
    picks = []
    for order, (index, _, value_start) in enumerate(marks):
        end = marks[order + 1][1] if order + 1 < len(marks) else len(text)
        memo = text.find(' 추가 메모:', value_start, end)
        value = text[value_start:memo if memo >= 0 else end].strip()
        decision = decisions[index]
        if decision.get('id') and decision.get('decided') is None and value and value != UNDECIDED:
            picks.append(f"{decision['id']}={value}")
    return picks


def decide_console(prompt: str, request: dict, pane: str) -> None:
    """역할 에이전트(pm 등)가 결정 콘솔로 물은 답이 오면 확정 기록(plan-html.mjs --decide)을 대신 한다 — 결정이 다 정해지면 syncPlanRequest 가 요청을 delivered 로 닫는다.
    역할 에이전트는 Bash 가 없어 --decide 를 못 돌린다(ask-to-request.py 가 질문을 콘솔 한 장으로 올린다 · 2026-12-08). 레포 담당 에이전트의 결정은 지금처럼
    에이전트가 직접 확정한다(pr-auto 머지 문이 그 확정을 기다린다 — 보안 검토 2026-12-07). 실패는 흔적만"""
    plan = str((request.get('links') or {}).get('plan') or '')
    if not is_role(os.environ.get('ATHENA_AGENT') or '') or request.get('dedupeKey') != f'plan:{plan}' or not plan.startswith('plans/') or '..' in plan.split('/'):
        return
    try:
        html = (ATHENA_DIR / plan).with_suffix('.html').read_text(encoding='utf-8')
        block = PLAN_DATA.search(html[html.find('-->') + 3:])
        decisions = json.loads(block.group(1)).get('decisions') if block else None
        picks = console_picks(prompt, decisions if isinstance(decisions, list) else [])
        if not picks:
            return
        done = subprocess.run(['node', str(ATHENA_DIR / 'scripts' / 'plan-html.mjs'), str(ATHENA_DIR / plan), '--decide', *picks],
                              capture_output=True, text=True, timeout=ACK_TIMEOUT * 3, cwd=str(ATHENA_DIR))
        if done.returncode != 0:
            log_event('request.auto-decide-failed', id=request.get('id'), pane=pane, error=(done.stderr or done.stdout).strip()[-300:])
    except Exception as error:
        log_event('request.auto-decide-failed', id=request.get('id'), pane=pane, error=str(error))


def ack_answers(prompt: str, pane: str, base: pathlib.Path) -> None:
    """입력에 든 답 줄의 요청 중 이 pane 이 물은 answered 요청을 받음(delivered)으로 — 입력으로 들어왔으면 에이전트가 받은 것이다.
    역할 에이전트(pm 등)는 Bash 가 없어 `bin/athena request ack` 를 못 돌려 answered 에 머물렀다(2026-12-07 r-20261207-155211-5689 — 아테나가 대신 ack).
    요청 파일을 먼저 읽어 다른 pane 의 요청 · 답 전(open) · 이미 닫힌 요청은 건드리지 않는다. 실패는 흔적만 — 입력을 막지 않는다.
    question 만 ack — decision(계획서 결정 콘솔)은 pr-auto 머지 문이 기다리니 plan-html --decide 가 닫게 둔다(보안 검토 2026-12-07).
    역할 에이전트의 decision 은 그 --decide 를 이 훅이 대신 한다(decide_console)"""
    for request_id in dict.fromkeys(ANSWER_LINE.findall(prompt)):
        request = load_json(base / 'requests' / f'{request_id}.json')
        if request.get('pane') != pane or request.get('state') != 'answered':
            continue
        if request.get('kind') == 'decision':
            decide_console(prompt, request, pane)
            continue
        if request.get('kind') != 'question':
            continue
        try:
            done = subprocess.run([str(ATHENA_DIR / 'bin' / 'athena'), 'request', 'ack', request_id, '--json'],
                                  capture_output=True, text=True, timeout=ACK_TIMEOUT)
            if done.returncode != 0:
                log_event('request.auto-ack-failed', id=request_id, pane=pane, error=(done.stdout or done.stderr).strip()[-300:])
        except Exception as error:
            log_event('request.auto-ack-failed', id=request_id, pane=pane, error=str(error))


def gh_pr_state(url: str):
    """gh 로 PR 실제 상태(draft · open · merged · closed)를 묻는다 — gh 가 없거나 실패 · 시간 초과면 None.
    시간이 넘으면 gh 와 그 자식까지 프로세스 묶음째 끈다(자식이 출력 파이프를 쥐고 남으면 기다림이 끝나지 않는다)"""
    gh = shutil.which('gh', path=f"{os.environ.get('PATH', '')}:/opt/homebrew/bin:/usr/local/bin")
    if not gh:
        return None
    try:
        proc = subprocess.Popen([gh, 'pr', 'view', url, '--json', 'state,isDraft'], stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, start_new_session=True)
    except OSError:
        return None
    try:
        out, _ = proc.communicate(timeout=GH_TIMEOUT)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, 9)
        except OSError:
            pass
        proc.wait()
        return None
    if proc.returncode != 0:
        return None
    try:
        data = json.loads(out)
    except ValueError:
        return None
    state = str(data.get('state') or '').lower() if isinstance(data, dict) else ''
    if state == 'open' and data.get('isDraft') is True:
        return 'draft'
    return state if state in ('open', 'merged', 'closed') else None


def pr_state(url: str, number: str, recorded: str) -> str:
    """'#<번호> <상태>' — 상태는 gh 로 물은 실제 값, 못 물으면 계획서 값에 '(기록 기준)'"""
    actual = gh_pr_state(url)
    return f'#{number} {actual}' if actual else f'#{number} {recorded} (기록 기준)'


def plan_fields(text: str) -> dict:
    """계획서에서 Lead pane · Status · 마지막 PR 한 줄(번호 · 상태)을 읽는다"""
    def line(label: str):
        found = re.search(rf'^- {label}:[ \t]*(.*)$', text, re.M)
        return found.group(1).strip() if found else ''
    prs = re.findall(r'^- PR:[ \t]*(\S*/pull/(\d+))\b[^\n]*?,\s*([^·)\n]+)', text, re.M)
    pr = pr_state(prs[-1][0], prs[-1][1], prs[-1][2].strip()) if prs else ''
    # 바로 머지(PR 끔) — "- Auto merge: <레포> <브랜치> @<sha7> · <결과> · <시각>" 줄마다 "레포 브랜치 결과". 완료 판단은 현황판이 같은 줄로 한다(ship.sh 종료 코드가 아니다)
    merges = [f'{hit.group(1)} {hit.group(2)} {hit.group(3).strip()}' for hit in re.finditer(r'^- Auto merge:[ \t]*(\S+)[ \t]+(\S+)[ \t]+@[0-9a-f]+[ \t]+·[ \t]+(.+?)[ \t]+·[ \t]+\d{4}-\d{2}-\d{2} \d{2}:\d{2}[ \t]*$', text, re.M)]
    return {'lead': line('Lead pane').split()[0] if line('Lead pane') else '', 'status': line('Status').split()[0] if line('Status') else '', 'pr': pr, 'merge': ' / '.join(merges)}


def already_reported(state: dict, turn: str, plan_text: str) -> bool:
    """이 차례에 에이전트가 lead-send.py 로 직접 보고했고(agent_turn.mark_reported) 그 뒤 끝 알림에 실릴 계획서 줄이 그대로인가"""
    reported = state.get('reported')
    return isinstance(reported, dict) and reported.get('turn') == turn and reported.get('plan') == agent_turn.plan_snapshot(plan_text)


def notice_head(stop: str, question: bool) -> str:
    if stop:
        return '⏸ 멈춤'
    return '질문으로 멈춤' if question else '끝'


def notice_line(agent: str, pane: str, plan: str, fields: dict, stop: str = '', background: int = 0, question: bool = False) -> str:
    head = notice_head(stop, question)
    parts = [f'[{agent} → 아테나] {head}', pane, f'계획서 {plan}', f'Status {fields["status"] or "?"}']
    if stop:
        parts.append(stop)
    if fields['pr']:
        parts.append(f'PR {fields["pr"]}')
    if fields.get('merge'):
        parts.append(f'머지 {fields["merge"]}')
    if background:
        parts.append(f'(백그라운드 명령 {background}개 도는 중)')
    return ' · '.join(parts)


# 끝 알림에 싣는 결과 요약 — 아테나가 알림만 보고 pane 을 읽으러 가지 않게(2026-11-12 · 끝 알림 1건에 아테나 응답 평균 2.7번이 대부분 pane read).
# 마지막 답(보고)에서 뽑는다. 길면 효과가 없어 줄 수 · 줄 길이 · 전체 글자에 상한을 둔다
SUMMARY_LINES = 5
SUMMARY_LINE_CHARS = 120
SUMMARY_CHARS = 480
SECTION_MARK = re.compile(r'^(?:#{1,6}\s+.*|\d+[.)]\s+\*\*[^*]+\*\*\s*[:：—–-]?\s*(.*)|\*\*[^*]+\*\*\s*[:：]?\s*)$')


def plain_text(text: str) -> str:
    """강조 표시(* _ `)를 걷는다 — 코드(`…`) 안은 글자 그대로, 밖의 밑줄은 단어 가장자리 것만 지운다(my_file.py 는 남긴다)"""
    out = []
    for index, chunk in enumerate(re.split(r'(`+[^`]*`+)', text)):
        if index % 2:
            out.append(chunk.strip('`'))
            continue
        chunk = re.sub(r'[*`]+', '', chunk)
        out.append(re.sub(r'(?<!\w)_+|_+(?!\w)', '', chunk))
    return ''.join(out)


def summary_lines(reply: str) -> list:
    """마지막 답에서 요약 줄 — 절(제목 · '1. **무엇이 달라졌나**' 같은 번호 굵은 머리)이 둘 이상이면 절마다 첫 내용 줄,
    아니면 앞의 내용 줄. 코드 블록 · 표 · 멈춤 표시 줄은 뺀다. 못 뽑으면 []"""
    sections, current, fenced = [], None, False
    for raw in reply.splitlines():
        text = raw.strip()
        if text.startswith('```'):
            fenced = not fenced
            continue
        if fenced or not text or text.startswith('|') or STOP_MARK.match(text) or re.fullmatch(r'[-*_=]{3,}', text):
            continue
        head = SECTION_MARK.match(text)
        if head:
            current = []
            sections.append(current)
            # 제목 글 자체('무엇이 달라졌나')는 내용이 아니다 — 번호 굵은 머리 뒤에 이어 쓴 글만 그 절의 내용으로
            text = (head.group(1) or '').strip()
            if not text:
                continue
        if current is None:
            current = []
            sections.append(current)
        current.append(text)
    if len(sections) >= 2:
        picked = [items[0] for items in sections if items]
    else:
        picked = sections[0] if sections else []
    out, total = [], 0
    for text in picked[:SUMMARY_LINES]:
        text = re.sub(r'^(?:[-*+>]\s+)+', '', text)
        text = plain_text(text).strip()
        if not text:
            continue
        if len(text) > SUMMARY_LINE_CHARS:
            text = text[:SUMMARY_LINE_CHARS - 1] + '…'
        if total + len(text) > SUMMARY_CHARS:
            break
        out.append(text)
        total += len(text)
    return out


def with_summary(line: str, reply: str) -> str:
    """끝 줄 뒤에 ' — 요약: a / b / c'. lead-send 가 줄바꿈을 공백으로 펴니 한 줄로 잇는다. 요약이 없으면 줄 그대로"""
    picked = summary_lines(reply)
    return f'{line} — 요약: {" / ".join(picked)}' if picked else line


# 조용한 끝 알림(2026-11-26 · 토큰 절감 C1 · C2) — 아테나 pane 에 넣지 않는 끝 줄.
#   C1 레포 하나짜리 계획서의 작업 에이전트가 정해진 형식(끝 · … — 요약: …)으로 끝냈으면 차례 상태 파일에 done_notice 만 남긴다 —
#      현황판이 pane 알약에 싣고(/api/state panes[].done) 앱 트레이가 맥 알림 한 줄로 띄운다. 아테나는 물으면 계획서 Checkpoint 로 답한다.
#      지금처럼 아테나로 가는 것: ⏸ 멈춤 · 질문으로 멈춤 · 요약을 못 뽑은 끝 줄 · Status blocked · 여러 에이전트 계획서(다음 단계를 아테나가 넘긴다)
#      · reviewer(아테나가 띄운 리뷰의 결론은 아테나가 받아 넘긴다) · 에이전트 목록을 못 읽은 경우
#   C2 에이전트 pane 이 띄운 reviewer(delegate.sh 가 ATHENA_REVIEW_FROM_AGENT=1)의 끝 줄은 어디에도 넣지 않는다 —
#      결론은 계획서 "- Review result:" 줄 · 띄운 작업자가 review-wait.sh 로 기다린다. 멈춤 · 질문은 지금처럼 아테나로
REVIEWERS = ('reviewer', 'security-reviewer')


def plan_agents(plan_text: str) -> set:
    """계획서에 묶인 팩 에이전트 이름 — "- Agent:" 줄과 정식 계획서 "작업 배분" 표의 첫 칸(ship.sh 의 레포 하나짜리 판정과 같은 기준)"""
    from athena_config import load
    names = set()
    for entry in load(str(ATHENA_DIR))['repos']:
        names.update(entry.get('agents') or [])
        if entry.get('packagesAgent'):
            names.add(entry['packagesAgent'])
        names.update(app['agent'] for app in (entry.get('apps') or {}).values())
    rows = [found.group(1)] if (found := re.search(r'^- Agent:\s*(.+)$', plan_text, re.M)) else []
    section = re.search(r'^## \d*\.?\s*작업 배분\s*\n(.*?)(?=^## |\Z)', plan_text, re.M | re.S)
    if section:
        rows += re.findall(r'^\|\s*([^|]+?)\s*\|', section.group(1), re.M)
    return {name for name in names for row in rows if re.search(rf'(?<![\w-]){re.escape(name)}(?![\w-])', row)}


# 형식(⏸ 멈춤 · 끝 물음표) 없이 답을 기다리는 말 — 있으면 조용한 끝으로 돌리지 않는다(H1 · 묻힌 물음을 아테나가 놓치지 않게)
NEEDS_ANSWER = re.compile(r'답이\s*필요|알려\s*주|확인\s*필요|진행할지|정해\s*주')


def pane_alive(pane: str) -> bool:
    try:
        screen.get_backend().get_pane(pane)
        return True
    except Exception:
        return False


def board_up() -> bool:
    """현황판 서버가 떠 있나 — 맥 알림 · 카드 알약은 앱이 현황판 상태를 읽어 띄운다(꺼져 있으면 조용한 끝이 어디에도 안 보인다 · H7). 포트에 붙어 보기만 한다"""
    try:
        import socket
        from athena_config import board_port
        with socket.create_connection(('127.0.0.1', board_port(str(ATHENA_DIR))), timeout=0.5):
            return True
    except (Exception, SystemExit):
        return False


STAMP = re.compile(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}')


def security_high(plan_text: str, pane: str = '') -> bool:
    """이번 보안 검토의 결과 줄이 높음 1 이상인가 — 이 pane 을 띄운 "- Security review: … · 띄움 <시각>" 줄(없으면 마지막 띄운 줄)과
    같은 레포 · 브랜치이고 띄운 시각 뒤에 적힌 "- Security result:" 줄만 본다(옛 검토 · 다른 레포 결과로 판정하지 않게).
    띄운 줄이 없는 옛 계획서는 마지막 결과 줄로"""
    lines = plan_text.splitlines()
    launches = [line for line in lines if line.startswith('- Security review:')]
    results = [line for line in lines if line.startswith('- Security result:')]
    mine = [line for line in launches if pane and f' pane {pane} ' in line]
    launch = (mine or launches or [''])[-1]
    launched = re.search(r'띄움 (\d{4}-\d{2}-\d{2} \d{2}:\d{2})', launch)
    if launched:
        where = re.search(r'📦 \S+ · 🌿 \S+ ', launch)
        def fresh(line: str) -> bool:
            stamp = STAMP.search(line)
            return bool(stamp) and stamp.group(0) >= launched.group(1) and (not where or where.group(0) in line)
        results = [line for line in results if fresh(line)]
    found = re.search(r'높음\s*(\d+)', results[-1]) if results else None
    return bool(found) and int(found.group(1)) > 0


def quiet_done(agent: str, plan_text: str, fields: dict, stop: str, question: bool, summary: list, reply: str = '') -> bool:
    """이 끝 줄을 아테나 pane 대신 맥 알림 · 현황판 카드로 돌려도 되나(C1). 판정을 못 하면 False — 지금처럼 아테나로"""
    if stop or question or not summary or agent in REVIEWERS or fields.get('status') == 'blocked':
        return False
    if NEEDS_ANSWER.search(reply or ''):
        return False   # H1
    if not pane_alive(str(fields.get('lead') or '')):
        return False   # H2 담당 아테나가 닫혔다 — lead-send 가 떠 있는 아테나에게 넘긴다(F4)
    if not board_up():
        return False   # H7
    try:
        return len(plan_agents(plan_text)) == 1
    except (Exception, SystemExit):   # 설정을 못 읽으면 athena_config.load 가 sys.exit 한다 — 끝 알림까지 끊기지 않게
        return False


STOP_MARK = re.compile(r'^[\s#>*_`-]*⏸\s*멈춤\s*[:：]?\s*(.*)$', re.M)
TAIL_BYTES = 2 * 1024 * 1024   # 대화 기록은 수백 MB 까지 커서 끝부분만 읽는다


def assistant_text(content) -> str:
    """assistant 줄의 글 조각을 이어 붙인다(도구 호출 · 생각은 뺀다)"""
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ''
    return '\n'.join(str(block.get('text') or '') for block in content if isinstance(block, dict) and block.get('type') == 'text')


def last_reply(event: dict) -> str:
    """이 차례의 마지막 답 — 훅 입력 last_assistant_message, 없으면 대화 기록 끝에서 글이 있는 마지막 assistant 줄. 못 읽으면 ''"""
    given = event.get('last_assistant_message')
    if isinstance(given, str) and given.strip():
        return given
    transcript = str(event.get('transcript_path') or '')
    if not transcript:
        return ''
    try:
        with open(transcript, 'rb') as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - TAIL_BYTES))
            rows = handle.read().split(b'\n')
    except OSError:
        return ''
    for raw in reversed(rows):
        if b'"assistant"' not in raw:
            continue
        try:
            entry = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(entry, dict) or entry.get('type') != 'assistant':
            continue
        text = assistant_text((entry.get('message') or {}).get('content'))
        if text.strip():
            return text
    return ''


def stop_reason(reply: str) -> str:
    """멈춤 표시 줄의 '기다리는 것' — 표시가 없으면 ''. 알림 한 줄에 들어가게 줄인다"""
    found = STOP_MARK.search(reply)
    if not found:
        return ''
    reason = re.sub(r'[*_`]+', '', found.group(1)).strip() or '(기다리는 것 안 적음)'
    return reason if len(reason) <= 120 else reason[:119] + '…'


def log_event(kind: str, **fields: str) -> None:
    """사건 기록(scripts/lib/events.mjs) — 실패해도 무시한다"""
    try:
        subprocess.run(['node', str(ATHENA_DIR / 'scripts' / 'lib' / 'events.mjs'), kind, *[f'{key}={value}' for key, value in fields.items()]],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    except (OSError, subprocess.SubprocessError):
        pass


def load_json(path: pathlib.Path) -> dict:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception:
        return {}


OUTPUT_PATH = re.compile(r'Output is being written to: (\S+\.output)')
FINISHED_TASK = re.compile(r'<task-notification>\s*<task-id>([^<]+)</task-id>')


def tool_result_text(entry: dict) -> str:
    """user 줄의 tool_result 글을 이어 붙인다 — 출력 파일 경로가 여기 있다"""
    content = (entry.get('message') or {}).get('content')
    if not isinstance(content, list):
        return ''
    texts = []
    for block in content:
        if not isinstance(block, dict) or block.get('type') != 'tool_result':
            continue
        inner = block.get('content')
        if isinstance(inner, str):
            texts.append(inner)
        elif isinstance(inner, list):
            texts += [str(item.get('text') or '') for item in inner if isinstance(item, dict)]
    return '\n'.join(texts)


def pending_outputs(transcript: pathlib.Path) -> list:
    """시작했는데 끝 기록이 없는 백그라운드 명령의 출력 파일들. 대화 기록은 수백 MB 까지 커서 관련 줄만 JSON 으로 푼다"""
    started = {}
    finished = set()
    with transcript.open('rb') as handle:
        for raw in handle:
            if b'<task-notification>' in raw:
                finished.update(FINISHED_TASK.findall(raw.decode('utf-8', 'replace').replace('\\n', '\n')))
            if not any(key in raw for key in (b'"backgroundTaskId"', b'"task_id"', b'"task_status"')):
                continue
            try:
                entry = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(entry, dict):
                continue
            # /clear 뒤에도 이어 도는 명령은 새 대화 기록에 시작 기록 없이 이 줄로만 남는다(2026-12-25 — 0개로 세서 도는 pane 을 닫았다)
            status = entry.get('attachment')
            if isinstance(status, dict) and status.get('type') == 'task_status' and status.get('taskType') == 'local_bash':
                if status.get('status') == 'running' and status.get('taskId') and status.get('outputFilePath'):
                    started[str(status['taskId'])] = str(status['outputFilePath'])
            result = entry.get('toolUseResult')
            if not isinstance(result, dict):
                continue
            if result.get('task_id'):
                finished.add(str(result['task_id']))   # TaskStop 은 끝 기록을 따로 남기지 않는다
            if result.get('backgroundTaskId'):
                found = OUTPUT_PATH.search(tool_result_text(entry))
                if found:
                    started[str(result['backgroundTaskId'])] = found.group(1)
    return [output for task_id, output in started.items() if task_id not in finished]


def output_in_use(output: str) -> bool:
    """이 출력 파일에 쓰는 프로세스가 있나 — 파일이 없거나 lsof 를 못 돌리면 False"""
    lsof = shutil.which('lsof', path=f"{os.environ.get('PATH', '')}:/usr/sbin:/usr/bin")
    if not lsof or not os.path.exists(output):
        return False
    try:
        return bool(subprocess.run([lsof, '-t', output], capture_output=True, text=True, timeout=5).stdout.strip())
    except (OSError, subprocess.SubprocessError):
        return False


def background_outputs(event: dict) -> list:
    """이 세션에서 아직 도는 백그라운드 명령의 출력 파일들 — 확인하지 못하면 빈 목록(개수 없이 알린다)"""
    transcript = str(event.get('transcript_path') or '')
    if not transcript:
        return []
    try:
        return [output for output in pending_outputs(pathlib.Path(transcript)) if output_in_use(output)]
    except OSError:
        return []


def save_state(path: pathlib.Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.stem}.{os.getpid()}.tmp')
    temp.write_text(json.dumps(state, ensure_ascii=False) + '\n', encoding='utf-8')
    os.replace(temp, path)


def forward(lead: str, line: str, plan: str) -> None:
    """에이전트 → 아테나 보내기와 같은 길(scripts/lead-send.py) — pane run 전송 확인 · 아테나가 못 받으면 모아 뒀다 넣기 ·
    계획서 Lead session 으로 담당 대화 확인 · 못 넣으면 계획서 기록. 예전처럼 send-text + Enter 를 직접 보내면 Codex 아테나 창에서
    글이 입력칸에 남거나 쓰던 초안과 섞였다(검수 #16). 종료 코드는 보지 않는다 — lead-send 가 결과를 계획서 · 사건 기록에 남긴다"""
    args = [sys.executable, str(ATHENA_DIR / 'scripts' / 'lead-send.py'), lead, line]
    if plan:
        args += ['--plan', plan]
    args.append('--track')   # 넣은 알림을 받음 확인 대상으로(state/lead-notices — 안 받으면 현황판이 다시 넣는다)
    subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)


def deliver_notice(state_path: pathlib.Path, pane: str, lead: str, notice_id: str, wait: bool = False) -> None:
    """턴·알림 ID와 같은 잠금으로 전송을 선점한다. 옛 작업은 새 알림 문구가 같아도 버린다."""
    deadline = time.monotonic() + 6 * 3600
    while time.monotonic() < deadline:
        with pane_lock(state_path.parent, pane):
            state = load_json(state_path)
            pending = state.get('pending')
            if not isinstance(pending, dict) or pending.get('id') != notice_id or pending.get('turn') != state.get('turn') or pending.get('claimed'):
                return
            try:
                # 담당 pane 이 닫혔어도(gone) lead-send 로 넘긴다 — 떠 있는 아테나가 이어받거나 모아 둔다(lead-send.py take_over · 계획서 F4)
                menu = pane_request.pane_menu(lead)
                if menu is True:
                    if not wait:
                        subprocess.Popen([sys.executable, str(pathlib.Path(__file__).resolve()), 'deliver', pane, lead, notice_id],
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                         start_new_session=True, close_fds=True)
                        return
                else:
                    pending['claimed'] = True
                    save_state(state_path, state)
                    forward(lead, str(pending.get('message') or pending['line']), str(pending.get('plan') or ''))
                    state['last'] = pending['line']
                    state.pop('pending', None)
                    save_state(state_path, state)
                    return
            except Exception:
                state.pop('pending', None)
                save_state(state_path, state)
                return
        time.sleep(2)
    with pane_lock(state_path.parent, pane):
        state = load_json(state_path)
        if (state.get('pending') or {}).get('id') == notice_id:
            state.pop('pending', None)
            save_state(state_path, state)


def main() -> None:
    mode = sys.argv[1] if len(sys.argv) > 1 else ''
    agent = os.environ.get('ATHENA_AGENT') or ''
    if mode == 'deliver' and len(sys.argv) == 5:
        pane, lead, notice_id = sys.argv[2:]
        if PANE_ID.fullmatch(pane) and PANE_ID.fullmatch(lead):
            deliver_notice(ATHENA_DIR / '.pack-data' / 'state' / 'agent-notify' / f'{pane}.json', pane, lead, notice_id, wait=True)
        return
    if mode not in ('prompt', 'stop') or not agent:
        return  # 아테나가 띄운 reviewer 도 알린다(결정 D2) — 결론은 계획서 줄 · pane 은 review-wait.sh 가 닫는다. 에이전트 pane 이 띄운 reviewer 는 아래 C2
    pane = str(screen.self_info().get('pane_id') or '')
    if not PANE_ID.match(pane):
        return
    pack_data = ATHENA_DIR / '.pack-data'
    if not pack_data.is_symlink():
        return
    base = pack_data.resolve() / 'state'
    state_path = base / 'agent-notify' / f'{pane}.json'
    event = json.load(sys.stdin)
    if mode == 'prompt':
        with pane_lock(state_path.parent, pane):
            state = load_json(state_path)
            first = not state.get('turn')
            bootstrap = first and os.environ.get('ATHENA_NOTIFY_BOOTSTRAP') == '1'
            state['skip'] = bootstrap or is_ack(str(event.get('prompt') or ''))
            state['turn'] = uuid.uuid4().hex
            state.pop('pending', None)
            state['last'] = ''
            save_state(state_path, state)
            turn = state['turn']
            quiet = state['skip']
        plan = str(load_json(base / 'pane-sessions' / f'{pane}.json').get('plan') or os.environ.get('ATHENA_PLAN') or '')
        try:
            # first · quiet — 첫 차례이고 끝 알림을 건너뛰는 차례면 현황판(turn-watch.mjs 5)이 그 뒤 입력 없이 5분이면 아테나에 알린다
            agent_turn.write_turn(pane, state='working', agent=agent, plan=plan, turn=turn, background=0, background_outputs=[], question=False, stop='', requests=[],
                                  first=first, quiet=quiet, done_notice=None, done_missed=agent_turn.keep_missed(pane))
        except Exception:
            pass
        ack_answers(str(event.get('prompt') or ''), pane, base)
        return
    initial = load_json(state_path)
    if not initial.get('turn'):
        return  # 첫 사용자 입력(prompt) 전의 idle 은 끝난 작업이 아니다
    plan = str(load_json(base / 'pane-sessions' / f'{pane}.json').get('plan') or os.environ.get('ATHENA_PLAN') or '')
    reply = last_reply(event)
    stop = stop_reason(reply)
    outputs = background_outputs(event)
    background = len(outputs)
    previous = agent_turn.read_turn(pane)
    # 같은 차례에 고르기 질문을 [작업] 요청으로 올렸으면 그 질문을 기다리며 멈춘 것 — asking 그대로
    asking = previous.get('state') == 'asking' and previous.get('turn') == initial['turn']
    question = asking or (not stop and agent_turn.ends_with_question(reply))
    try:
        agent_turn.write_turn(pane, state='asking' if asking else 'done', agent=agent, plan=plan, turn=initial['turn'],
                              background=background, background_outputs=outputs, question=question, stop=stop)
    except Exception:
        pass
    if initial.get('skip') or not plan:
        return  # 시작 안내 · 아테나의 끝 알림 답으로 시작한 차례는 알리지 않는다
    try:
        plan_text = (ATHENA_DIR / plan).read_text(encoding='utf-8')
    except OSError:
        return
    if agent in REVIEWERS and not stop and not question and os.environ.get('ATHENA_REVIEW_FROM_AGENT') == '1':
        # 에이전트 pane 이 띄운 reviewer 의 끝 줄(C2) — 결론은 계획서 줄 · 띄운 작업자가 review-wait.sh 로 받는다.
        # 예외: 보안 검토가 높음 1 이상이면 아테나로 보낸다
        if not (agent == 'security-reviewer' and security_high(plan_text, pane)):
            return
    fields = plan_fields(plan_text)
    lead = fields['lead']
    if not PANE_ID.match(lead) or lead == pane:
        return
    # 중복 막기는 요약을 뺀 줄로 — 요약(마지막 답)만 달라진 같은 차례의 Stop 으로 아테나를 다시 깨우지 않는다(옛 동작 그대로)
    line = notice_line(agent, pane, plan, fields, stop, background, question)
    message = with_summary(line, reply)
    summary = summary_lines(reply)
    quiet = quiet_done(agent, plan_text, fields, stop, question, summary, reply)
    with pane_lock(state_path.parent, pane):
        state = load_json(state_path)
        if not state.get('turn') or state.get('skip'):
            return
        turn = state['turn']
        if not stop and not question and already_reported(state, turn, plan_text):
            return  # 이 차례에 직접 보고가 갔다 — 끝 줄로 아테나를 한 번 더 깨우지 않는다(받음 확인은 그 보고가 맡는다)
        pending = state.get('pending') or {}
        if state.get('last') == line or (pending.get('turn') == turn and pending.get('line') == line):
            return
        notice_id = uuid.uuid4().hex
        if quiet:
            state['last'] = line
            state.pop('pending', None)
        else:
            state['pending'] = {'id': notice_id, 'turn': turn, 'line': line, 'message': message, 'plan': plan}
        save_state(state_path, state)
    if quiet:
        # 아테나 pane 에 넣지 않는다 — 현황판 · 트레이가 읽을 기록만(차례 상태 파일 · 다음 입력에서 지운다).
        # 담당(lead)도 같이 — 다음 입력 전에 계획서가 archive/ 로 옮겨져도 take_done_notices 가 이 값으로 담당을 찾는다(PR #376 자동 리뷰)
        agent_turn.write_turn(pane, state='done', done_notice={'id': notice_id, 'turn': turn, 'plan': plan, 'lead': lead, 'line': line, 'summary': ' / '.join(summary), 'at': time.time()})
        log_event('agent.done.quiet', plan=plan, agent=agent, pane=pane)
        return
    if stop:
        log_event('plan.stop', plan=plan, agent=agent, pane=pane)
    deliver_notice(state_path, pane, lead, notice_id)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
