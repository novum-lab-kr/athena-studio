#!/usr/bin/env bash
# 긴 Bash 출력 줄이기 훅 시험 — scripts/hooks/bash-output-trim.py 에 훅 입력만 넣어 본다 · 몇 초 · 진짜 claude 를 부르지 않는다
#
# 사용: test/bash-trim-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

python3 - "$SRC/scripts/hooks/bash-output-trim.py" "$TMP" <<'PY'
import json, os, pathlib, stat, subprocess, sys
hook, tmp = sys.argv[1], pathlib.Path(sys.argv[2])
fail = 0
def check(label, ok, detail=""):
    global fail
    print(("  ✔ " if ok else "  ✖ ") + label + ("" if ok else f" — {str(detail)[:400]}"))
    fail |= 0 if ok else 1
transcript = tmp / "session-1.jsonl"; transcript.write_text("{}\n")
folder = tmp / "session-1/tool-results"
calls = 0
SLOW = 20  # 훅 한 번의 제한(초) — 보통 1초 안이다. 넘으면 느려진 것이다
def run(stdout, command="npm run build", agent="fe", mode=None, stderr="", raw=None, transcript_path=transcript, tool_use_id=None, **extra):
    """(종료 코드, 바뀐 tool_response 또는 None, 도구 호출 id)"""
    global calls
    calls += 1
    tool_use_id = tool_use_id or f"toolu_{calls}"
    env = {key: value for key, value in os.environ.items() if key not in ("ATHENA_AGENT", "ATHENA_BASH_TRIM")}
    if agent: env["ATHENA_AGENT"] = agent
    if mode: env["ATHENA_BASH_TRIM"] = mode
    response = {"stdout": stdout, "stderr": stderr, "interrupted": False, "isImage": False, **extra}
    payload = {"hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_use_id": tool_use_id, "transcript_path": str(transcript_path),
               "tool_input": {"command": command}, "tool_response": response}
    try:
        result = subprocess.run(["python3", hook], input=raw if raw is not None else json.dumps(payload), text=True, capture_output=True, env=env, timeout=SLOW)
    except subprocess.TimeoutExpired:
        return None, None, tool_use_id
    text = result.stdout.strip()
    return result.returncode, (json.loads(text)["hookSpecificOutput"]["updatedToolOutput"] if text else None), tool_use_id
def mode_of(path): return stat.S_IMODE(os.stat(path).st_mode)

lines = [f"line {number} " + "x" * 30 for number in range(1, 401)]
lines[199] = "AssertionError: 값이 다름"
lines[209] = "tests 12 · 0 failed"
long = "\n".join(lines)

code, out, call = run(long)
saved = folder / f"athena-{call}.txt"
check("긴 출력 — 줄인 글로 바꾼다(종료 0)", code == 0 and out is not None and len(out["stdout"]) < 5500, (code, out and len(out["stdout"])))
shown = out["stdout"] if out else ""
check("긴 출력 — 앞 · 뒤 줄이 남는다", "line 1 x" in shown and shown.endswith(lines[-1]), shown[-100:])
check("긴 출력 — 가운데 오류 줄이 줄 번호와 함께 남는다", "200: AssertionError: 값이 다름" in shown, shown)
check("긴 출력 — '0 failed' 는 오류로 건지지 않는다", "210:" not in shown)
stopped = list(lines); stopped[199] = "fatal: build stopped (0 errors reported by compiler)"
out = run("\n".join(stopped))[1]
check("긴 출력 — '0 errors' 가 같이 있어도 중단 사유 줄은 남는다", out and f"200: {stopped[199]}" in out["stdout"])
check("긴 출력 — 가운데는 빠지고 전문 경로가 있다", "line 150 " not in shown and str(saved) in shown)
check("전문 파일 — 원문 그대로 · 0600 · 폴더 0700", saved.is_file() and saved.read_text() == long and mode_of(saved) == 0o600 and mode_of(folder) == 0o700)
check("다른 칸(interrupted · isImage)은 그대로", out and out["interrupted"] is False and out["isImage"] is False)

