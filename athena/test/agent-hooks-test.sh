#!/usr/bin/env bash
# 위임 에이전트 훅 설정 시험 — delegate.sh(본체 안)와 agent-context.py(본체 밖)가 같은 훅을 만드는지(scripts/lib/agent_hooks.py 한 곳) · 몇 초
#
# 사용: test/agent-hooks-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
BODY="$TMP/body"
mkdir -p "$BODY/.claude/agents" "$BODY/.claude/rules" "$BODY/scripts/lib" "$TMP/work"
cp "$SRC/scripts/agent-context.py" "$BODY/scripts/"; cp "$SRC/scripts/lib/agent_hooks.py" "$SRC/scripts/lib/rule_docs.py" "$SRC/scripts/lib/athena_config.py" "$BODY/scripts/lib/"
printf '{"autoCompactWindow": 123}\n' > "$BODY/.claude/settings.json"
printf 'rules\n' > "$BODY/AGENTS.md"
for name in fe reviewer; do printf -- '---\nname: %s\ndescription: x\n---\nbody\n' "$name" > "$BODY/.claude/agents/$name.md"; done

python3 - "$SRC" "$BODY" "$TMP" <<'PY'
import json, os, pathlib, shutil, subprocess, sys
src, body, tmp = sys.argv[1:4]
fail = 0
def check(label, ok, detail=""):
    global fail
    print(("  ✔ " if ok else "  ✖ ") + label + ("" if ok else f" — {detail}"))
    fail |= 0 if ok else 1
def settings(mode, agent):
    out = f"{tmp}/{mode}-{agent}.json"
    if mode == "inline":
        subprocess.run(["python3", f"{src}/scripts/lib/agent_hooks.py", "inline", out, body, agent], check=True)
    else:
        subprocess.run(["python3", f"{body}/scripts/agent-context.py", agent, body, f"{tmp}/work", f"{tmp}/a.json", f"{tmp}/c.md", out], check=True)
    return json.load(open(out))
def commands(entries):
    return [hook["command"].rsplit("/", 1)[-1] for entry in entries for hook in entry["hooks"]]
for agent in ("fe", "reviewer"):
    inline, outside = settings("inline", agent), settings("context", agent)
    for event in ("PreToolUse", "Stop"):
        check(f"{agent} — {event} 훅이 두 경로에서 같다", inline["hooks"].get(event) == outside["hooks"].get(event), f"{inline['hooks'].get(event)} ≠ {outside['hooks'].get(event)}")
    check(f"{agent} — 자동 압축 시점이 두 경로에서 같다", inline.get("autoCompactWindow") == outside.get("autoCompactWindow"))
    check(f"{agent} — 알림 · pane 기록 훅이 두 경로에 모두 있다", all(
        name in commands(config["hooks"]["UserPromptSubmit"]) + commands(config["hooks"]["SessionStart"])
        for config in (inline, outside) for name in ["pane-session.py"]))
pre = commands(settings("inline", "fe")["hooks"]["PreToolUse"])
check("fe — commit-guard · secret-guard · process-guard · server-guard · big-read-notice · ask-to-request", pre == ["commit-guard.py", "secret-guard.py", "process-guard.py", "server-guard.py", "big-read-notice.py", "ask-to-request.py"], pre)
pre = commands(settings("inline", "reviewer")["hooks"]["PreToolUse"])
check("reviewer — secret-guard · process-guard · server-guard · big-read-notice 만(commit-guard · ask-to-request 없음)", pre == ["secret-guard.py", "process-guard.py", "server-guard.py", "big-read-notice.py"], pre)
reviewer = settings("inline", "reviewer")
# 계획서 결정 D2 — reviewer 도 끝 알림을 보낸다(자동 압축은 여전히 없음)
check("reviewer — 끝 알림(stop) 있음 · 자동 압축 없음", any(c.startswith("agent-done-notify") for c in commands(reviewer["hooks"].get("Stop", []))) and "autoCompactWindow" not in reviewer, reviewer["hooks"].get("Stop"))
fe = settings("inline", "fe")
# 압축 가까움 알림 — 본체 밖(워크트리)은 agent-context.py 가 직접 넣는다(본체 안은 프로젝트 설정 .claude/settings.json 이 싣는다)
outside_fe, outside_reviewer = settings("context", "fe"), settings("context", "reviewer")
check("fe — 본체 밖에 압축 가까움 알림(PostToolUse · UserPromptSubmit)", commands(outside_fe["hooks"].get("PostToolUse", [])) == ["compact-checkpoint.py warn"]
      and "compact-checkpoint.py warn" in commands(outside_fe["hooks"]["UserPromptSubmit"]), outside_fe["hooks"].get("PostToolUse"))
