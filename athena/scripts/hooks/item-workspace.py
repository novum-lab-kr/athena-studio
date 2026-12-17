#!/usr/bin/env python3
"""역할 에이전트의 임시 칸(new-item-<무작위 6자>)을 아이템 이름으로 바꾸는 훅 (PostToolUse · Write · Edit — 역할 에이전트에만 건다 · scripts/lib/agent_hooks.py).

왜: delegate.sh 는 아이템 이름을 모를 때 역할 pane 을 띄울 때마다 따로인 임시 작업 공간 new-item-<무작위 6자> 에 띄운다. 아이템 이름은 역할이 맥락 문서
  docs/knowledge/items/<아이템>/context.md 를 쓸 때 정해진다(role-common.md) — 그때 왼쪽 칸 이름도 그 이름으로 바꾼다(2026-12-08 사용자 요청).
무엇을: 쓴 파일이 그 맥락 문서이고, 부른 pane 의 작업 공간이 임시 칸일 때만 그 작업 공간 · 같은 이름 탭을 아이템 이름으로.
  - 팩 레포 "items" 에 그 아이템이 있으면 아이템 이름 대신 그 레포 이름으로(athena_config.item_space — delegate.sh 가 그 아이템을 띄우는 칸과 같게)
  - 이미 그 이름의 칸이 있으면(같은 아이템 칸 · 같은 이름 레포 칸) 바꾸지 않는다 — 데몬은 pane 을 다른 작업 공간으로 옮기지 못해 같은 이름 칸이 둘 생긴다
  - 옛 데몬(DAEMON_CODE 20 전)은 workspace rename 을 몰라 실패한다 — 칸 이름만 그대로 두고 넘어간다(흔적은 events.jsonl item-workspace-skipped)
pane 이름표도: 사이드바는 '🤖 <에이전트> · <브랜치>' 를 [왼쪽 브랜치 · 오른쪽 역할] 로 나눈다(앱 src/lib/space-names.mts).
  역할 pane 은 브랜치가 없어 왼쪽에 논의 주제를 둔다 — '🤖 <역할> · <주제>'(주제 = 계획서 제목 · /call 의 빈 제목이면 아이템 이름 · 2026-12-08 사용자 요청).
  delegate.sh 가 띄울 때 `--title` 로 만들고, 계획서 제목이 채워지거나 칸 이름이 바뀌면(이 훅) 다시 만든다.
계획서 제목도: 맥락 문서를 쓸 때 계획서 제목이 /call 의 빈 제목이면 '# <아이템>' 으로 채운다(fill_title — 주제는 역할이 붙인다).
계획서 Item 줄도: 임시 칸에서 아직 아이템이 없는 대화가 맥락 문서를 처음 쓸 때 한 번 "- Item: <아이템> (<역할> · <대화 id>)" 을 적는다 — 다시 열 때(delegate.sh --resume) 같은 칸으로 간다.
  이미 아이템이 정해진 대화가 다른 아이템의 맥락 문서를 고치면(참고 · 정리) Item 줄 · 칸 · 제목 모두 그대로 둔다.
항상 exit 0 · 아무것도 출력하지 않는다(에이전트 일을 막지 않는다).
"""
import json
import os
import pathlib
import re
import subprocess
import sys

ATHENA_DIR = pathlib.Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ATHENA_DIR / 'scripts' / 'lib'))
import screen  # noqa: E402 — 화면 계층 — pane · 작업 공간을 다루는 곳은 scripts/lib/screen.py 하나

# delegate.sh 의 임시 이름 — new-item-<무작위 6자>(띄울 때마다 따로 · PR #416 자동 리뷰) · 옛 delegate.sh 가 만든 new-item 도
TEMP_LABEL = re.compile(r'^new-item(?:-[0-9a-f]{6})?$')
CONTEXT = re.compile(r'(?:^|/)docs/knowledge/items/([a-z0-9][a-z0-9-]*)/context\.md$')
ITEM_NAME = re.compile(r'^[a-z0-9][a-z0-9-]*$')  # CONTEXT 의 아이템 자리와 같다
TOPIC_MAX = 24  # 사이드바 한 줄 — 넘치면 … (전체는 계획서에)


