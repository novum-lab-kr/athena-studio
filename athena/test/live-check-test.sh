#!/usr/bin/env bash
# 운영 확인 관문 시험 — scripts/lib/live-check.mjs(서버 · 데이터 계획서 판정 · Live check 줄) · local-finish.mjs holdReason 연결 · 몇 초
#
# 사용: test/live-check-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd -P)"
node --input-type=module - "$SRC" <<'JS'
const src = process.argv[2]
const { liveAgents, liveAgentsOf, liveCheckLine, liveCheckReason, checkpointText, isDone, doneWriteReason } = await import(`${src}/scripts/lib/live-check.mjs`)
const { holdReason, holdWithConfig } = await import(`${src}/scripts/local-finish.mjs`)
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
check('줄 읽기 — 백틱 걷기', liveCheckLine('## Checkpoint\n- Live check: 전 `a` · 후 `b`')?.before === 'a')
check('끄기 liveCheck.off', liveCheckReason(plan('- Agent: api'), { ...config, liveCheck: { off: true } }) === '')
check('설정 없음 → 막지 않음', liveCheckReason(plan('- Agent: api'), undefined) === '' && liveCheckReason(plan('- Agent: x-be'), undefined) === '')
check('local-finish holdReason — 서버 계획서 줄 없음 → 보류', holdReason(plan('- Agent: api', '### Progress\n- [x] 끝\n'), config).includes('Live check'))
check('local-finish holdReason — 설정 없으면 예전대로', holdReason(plan('- Agent: api', '### Progress\n- [x] 끝\n')) === '')
check('local-finish — 팩 설정을 못 읽으면 보류', holdWithConfig(plan('- Agent: web-fe', '### Progress\n- [x] 끝\n'), () => { throw new Error('깨진 JSON') }).includes('팩 설정'))
check('local-finish — 설정을 읽으면 holdReason 그대로', holdWithConfig(plan('- Agent: api', '### Progress\n- [x] 끝\n'), () => config).includes('Live check'))
check('be 레포의 apps[].agent · packagesAgent 도 대상', ['orders-api', 'orders-core', 'orders'].every((name) => liveAgents({ repos: [{ name: 'orders', layer: 'be', agents: ['orders'], apps: { api: { agent: 'orders-api' } }, packagesAgent: 'orders-core' }] }).has(name)))
check('Checkpoint 밖 · 코드 블록 안 Live check 줄은 근거 아님', liveCheckReason(`# 계획\n## 완료 조건\n- Live check: 전 503 · 후 200\n\n## Checkpoint\n- Agent: api\n\`\`\`\n- Live check: 전 503 · 후 200\n\`\`\`\n## 지시\n- Live check: 전 1 · 후 2\n`, config).includes('Live check 줄이 없다'))
for (const [name, before] of [
  ['번호 항목 · 네 칸 열고 세 칸 닫음', '1. 확인 절차\n    ```sh\n    ls\n   ```\n'],
  ['두 자리 번호 · 다음 문단', '10. 설명\n\n    ```sh\n    ls\n    ```\n'],
  ['두 자리 번호 안 겹목록 · 안 닫음', '10. 설명\n    - ```sh\n      ls\n'],
  ['글머리에서 염', '- ```sh\n  ls\n  ```\n'],
]) {
  // 판정 이유가 아니라 뽑은 줄을 본다 — Checkpoint 를 통째로 놓치면 Agent 줄도 사라져 이유가 똑같이 빈다
  const found = checkpointText(`# 계획\n${before}\n## Checkpoint\n- Agent: api\n- Live check: 전 503 · 후 200\n## 지시\n`)
  check(`목록 안 울타리 뒤 실제 Checkpoint 를 읽음 — ${name}`, found === '- Agent: api\n- Live check: 전 503 · 후 200', found)
}
// 문단 바로 뒤의 `2.` 는 목록이 아니다(CommonMark — 문단을 끊는 번호 목록은 1 부터) → 울타리는 맨 바깥 것이고 안의 제목 · 줄은 예시다
const quoted = '   ```md\n## Checkpoint\n- Live check: 전 0건 · 후 1건\n   ```\n'
for (const [name, before, isExample] of [
  ['문단 뒤 2.', '설명\n2. 예시\n', true],
  ['글 없는 번호 뒤 빈 줄', '1.\n\n설명\n2. 예시\n', true],
  ['문단 뒤 1.', '설명\n1. 예시\n', false],
  ['목록의 둘째 항목', '1. 설명\n2. 예시\n', false],
  ['빈 줄 뒤 2.', '설명\n\n2. 예시\n', false],
  ['주석 바로 뒤 2.', '<!-- 메모 -->\n2. 예시\n', false],
  ['여러 줄 주석 바로 뒤 2.', '<!--\n메모\n```\n-->\n2. 예시\n', false],
]) {
  const found = checkpointText(`# 계획\n${before}${quoted}`)
  check(`울타리가 속한 곳 — ${name}`, found.includes('전 0건') === !isExample, found)
}
const hidden = '<!--\n```md\n## Checkpoint\n- Live check: 전 0건 · 후 1건\n```\n## Checkpoint\n- Live check: 전 0건 · 후 1건\n-->\n'
const real = '## Checkpoint\n- Agent: api\n- Live check: 전 503 · 후 200'
check('여러 줄 주석 속 예시는 건너뛰고 뒤의 실제 Checkpoint 를 읽음', checkpointText(`# 계획\n${hidden}${real}\n## 지시\n`) === '- Agent: api\n- Live check: 전 503 · 후 200', checkpointText(`# 계획\n${hidden}${real}\n## 지시\n`))
check('실제 Checkpoint 안 주석 속 줄은 근거 아님', liveCheckReason(`# 계획\n## Checkpoint\n- Agent: api\n<!--\n- Live check: 전 503 · 후 200\n-->\n`, config).includes('Live check 줄이 없다'))
check('목록 안 울타리 속 예시 줄은 근거 아님', checkpointText('## Checkpoint\n10. 예시\n\n    ```md\n- 아님\n').includes('- 아님') && !checkpointText('## Checkpoint\n10. 예시\n\n    ```md\n    안쪽\n    ```\n').includes('안쪽'))
check('Checkpoint 안 · 코드 블록 밖 줄은 근거', liveCheckReason(`# 계획\n## Checkpoint\n- Agent: api\n\`\`\`\n예시\n\`\`\`\n- Live check: 전 503 · 후 200\n## 지시\n`, config) === '')
check('실제 Checkpoint 앞 코드 블록 속 예시 제목 · 줄은 Checkpoint 가 아님(펜스 길이 4 · 안에 ``` 든 예시)', liveCheckReason(`# 계획\n## 완료 조건\n\`\`\`\`md\n## Checkpoint\n\`\`\`\n- Live check: 전 503 · 후 200\n\`\`\`\n- Live check: 전 503 · 후 200\n\`\`\`\`\n\n## Checkpoint\n- Agent: api\n## 지시\n`, config).includes('Live check 줄이 없다'))
check('실제 Checkpoint 안 코드 블록 속 "## 응답" 은 절 끝이 아님 → 뒤 줄이 근거', liveCheckReason(`# 계획\n## Checkpoint\n- Agent: api\n~~~http\n## 응답\n200\n~~~\n- Live check: 전 503 · 후 200\n## 지시\n`, config) === '')
check('네 칸 들여쓴 ``` 예시는 펜스가 아님 → 뒤 줄이 근거 · 세 칸은 펜스', liveCheckReason(`# 계획\n## 지시\n    \`\`\`\n\n## Checkpoint\n- Agent: api\n- Live check: 전 503 · 후 200\n`, config) === '' && liveCheckReason(`# 계획\n## Checkpoint\n- Agent: api\n\n목록 밖 글\n   \`\`\`\n- Live check: 전 503 · 후 200\n   \`\`\`\n`, config).includes('Live check 줄이 없다'))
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