check("reviewer — 본체 밖에 압축 가까움 알림 없음(창 값이 없다)", "PostToolUse" not in outside_reviewer["hooks"]
      and "compact-checkpoint.py warn" not in commands(outside_reviewer["hooks"]["UserPromptSubmit"]))
project = json.loads(pathlib.Path(src, ".claude/settings.json").read_text())
project_warn = 'compact-checkpoint.py" warn'
check("아테나 세션 — 프로젝트 설정에 압축 가까움 알림(PostToolUse · UserPromptSubmit)", commands(project["hooks"].get("PostToolUse", [])) == [project_warn]
      and project_warn in commands(project["hooks"]["UserPromptSubmit"]), commands(project["hooks"].get("PostToolUse", [])))
for agent in ("fe", "reviewer"):
    for mode in ("inline", "context"):
        check(f"{agent} — {mode} 에 권한 확인 알림(PermissionRequest) 훅", commands(settings(mode, agent)["hooks"].get("PermissionRequest", [])) == ["permission-to-request.py"])
check("fe — 끝 알림(prompt · stop)", [c for c in commands(fe["hooks"]["UserPromptSubmit"]) if c.startswith("agent-done-notify")] != [] and "Stop" in fe["hooks"])
# 팩 permissionsAllow — 키가 없으면 permissions 칸이 없고, 있으면 그 레포 담당 에이전트에게만 두 경로 모두 들어간다
for mode in ("inline", "context"):
    check(f"permissionsAllow 없음 — {mode} 에 permissions 없음", "permissions" not in settings(mode, "fe"))
rule = "Bash(node scripts/publish-release.js:*)"
os.makedirs(f"{body}/testpack")
json.dump({"pack": "testpack"}, open(f"{body}/athena.config.json", "w"))
json.dump({"repos": [{"name": "app", "agents": ["fe"], "permissionsAllow": [rule]}, {"name": "other", "agents": ["be"]}]}, open(f"{body}/testpack/pack.json", "w"))
for mode in ("inline", "context"):
    check(f"permissionsAllow 있음 — {mode} 담당 에이전트에 allow", settings(mode, "fe").get("permissions") == {"allow": [rule]}, settings(mode, "fe").get("permissions"))
    check(f"permissionsAllow 있음 — {mode} reviewer 에는 없음", "permissions" not in settings(mode, "reviewer"))
# 역할 에이전트(팩 roles)만 — 아이템 맥락 문서를 쓰면 임시 칸 이름을 바꾸는 훅(PostToolUse · item-workspace.py)
pathlib.Path(f"{body}/.claude/agents/pm.md").write_text("---\nname: pm\ndescription: x\n---\nbody\n")
json.dump({"repos": [{"name": "app", "agents": ["fe"]}], "roles": ["pm"]}, open(f"{body}/testpack/pack.json", "w"))
for mode in ("inline", "context"):
    check(f"역할 pm — {mode} 에 item-workspace 훅", "item-workspace.py" in commands(settings(mode, "pm")["hooks"].get("PostToolUse", [])), settings(mode, "pm")["hooks"].get("PostToolUse"))
    check(f"레포 에이전트 fe — {mode} 에 item-workspace 훅 없음", "item-workspace.py" not in commands(settings(mode, "fe")["hooks"].get("PostToolUse", [])))
    check(f"역할 pm — {mode} 에 role-send 훅(넘김 파일)", "role-send.py" in commands(settings(mode, "pm")["hooks"].get("PostToolUse", [])))
    check(f"레포 에이전트 fe — {mode} 에 role-send 훅 없음", "role-send.py" not in commands(settings(mode, "fe")["hooks"].get("PostToolUse", [])))