def topic_of(agent: str, plan: str, item: str) -> str:
    """역할 pane 왼쪽 글 — 계획서 '# 제목'. /call 의 빈 제목('<에이전트> 작업 (pane 에서 지시)')이거나 없으면 아이템 이름"""
    title = ''
    try:
        first = pathlib.Path(plan).read_text(encoding='utf-8').split('\n', 1)[0] if plan else ''
        title = first[2:].strip() if first.startswith('# ') else ''
    except OSError:
        pass
    if not title or title == f'{agent} 작업 (pane 에서 지시)':
        title = item
    title = ' '.join(title.replace('/', '-').split())  # '/' 앞은 앱이 브랜치 접두어로 보고 뗀다
    return title if len(title) <= TOPIC_MAX else title[:TOPIC_MAX - 1].rstrip() + '…'


def pane_title(agent: str, plan: str, item: str) -> str:
    topic = topic_of(agent, plan, item)
    return f'🤖 {agent} · {topic}' if topic else f'🤖 {agent}'


def note(reason: str) -> None:
    """바꾸지 못한 이유 한 줄 — 사건 기록(scripts/lib/events.mjs). 기록 실패는 무시"""
    try:
        subprocess.run(['node', str(ATHENA_DIR / 'scripts' / 'lib' / 'events.mjs'), 'item-workspace-skipped',
                        f"agent={os.environ.get('ATHENA_AGENT') or ''}", f'reason={reason[:300]}'],
                       capture_output=True, text=True, timeout=10)
    except Exception:
        pass


def item_of(event: dict) -> str:
    path = str((event.get('tool_input') or {}).get('file_path') or '')
    found = CONTEXT.search(path.replace(os.sep, '/'))
    if found:
        return found.group(1)
    # 여러 팩 본체는 docs/knowledge/items 가 팩 폴더(pack/knowledge/items)를 가리키는 링크라, 역할이 링크를 푼 실제 경로로 쓸 수 있다(2026-12-08 격리 앱 실측)
    try:
        written, items = pathlib.Path(path).resolve(), (ATHENA_DIR / 'docs' / 'knowledge' / 'items').resolve()
    except (OSError, RuntimeError):
        return ''
    name = written.parent.name
    if path and written.name == 'context.md' and written.parent.parent == items and ITEM_NAME.match(name):
        return name
    return ''


def plan_path() -> str:
    plan = os.environ.get('ATHENA_PLAN') or ''
    return str(ATHENA_DIR / plan) if plan else ''


def is_plan(event: dict) -> bool:
    written, plan = str((event.get('tool_input') or {}).get('file_path') or ''), plan_path()
    if not written or not plan:
        return False
    try:
        return pathlib.Path(written).resolve() == pathlib.Path(plan).resolve()
    except OSError:
        return False


def space_name(item: str) -> str:
    """아이템 칸 이름 — 아이템에 이어진 레포 칸이면 레포 이름. 설정을 못 읽으면 아이템 이름"""
    try:
        from athena_config import item_space, load
        return item_space(load(str(ATHENA_DIR)), item)
    except (Exception, SystemExit):  # 팩이 없으면 load 가 SystemExit
        return item


def recorded_item(session: str) -> str:
    """이 대화가 맡은 아이템(계획서 Item 줄) — 없으면 빈 글"""
    from plan_update import plan_item
    plan = plan_path()
    try:
        return plan_item(pathlib.Path(plan).read_text(encoding='utf-8') if plan else '', os.environ.get('ATHENA_AGENT') or '', session)
    except OSError:
        return ''


def own_space(backend) -> tuple:
    """자기 작업 공간 (id, 이름, 모든 작업 공간) — 못 찾으면 빈 글"""
    workspace_id = str(backend.self_info().get('workspace_id') or '')
    workspaces = backend.list_workspaces() if workspace_id else []
    mine = next((space for space in workspaces if space.get('id') == workspace_id), None)
    return workspace_id, str((mine or {}).get('label') or ''), workspaces


