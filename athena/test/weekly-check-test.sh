#!/usr/bin/env bash
# 주간 점검 시험 — scripts/weekly-check.mjs(지난 한 주 정정 · 다시 고친 수 · 리뷰 바퀴 · 토큰 → 보고서 · 지난주 비교 · 건너뛰기 · 끄기) · 임시 옛 구조 본체 · 가짜 리드 기록 · 가짜 사건 · 가짜 대화 기록 · 몇 초
#
# 사용: test/weekly-check-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd -P)"
TMP="$(cd "$(mktemp -d)" && pwd -P)"; trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/body/pack" "$TMP/studio/bodies/b1" "$TMP/projects/lead"
printf '{"pack":"pack"}\n' > "$TMP/body/athena.config.json"
printf '{"repos":[{"name":"web","agents":["web-fe"]}]}\n' > "$TMP/body/pack/pack.json"
env -u ATHENA_DATA_DIR -u ATHENA_STUDIO_HOME node --input-type=module - "$SRC" "$TMP" <<'JS'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const [src, tmp] = process.argv.slice(2)
const root = `${tmp}/body`
const { weeklyCheck, lastWeek, countCorrections } = await import(`${src}/scripts/weekly-check.mjs`)
let failed = 0
const check = (label, ok, detail = '') => { console.log(`${ok ? '  ✔' : '  ✖'} ${label}${ok ? '' : ` — ${JSON.stringify(detail)}`}`); if (!ok) failed = 1 }
const now = new Date('2026-12-16T09:00:00')   // 수요일 → 지난주 = 12-07(월) ~ 12-13(일)
const week = lastWeek(now)
check('기간 — 지난 완전한 한 주 · 이름은 그 월요일', week.week === '2026-12-07' && week.previousWeek === '2026-11-30'
  && week.from === new Date('2026-12-07T00:00:00').getTime() && week.to === new Date('2026-12-14T00:00:00').getTime(), week)