# 맥락 문서 판정 — 여러 팩 본체는 docs/knowledge/items 가 팩 폴더 링크라 역할이 링크를 푼 실제 경로로 쓸 수 있다(item_of)
import importlib.util
spec = importlib.util.spec_from_file_location("item_ws", f"{src}/scripts/hooks/item-workspace.py"); item_ws = importlib.util.module_from_spec(spec); spec.loader.exec_module(item_ws)
item_body = pathlib.Path(tmp) / "item-body"
(item_body / "data/pack/knowledge/items/tea-box").mkdir(parents=True)
(item_body / "core/docs/knowledge").mkdir(parents=True)
(item_body / "core/docs/knowledge/items").symlink_to("../../../data/pack/knowledge/items")
item_ws.ATHENA_DIR = item_body / "core"
def item_for(path): return item_ws.item_of({"tool_input": {"file_path": str(path)}})
check("맥락 문서 — 본체 경로", item_for(item_body / "core/docs/knowledge/items/tea-box/context.md") == "tea-box")
check("맥락 문서 — 링크를 푼 팩 경로", item_for(item_body / "data/pack/knowledge/items/tea-box/context.md") == "tea-box")
check("맥락 문서 아님 — 같은 폴더 다른 파일", item_for(item_body / "data/pack/knowledge/items/tea-box/notes.md") == "")
check("맥락 문서 아님 — 다른 곳의 items", item_for(pathlib.Path(tmp) / "elsewhere/knowledge/items/tea-box/context.md") == "")
check("맥락 문서 아님 — 이름 규칙 밖", item_for(item_body / "data/pack/knowledge/items/Bad_Name/context.md") == "")
# 위임 대상(fe)의 commit-guard 를 설정에 실린 명령 그대로 공백 든 경로 · 하위 폴더에서 돌려 git 루트 경로 해석도 확인한다
# (Codex 리드 · 위임 훅 .codex/hooks.json 은 2026-12-10 에 걷었다 — 아테나 · 에이전트는 Claude Code 로만)
guard_body = pathlib.Path(tmp) / "guard body"
(guard_body / "scripts/hooks").mkdir(parents=True)
(guard_body / "nested").mkdir()
subprocess.run(["git", "init", "-q", str(guard_body)], check=True)
for name in ("secret-guard.py", "process-guard.py", "commit-guard.py"):
    shutil.copyfile(f"{src}/scripts/hooks/{name}", guard_body / "scripts/hooks" / name)
    pathlib.Path(body, "scripts/hooks").mkdir(exist_ok=True)
    shutil.copyfile(f"{src}/scripts/hooks/{name}", pathlib.Path(body, "scripts/hooks", name))
command = next(hook["command"] for entry in fe["hooks"]["PreToolUse"] for hook in entry["hooks"] if "commit-guard.py" in hook["command"])
for text, expected in (("git commit -m example", 2), ("git status --short", 0)):
    payload = {"session_id": "guard-test", "hook_event_name": "PreToolUse", "tool_name": "Bash",
               "cwd": str(guard_body / "nested"), "tool_input": {"command": text}}
    result = subprocess.run(command, shell=True, cwd=guard_body / "nested", input=json.dumps(payload), text=True, capture_output=True)
    check(f"fe commit-guard — {text} {expected=}", result.returncode == expected, result.stderr)
