#!/usr/bin/env bash
# delegate.sh 실제 실행기까지 가짜 화면·CLI 로 실행한다. 사용자 pane·레포·인증 정보는 읽거나 쓰지 않는다.
. "$(dirname "$0")/_lib.sh"
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
python3 - "$PWD" <<'PY'
import itertools, json, os, pathlib, shlex, shutil, subprocess, sys, tempfile
src = pathlib.Path(sys.argv[1])
fail = 0

def check(name, ok, detail=''):
    global fail
    print(('  ✔ ' if ok else '  ✖ ') + name, flush=True)
    if not ok and detail: print('    ' + detail, flush=True)
    if not ok: fail = 1

# Python 안내 판정과 실제 JS 흐름을 기본값·엄격한 boolean 판정까지 비교한다.
sys.path.insert(0, str(src / 'scripts/lib'))
from athena_config import auto_flow, direct_merge_mode, merge_mode
entries = [dict(zip(('autoMerge', 'autoPr', 'direct', 'autoMergeManual', 'autoMergeConfirm', 'autoReview'), values), name='web')
           for values in itertools.product((None, False, True), repeat=6)]
flows = json.loads(subprocess.check_output(['node', '--input-type=module', '-e',
    "import {prFlow} from './scripts/lib/pr-auto.mjs'; let data=''; for await (const chunk of process.stdin) data+=chunk; console.log(JSON.stringify(JSON.parse(data).map(prFlow)))"],
    input=json.dumps(entries), text=True, cwd=src))
def expected_auto_flow(flow):
    if not flow['pr']: return 'off'
    if flow['merge'] != 'manual': return 'merge'
    if flow['review']: return 'manual'
    return 'off'

check('설정 729조합 → Python 안내와 JS 실제 흐름 우선순위 일치', all(
    (merge_mode({'repos':[entry]}, 'web') == flow['merge'] if entry['autoMerge'] is True and not entry['direct'] else True)
    and direct_merge_mode({'repos':[entry]}, 'web') == (flow['merge'] if flow['direct'] else '')
    and auto_flow({'repos':[entry]}, 'web') == expected_auto_flow(flow)
    for entry, flow in zip(entries, flows)))

