#!/usr/bin/env bash
# 최근 정정 시험 — scripts/recent-corrections.mjs(리드 기록 [정정] 줄 → 지시문 절 · 학습 후보 · [학습] 에서 빠지면 빼기) · 임시 옛 구조 본체 · 몇 초
#
# 사용: test/recent-corrections-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd -P)"
TMP="$(cd "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/body/pack" "$TMP/body/issues"
printf '{"pack":"pack"}\n' > "$TMP/body/athena.config.json"
printf '{"repos":[{"name":"naru-app","agents":["naru-app"],"aliases":["나루"]},{"name":"web","agents":["web-fe"]}]}\n' > "$TMP/body/pack/pack.json"
env -u ATHENA_DATA_DIR node --input-type=module - "$SRC" "$TMP/body" <<'JS'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const [src, root] = process.argv.slice(2)
const { recentCorrections, pickCorrections, namesOf, nameMatcher, recordOf } = await import(`${src}/scripts/recent-corrections.mjs`)
let failed = 0
const check = (label, ok, detail = '') => { console.log(`${ok ? '  ✔' : '  ✖'} ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`); if (!ok) failed = 1 }
const now = new Date('2026-12-14T12:00:00')
writeFileSync(`${root}/.lead-log.md`, [
  '- 2026-10-01 10:00 <p1·aaaa> [정정] 나루 홈 옛 정정(30일 넘음)',
  '- 2026-12-01 10:00 <p1·aaaa> [사실] 나루 홈 사실 줄(정정 아님)',
  '- 2026-12-02 10:00 <p1·aaaa> [정정] web 버튼 문구는 짧게',
  ...[3, 4, 5, 6, 7, 8].map((day) => `- 2026-12-0${day} 10:00 <p1·aaaa> [정정] 나루 홈 ${day}번째 정정`),
  '- 2026-12-09 10:00 [정정] naru-app-old 은 다른 이름',
].join('\n') + '\n')
const config = JSON.parse(readFileSync(`${root}/pack/pack.json`, 'utf8'))
check('이름 — 에이전트 · 레포 · aliases', namesOf(config, 'naru-app').names.join() === 'naru-app,나루')
const text = recentCorrections({ root, agent: 'naru-app', now })
const lines = text.split('\n').filter((line) => line.startsWith('  - '))
check('최근 5개만 · 새것이 뒤', lines.length === 5 && lines[0].includes('4번째') && lines[4].includes('8번째'), lines)
check('30일 넘은 줄 · 다른 종류 · 다른 레포 · 이름 일부 빠짐', !/옛 정정|사실 줄|web 버튼|naru-app-old/.test(text), text)
const issues = readdirSync(`${root}/issues`)
check('학습 후보 5개(signal: correction · target 레포 gotchas)', issues.length === 5 && issues.every((name) => /^2026120\d-naru-app-learn-correction-[0-9a-f]{10}\.md$/.test(name))
  && readFileSync(`${root}/issues/${issues[0]}`, 'utf8').includes('signal: correction') && readFileSync(`${root}/issues/${issues[0]}`, 'utf8').includes('target: docs/knowledge/naru-app/gotchas.md#학습'), issues)
recentCorrections({ root, agent: 'naru-app', now })
check('다시 불러도 후보가 늘지 않음', readdirSync(`${root}/issues`).length === 5)
const sentence = readFileSync(`${root}/issues/${issues[0]}`, 'utf8').split('## 지식 베이스에 넣을 문장\n')[1]?.split('\n## ')[0].trim() ?? ''
check('넣을 문장 절에는 사용자 말만(안내 괄호 글 없음 — [넣기] 가 그대로 옮긴다)', sentence !== '' && !sentence.includes('다듬는다') && !sentence.startsWith('('), sentence)
const dropped = issues.find((name) => readFileSync(`${root}/issues/${name}`, 'utf8').includes('8번째'))
rmSync(`${root}/issues/${dropped}`)
const after = recentCorrections({ root, agent: 'naru-app', now })
check('[학습] 에서 빠진(지운 · 넣은) 줄은 지시문에서도 빠짐', !after.includes('8번째') && after.includes('7번째'), after)
check('다른 에이전트 — 자기 레포 줄만', recentCorrections({ root, agent: 'web-fe', now, learn: false }).includes('web 버튼'))
check('정정 없는 에이전트 → 빈 글', recentCorrections({ root, agent: 'nobody', now }) === '')
check('pickCorrections — 이름 없으면 빈 목록', pickCorrections(['- 2026-12-08 10:00 [정정] 아무거나'], [], { days: 30, max: 5, now, dropped: () => false }).length === 0)
const match = nameMatcher(['나루'])
check('한글 경계 — 미나루 · 나루터 아님 · 나루가 · 나루의 · (나루) 는 맞음', !match.test('미나루 앱의 홈') && !match.test('나루터 화면') && match.test('나루가 느리다') && match.test('나루의 홈') && match.test('(나루) 홈'))
const pick = (line) => pickCorrections([line], ['나루'], { days: 30, max: 5, now, dropped: () => false }).length
check('30일은 시각까지 — 11-14 00:01 빠짐 · 11-14 12:01 들어감 · 미래 줄 빠짐', pick('- 2026-11-14 00:01 [정정] 나루 a') === 0 && pick('- 2026-11-14 12:01 [정정] 나루 a') === 1 && pick('- 2026-12-15 09:00 [정정] 나루 a') === 0)
writeFileSync(`${root}/.lead-log.md`, '- 2026-12-10 10:00 [정정] 나루 홈과 web 버튼 둘 다 고친다\n')
recentCorrections({ root, agent: 'naru-app', now })
recentCorrections({ root, agent: 'web-fe', now })
const both = readdirSync(`${root}/issues`).filter((name) => name.startsWith('20261210-'))
check('두 레포가 든 한 줄 → 레포마다 후보', both.some((name) => name.includes('-naru-app-')) && both.some((name) => name.includes('-web-')), both)
const record = JSON.parse(readFileSync(`${root}/correction-learn.json`, 'utf8'))
rmSync(`${root}/issues/${both.find((name) => name.includes('-web-'))}`)
check('web 후보를 버려도 나루 지시문에는 남음 · web 에서는 빠짐', recentCorrections({ root, agent: 'naru-app', now }).includes('둘 다') && !recentCorrections({ root, agent: 'web-fe', now }).includes('둘 다'))
check('옛 키(해시만)는 파일 이름의 레포로만', recordOf({ abc: 'issues/1-web-learn-correction-abc.md' }, 'web', 'abc') !== '' && recordOf({ abc: 'issues/1-web-learn-correction-abc.md' }, 'naru-app', 'abc') === '' && Object.keys(record).every((key) => key.includes(':')))
rmSync(`${root}/.lead-log.md`)
check('리드 기록이 없으면 빈 글', recentCorrections({ root, agent: 'naru-app', now }) === '' && existsSync(`${root}/issues`))
process.exit(failed)
JS
status=$?
[ $status -eq 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit $status