check("8,000자까지는 그대로", run("y" * 8000)[1] is None)
check("8,001자부터 줄인다 — 한 줄짜리도", (run("y" * 8001)[1] or {}).get("stdout", "").count("y") < 4000 and run("y" * 8001)[1] is not None)
_, out, call = run("a" * 5000, stderr="b" * 4000 + "\nfatal: 끝")
check("stderr 도 합쳐 세고 전문에 남긴다", out and out["stderr"] == "" and "fatal: 끝" in out["stdout"] and "b" * 4000 in (folder / f"athena-{call}.txt").read_text())
many = "\n".join(["z" * 60] * 60 + [f"Error: 값 {number} " + "w" * 400 for number in range(40)] + ["z" * 60] * 60)
out = run(many)[1]
check("오류 줄이 많아도 전체 글자가 묶인다", out and len(out["stdout"]) < 5500 and "오류 줄이 더 있다" in out["stdout"], out and len(out["stdout"]))

# Claude Code 가 먼저 남긴 전문(3만 자 넘는 출력) — stdout 은 앞부분만 온다
persisted = folder / "abc123.txt"; persisted.write_text(long * 5); os.chmod(persisted, 0o644)
_, out, call = run((long * 5)[:30000], persistedOutputPath=str(persisted), persistedOutputSize=len(long) * 5)
check("이미 남긴 전문 — 그 파일의 뒤까지 싣고 persisted 칸을 뺀다", out and out["stdout"].endswith(lines[-1]) and str(persisted) in out["stdout"] and not any(key.startswith("persisted") for key in out))
check("이미 남긴 전문 — 0600 으로 좁히고 새 파일은 만들지 않는다", mode_of(persisted) == 0o600 and not (folder / f"athena-{call}.txt").exists())
os.chmod(persisted, 0o644)
check("이미 남긴 전문 — 줄이지 않는 명령이어도 권한은 좁힌다", run("x" * 30000, command="cat docs/gotchas.md", persistedOutputPath=str(persisted))[1] is None and mode_of(persisted) == 0o600)
outside = tmp / "outside.txt"; outside.write_text(long); os.chmod(outside, 0o644)
link = folder / "link.txt"; link.symlink_to(outside)
check("대화 폴더 밖 · 링크인 전문은 건드리지 않는다", run("x" * 30000, persistedOutputPath=str(outside))[1] is None
      and run("x" * 30000, persistedOutputPath=str(link))[1] is None and mode_of(outside) == 0o644)

for command in ("cat docs/knowledge/app/gotchas.md", "cat docs/knowledge/app/gotchas/screen.md", "cat judgment.md", "cat AGENTS.md", "cat /b/plans/task/20261217-작업.md",
                "cat issues/20261217-a.md", "scripts/verify/reuse.sh app", "/b/scripts/commit.sh --plan x", "bash scripts/ship.sh", f"cat {saved}",
                'cat "$ATHENA_PLAN"', "sed -n '1,200p' ${ATHENA_PLAN}"):
    check(f"그대로 둔다 — {command[:50]}", run(long, command=command)[1] is None)
for command in ("cat src/plans.ts", "git commit-tree x", "cat src/gotchas.ts", "git diff", "cat $ATHENA_PLANNER", "rg -n TODO src"):
    check(f"줄인다 — {command}", run(long, command=command)[1] is not None)
for agent in ("reviewer", "security-reviewer"):
    for command in ("cd /w && git -C /w diff main", "git show HEAD", "git log -p -3", "gh pr diff 12", "cat src/main.mts", "sed -n '1,400p' src/main.mts",
                    "rg -n -C 20 'TODO' src", "grep -n -C 20 'TODO' src/main.mts"):
        check(f"{agent} — 코드 읽기는 그대로 · {command}", run(long, command=command, agent=agent)[1] is None)
    check(f"{agent} — 다른 명령은 줄인다", run(long, command="npm test", agent=agent)[1] is not None)

# 시험 실패 — 파이프(npm test | tee)로 종료 0 이 되어 훅까지 온 실패 원문은 줄이지 않는다
for mark in ("FAIL src/a.test.ts", "  \x1b[31mFAIL\x1b[0m src/a.test.ts", "--- FAIL: TestA", "not ok 3 - 값", "✖ 값이 다름", "ℹ fail 3", "# fail 3", "Tests: 2 failed, 10 passed", "\x1b[31m1 failed\x1b[0m", "test result: FAILED. 1 passed", "** TEST FAILED **", "FAILED (errors=1)", "FAILED (failures=2, skipped=1)", "통과 3 · 실패 2 · 1s"):
    rows = list(lines); rows[199:201] = [mark, "Expected: 1\nReceived: 2"]
    check(f"시험 실패 원문 그대로 — {mark!r}", run("\n".join(rows), command="npm test 2>&1 | tee log")[1] is None)