with tempfile.TemporaryDirectory(prefix='dispatch-test-') as tmp:
    root = pathlib.Path(tmp); core = root / 'core'; work = root / "repo with ' quote"
    shutil.copytree(src / 'scripts', core / 'scripts', ignore=shutil.ignore_patterns('__pycache__'))
    shutil.copytree(src / '.claude', core / '.claude')
    shutil.copy(src / 'test/fixtures/lead-screen.py', core / 'scripts/lib/screen.py')
    shutil.copy(src / 'AGENTS.md', core / 'AGENTS.md')
    work.mkdir(); (core / 'repos').mkdir(); (core / 'repos/web').symlink_to(work)
    (work / 'CLAUDE.md').write_text('@AGENTS.md\nCLAUDE_RULE_SENTINEL\n')
    (work / 'AGENTS.md').write_text('# REPO_RULE_SENTINEL\n레포 원문 규칙\n')
    (core / '.claude/agents/fe.md').write_text('---\nname: fe\ndescription: 시험\nmodel: sonnet\n---\nPROFILE_SENTINEL\n')
    (core / 'plans/task').mkdir(parents=True)
    plan = core / 'plans/task/test.md'
    (root / 'data').mkdir(); (core / '.pack-data').symlink_to(root / 'data')
    bin_dir = root / 'bin'; bin_dir.mkdir()
    cli = '''#!/usr/bin/env python3
import json, os, pathlib, sys
engine = pathlib.Path(sys.argv[0]).name
if sys.argv[1:3] in (['auth', 'status'], ['login', 'status']):
    sys.exit(0 if engine in os.environ['READY_TOOLS'].split(',') else 1)
args = sys.argv[1:]
remote = '--remote' in args
if remote:
    index = args.index('--remote'); del args[index:index+2]
pathlib.Path(os.environ['CAPTURE']).write_text(json.dumps({'engine':engine, 'args':args, 'remote':remote, 'role':os.environ.get('ATHENA_ROLE'), 'agent':os.environ.get('ATHENA_AGENT'), 'bootstrap':os.environ.get('ATHENA_NOTIFY_BOOTSTRAP')}))
'''
    p = bin_dir / 'claude'; p.write_text(cli); p.chmod(0o755)
    screen = '''#!/usr/bin/env python3
import json, os, pathlib, shlex, subprocess, sys
a=sys.argv[1:]
with open(os.environ['SCREEN_LOG'], 'a') as f: f.write(json.dumps(a)+'\\n')
if a == ['inside']: sys.exit(0)
if a[:1] == ['self']: print('SCREEN_PANE_ID=lead1'); sys.exit(0)
if a == ['workspace','list']: print(json.dumps({'workspaces':[] if os.environ.get('FAKE_NEW_WS') else [{'id':'web-ws','label':'web'}]}))
elif a[:2] == ['workspace','get']: print(json.dumps({'workspace':{'active_tab_id':'web-tab'}}))
elif a[:2] == ['pane','list']: print(json.dumps({'panes':[{'id':'web-pane','tab_id':'web-tab','cols':100,'rows':30}]}))
elif a[:2] == ['pane','split']: print(json.dumps({'pane':{'id':'new-pane'}}))
elif a[:2] == ['workspace','create']: print(json.dumps({'workspace':{'id':'new-ws','active_tab_id':'web-tab'}}))
elif a[:2] == ['pane','wait-start']: print('started' if os.path.exists(os.environ['CAPTURE']) else 'idle')
elif a[:2] == ['pane','read']:
    # FAKE_STUCK_LATE — 셸이 아직 뜨는 중이라 첫 읽기는 비고 다음 읽기부터 질문이 보인다
    reads = [json.loads(line)[:2] for line in open(os.environ['SCREEN_LOG'])].count(['pane','read'])
    print('' if os.environ.get('FAKE_STUCK_LATE') and reads == 1 else os.environ.get('FAKE_STUCK') or '$ ')
elif a[:2] == ['pane','run'] and os.environ.get('FAKE_STUCK') and [json.loads(line)[:2] for line in open(os.environ['SCREEN_LOG'])].count(['pane','run']) == 1:
    pass   # 셸 시작 질문이 첫 실행 줄을 먹었다 — 실행기가 돌지 않는다
elif a[:2] == ['pane','run']:
    # 실행기 내용도 남긴다(reviewer 쓰기 자리 확인용) — 실행이 끝나면 delegate.sh 가 지운다
    # 맥 bash 3.2 printf %q 는 한글 바이트마다 역슬래시를 넣어 UTF-8 로는 깨진다(bash 는 그대로 읽는다 — 한글 계획서 경로 · --plan new)
    with open(os.environ['SCREEN_LOG'], 'a') as f: f.write(json.dumps({'runner': pathlib.Path(shlex.split(a[3])[-1]).read_bytes().decode('utf-8', 'replace')})+'\\n')
    sys.exit(subprocess.run(['bash','-c',a[3]]).returncode)
'''
    (core / 'scripts/screen').write_text(screen); (core / 'scripts/screen').chmod(0o755)
    capture = root / 'capture.json'; log = root / 'screen.jsonl'
    env = dict(os.environ, PATH=str(bin_dir)+':'+os.environ['PATH'], CAPTURE=str(capture), SCREEN_LOG=str(log), ATHENA_TEST_NO_RECORD='1', TMPDIR=str(root)+'/')
    env.pop('ATHENA_AGENT', None)
    env.pop('CODEX_THREAD_ID', None)
    env['FAKE_LEAD_PANE'] = 'lead1'
    cfg = {'repos':[{'name':'web','agents':['fe'],'prBase':'main','autoMerge':True,'autoPr':False,'ruleDocs':{'add':['AGENTS.md']}}], 'models':{'agentLight':{'claude':'opus','codex':'gpt-test-pack'},'reviewer':{'claude':'sonnet','codex':'gpt-test-review'}}}
    (core / 'pack').mkdir()
    (core / 'pack/pack.json').write_text(json.dumps(cfg))
    (core / 'athena.config.json').write_text(json.dumps({'dataDir': str(root / 'data')}))
    def run(ready, extra=(), prompt="TASK_SENTINEL", issue=False, order='', size=('--size','normal')):
        plan.write_text('# 시험\n\n## 요청 원문\n- 2026-10-01 09:00 "버튼 고쳐 줘"\n- 옮긴 범위: 버튼\n\n## Checkpoint\n- Status: in_progress\n- Work ref: pending\n' + order)
        if issue:
            # issue 가 글이면 그대로 Issue 줄(묶음) — 줄에 적힌 이슈 중 '-없음' 으로 끝나지 않는 것만 파일을 만든다
            line = issue if isinstance(issue, str) else 'issues/test.md'
            (core / 'issues').mkdir(exist_ok=True)
            for name in [part for part in line.replace('·', ' ').replace(',', ' ').split() if part.startswith('issues/') and not part.endswith('-없음.md')]:
                (core / name).write_text('# 연결 이슈\n')
            plan.write_text(plan.read_text() + '- Issue: ' + line + '\n')
        capture.unlink(missing_ok=True); log.write_text('')
        env['READY_TOOLS'] = ready
        result = subprocess.run(['bash',str(core/'scripts/delegate.sh'),'fe',*([prompt] if prompt is not None else []), '--plan','plans/task/test.md','--cwd',str(work),*size,*extra],env=env,cwd=core,capture_output=True,text=True)
        return result, json.loads(capture.read_text()) if capture.exists() else None, [json.loads(line) for line in log.read_text().splitlines()]
    for ready, expected in [('claude','claude'),('claude,codex','claude')]:
        result, got, calls = run(ready)
        name = ready
        check(name+' → 엔진·작업자·프로필 분리', result.returncode == 0 and got and got['engine']==expected and got['role']=='agent' and got['agent']=='fe')
        check(name+' → 담당 레포 workspace 에 분할', any(a[:2]==['pane','split'] and a[a.index('--target')+1]=='web-pane' for a in calls))
        if not got: continue
        args = got['args']; prompt = args[-1]
        check(name+' → 같은 계획서·완료 순서·아테나 보고 지시', all(s in prompt for s in ['TASK_SENTINEL','plans/task/test.md','commit.sh','ship.sh','--direct-merge','lead1','묻지 않고']))
        check(name+' → 프로필 모델 전달', args[args.index('--model')+1] == 'sonnet')
        if expected=='claude':
            # 링크 폴더(pack · plans · issues)는 --add-dir 이 아니라 settings 로 — --add-dir 은 Claude Code 2.1.326 부터 폴더마다 확인 창(2026-11-18)
            dirs = [os.path.realpath(args[index+1]) for index, arg in enumerate(args[:-1]) if arg=='--add-dir']
            if dirs != [os.path.realpath(core)]: print('    --add-dir:', dirs)
            check(name+' → Claude --add-dir 은 본체 하나', dirs == [os.path.realpath(core)])
        check(name+' → 주 도구 기록 파일을 쓰지 않는다', not (core / '.athena-main-tool.json').exists())
        check(name+' → 임시 실행기·컨텍스트 정리', not any(root.glob('hermes-*')))
    # oh-my-zsh 업데이트 질문이 실행 줄을 먹는 일(2026-12-03) — 나눈 pane 은 질문을 끄고, 그래도 먹혔으면 한 번만 다시 넣는다
    result, got, calls = run('claude')
    count = lambda *head: sum(1 for call in calls if isinstance(call, list) and call[:len(head)] == list(head))
    check('나눈 pane 은 oh-my-zsh 업데이트 질문을 끈다', any(isinstance(call, list) and call[:2]==['pane','split'] and 'DISABLE_AUTO_UPDATE=true' in call and call[call.index('DISABLE_AUTO_UPDATE=true')-1]=='--env' for call in calls))
    check('정상으로 떴으면 다시 넣지 않는다', count('pane','run')==1 and '다시 넣었다' not in result.stdout)
    for stuck, fix in (("dquote> \n\nquote>", ['pane','send-keys','new-pane','C-c']), ('[oh-my-zsh] Would you like to update? [Y/n] ', ['pane','send-text','new-pane','n'])):
        env['FAKE_STUCK'] = stuck
        result, got, calls = run('claude')
        lines = result.stdout.strip().splitlines()
        check(f'{fix[1]} 로 풀고 한 번 다시 넣기 → 시작 · 알림은 pane 줄보다 앞', got is not None and count('pane','run')==2 and fix in calls and '다시 넣었다' in result.stdout and '시작 확인: started' in result.stdout and bool(lines) and lines[-1].startswith('new-pane  ('), (result.stdout+result.stderr)[-500:])
    env['FAKE_NEW_WS'] = '1'; env['ATHENA_NO_WAIT_START'] = '1'
    result, got, calls = run('claude')
    check('새 workspace · 시작을 기다리지 않아도(현황판) 다시 넣는다', got is not None and count('pane','run')==2, (result.stdout+result.stderr)[-500:])
    env['FAKE_STUCK'] = 'dquote> \n\nquote>'; env['FAKE_STUCK_LATE'] = '1'
    result, got, calls = run('claude')
    check('새 workspace 의 질문이 늦게 보여도(첫 읽기는 빔) 다시 읽어 넣는다', got is not None and count('pane','read')==2 and count('pane','run')==2, (result.stdout+result.stderr)[-500:])
    del env['FAKE_STUCK'], env['FAKE_STUCK_LATE']
    result, got, calls = run('claude')
    check('새 workspace 에서 바로 떴으면 화면을 읽지 않고 다시 넣지도 않는다', got is not None and count('pane','read')==0 and count('pane','run')==1, (result.stdout+result.stderr)[-500:])
    del env['FAKE_NEW_WS'], env['ATHENA_NO_WAIT_START']
    # 에이전트는 Claude Code 로만 — Codex 는 PR 자동 리뷰의 리뷰어만(처리기가 codex exec 를 직접 부른다 · 2026-12-10)
    result, got, calls = run('claude,codex', extra=('--engine','codex'))
    check('--engine codex → pane 생성 전 거부', result.returncode==2 and got is None and not calls and 'Codex 로는 에이전트를 띄우지 않는다' in result.stderr)
    result, got, calls = run('claude', extra=('--role','reviewer','--model','opus'))
    check('리뷰 역할·모델 우선', result.returncode==0 and got and got['engine']=='claude' and got['role']=='reviewer' and got['args'][got['args'].index('--model')+1]=='opus')
    check('리뷰 → 작업자 Work ref 유지', '- Work ref: pending' in plan.read_text() and '- Review:' in plan.read_text())
    result, got, calls = run('claude', extra=('--engine','claude','--model','sonnet'))
    check('옛 인자 --engine claude + sonnet 은 그대로', result.returncode==0 and got and got['engine']=='claude' and got['args'][got['args'].index('--model')+1]=='sonnet')
    result, got, calls = run('claude', extra=('--resume','11111111-2222-3333-4444-555555555555'))
    check('Claude resume → 세션 전달·첫 지시 재전송 없음', result.returncode==0 and got and got['args'][got['args'].index('--resume')+1]=='11111111-2222-3333-4444-555555555555' and not any('TASK_SENTINEL' in arg for arg in got['args']))
    # 요청 원문 칸(결정 D4) — 아테나 pane(가짜 lead1)에서 띄우면 원문을 지시문 첫 문장 바로 뒤에 싣고, 원문이 없으면 pane 을 만들기 전에 거절한다
    result, got, calls = run('claude')
    first = got['args'][-1] if got else ''
    check('원문 → 지시문 첫 문장 바로 뒤에 그대로', result.returncode==0 and first.startswith('이 작업의 계획서: ') and ' — 요청 원문(사용자 말 그대로): 2026-10-01 09:00 "버튼 고쳐 줘" · 옮긴 범위: 버튼.' in first.split('먼저 읽고')[0])
    # --plan new 은 new-plan.mjs 가 경량 틀을 읽는다 — 이 시험 코어는 scripts · .claude 만 복사했다
    (core / 'docs').mkdir(exist_ok=True); shutil.copy(src / 'docs/plan-template-light.md', core / 'docs/plan-template-light.md')
    def run_new(*args):
        capture.unlink(missing_ok=True); log.write_text(''); env['READY_TOOLS'] = 'claude'
        before = set((core / 'plans/task').glob('*.md'))
        out = subprocess.run(['bash', str(core/'scripts/delegate.sh'), 'fe', *args, '--cwd', str(work)], env=env, cwd=core, capture_output=True, text=True)
        made = set((core / 'plans/task').glob('*.md')) - before
        for path in made: path.unlink()
        return out, capture.exists(), [json.loads(line) for line in log.read_text().splitlines()], made
    result, launched, calls, made = run_new('--plan', 'new', 'fe 작업 (pane 에서 지시)')
    check('/call(--plan new · 지시 · --said 없음) → 원문 검사 없이 띄움', result.returncode==0 and launched and made, result.stderr[-400:])
    result, launched, calls, made = run_new('버튼 고쳐', '--plan', 'new', '버튼')
    check('--plan new 에 지시만 있고 --said 없음 → pane 전에 거절 · 빈 계획서 지움', result.returncode==2 and not launched and not any(a[:2]==['pane','split'] for a in calls) and '띄우지 않는다' in result.stderr and '--said' in result.stderr and not (made and all(path.exists() for path in made)), result.stderr[-400:])
    result, launched, calls, made = run_new('버튼 고쳐', '--plan', 'new', '버튼', '--said', '버튼 고쳐 줘', '--size', 'normal')
    check('--said 있으면 띄움', result.returncode==0 and launched, result.stderr[-400:])
    # 작업 크기(2026-12-17) — 아테나 pane(가짜 lead1)에서 레포 담당에게 맡길 때만 꼭 고른다
    model = lambda got: got['args'][got['args'].index('--model')+1] if got and '--model' in got['args'] else ''
    result, launched, calls, made = run_new('버튼 고쳐', '--plan', 'new', '버튼', '--said', '버튼 고쳐 줘')
    check('크기 안 고름 → pane 전에 거절 · 고르는 법 한 줄 · 빈 계획서 지움', result.returncode==2 and not launched and not any(a[:2]==['pane','split'] for a in calls) and '--size small' in result.stderr and '--size normal' in result.stderr and not any(path.exists() for path in made), result.stderr[-400:])
    result, got, calls = run('claude', size=())
    check('있는 계획서도 크기 안 고르면 거절', result.returncode==2 and got is None and '--size small' in result.stderr, result.stderr[-400:])
    result, got, calls = run('claude', size=(), extra=('--model','opus'))
    check('--model 만으로는 크기를 고른 것이 아니다', result.returncode==2 and got is None and '--size small' in result.stderr, result.stderr[-400:])
    profile = core / '.claude/agents/fe.md'; before_profile = profile.read_text()
    profile.write_text(before_profile.replace('model: sonnet', 'model: opus'))
    result, got, calls = run('claude', size=('--size','normal'))
    check('--size normal → 지금 모델 그대로', result.returncode==0 and model(got)=='opus', model(got)+result.stderr[-300:])
    result, got, calls = run('claude', size=('--size','small'))
    check('--size small → Sonnet', result.returncode==0 and model(got)=='sonnet', model(got)+result.stderr[-300:])
    profile.write_text(before_profile)
    result, got, calls = run('claude', size=('--size','small'), extra=('--model','opus'))
    check('--size small 에 --model 을 같이 주면 --model 이 먼저', result.returncode==0 and model(got)=='opus', model(got)+result.stderr[-300:])
    for bad in (('--size','tiny'), ('--size',)):
        result, got, calls = run('claude', size=(), extra=bad)
        check(f'잘못된 크기 {bad} → 거절', result.returncode==2 and got is None and '--size' in result.stderr, result.stderr[-300:])
    result, got, calls = run('claude', size=(), extra=('--role','reviewer'))
    check('리뷰 역할은 크기를 안 본다', result.returncode==0 and got is not None, result.stderr[-300:])
    result, got, calls = run('claude', size=(), extra=('--resume','11111111-2222-3333-4444-555555555555'))
    check('다시 열기(--resume)는 크기를 안 본다', result.returncode==0 and got is not None, result.stderr[-300:])
    env['ATHENA_SKIP_SIZE_CHECK'] = '1'
    result, got, calls = run('claude', size=())
    check('ATHENA_SKIP_SIZE_CHECK=1(현황판) → 안 본다', result.returncode==0 and got is not None, result.stderr[-300:])
    del env['ATHENA_SKIP_SIZE_CHECK']
    # 떠 있는 pane 에 작은 수정을 이어 보내면 — 막지 않고, 그 pane 대화의 마지막 답이 Sonnet 이 아닐 때만 알린다(고르기 · 넣기는 가짜)
    reuse = core / 'scripts/reuse-pane.mjs'; reuse_before = reuse.read_text()
    reuse.write_text('console.log(JSON.stringify({pane:"web-pane",cwd:%s,branch:"main",mainCheckout:false}))\n' % json.dumps(os.path.realpath(work)))
    session = '22222222-3333-4444-5555-666666666666'
    (core / '.pack-data/state/pane-sessions').mkdir(parents=True, exist_ok=True)
    (core / '.pack-data/state/pane-sessions/web-pane.json').write_text(json.dumps({'pane':'web-pane','session':session,'agent':'fe','plan':'plans/task/old.md'}))
    talk = root / 'claude-home/projects/x' / (session + '.jsonl'); talk.parent.mkdir(parents=True)
    env['CLAUDE_CONFIG_DIR'] = str(root / 'claude-home')
    answer = lambda name, **more: json.dumps({'type':'assistant','message':{'model':name},**more}) + '\n'
    for rows, size, warned in ((answer('claude-sonnet-5')+answer('claude-opus-5-5'), 'small', True), (answer('claude-opus-5-5')+answer('claude-sonnet-5')+answer('claude-opus-5-5', isSidechain=True)+answer('<synthetic>')+'깨진 줄\n', 'small', False), (answer('claude-opus-5-5')+'{"type":"assistant","message":{"model":"claude-sonnet-5","content":"가\u2028나"}}\n', 'small', False), (answer('claude-opus-5-5'), 'normal', False), ('', 'small', False)):
        talk.write_text(rows)
        result, got, calls = run('claude', size=('--size',size), extra=('--reuse-pane','web-pane'))
        lines = result.stdout.strip().splitlines()
        check(f'이어 보내기 {size} · 알림 {warned} → 막지 않음 · pane 줄이 맨 끝', result.returncode==0 and ('작은 수정인데' in result.stdout)==warned and bool(lines) and lines[-1].startswith('web-pane  ('), (result.stdout+result.stderr)[-500:])
    reuse.write_text(reuse_before); del env['CLAUDE_CONFIG_DIR']
    env['FAKE_LEAD_PANE'] = ''
    result, got, calls = run('claude', size=())
    check('아테나 pane 이 아니면 크기를 안 본다', result.returncode==0 and got is not None, result.stderr[-300:])
    env['FAKE_LEAD_PANE'] = 'lead1'
    for engine in ('claude',):
        for prompt, issue, bootstrap in ((None, False, '1'), (None, True, '0'), ('실제 요청', False, '0')):
            result, got, calls = run(engine, prompt=prompt, issue=issue)
            check(f'{engine} — {prompt=}, {issue=} → 시작 안내 표시 {bootstrap}', result.returncode == 0 and got and got['bootstrap'] == bootstrap)
    # 묶음 — Issue 줄의 이슈 경로를 모두 지시문에 싣는다(한글 이름 · · , 구분 · 없는 파일은 뺀다)
    result, got, calls = run('claude', prompt=None, issue='issues/20261110-web-가나.md · issues/20261110-web-다라.md, issues/20261110-web-없음.md')
    text = got['args'][-1] if got else ''
    check('Issue 줄에 이슈 여럿 → 있는 이슈 모두 지시문에 · 없는 파일은 뺌', result.returncode == 0 and got and got['bootstrap'] == '0'
          and str(core / 'issues/20261110-web-가나.md') in text and str(core / 'issues/20261110-web-다라.md') in text and '20261110-web-없음' not in text
          and '이슈 issues/20261110-web-가나.md · issues/20261110-web-다라.md 처리' in text)
    # 계획서 '## 지시' 가 이미 채워졌으면(new-plan.mjs --prompt-file 등) 지시문이 없어도 기다리지 않고 진행한다(2026-11-11 p4a 가 27분 기다림)
    for engine in ('claude',):
        result, got, calls = run(engine, prompt=None, order='\n## 지시\n> ORDER_SENTINEL 고치기\n\n## 결과\n- \n')
        text = got['args'][-1] if got else ''
        check(f'{engine} — 채워진 지시 절 · 지시문 없음 → 기다리지 않고 진행', result.returncode == 0 and got and got['bootstrap'] == '0'
              and '지금은 지시가 없다' not in text and "'## 지시' 절이 할 일이다" in text)
        result, got, calls = run(engine, prompt=None, order='\n## 지시\n> 날짜를 YYYY-MM-DD 형식으로 표시한다 · (지시문 없음 표시는 지운다)\n\n## 결과\n- \n')
        text = got['args'][-1] if got else ''
        check(f'{engine} — 지시 글에 YYYY-MM-DD · 지시문 없음 낱말이 있어도 진행', result.returncode == 0 and got and got['bootstrap'] == '0' and '지금은 지시가 없다' not in text)
        result, got, calls = run(engine, prompt=None, order='\n## 지시\n요청(YYYY-MM-DD): 한두 줄 요약 (←1)\n- 할 것:\n- 멈춤: 없음\n<!-- 주석 -->\n\n## 결과\n- \n')
        text = got['args'][-1] if got else ''
        check(f'{engine} — 정식 빈 틀 지시 절 → 요청을 기다린다', result.returncode == 0 and got and got['bootstrap'] == '1' and '지금은 지시가 없다' in text)
        result, got, calls = run(engine, prompt=None, order='\n## 지시\n> (지시문 없음 — pane 에서 대화로 지시)\n\n## 결과\n- \n')
        text = got['args'][-1] if got else ''
        check(f'{engine} — 빈 틀 지시 절 → 요청을 기다린다', result.returncode == 0 and got and got['bootstrap'] == '1' and '지금은 지시가 없다' in text)
    result, got, calls = run('claude', prompt=None, extra=('--resume', '11111111-2222-3333-4444-555555555555'))
    check('지시 없는 resume 은 다음 실제 요청을 시작 안내로 보지 않는다', result.returncode == 0 and got and got['bootstrap'] == '0')
    # 같은 팩 설정을 바꿔 재디스패치한다 — 새 pane / 재사용 pane · 두 엔진에 같은 안내가 실려야 한다.
    (core / 'scripts/reuse-pane.mjs').write_text('console.log(JSON.stringify({pane:"web-pane",cwd:process.env.REUSE_CWD}))\n')
    env['REUSE_CWD'] = str(work.resolve())
    records = root / 'data/state/pane-sessions'
    records.mkdir(parents=True, exist_ok=True)
    (records / 'web-pane.json').write_text(json.dumps({'pane':'web-pane', 'agent':'fe', 'plan':'plans/task/test.md'}))
    for engine in ('claude',):
        for reuse in (False, True):
            for manual, confirm, mode_text in ((False, False, '확인 없이 자동 머지'), (False, True, '확인 후 머지'), (True, False, '사람이 직접 머지')):
                for review in (True, False):
                    repo = cfg['repos'][0]
                    repo.update(autoPr=True, autoMergeManual=manual, autoMergeConfirm=confirm, autoReview=review)
                    (core / 'pack/pack.json').write_text(json.dumps(cfg))
                    extra = ('--reuse-pane', 'web-pane') if reuse else ()
                    result, got, calls = run(engine, extra=extra)
                    sent = next((call[3] for call in calls if call[:2] == ['pane', 'send-text']), '') if reuse else (got['args'][-1] if got else '')
                    line = f"올리는 방식: 끝나면 저절로 draft PR({'자동 리뷰' if review else '리뷰 끔'} · {mode_text})"
                    ok = result.returncode == 0 and line in result.stdout and line in sent
                    check(f'{engine} / 재사용={reuse} / {manual=} / {confirm=} / {review=} → 현재 설정 안내', ok)
                    if not ok: print(f'{result.returncode=}\n{result.stdout[-600:]}\n{result.stderr[-600:]}\n전송문: {sent[-600:]}', flush=True)
    env['FAKE_LEAD_CLOSED'] = '1'
    result, got, calls = run('claude')
    check('닫힌 발신자는 실제 위임 경로에서 pane 생성 전 거부', result.returncode == 1 and got is None and not calls and '아테나 발신자를 확인하지 못해' in result.stderr)
    env.pop('FAKE_LEAD_CLOSED')
    # 에이전트 pane 이 --here 로 reviewer 를 띄움(아테나 pane 아님 → 시작 확인을 기다리지 않아 START_STATE 가 없다) —
    # set -u 로 시작 확인 줄에서 죽지 않고 위험한 수정이면 security-reviewer 까지 띄운다(issues/20261126-athena-studio-delegate-here-START_STATE-unbound.md)
    risky = root / 'risky'; risky.mkdir()
    def git(*args): subprocess.run(['git', '-C', str(risky), *args], check=True, capture_output=True)
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't')
    (risky / 'a.js').write_text('x\n'); git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('checkout', '-qb', 'feat/x'); (risky / 'a.js').write_text("require('child_process').exec('ls')\n")
    (core / 'repos/web').unlink(); (core / 'repos/web').symlink_to(risky)
    cfg['repos'][0].update(autoPr=False, autoMergeManual=False, autoMergeConfirm=False, autoReview=True)
    (core / 'pack/pack.json').write_text(json.dumps(cfg))
    plan.write_text('# 시험\n\n## 요청 원문\n- 2026-10-01 09:00 "버튼 고쳐 줘"\n- 옮긴 범위: 버튼\n\n## Checkpoint\n- Status: in_progress\n- Work ref: pending\n')
    log.write_text(''); env['READY_TOOLS'] = 'claude'
    agent_env = dict(env, ATHENA_AGENT='fe')
    result = subprocess.run(['bash', str(core/'scripts/delegate.sh'), 'reviewer', '리뷰', '--plan', 'plans/task/test.md', '--cwd', str(risky), '--here'], env=agent_env, cwd=core, capture_output=True, text=True)
    runs = [json.loads(line) for line in log.read_text().splitlines() if line.startswith('{')]
    # security-reviewer 는 방금 띄운 reviewer pane(가짜 split 은 new-pane) 옆 — 부른 pane(self)이 아니다(다른 레포 칸에 뜬 보안 리뷰어 · 이슈 20261130)
    calls = [json.loads(line) for line in log.read_text().splitlines()]
    splits = [call for call in calls if isinstance(call, list) and call[:2] == ['pane', 'split']]
    ok = result.returncode == 0 and 'unbound' not in result.stderr and '🛡 위험한 수정' in result.stdout and 'security-reviewer' in plan.read_text() and len(runs) == 2
    ok = ok and len(splits) == 2 and splits[1][splits[1].index('--target')+1] == 'new-pane'
    check('에이전트 pane 의 --here reviewer → 죽지 않고 security-reviewer 도 reviewer pane 옆에 띄움', ok)
    if not ok: print(f'split 호출: {splits}', flush=True)
    if not ok: print(f'{result.returncode=}\n{result.stdout[-800:]}\n{result.stderr[-800:]}\nrunner 수: {len(runs)}', flush=True)
sys.exit(fail)
PY
