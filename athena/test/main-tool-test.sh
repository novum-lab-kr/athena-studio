#!/usr/bin/env bash
# 공용 주 도구 판정(scripts/lib/main-tool.mjs) — 가짜 CLI만 사용, 인증 출력 폐기.
set -euo pipefail
cd "$(dirname "$0")/.."
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { authenticated, readMainTool, writeMainTool, toolDecision } from './scripts/lib/main-tool.mjs'
const root = mkdtempSync(join(tmpdir(), 'athena-main-tool-'))
try {
  for (const available of [[], ['claude'], ['codex'], ['claude', 'codex']]) {
    const decision = toolDecision(available)
    assert.equal(decision.choose, available.length === 2)
    assert.equal(decision.main, available.length === 1 ? available[0] : null)
  }
  for (const main of ['claude', 'codex']) {
    writeMainTool(root, main)
    assert.equal(readMainTool(root), main)
    const d = toolDecision(['claude', 'codex'], readMainTool(root))
    assert.equal(d.main, main)
    assert.notEqual(d.secondary, main)
    for (const status of [0, 1]) {
      const file = join(root, main)
      writeFileSync(file, `#!/bin/sh\necho SECRET\necho SECRET >&2\nexit ${status}\n`, { mode: 0o755 })
      assert.equal(await authenticated(file, main, process.env), status === 0)
    }
  }
  assert.equal(await authenticated(join(root, 'absent'), 'codex', process.env), false)
  console.log('✅ 주 도구 공용 판정 · 기록 · 인증 출력 폐기 통과')
} finally { rmSync(root, { recursive: true, force: true }) }
JS

# 주 도구 기록 훅(setup-check.py) — Studio pane 안의 아테나 세션만 기억을 바꾼다(바깥 터미널 · headless claude · 이번만 대체한 실행은 안 바꾼다)
python3 - <<'PY'
import json, os, pathlib, shutil, subprocess, tempfile
src = pathlib.Path.cwd()
body = pathlib.Path(tempfile.mkdtemp(prefix='athena-setup-check-')).resolve()
try:
    shutil.copytree(src / 'scripts/lib', body / 'scripts/lib', ignore=shutil.ignore_patterns('__pycache__'))
    (body / 'scripts/hooks').mkdir(parents=True)
    shutil.copyfile(src / 'scripts/hooks/setup-check.py', body / 'scripts/hooks/setup-check.py')
    record = body / '.athena-main-tool.json'
    base = {key: value for key, value in os.environ.items() if not key.startswith(('ATHENA_', 'CLAUDE_CODE_'))}
    pane = {'ATHENA_SCREEN': 'studio', 'ATHENA_STUDIO': '1', 'ATHENA_STUDIO_PANE_ID': 'p9'}
    def run(tool, extra):
        record.write_text(json.dumps({'main': 'claude'}) + '\n')
        subprocess.run(['python3', str(body / 'scripts/hooks/setup-check.py'), '--tool', tool], input=json.dumps({'cwd': str(body), 'source': 'startup'}),
                       text=True, capture_output=True, env={**base, **extra}, timeout=30)
        return json.loads(record.read_text())['main']
    assert run('codex', {}) == 'claude', '바깥 터미널은 기억을 바꾸지 않는다'
    assert run('codex', pane) == 'codex', 'Studio pane 의 아테나 세션은 기억한다'
    assert run('codex', {**pane, 'ATHENA_MAIN_TOOL_KEEP': '1'}) == 'claude', '이번만 대체한 실행은 기억을 두지 않는다'
    # headless claude — 기록을 codex 로 둔 채 claude 훅이 돌아도 바뀌지 않는다
    record.write_text(json.dumps({'main': 'codex'}) + '\n')
    subprocess.run(['python3', str(body / 'scripts/hooks/setup-check.py'), '--tool', 'claude'], input=json.dumps({'cwd': str(body), 'source': 'startup'}),
                   text=True, capture_output=True, env={**base, **pane, 'CLAUDE_CODE_ENTRYPOINT': 'sdk-cli'}, timeout=30)
    assert json.loads(record.read_text())['main'] == 'codex', 'headless claude 는 기억을 바꾸지 않는다'
    print('✅ 주 도구 기록 훅 — Studio pane 아테나 세션만 통과')
finally:
    shutil.rmtree(body, ignore_errors=True)
PY
