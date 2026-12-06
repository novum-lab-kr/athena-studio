#!/usr/bin/env python3
"""첫 실행 점검 훅 (SessionStart) — Claude Code 는 .claude/settings.json, Codex 는 .codex/hooks.json(--tool codex) 이 아테나 세션에 건다.

팩이 없으면 첫 실행(docs/setup.md)을 안내한다. Athena Studio pane 안에서 새로 켠 세션이면 화면 세팅 뒤 workspace-up 훅(athena-up.sh)이
그 pane 에 첫 실행 지시(Claude `/setup` · Codex 문장)를 대신 입력하므로 사용자는 아무것도 치지 않아도 된다.

repos/<레포> 링크가 athena.config.json 목록대로 다 있으면 아무것도 하지 않는다.
빠진 게 있으면
  - 기본 레포 루트(reposRoot, 보통 hermes 상위 폴더)에서 찾은 것은 묻지 않고 scripts/setup.sh 로 바로 연결한다
  - 거기에도 없는 레포가 남으면 터미널 안내(systemMessage) + 아테나 지시(additionalContext) — 첫 응답에서 폴더 위치를 묻는다
FE 에이전트 세션(claude --agent), 바깥 도구가 띄운 세션(ATHENA_AGENT 가 있음 — 예: 서버의 nhm 창), athena 루트가 아닌 cwd(레포·워크트리)에서는 조용히 넘어간다.
자동 연결은 링크만 한다(setup.sh --links-only) — 공용 도구 점검은 사용자가 /setup·setup.sh 로 직접.
어떤 오류가 나도 세션 시작을 막지 않는다(항상 exit 0).
"""
import json
import os
import subprocess
import sys

try:
    payload = json.load(sys.stdin)
except Exception:
    payload = {}

ATHENA_DIR = os.path.realpath(os.path.join(os.path.dirname(__file__), '..', '..'))
TOOL = sys.argv[sys.argv.index('--tool') + 1] if '--tool' in sys.argv[:-1] else 'claude'

# 터미널에 뜨는 안내(systemMessage) — 앱 언어별(scripts/lib/studio_lang.py)
NO_PACK_AUTO = {
    'ko': '🌱 아직 팩이 없습니다 — 화면 세팅이 끝나면 아테나가 첫 실행(레포 찾기 → 팩 → 스캐폴드 → 검증 → fingerprint)을 바로 시작합니다.',
    'en': '🌱 No pack yet — once the screen is set up, Athena starts the first run (find repos → pack → scaffold → checks → fingerprint) right away.',
    'ja': '🌱 まだパックがありません — 画面の準備が終わると、アテナが初回実行(レポ探し → パック → スキャフォールド → 検証 → フィンガープリント)をすぐ始めます。',
    'zh': '🌱 还没有包 — 界面准备好后，雅典娜会立即开始首次运行（查找仓库 → 包 → 脚手架 → 验证 → 指纹）。',
}
NO_PACK = {
    'ko': '🌱 아직 팩이 없습니다 — 아무 말이나 입력하면 아테나가 첫 실행(레포 찾기 → 팩 → 스캐폴드 → 검증 → fingerprint)을 시작합니다.',
    'en': '🌱 No pack yet — type anything and Athena starts the first run (find repos → pack → scaffold → checks → fingerprint).',
    'ja': '🌱 まだパックがありません — 何か入力すると、アテナが初回実行(レポ探し → パック → スキャフォールド → 検証 → フィンガープリント)を始めます。',
    'zh': '🌱 还没有包 — 输入任意内容，雅典娜就会开始首次运行（查找仓库 → 包 → 脚手架 → 验证 → 指纹）。',
}
LINKED = {
    'ko': '🔗 레포 {count}개를 자동으로 연결했습니다 ({names} → {root})',
    'en': '🔗 Linked {count} {repos} automatically ({names} → {root})',
    'ja': '🔗 レポ {count} 個を自動で接続しました ({names} → {root})',
    'zh': '🔗 已自动连接 {count} 个仓库（{names} → {root}）',
}
NOT_FOUND = {
    'ko': '⚙️  {count}개 레포를 {root} 에서 찾지 못했습니다 ({names}). 아무 말이나 입력하면 아테나가 위치를 물어 연결합니다.',
    'en': '⚙️  Couldn\'t find {count} {repos} in {root} ({names}). Type anything and Athena will ask for the location and link {them}.',
    'ja': '⚙️  {root} で {count} 個のレポが見つかりませんでした ({names})。何か入力すると、アテナが場所を聞いて接続します。',
    'zh': '⚙️  在 {root} 中找不到 {count} 个仓库（{names}）。输入任意内容，雅典娜会询问位置并连接。',
}