def record_item(item: str, session: str) -> str:
    """계획서에 이 대화가 맡은 아이템 줄 — 임시 칸으로 떠 delegate.sh 가 적지 못한 것만 한 번(이름 있는 칸이면 맥락 문서를 고쳤다고 그 아이템을 맡은 것이 아니다).
    돌려주는 값은 정해진 아이템 — 같은 대화의 훅 둘이 겹치면 계획서 잠금 안에서 먼저 적은 쪽이 정하고, 늦은 쪽도 제목 · 칸 이름을 그 아이템으로 맞춘다"""
    plan, agent = plan_path(), os.environ.get('ATHENA_AGENT') or ''
    if not item or not plan or not pathlib.Path(plan).is_file():
        return item
    temporary = bool(TEMP_LABEL.match(own_space(screen.get_backend())[1]))
    from plan_update import plan_item, update_plan, with_plan_item
    settled = item

    def settle(text: str) -> str:
        nonlocal settled
        settled = plan_item(text, agent, session) or item
        return with_plan_item(text, agent, item, session) if temporary and settled == item else text
    update_plan(plan, settle)
    return settled


def rename(item: str) -> str:
    """자기 칸이 임시 칸(new-item-…)이면 아이템 칸 이름(space_name)으로 — 이름표의 아이템 자리를 돌려준다. 다른 임시 칸은 건드리지 않는다"""
    backend = screen.get_backend()
    workspace_id, label, workspaces = own_space(backend)
    if not item or not TEMP_LABEL.match(label):
        return label  # 이미 이름이 있는 칸(아이템 · 레포)은 그대로
    name = space_name(item)
    if any(space.get('label') == name for space in workspaces):
        note(f'같은 이름 칸이 이미 있다: {name}')
        return label
    backend.rename_workspace(workspace_id, name)
    for tab in backend.list_tabs(workspace_id):
        if tab.get('label') == label:
            backend.rename_tab(tab['id'], name)
    return item


def fill_title(item: str) -> None:
    """계획서 제목이 /call 의 빈 제목('<역할> 작업 (pane 에서 지시)')이면 아이템 이름으로 — 아테나 · 현황판이 무슨 일인지 알게(2026-12-08 사용자 질문).
    주제까지 붙이는 것은 역할 몫(role-common.md — '# <아이템> · <주제>') · 이미 채운 제목은 건드리지 않는다"""
    plan, agent = plan_path(), os.environ.get('ATHENA_AGENT') or ''
    if not item or not plan or not pathlib.Path(plan).is_file():
        return
    from plan_update import update_plan
    empty = f'# {agent} 작업 (pane 에서 지시)\n'
    update_plan(plan, lambda text: f'# {item}\n' + text[len(empty):] if text.startswith(empty) else text)


def retitle(item: str) -> None:
    """자기 pane 이름표를 '🤖 <역할> · <주제>' 로 다시"""
    backend = screen.get_backend()
    pane = str(backend.self_info().get('pane_id') or '')
    agent = os.environ.get('ATHENA_AGENT') or ''
    if pane and agent:
        backend.rename(pane, pane_title(agent, plan_path(), item))


def main() -> None:
    # delegate.sh 가 띄울 때 이름표 글만 — item-workspace.py --title <역할> <계획서 경로> <아이템>
    if sys.argv[1:2] == ['--title'] and len(sys.argv) == 5:
        print(pane_title(*sys.argv[2:5]))
        return
    if not os.environ.get('ATHENA_AGENT'):
        return
    try:
        event = json.load(sys.stdin)
    except Exception:
        return
    item = item_of(event)
    if TEMP_LABEL.match(item) or (not item and not is_plan(event)):
        return
    session = str(event.get('session_id') or '')
    if item and recorded_item(session) not in ('', item):
        return  # 다른 아이템을 맡은 대화 — 그 아이템 문서를 고친 것뿐이다
    try:
        item = record_item(item, session)  # 제목 · 칸 이름보다 먼저 — 여기서 정해진 아이템으로 맞춘다
    except Exception as error:
        note(f'계획서 Item 줄을 못 적었다: {error}')
        item = recorded_item(session) or item
    try:
        fill_title(item)
    except Exception as error:
        note(f'계획서 제목을 못 채웠다: {error}')
    try:
        retitle(rename(item))
    except Exception as error:  # 옛 데몬(모르는 동작) · 화면 없음 — 칸 · 이름표만 그대로
        note(str(error))


if __name__ == '__main__':
    main()