for mark in ("ℹ fail 0", "Tests: 0 failed, 10 passed", "통과 3 · 실패 0 · 1s", "ok 3 - 값", "Failures: 0"):
    rows = list(lines); rows[199] = mark
    check(f"통과한 시험은 줄인다 — {mark}", run("\n".join(rows), command="npm test 2>&1 | tee log")[1] is not None)
failed = folder / "failed.txt"; failed.write_text(long * 5 + "\nℹ fail 3\n" + "\n".join(["끝 줄 " + "v" * 40] * 150)); os.chmod(failed, 0o644)
out = run("x" * 30000, command="npm test | tee log", persistedOutputPath=str(failed))[1]
check("3만 자 넘는 시험 실패 — 앞 · 뒤를 7,500자쯤씩 싣는다", out and 13000 < len(out["stdout"]) < 23000 and "ℹ fail 3" in out["stdout"] and str(failed) in out["stdout"], out and len(out["stdout"]))

# 실패 상세가 가운데(앞 · 뒤 1만 자 밖)에 있을 때 — 그대로 돌려주면 Claude Code 는 앞 2KB 만 싣는다(2026-12-17 실측)
def middle(*blocks, gap=250):
    rows = ["v" * 60] * 300
    for block in blocks: rows += [*block, *["v" * 60] * gap]
    return "\n".join(rows + ["w" * 60] * 300)
def run_saved(name, text):
    path = folder / name; path.write_text(text); os.chmod(path, 0o644)
    return (run(text[:30000], command="npm test 2>&1 | tee log", persistedOutputPath=str(path))[1] or {}).get("stdout", ""), path
shown, path = run_saved("middle.txt", middle(["FAIL src/a.test.ts", "  ● 합계", "", "    Expected: 1", "    Received: 2"]))
check("가운데 시험 실패 — FAIL 과 Expected · Received 가 줄 번호와 함께 남는다", all(row in shown for row in ("301: FAIL src/a.test.ts", "304:     Expected: 1", "305:     Received: 2")), len(shown))
check("가운데 시험 실패 — 전문은 0600", mode_of(path) == 0o600)
shown, _ = run_saved("unittest.txt", middle(["ERROR: test_a (a.A)", "Traceback (most recent call last):", "KeyError: 'b'"]) + "\nFAILED (errors=1)")
check("가운데 unittest 예외 — traceback 이 남는다", "301: ERROR: test_a" in shown and "303: KeyError: 'b'" in shown, len(shown))
shown, _ = run_saved("many.txt", middle(*[[f"FAIL src/{number}.test.ts", "Expected: " + "e" * 3000, "Received: 2"] for number in range(60)], gap=30))
listed = sum(f": FAIL src/{number}.test.ts" in shown.split("생략한 곳의 오류로")[0] for number in range(60))
check("가운데 시험 실패가 많으면 — 전체 글자를 묶고 못 실은 수 · 전문 경로를 적는다", 0 < listed < 60 and f"실패 줄 {60 - listed}개와 주변을 더 싣지 못했다 — 전문: {folder}" in shown and len(shown) < 22500, (listed, len(shown)))
shown, _ = run_saved("near.txt", middle(["FAIL src/a.test.ts", "Expected: 1", "FAIL src/b.test.ts", "Expected: 2"]))
check("가까운 시험 실패는 한 덩어리로 — 같은 줄을 두 번 싣지 않는다", shown.count("302: Expected: 1") == 1 and shown.count("304: Expected: 2") == 1 and "\n…\n" not in shown)
# pytest -rA — FAILURES 절 뒤로 통과 사례(PASSES · 요약)가 길게 이어진다. 절 제목 · 줄 모양은 pytest 8 실제 출력대로
def pytest_output(diagnosis, title="FAILURES", color=False):
    paint = (lambda row: f"\x1b[1m\x1b[31m{row}\x1b[0m") if color else (lambda row: row)
    passed = [f"test_a.py::test_ok[{number}] PASSED" + " " * 30 for number in range(400)]
    return "\n".join(["=" * 29 + " test session starts " + "=" * 30, *passed, "=" * 35 + f" {title} " + "=" * 35, "_" * 34 + " test_bad " + "_" * 34, "",
                      "    def test_bad():", ">       assert 1 == 2", *map(paint, diagnosis), "", "test_a.py:5: AssertionError",
                      paint("=" * 36 + " PASSES " + "=" * 36), *["_" * 34 + " test_ok " + "_" * 35, "E   통과 사례의 출력"] * 400,
                      "=" * 27 + " short test summary info " + "=" * 28, *[f"PASSED {row}" for row in passed], "=" * 24 + " 1 failed, 400 passed in 0.41s " + "=" * 25])
