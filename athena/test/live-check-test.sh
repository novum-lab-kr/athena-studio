#!/usr/bin/env bash
# 운영 확인 관문 시험 — scripts/lib/live-check.mjs(서버 · 데이터 계획서 판정 · Live check 줄) · local-finish.mjs holdReason 연결 · 몇 초
#
# 사용: test/live-check-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd -P)"
node --input-type=module - "$SRC" <<'JS'
const src = process.argv[2]
const { liveAgents, liveAgentsOf, liveCheckLine, liveCheckReason, isDone, doneWriteReason } = await import(`${src}/scripts/lib/live-check.mjs`)
const { holdReason } = await import(`${src}/scripts/local-finish.mjs`)
let failed = 0
const check = (label, ok, detail = '') => { console.log(`${ok ? '  ✔' : '  ✖'} ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`); if (!ok) failed = 1 }
const config = {
  repos: [
    { name: 'web', agents: ['web-fe'] },
    { name: 'api', agents: ['api'], layer: 'be' },
    { name: 'shop', agents: ['shop-fe', 'shop-be'] },
  ],
  servers: [{ name: 'prod', agents: ['ops'] }],
  liveCheck: { agents: ['naru'] },
}
const agents = liveAgents(config)
check('대상 — servers · layer be · -be · liveCheck.agents', ['api', 'shop-be', 'ops', 'naru'].every((name) => agents.has(name)) && !agents.has('web-fe') && !agents.has('shop-fe'), [...agents])
const plan = (head, extra = '') => `# 계획\n\n## Checkpoint\n- Status: ready_for_review\n${head}\n${extra}`
check('Agent 줄로 판정', liveAgentsOf(plan('- Agent: web-fe · api'), config).join() === 'api')
check('Work ref 끝 (에이전트) 로 판정', liveAgentsOf(plan('- Work ref: /w · 🌿 b · pane p1 (ops)'), config).join() === 'ops')
check('작업 배분 표 첫 칸으로 판정', liveAgentsOf(`# 계획\n## 작업 배분\n| shop-be | 서버 |\n|---|---|\n## 다음\n`, config).join() === 'shop-be')
check('이름 일부만 같으면 아님(shop-be-old)', liveAgentsOf(plan('- Agent: shop-be-old'), config).length === 0)
check('프론트 계획서 → 이유 없음', liveCheckReason(plan('- Agent: web-fe'), config) === '')
const missing = liveCheckReason(plan('- Agent: api'), config)
check('서버 계획서 · 줄 없음 → 거부(푸는 법 안내)', missing.includes('Live check 줄이 없다') && missing.includes('- Live check: 전'), missing)
check('전 · 후 칸 비움(<…> 그대로) → 거부', liveCheckReason(plan('- Agent: api', '- Live check: 전 <본 것> · 후 <본 것>'), config).includes('전 칸이 비었다'))
check('후 칸 없음 → 거부', liveCheckReason(plan('- Agent: api', '- Live check: 전 /health 500'), config).includes('비었다'))
check('전 · 후 있음 → 통과', liveCheckReason(plan('- Agent: api', '- Live check: 전 `GET /v1/x` 500 · 후 200 · 항목 3개'), config) === '')
check('줄 읽기 — 백틱 걷기', liveCheckLine('- Live check: 전 `a` · 후 `b`')?.before === 'a')
check('끄기 liveCheck.off', liveCheckReason(plan('- Agent: api'), { ...config, liveCheck: { off: true } }) === '')
check('설정 없음 → 막지 않음', liveCheckReason(plan('- Agent: api'), undefined) === '' && liveCheckReason(plan('- Agent: x-be'), undefined) === '')
check('local-finish holdReason — 서버 계획서 줄 없음 → 보류', holdReason(plan('- Agent: api', '### Progress\n- [x] 끝\n'), config).includes('Live check'))
check('local-finish holdReason — 설정 없으면 예전대로', holdReason(plan('- Agent: api', '### Progress\n- [x] 끝\n')) === '')
check('줄이 여럿이면 마지막 줄 — 빈 줄 아래 새로 적음 → 통과', liveCheckReason(plan('- Agent: api', '- Live check: 전 <본 것> · 후 <본 것>\n- Live check: 전 500 · 후 200'), config) === '')
check('isDone — 첫 Status 줄의 상태', isDone('- Status: done') && !isDone('- Status: ready_for_review') && !isDone('# x'))
const open = plan('- Agent: api'), closed = open.replace('ready_for_review', 'done')
check('doneWriteReason — done 으로 바꾸는 쓰기만 막음', doneWriteReason(open, closed, config).includes('Live check') && doneWriteReason(closed, closed, config) === '' && doneWriteReason(open, open, config) === '')
const { execFileSync } = await import('node:child_process')
const { mkdtempSync, writeFileSync, mkdirSync, cpSync, rmSync } = await import('node:fs')
const root = mkdtempSync(`${(await import('node:os')).tmpdir()}/live-cli-`)
cpSync(`${src}/scripts/lib`, `${root}/scripts/lib`, { recursive: true })
mkdirSync(`${root}/testpack`)
writeFileSync(`${root}/athena.config.json`, JSON.stringify({ pack: 'testpack' }))
writeFileSync(`${root}/testpack/pack.json`, JSON.stringify({ repos: [{ name: 'api', agents: ['api'], layer: 'be' }] }))
writeFileSync(`${root}/plan.md`, open)
const cli = (input) => execFileSync('node', [`${root}/scripts/lib/live-check.mjs`, `${root}/plan.md`], { input, encoding: 'utf8' })
check('CLI — done 으로 바꿀 글 → 이유 한 줄', cli(closed).includes('Live check 줄이 없다'))
check('CLI — 이유 없으면 빈 출력', cli(open) === '' && cli(`${closed}- Live check: 전 500 · 후 200\n`) === '')
rmSync(root, { recursive: true, force: true })
process.exit(failed)
JS
status=$?
[ $status -eq 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit $status