# 큰 파일 통째 읽기 알림(big-read-notice) — 설정에 실린 명령 그대로 돌린다 · 막지 않는다(항상 0) · 알림은 additionalContext 로만
pathlib.Path(body, "scripts/hooks").mkdir(exist_ok=True)
shutil.copyfile(f"{src}/scripts/hooks/big-read-notice.py", pathlib.Path(body, "scripts/hooks/big-read-notice.py"))
read_entries = [entry for entry in fe["hooks"]["PreToolUse"] if entry.get("matcher") == "Read"]
check("fe — Read 매처에 big-read-notice 하나", [commands([entry]) for entry in read_entries] == [["big-read-notice.py"]], read_entries)
check("reviewer — Read 매처에도 big-read-notice", any(entry.get("matcher") == "Read" for entry in reviewer["hooks"]["PreToolUse"]))
check("아테나 세션 — 프로젝트 설정에는 big-read-notice 없음", "big-read-notice" not in json.dumps(project))
read_command = next(hook["command"] for entry in read_entries for hook in entry["hooks"]) if read_entries else "false"
files = pathlib.Path(tmp, "files"); (files / "gotchas").mkdir(parents=True)
big = "가" * 10 + "x" * 20100
for name in ("big.md", "big.mjs", "gotchas.md", "gotchas/screen.md", "shot.png"):
    (files / name).write_text(big, encoding="utf-8")
(files / "small.md").write_text("작은 문서\n", encoding="utf-8")
(files / "wide.md").write_text("가" * 15000, encoding="utf-8")   # 45,000 바이트지만 1만 5천 자 — 글자 수로 센다
def notice_of(file_input, agent="fe", raw=None):
    env = {key: value for key, value in os.environ.items() if key != "ATHENA_AGENT"}
    if agent:
        env["ATHENA_AGENT"] = agent
    payload = raw if raw is not None else json.dumps({"hook_event_name": "PreToolUse", "tool_name": "Read", "cwd": str(files), "tool_input": file_input})
    result = subprocess.run(read_command, shell=True, input=payload, text=True, capture_output=True, env=env)
    text = result.stdout.strip()
    return result.returncode, (json.loads(text)["hookSpecificOutput"] if text else None)
code, out = notice_of({"file_path": str(files / "big.md")})
check("큰 md 범위 없이 → 알림(doc-section · --list · 전체 읽어도 된다) · 종료 0", code == 0 and out is not None and out.get("hookEventName") == "PreToolUse"
      and "doc-section.mjs" in out.get("additionalContext", "") and "--list" in out["additionalContext"] and "그대로 읽어도 된다" in out["additionalContext"]
      and "permissionDecision" not in out, (code, out))
code, out = notice_of({"file_path": "big.mjs"})
check("큰 코드(상대 경로 · cwd 기준) → grep · offset 알림", code == 0 and out is not None and "grep -n" in out["additionalContext"] and "doc-section" not in out["additionalContext"], (code, out))
for label, file_input, agent in (
    ("offset 있음", {"file_path": str(files / "big.md"), "offset": 1}, "fe"),
    ("limit 있음", {"file_path": str(files / "big.md"), "limit": 50}, "fe"),
    ("gotchas.md(전체 읽기 규칙)", {"file_path": str(files / "gotchas.md")}, "fe"),
    ("gotchas/<폴더>.md", {"file_path": str(files / "gotchas/screen.md")}, "fe"),
    ("이미지", {"file_path": str(files / "shot.png")}, "fe"),
    ("작은 파일", {"file_path": str(files / "small.md")}, "fe"),
    ("바이트는 크지만 2만 자 이하", {"file_path": str(files / "wide.md")}, "fe"),
    ("없는 파일", {"file_path": str(files / "none.md")}, "fe"),
    ("아테나 본체(ATHENA_AGENT 없음)", {"file_path": str(files / "big.md")}, None),
):
    code, out = notice_of(file_input, agent)
    check(f"알림 없음 — {label} · 종료 0", code == 0 and out is None, (code, out))
code, out = notice_of(None, raw="깨진 입력")
check("깨진 입력 → 알림 없음 · 종료 0(읽기를 막지 않는다)", code == 0 and out is None, (code, out))
sys.exit(fail)
PY
status=$?
[ $status -eq 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit $status
