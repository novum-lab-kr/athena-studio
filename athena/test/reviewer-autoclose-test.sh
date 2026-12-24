#!/usr/bin/env bash
# reviewer 자동 닫기 — scripts/review-result.sh · scripts/lib/reviewer-autoclose.sh.
# 임시 본체·가짜 화면/시계만 사용. 명령 실행기가 자신이 만든 그룹을 정리해도 감시가 남는지 확인한다.
. "$(dirname "$0")/_lib.sh"
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
python3 - "$PWD" <<'PY'
import json, os, pathlib, shutil, signal, subprocess, sys, tempfile, time

source = pathlib.Path(sys.argv[1])
failed = 0

def check(label, ok):
    global failed
    print(('  ✔ ' if ok else '  ✖ ') + label, flush=True)
    failed |= not ok

with tempfile.TemporaryDirectory(prefix='reviewer-autoclose-') as temporary:
    root = pathlib.Path(temporary)
    repo = root / 'repo'; repo.mkdir()
    subprocess.run(['git', 'init', '-q', str(repo)], check=True)
    subprocess.run(['git', '-C', str(repo), '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                    'commit', '-q', '--allow-empty', '-m', 'fixture'], check=True)

    def run(name, states, cleanup=False, seconds='60', label='🤖 reviewer · test', enabled='1', inside=True, pane_engine=None, env_engine=None, background=None, outputs=None, stop=None):
        case = root / name; body = case / 'body'
        (body / 'scripts/lib').mkdir(parents=True)
        (body / 'plans/task').mkdir(parents=True)
        (body / 'repos').mkdir(); (body / 'repos/fixture').symlink_to(repo)
        for file in ['plan-path.sh', 'plan_update.py', 'reviewer-autoclose.sh', 'agent_turn.py', 'reuse_link.py']:
            shutil.copyfile(source / 'scripts/lib' / file, body / 'scripts/lib' / file)
        shutil.copyfile(source / 'scripts/review-result.sh', body / 'scripts/review-result.sh')
        (body / 'scripts/lib/events.mjs').write_text('')
        (body / 'plans/task/test.md').write_text('# 시험\n\n## Checkpoint\n- Work ref: fixture\n')
        if pane_engine:   # 팩 데이터의 pane 기록(scripts/hooks/pane-session.py 가 쓰는 꼴) — 본체 .pack-data 링크로 찾는다
            sessions = case / 'pack-data/state/pane-sessions'; sessions.mkdir(parents=True)
            (sessions / 'p9.json').write_text(json.dumps({'pane': 'p9', 'engine': pane_engine}))
        if background is not None:   # 차례 기록(scripts/lib/agent_turn.py) — 도는 백그라운드 명령 수
            turns = case / 'pack-data/state/agent-turn'; turns.mkdir(parents=True)
            (turns / 'p9.json').write_text(json.dumps({'pane': 'p9', 'state': 'done', 'background': background, 'background_outputs': outputs or []}))
        if pane_engine or background is not None:
            (body / '.pack-data').symlink_to(case / 'pack-data')
        (case / 'config').write_text(json.dumps({'states': states, 'label': label, 'inside': inside, 'stop': stop}))
        (case / 'clock').write_text('100')
        screen = body / 'scripts/screen'
        screen.write_text('''#!/usr/bin/env python3
import json,os,pathlib,signal,subprocess,sys,time
root=pathlib.Path(__file__).parents[2]
config=json.loads((root/'config').read_text()); args=sys.argv[1:]
if args==['inside']: sys.exit(0 if config['inside'] else 1)
if args[:1]==['self']: print("SCREEN_PANE_ID='p9'"); sys.exit(0)
if args[:2]==['pane','get']:
    first=not (root/'identified').exists()
    (root/'identified').touch()
    if not first:
        deadline=time.monotonic()+30
        while not (root/'poll-allowed').exists():
            if time.monotonic()>deadline: sys.exit(1)
            time.sleep(0.01)
        index=int((root/'polls').read_text()) if (root/'polls').exists() else 0
        (root/'polls').write_text(str(index+1))
        status=config['states'][min(index,len(config['states'])-1)]
        if config['stop'] and config['stop'][0]==index:   # 이 바퀴에 백그라운드 명령을 끈다(사용자가 /tasks 에서 끔 — 차례 기록은 그대로)
            os.kill(config['stop'][1],signal.SIGKILL)
            while subprocess.run(['/bin/ps','-o','stat=','-p',str(config['stop'][1])],capture_output=True,text=True).stdout.strip()[:1] not in ('','Z'): time.sleep(0.01)
        if status=='gone': sys.exit(1)
    else: status='idle'
    print(json.dumps({'pane':{'id':'p9','label':config['label'],'agent_status':status}}))
elif args[:2]==['pane','close']: (root/'closed').write_text((root/'clock').read_text())
''')
        screen.chmod(0o755)
        binary = case / 'bin'; binary.mkdir()
        date = binary / 'date'
        date.write_text('''#!/usr/bin/env python3
import os,pathlib,sys
if sys.argv[1:]==['+%s']: print(pathlib.Path(os.environ['TEST_CLOCK']).read_text())
else: os.execv('/bin/date',['date',*sys.argv[1:]])
'''); date.chmod(0o755)
        sleep = binary / 'sleep'
        sleep.write_text('''#!/usr/bin/env python3
import os,pathlib,time
clock=pathlib.Path(os.environ['TEST_CLOCK']);clock.write_text(str(int(clock.read_text())+5));time.sleep(0.005)
'''); sleep.chmod(0o755)
        env = dict(os.environ, PATH=str(binary)+':'+os.environ['PATH'], TEST_CLOCK=str(case/'clock'),
                   ATHENA_REVIEW_AUTOCLOSE=enabled, ATHENA_REVIEW_AUTOCLOSE_SECS=seconds)
        env.pop('ATHENA_ENGINE', None)
        if env_engine: env['ATHENA_ENGINE'] = env_engine
        process = subprocess.Popen(['bash', str(body/'scripts/review-result.sh'), '--plan', 'plans/task/test.md',
                                    '--dir', str(repo), '--verdict', '승인'], env=env, start_new_session=True,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        stdout, stderr = process.communicate(timeout=30)
        if cleanup:
            # 방금 만든 실행 그룹만 정리한다. 새 세션으로 분리된 감시는 이 그룹에 속하지 않는다.
            try: os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError: pass
        (case/'poll-allowed').touch()
        # 맥이 바쁘면 감시가 가짜 시계 60초(13바퀴 · 바퀴마다 python 4번)를 채우는 데 실제로 몇 초를 넘긴다(2026-11-25 실측:
        # 5초 한도에서 12~15바퀴째에 끊겨 closed 가 없었다). 한도는 넉넉히 · 닫히면 바로 넘어가니 통과할 때 시간은 그대로다
        deadline = time.monotonic()+30
        while not (case/'closed').exists() and time.monotonic()<deadline:
            if states[-1]=='gone' and (case/'polls').exists() and int((case/'polls').read_text() or 0)>=len(states): break
            if '🧹' not in stdout: break
            time.sleep(0.02)
        check(name+' — 리뷰 결론 기록 성공', process.returncode==0 and 'Review result: 승인' in stdout)
        if process.returncode: print(stderr)
        (case/'stdout').write_text(stdout)
        return case

    # 기다려도 안 닫혔으면 오류로 멈추지 않고 ✖ 로 적고 다음 사례로 — 어디까지 갔는지 한 줄 남긴다
    def closed_at(case):
        path = case/'closed'
        if path.exists(): return path.read_text()
        polls = case/'polls'
        print(f"    {case.name}: closed 없음 — 감시 {polls.read_text() if polls.exists() else 0}바퀴 · 가짜 시계 {(case/'clock').read_text()}", flush=True)
        return None

    normal = run('Claude와 같은 일반 실행', ['idle'])
    check('기본 정책 — 60초 연속 idle 뒤 닫는다', closed_at(normal)=='160')
    detached = run('Codex 명령 그룹 정리 재현', ['idle'], cleanup=True)
    check('명령 반환 후 그룹을 정리해도 감시는 살아남아 닫는다', (detached/'closed').exists())
    reset = run('작업·선택 대기 중 시간 초기화', ['idle','idle','working','idle','waiting','idle'])
    check('working·waiting 때 다시 세고 마지막 idle부터 60초', closed_at(reset)=='185')
    busy = run('백그라운드 명령이 남음', ['idle'] * 20 + ['gone'], background=1)
    check('백그라운드 명령이 남은 reviewer 는 쉬어도 닫지 않는다', not (busy/'closed').exists())
    # 출력 파일을 쥔 진짜 프로세스로 — 차례 기록은 1 로 남는다
    def holder(name):
        output = root / f'{name}.output'
        with output.open('w') as handle: return output, subprocess.Popen(['sleep', '300'], stdout=handle, stderr=handle)
    output, command = holder('stopped')
    try:
        stopped = run('백그라운드 명령을 화면에서 끔', ['idle'], background=1, outputs=[str(output)], stop=[3, command.pid])
        check('명령이 끝난 것을 처음 본 때(115)부터 60초 뒤 닫는다', closed_at(stopped)=='175')
    finally: command.kill(); command.wait()
    output, command = holder('unlinked')
    try:
        output.unlink()
        unlinked = run('출력 파일이 지워진 채 도는 명령', ['idle'] * 20 + ['gone'], background=1, outputs=[str(output)])
        check('출력 파일을 확인할 수 없으면 닫지 않는다', not (unlinked/'closed').exists())
    finally: command.kill(); command.wait()
    settled = run('백그라운드 명령 없음', ['idle'], background=0)
    check('차례 기록에 백그라운드 명령이 없으면 그대로 60초 뒤 닫는다', closed_at(settled)=='160')
    ordinary = run('일반 pane 제외', ['idle'], label='🤖 fe · test')
    check('reviewer 이름표가 아니면 닫지 않는다', not (ordinary/'closed').exists())
    disabled = run('자동 닫기 끔', ['idle'], enabled='0')
    check('명시적으로 껐으면 닫지 않는다', not (disabled/'closed').exists())
    outside = run('화면 계층 밖', ['idle'], inside=False)
    check('화면 계층 밖이면 닫지 않는다', not (outside/'closed').exists())
    gone = run('pane 사라짐', ['gone'])
    check('pane 조회가 실패하면 조용히 끝난다', not (gone/'closed').exists())

    # 검수 묶음 2 #4 — 리뷰한 엔진을 줄에 남긴다(pr-auto 가 그 엔진 자리로만 이어받는다 · 고치기 전: 엔진 없음 → Codex 승인이 claude 몫)
    line = lambda case: next((row for row in (case/'stdout').read_text().splitlines() if row.startswith('- Review result:')), '')
    codex = run('엔진 — pane 기록 codex', ['idle'], label='🤖 fe · test', pane_engine='codex', env_engine='claude')
    check('pane 기록이 먼저 — 🧠 codex · 브랜치 뒤', ' · 🌿 ' in line(codex) and ' · 🧠 codex · ' in line(codex))
    by_env = run('엔진 — ATHENA_ENGINE 만', ['idle'], label='🤖 fe · test', env_engine='claude')
    check('pane 기록이 없으면 ATHENA_ENGINE — 🧠 claude', ' · 🧠 claude · ' in line(by_env))
    unknown = run('엔진 — 모름', ['idle'], label='🤖 fe · test', env_engine='gemini')
    check('모르는 엔진 · 없음 → 엔진을 적지 않는다', '🧠' not in line(unknown) and '🧠' not in line(outside))

sys.exit(int(failed))
PY