check('월요일 0시에도 지난주', lastWeek(new Date('2026-12-14T00:30:00')).week === '2026-12-07')
writeFileSync(`${root}/.lead-log.md`, [
  '- 2026-12-06 23:59 <p1·aaaa> [정정] 기간 전',
  '- 2026-12-07 00:00 <p1·aaaa> [정정] 첫날 0시',
  '- 2026-12-10 10:00 [정정] 창 표시 없는 줄',
  '- 2026-12-11 10:00 <p1·aaaa> [사실] 정정 아님',
  '- 2026-12-13 23:59 <p1·aaaa> [정정] 마지막 날',
  '- 2026-12-14 00:00 <p1·aaaa> [정정] 이번 주',
].join('\n') + '\n')
check('countCorrections — 기간 안 [정정] 줄만', countCorrections(readFileSync(`${root}/.lead-log.md`, 'utf8').split('\n'), week.from, week.to) === 3)
const at = (text) => new Date(text).toISOString()
writeFileSync(`${root}/.events.jsonl`, [
  { type: 'auto.fix', plan: 'plans/task/a.md', at: at('2026-12-08T10:00:00') },
  { type: 'auto.fix', plan: 'plans/task/a.md', at: at('2026-12-09T10:00:00') },
  { type: 'auto.fix', plan: 'plans/task/b.md', at: at('2026-12-01T10:00:00') },
  { type: 'auto.merge', plan: 'plans/task/a.md', ok: true, at: at('2026-12-10T10:00:00') },
].map((event) => JSON.stringify({ v: 1, ...event })).join('\n') + '\n')
const body = `${tmp}/studio/bodies/b1`
const usage = { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 900, output_tokens: 10 }
writeFileSync(`${tmp}/projects/lead/s1.jsonl`, [
  { type: 'assistant', cwd: body, timestamp: at('2026-12-09T12:00:00'), message: { id: 'm1', role: 'assistant', usage, content: [{ type: 'text', text: '비밀 본문 SECRET-TEXT' }] } },
  { type: 'assistant', cwd: body, timestamp: at('2026-12-01T12:00:00'), message: { id: 'm0', role: 'assistant', usage: { ...usage, cache_read_input_tokens: 99000 }, content: [] } },
].map((row) => JSON.stringify(row)).join('\n') + '\n')
mkdirSync(`${root}/weekly-check`, { recursive: true })
writeFileSync(`${root}/weekly-check/2026-11-30.json`, JSON.stringify({ corrections: { total: 10, perDay: 1.4 }, work: { done: 1, autoFixes: 5, autoMerges: 1, fixRate: 5, reviewRounds: 3 }, tokens: { lead: { turns: 1, contextPerTurn: 5000, costShare: 50, bigReads: 2 } } }))
const options = { root, now, projectsDir: `${tmp}/projects`, studioDir: `${tmp}/studio` }
const first = await weeklyCheck(options)
const file = `${root}/weekly-check/2026-12-07.md`
check('보고서 md · json 을 그 월요일 이름으로', first.file === file && existsSync(file) && existsSync(`${root}/weekly-check/2026-12-07.json`), first)
const report = JSON.parse(readFileSync(`${root}/weekly-check/2026-12-07.json`, 'utf8'))
check('정정 3건 · 하루 0.4', report.corrections.total === 3 && report.corrections.perDay === 0.4, report.corrections)
check('다시 고친 수 · 머지는 기간 안 것만(지표 탭과 같은 셈)', report.work.autoFixes === 2 && report.work.autoMerges === 1 && report.work.fixRate === 2, report.work)
check('토큰 — 기간 안 아테나 턴만 · 턴당 문맥', report.tokens?.lead?.turns === 1 && report.tokens.lead.contextPerTurn === 1000, report.tokens)
const text = readFileSync(file, 'utf8')
check('지난주와 비교 글', text.includes('3건 (지난주 10건) · 하루 0.4건 (지난주 1.4건)') && text.includes('(지난주 5)') && text.includes('1,000 (지난주 5,000)'), text)
check('대화 본문을 싣지 않음', !text.includes('SECRET-TEXT') && !readFileSync(`${root}/weekly-check/2026-12-07.json`, 'utf8').includes('SECRET-TEXT'))
const events = readFileSync(`${root}/.events.jsonl`, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((event) => event.type === 'weekly.check')
check('사건 weekly.check 한 줄', events.length === 1 && events[0].week === '2026-12-07' && events[0].corrections === 3 && events[0].leadContext === 1000, events)
const again = await weeklyCheck(options)
check('이번 주 보고서가 있으면 건너뜀', 'skipped' in again && /이미 있음/.test(again.skipped), again)
writeFileSync(`${root}/.lead-log.md`, '- 2026-12-08 10:00 [정정] 하나\n')
const forced = await weeklyCheck({ ...options, force: true })
check('--force 면 다시 씀', 'file' in forced && forced.report.corrections.total === 1, forced)
const noProjects = await weeklyCheck({ ...options, force: true, projectsDir: `${tmp}/없는-폴더` })
check('대화 기록 폴더가 없어도 보고서(토큰 0)', 'file' in noProjects && noProjects.report.tokens?.lead?.turns === 0, noProjects)
const countWeekly = () => readFileSync(`${root}/.events.jsonl`, 'utf8').split('\n').filter((line) => line.includes('"weekly.check"')).length
rmSync(`${root}/weekly-check/2026-12-07.md`)
const beforeRace = countWeekly()
const race = await Promise.all([weeklyCheck(options), weeklyCheck(options)])
check('겹쳐 돌면 하나만 쓰고 사건도 한 줄', race.filter((result) => 'file' in result).length === 1 && countWeekly() === beforeRace + 1, race)
rmSync(`${root}/weekly-check/2026-12-07.md`)
rmSync(`${root}/.lead-log.md`)
mkdirSync(`${root}/.lead-log.md`)
const unreadable = await weeklyCheck(options)
check('리드 기록을 못 읽으면(없음이 아닌 오류) 0건으로 쓰지 않고 미룸', 'skipped' in unreadable && /리드 기록을 읽지 못해/.test(unreadable.skipped) && !existsSync(`${root}/weekly-check/2026-12-07.md`), unreadable)
rmSync(`${root}/.lead-log.md`, { recursive: true })
const missing = await weeklyCheck(options)
check('리드 기록이 없으면 정정 0건으로 씀', 'file' in missing && missing.report.corrections.total === 0, missing)
writeFileSync(`${root}/pack/pack.json`, '{"repos":[],"weeklyCheck":false}\n')
const off = await weeklyCheck({ ...options, force: true })
check('팩 weeklyCheck: false 면 끔', 'skipped' in off && /꺼짐/.test(off.skipped), off)
const server = readFileSync(`${src}/scripts/board/server.mjs`, 'utf8')
check('현황판 한 시간 타이머가 띄움', /spawn\(process\.execPath, \[join\(ROOT, 'scripts\/weekly-check\.mjs'\)\]/.test(server))
process.exit(failed)
JS
status=$?
[ $status -eq 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit $status