for title, color in (("FAILURES", False), ("FAILURES", True), ("ERRORS", False)):
    shown, _ = run_saved(f"pytest-{title}-{color}.txt", pytest_output(["E       assert 1 == 2", "E        +  where 1 = len([0])"], title, color))
    check(f"가운데 pytest 진단 — assertion 과 주변이 남는다 · {title} · 색 {color}", all(row in shown for row in (">       assert 1 == 2", "E       assert 1 == 2", "E        +  where 1 = len([0])", "test_a.py:5: AssertionError")) and len(shown) < 22500, len(shown))
    check(f"가운데 pytest 진단 — 절 밖의 E 줄은 실패로 세지 않는다 · {title} · 색 {color}", "더 싣지 못했다" not in shown, shown[7500:13000])
rows = ["v" * 60] * 1200; rows[120:123] = ["FAIL src/a.test.ts", "Expected: 1", "Received: 2"]
for shift in (1, 2):  # FAIL 은 앞부분에 · 상세는 생략한 곳에 걸치게
    cut = list(rows); cut[120:123] = ["v" * 60] * 3; cut[123 - shift:126 - shift] = ["FAIL src/a.test.ts", "Expected: 1", "Received: 2"]
    shown, _ = run_saved(f"cut{shift}.txt", "\n".join(cut))
    check(f"FAIL 줄이 앞부분 끝에 걸쳐도 상세가 남는다 — {shift}", all(row in shown for row in ("FAIL src/a.test.ts", "Expected: 1", "Received: 2")))

# 긴 한 줄에서 느려지지 않는다 — 줄바꿈 없는 8만 자가 \\w+Error 로 45초 걸렸다
for label, row in (("글자", "a" * 400_000), ("숫자", "1" * 400_000), ("공백", " " * 400_000), ("빈 줄", "\n" * 400_000)):
    check(f"40만 자 긴 {label} — {SLOW}초 안에 줄인다", run(row)[1] is not None)
for label, row in (("글자", "a" * 400_000), ("숫자", "1" * 400_000), ("공백", " " * 400_000), ("빈 줄", "\n" * 400_000), ("색 코드", "\x1b[3" * 100_000), ("실패 줄", "FAIL a\n" * 60_000)):
    shown, _ = run_saved(f"slow-{label}.txt", "v\n" * 9000 + "FAIL a\n" + row + "\nFAIL b\n" + "v\n" * 9000)
    check(f"시험 실패 + 40만 자 긴 {label} — {SLOW}초 안에 줄이고 글자를 묶는다", 0 < len(shown) < 22500 and "FAIL a" in shown, len(shown))

check("아테나 본체 세션(ATHENA_AGENT 없음) — 안 한다", run(long, agent=None)[1] is None)
check("ATHENA_BASH_TRIM=off — 안 한다", run(long, mode="off")[1] is None)
check("그림 출력 — 안 한다", run(long, isImage=True)[1] is None)
check("대화 기록 자리를 모르면 — 안 한다", run(long, transcript_path="")[1] is None)
check("전문을 못 남기면 — 안 한다", run(long, tool_use_id="../../etc")[1] is None and run(long, tool_use_id="toolu_1")[1] is None)
code, out, _ = run("", raw="깨진 입력")
check("깨진 입력 — 조용히 종료 0", code == 0 and out is None)
sys.exit(fail)
PY