def repo_words(count: int) -> dict:
    """영어 글의 단수 · 복수 자리({repos} · {them}) — 다른 언어 글은 이 자리를 쓰지 않는다"""
    if count == 1:
        return {'repos': 'repo', 'them': 'it'}
    return {'repos': 'repos', 'them': 'them'}


def records_main_tool() -> bool:
    """주 도구 기록(.athena-main-tool.json)을 이 세션으로 바꿔도 되는가 — Athena Studio pane 안의 아테나 세션만.
    본체 루트에서 바깥 터미널로 켠 claude · codex, pane 이 띄운 headless claude(-p · SDK — pane-session.py 와 같은 판정),
    앱이 기억한 도구가 로그아웃이라 이번만 다른 도구로 켠 세션(ATHENA_MAIN_TOOL_KEEP — src/main/athena-agent.mts)은 기억을 바꾸지 않는다"""
    import screen
    me = screen.self_info()
    if not (me['inside'] and me['pane_id']):
        return False
    if TOOL == 'claude' and os.environ.get('CLAUDE_CODE_ENTRYPOINT', '').startswith('sdk'):
        return False
    return not os.environ.get('ATHENA_MAIN_TOOL_KEEP')


def main() -> None:
    sys.path.insert(0, os.path.join(ATHENA_DIR, 'scripts', 'lib'))
    from athena_config import load, needs_first_run
    # 사람이 보는 systemMessage 만 앱 언어로 — additionalContext 는 아테나에게 가는 글이라 그대로.
    # 언어 모듈을 못 읽어도 리드 기록 · 안내는 그대로 돌게 한국어로 물러선다
    try:
        from studio_lang import pick
    except Exception:
        def pick(texts: dict, **values) -> str:
            return texts['ko'].format(**values) if values else texts['ko']
    # 아테나 세션만 — 에이전트 세션·다른 cwd 는 건너뛴다
    if payload.get('agent_type'):  # claude --agent 로 뜬 세션(실측 2026-09-30)
        return
    # 바깥 도구가 띄운 세션(ATHENA_AGENT — 서버의 nhm 창 등)은 아테나를 켜는 자리가 아니다. /setup 안내·자동 연결을 하지 않는다
    if os.environ.get('ATHENA_AGENT'):
        return
    cwd = os.path.realpath(payload.get('cwd') or os.getcwd())
    if cwd != ATHENA_DIR:
        return
    # 재개·압축을 포함해 실제 리드 세션의 엔진을 기억한다(작업자·다른 cwd 는 위에서 제외).
    if TOOL in ('claude', 'codex') and records_main_tool():
        import tempfile
        fd, temp = tempfile.mkstemp(prefix='.athena-main-tool.', dir=ATHENA_DIR)
        with os.fdopen(fd, 'w', encoding='utf-8') as out:
            json.dump({'main': TOOL}, out)
            out.write('\n')
        os.replace(temp, os.path.join(ATHENA_DIR, '.athena-main-tool.json'))
    if payload.get('source') not in (None, 'startup', 'clear'):
        return

    # 새 회사 첫 실행 — 설정·팩이 없거나 레포도 역할 에이전트도 0개면 첫 실행(레포 찾기부터). Studio pane 에서 새로 켰으면 지시가 자동으로 입력된다
    if needs_first_run(ATHENA_DIR):
        import screen  # 화면 pane 안에서 새로 켠 세션이면 workspace-up 훅이 첫 실행 지시를 대신 입력한다
        me = screen.self_info()
        auto = me['inside'] and me['pane_id'] and payload.get('source') in (None, 'startup')
        how = '/setup 스킬을 부른다' if TOOL == 'claude' else 'docs/setup.md 절차를 0단계부터 그대로 한다'
        print(json.dumps({
            'systemMessage': pick(NO_PACK_AUTO if auto else NO_PACK),
            'hookSpecificOutput': {'hookEventName': 'SessionStart', 'additionalContext': (
                '[setup-check] 팩이 없다(athena.config.json 의 pack 이 없거나 pack.json 에 레포도 역할 에이전트도 없음). '
                f'사용자의 첫 메시지가 무엇이든 먼저 한 줄로 알리고 {how}(환경 설정이라 계획서 없이 진행). '
                '이미 만든 팩을 받을 회사면 packs/<회사> 에 clone 하고 athena.config.json 에 pack 을 적은 뒤 bin/athena pack link 하면 된다 — 첫 실행 0단계가 먼저 그걸 묻는다.'
            )},
        }, ensure_ascii=False))
        return
    config = load(ATHENA_DIR)
    names = [repo['name'] for repo in config.get('repos', [])]

    def is_repo(path: str) -> bool:
        return os.path.exists(os.path.join(path, '.git'))

    missing = [name for name in names if not is_repo(os.path.join(ATHENA_DIR, 'repos', name))]
    if not missing:
        return

    repos_root = config.get('reposRoot') or '..'
    if not os.path.isabs(repos_root):
        repos_root = os.path.join(ATHENA_DIR, repos_root)
    repos_root = os.path.realpath(repos_root)
    # 폴더로 묶여 있는 레포는 repoPaths(이 컴퓨터 설정)에 위치가 있다
    repo_paths = config.get('repoPaths') or {}
    found = [name for name in missing if is_repo(os.path.join(repos_root, repo_paths.get(name, name)))]

    # 기본 위치에서 찾은 레포는 묻지 않고 바로 연결한다 — 사용자가 setup.sh 를 몰라도 되게
    messages = []
    if found:
        subprocess.run(['bash', os.path.join(ATHENA_DIR, 'scripts', 'setup.sh'), '--links-only'], cwd=ATHENA_DIR,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=40, check=False)
        linked = [name for name in found if is_repo(os.path.join(ATHENA_DIR, 'repos', name))]
        if linked:
            messages.append(pick(LINKED, count=len(linked), names=', '.join(linked), root=repos_root, **repo_words(len(linked))))
    still_missing = [name for name in names if not is_repo(os.path.join(ATHENA_DIR, 'repos', name))]
    if not still_missing:
        print(json.dumps({'systemMessage': messages[0]}, ensure_ascii=False))
        return

    # 기본 위치에 없는 레포만 남았다 — 어디 있는지는 사용자만 안다
    messages.append(pick(NOT_FOUND, count=len(still_missing), names=', '.join(still_missing), root=repos_root,
                         **repo_words(len(still_missing))))
    system_message = '\n'.join(messages)
    ask = 'AskUserQuestion' if TOOL == 'claude' else '사용 가능한 질문 도구(없으면 대화)'
    context = (
        f'[setup-check] repos/ 링크 점검: {repos_root} 에서 찾은 레포는 훅이 이미 scripts/setup.sh 로 자동 연결했다. '
        f'남은 {len(still_missing)}개는 그 위치에 없다 — {", ".join(still_missing)}. '
        f'사용자의 첫 메시지가 무엇이든 그 작업보다 먼저 이것을 처리한다(환경 설정이라 계획서 없이 진행한다). 한 줄로 알리고 곧바로 {ask}로 묻는다 — '
        "질문 '이 레포들이 있는 폴더가 어디인가요?', header '레포 위치', 선택지: "
        "'폴더 경로 입력'(description 'Other 에 레포들이 나란히 있는 폴더 경로를 적어 주세요'), "
        "'아직 clone 안 함'(description 'clone 할 레포와 위치를 안내합니다'), '나중에'(description '지금은 건너뜀. 연결 안 된 레포의 에이전트는 동작하지 않음'). "
        '경로를 받으면 scripts/setup.sh --root <경로> 를 실행하고 ✔/✖ 줄을 요약한다. clone 은 사용자에게 묻고 한다. 끝나면 원래 요청으로 돌아간다. '
        "'나중에'면 더 묻지 않고 원래 요청을 진행하되, 연결 안 된 레포가 필요한 작업이면 그때 알린다."
    )
    print(json.dumps({
        'systemMessage': system_message,
        'hookSpecificOutput': {'hookEventName': 'SessionStart', 'additionalContext': context},
    }, ensure_ascii=False))


try:
    main()
except Exception:
    pass
sys.exit(0)
