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
import json, os, pathlib, shutil, subprocess, sys, time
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
check("fe — commit-guard · secret-guard · process-guard · server-guard · big-read-notice · ask-to-request · send-gate · done-gate", pre == ["commit-guard.py", "secret-guard.py", "process-guard.py", "server-guard.py", "big-read-notice.py", "ask-to-request.py", "send-gate.py", "done-gate.py"], pre)
pre = commands(settings("inline", "reviewer")["hooks"]["PreToolUse"])
check("reviewer — secret-guard · process-guard · server-guard · big-read-notice 만(commit-guard · ask-to-request · send-gate · done-gate 없음)", pre == ["secret-guard.py", "process-guard.py", "server-guard.py", "big-read-notice.py"], pre)
reviewer = settings("inline", "reviewer")
# 계획서 결정 D2 — reviewer 도 끝 알림을 보낸다(자동 압축은 여전히 없음)
check("reviewer — 끝 알림(stop) 있음 · 자동 압축 없음", any(c.startswith("agent-done-notify") for c in commands(reviewer["hooks"].get("Stop", []))) and "autoCompactWindow" not in reviewer, reviewer["hooks"].get("Stop"))
fe = settings("inline", "fe")
# 압축 가까움 알림 — 본체 밖(워크트리)은 agent-context.py 가 직접 넣는다(본체 안은 프로젝트 설정 .claude/settings.json 이 싣는다)
outside_fe, outside_reviewer = settings("context", "fe"), settings("context", "reviewer")
check("fe — 본체 밖에 압축 가까움 알림(PostToolUse · UserPromptSubmit)", commands(outside_fe["hooks"].get("PostToolUse", [])) == ["compact-checkpoint.py warn", "bash-output-trim.py"]
      and "compact-checkpoint.py warn" in commands(outside_fe["hooks"]["UserPromptSubmit"]), outside_fe["hooks"].get("PostToolUse"))
check("reviewer — 본체 밖에 압축 가까움 알림 없음(창 값이 없다)", "compact-checkpoint.py warn" not in commands(outside_reviewer["hooks"]["PostToolUse"])
      and "compact-checkpoint.py warn" not in commands(outside_reviewer["hooks"]["UserPromptSubmit"]))
project = json.loads(pathlib.Path(src, ".claude/settings.json").read_text())
project_warn = 'compact-checkpoint.py" warn'
check("아테나 세션 — 프로젝트 설정에 압축 가까움 알림(PostToolUse · UserPromptSubmit)", commands(project["hooks"].get("PostToolUse", [])) == [project_warn]
      and project_warn in commands(project["hooks"]["UserPromptSubmit"]), commands(project["hooks"].get("PostToolUse", [])))
# 긴 Bash 출력 줄이기 — 위임 에이전트(reviewer 포함)에 두 경로 모두 · 아테나 본체 세션에는 없다(동작은 bash-trim-test.sh)
for agent in ("fe", "reviewer"):
    for mode in ("inline", "context"):
        trim = [entry.get("matcher") for entry in settings(mode, agent)["hooks"].get("PostToolUse", []) if "bash-output-trim.py" in commands([entry])]
        check(f"{agent} — {mode} 에 긴 Bash 출력 줄이기 훅", trim == ["Bash"], trim)
check("아테나 세션 — 프로젝트 설정에는 긴 출력 줄이기 훅 없음", "bash-output-trim" not in json.dumps(project))
for agent in ("fe", "reviewer"):
    for mode in ("inline", "context"):
        check(f"{agent} — {mode} 에 권한 확인 알림(PermissionRequest) 훅", commands(settings(mode, agent)["hooks"].get("PermissionRequest", [])) == ["permission-to-request.py"])
        check(f"{agent} — {mode} 에 막힌 명령 알림(PermissionDenied) 훅", commands(settings(mode, agent)["hooks"].get("PermissionDenied", [])) == ["permission-to-request.py"])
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
# 큰 파일 통째 읽기 관문(big-read-notice) — 설정에 실린 명령 그대로 돌린다 · 종료는 항상 0 · 같은 대화 · 같은 파일 첫 번째만 deny · 다음은 알림
pathlib.Path(body, "scripts/hooks").mkdir(exist_ok=True)
shutil.copyfile(f"{src}/scripts/hooks/big-read-notice.py", pathlib.Path(body, "scripts/hooks/big-read-notice.py"))
read_entries = [entry for entry in fe["hooks"]["PreToolUse"] if entry.get("matcher") == "Read"]
check("fe — Read 매처에 big-read-notice 하나", [commands([entry]) for entry in read_entries] == [["big-read-notice.py"]], read_entries)
check("reviewer — Read 매처에도 big-read-notice", any(entry.get("matcher") == "Read" for entry in reviewer["hooks"]["PreToolUse"]))
check("아테나 세션 — 프로젝트 설정에는 big-read-notice 없음", "big-read-notice" not in json.dumps(project))
read_command = next(hook["command"] for entry in read_entries for hook in entry["hooks"]) if read_entries else "false"
files = pathlib.Path(tmp, "files"); (files / "gotchas").mkdir(parents=True)
big = "가" * 10 + "x" * 20100
for name in ("big.md", "big.mjs", "gotchas.md", "gotchas/screen.md", "judgment.md", "shot.png"):
    (files / name).write_text(big, encoding="utf-8")
(files / "small.md").write_text("작은 문서\n", encoding="utf-8")
(files / "wide.md").write_text("가" * 15000, encoding="utf-8")   # 45,000 바이트지만 1만 5천 자 — 글자 수로 센다
big_read_tmp = pathlib.Path(tmp, "big-read-tmp"); big_read_tmp.mkdir()
def notice_of(file_input, agent="fe", raw=None, session=None, mode=None):
    env = {key: value for key, value in os.environ.items() if key not in ("ATHENA_AGENT", "ATHENA_BIG_READ")}
    env["TMPDIR"] = str(big_read_tmp)   # 막은 기록(athena-big-read/<대화 id>)을 시험 폴더 안에
    if agent:
        env["ATHENA_AGENT"] = agent
    if mode:
        env["ATHENA_BIG_READ"] = mode
    body_of = {"hook_event_name": "PreToolUse", "tool_name": "Read", "cwd": str(files), "tool_input": file_input}
    if session:
        body_of["session_id"] = session
    payload = raw if raw is not None else json.dumps(body_of)
    result = subprocess.run(read_command, shell=True, input=payload, text=True, capture_output=True, env=env)
    text = result.stdout.strip()
    return result.returncode, (json.loads(text)["hookSpecificOutput"] if text else None)
code, out = notice_of({"file_path": str(files / "big.md")})
check("큰 md 범위 없이 → 알림(doc-section · --list · 전체 읽어도 된다) · 종료 0", code == 0 and out is not None and out.get("hookEventName") == "PreToolUse"
      and "doc-section.mjs" in out.get("additionalContext", "") and "--list" in out["additionalContext"] and "그대로 읽어도 된다" in out["additionalContext"]
      and "permissionDecision" not in out, (code, out))
code, out = notice_of({"file_path": "big.mjs"})
check("큰 코드(상대 경로 · cwd 기준) → grep · offset 알림", code == 0 and out is not None and "grep -n" in out["additionalContext"] and "doc-section" not in out["additionalContext"], (code, out))
# 대화 id 가 있으면 첫 번째만 막는다 — 이유에 범위 읽는 법 · 한 번 더 부르면 통과
code, out = notice_of({"file_path": str(files / "big.md")}, session="s-1")
check("큰 md 첫 Read(대화 id 있음) → deny · 이유에 doc-section · 한 번 더 · 종료 0", code == 0 and out is not None and out.get("permissionDecision") == "deny"
      and "doc-section.mjs" in out.get("permissionDecisionReason", "") and "한 번 더" in out["permissionDecisionReason"], (code, out))
code, out = notice_of({"file_path": str(files / "big.md")}, session="s-1")
check("같은 대화 · 같은 파일 두 번째 → 통과(알림만)", code == 0 and out is not None and "permissionDecision" not in out and "additionalContext" in out, (code, out))
code, out = notice_of({"file_path": "big.md"}, session="s-1")
check("같은 파일을 상대 경로로 → 이미 막은 파일이라 통과", code == 0 and out is not None and "permissionDecision" not in out, (code, out))
code, out = notice_of({"file_path": str(files / "big.mjs")}, session="s-1")
check("같은 대화 · 다른 파일 → 다시 막음(grep 안내)", code == 0 and out is not None and out.get("permissionDecision") == "deny" and "grep -n" in out["permissionDecisionReason"], (code, out))
code, out = notice_of({"file_path": str(files / "big.md")}, session="s-2")
check("다른 대화 → 다시 막음", code == 0 and out is not None and out.get("permissionDecision") == "deny", (code, out))
code, out = notice_of({"file_path": str(files / "big.md")}, session="../x")
check("이상한 대화 id → 막지 않고 알림만", code == 0 and out is not None and "permissionDecision" not in out, (code, out))
code, out = notice_of({"file_path": str(files / "big.md")}, session="s-3", mode="notice")
check("ATHENA_BIG_READ=notice → 막지 않고 알림만", code == 0 and out is not None and "permissionDecision" not in out and "additionalContext" in out, (code, out))
code, out = notice_of({"file_path": str(files / "big.md")}, session="s-4", mode="off")
check("ATHENA_BIG_READ=off → 아무것도 없음", code == 0 and out is None, (code, out))
for label, file_input, agent in (
    ("offset 있음", {"file_path": str(files / "big.md"), "offset": 1}, "fe"),
    ("limit 있음", {"file_path": str(files / "big.md"), "limit": 50}, "fe"),
    ("gotchas.md(전체 읽기 규칙)", {"file_path": str(files / "gotchas.md")}, "fe"),
    ("gotchas/<폴더>.md", {"file_path": str(files / "gotchas/screen.md")}, "fe"),
    ("judgment.md(전체 읽기 규칙)", {"file_path": str(files / "judgment.md")}, "fe"),
    ("이미지", {"file_path": str(files / "shot.png")}, "fe"),
    ("작은 파일", {"file_path": str(files / "small.md")}, "fe"),
    ("바이트는 크지만 2만 자 이하", {"file_path": str(files / "wide.md")}, "fe"),
    ("없는 파일", {"file_path": str(files / "none.md")}, "fe"),
    ("아테나 본체(ATHENA_AGENT 없음)", {"file_path": str(files / "big.md")}, None),
):
    code, out = notice_of(file_input, agent, session="s-skip")
    check(f"알림 없음 — {label} · 종료 0", code == 0 and out is None, (code, out))
code, out = notice_of(None, raw="깨진 입력")
check("깨진 입력 → 알림 없음 · 종료 0(읽기를 막지 않는다)", code == 0 and out is None, (code, out))
# 시안 보내기 관문(send-gate) — 설정에 실린 명령 그대로 · 계획서 Visual check 줄 + 이 대화에서 고친 뒤 Read 했는지
shutil.copytree(f"{src}/scripts/lib", pathlib.Path(body, "scripts/lib"), dirs_exist_ok=True)
shutil.copyfile(f"{src}/scripts/hooks/send-gate.py", pathlib.Path(body, "scripts/hooks/send-gate.py"))
gate_command = next(hook["command"] for entry in fe["hooks"]["PreToolUse"] for hook in entry["hooks"] if "send-gate.py" in hook["command"])
plan = pathlib.Path(body, "plans/task/gate.md"); plan.parent.mkdir(parents=True, exist_ok=True)
shot = pathlib.Path(tmp, "shot-a.png"); shot.write_bytes(b"png")
other = pathlib.Path(tmp, "shot-b.png"); other.write_bytes(b"png")
transcript = pathlib.Path(tmp, "talk.jsonl")
# 실제 대화 기록 모양 — tool_use 줄(id · 시각) 뒤에 user 줄 tool_result. Read 의 결과는 기본 그림(성공) · "error" 면 읽기 오류 · "none" 이면 결과 없음
# 시각은 기본 지금(+1초 — 파일보다 뒤) · stamps 로 줄마다 정하고 None 이면 시각 칸을 뺀다
def talk(*uses, stamps=None):
    rows = []
    now = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() + 1))
    for index, (name, path, *rest) in enumerate(uses):
        use_id = f"toolu_{index}"
        stamp = stamps[index] if stamps else now
        rows.append(json.dumps({"type": "assistant", **({"timestamp": stamp} if stamp else {}), "message": {"content": [{"type": "tool_use", "id": use_id, "name": name, "input": {"file_path": str(path)}}]}}))
        result = rest[0] if rest else ("image" if name == "Read" else "text")
        if result == "image":
            rows.append(json.dumps({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": use_id, "content": [{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AA=="}}]}]}}))
        elif result == "error":
            rows.append(json.dumps({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": use_id, "is_error": True, "content": "File does not exist."}]}}))
        elif result == "text":
            rows.append(json.dumps({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": use_id, "content": "ok"}]}}))
    transcript.write_text("\n".join(rows) + "\n")
# 근거 줄은 Checkpoint 절 안에서만 친다
def checkpoint(*lines): return "# 계획\n## 지시\n- 시안 고치기\n\n## Checkpoint\n" + "".join(f"{line}\n" for line in lines)
def gate(tool, tool_input, agent="fe", extra=None):
    env = {key: value for key, value in os.environ.items() if key not in ("ATHENA_AGENT", "ATHENA_SEND_GATE", "ATHENA_PLAN")}
    env.update({"ATHENA_PLAN": str(plan), "ATHENA_STUDIO_CLI": "/nonexistent"}, **(extra or {}))
    if agent:
        env["ATHENA_AGENT"] = agent
    payload = {"hook_event_name": "PreToolUse", "tool_name": tool, "cwd": tmp, "transcript_path": str(transcript), "tool_input": tool_input}
    result = subprocess.run(gate_command, shell=True, input=json.dumps(payload), text=True, capture_output=True, env=env, timeout=30)
    text = result.stdout.strip()
    return result.returncode, (json.loads(text)["hookSpecificOutput"] if text else None)
def denied(out): return out is not None and out.get("permissionDecision") == "deny"
def send(image): return ("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {image}'"})
send_file = str(pathlib.Path(body, "docs/knowledge/items/tea/send/design.md"))
repo_send_file = str(pathlib.Path(tmp, "work/docs/knowledge/items/demo/send/design.md"))  # 작업 레포의 같은 하위 경로 — 본체 넘김 파일이 아니다
plan.write_text("# 계획\n- Status: in_progress\n")
talk(("Read", shot))
code, out = gate(*send(shot))
check("관문 — 근거 줄 없이 그림 보내기 → 막음(푸는 법 Visual check 안내) · 종료 0", code == 0 and denied(out) and "Visual check" in out.get("permissionDecisionReason", ""), (code, out))
code, out = gate("Artifact", {"file_path": str(pathlib.Path(tmp, "a.html"))})
check("관문 — Artifact 올리기는 근거 줄 없어도 통과(결정 R1)", code == 0 and out is None, (code, out))
plan.write_text(checkpoint(f"- Visual check: {shot} — 버튼 색을 금색으로"))
code, out = gate(*send(shot))
check("관문 — 근거 줄 + 열어 봄 → 통과", code == 0 and out is None, (code, out))
talk(("Read", shot, "error"))
code, out = gate(*send(shot))
check("관문 — Read 가 실패(읽기 오류) → 막음", denied(out) and "그림을 받은 적이 없다" in out["permissionDecisionReason"], out)
talk(("Read", shot, "none"))
code, out = gate(*send(shot))
check("관문 — Read 결과가 없음 → 막음", denied(out), out)
talk(("Read", shot), ("Read", shot, "error"))
code, out = gate(*send(shot))
check("관문 — 성공한 Read 뒤 실패한 Read 는 판정을 바꾸지 않음 → 통과", out is None, out)
plan.write_text(f"# 계획\n## 지시\n- Visual check: {shot} — 지시 절 예시\n\n## Checkpoint\n```\n- Visual check: {shot} — 코드 블록 예시\n```\n")
code, out = gate(*send(shot))
check("관문 — Checkpoint 밖 · 코드 블록 안 근거 줄은 치지 않음 → 막음", denied(out), out)
spaced = pathlib.Path(tmp, "주문 화면.png"); spaced.write_bytes(b"png")
plan.write_text(checkpoint(f"- Visual check: {spaced} — 버튼 줄 맞춤"))
talk(("Read", spaced))
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
check("관문 — 공백 든 경로도 근거 줄 그림과 맞춤 → 통과", out is None, out)
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 \"{pathlib.Path(tmp, '다른 화면.png')}\"'"})
check("관문 — 따옴표로 감싼 공백 경로가 근거 줄에 없음 → 막음", denied(out) and "다른 화면.png" in out["permissionDecisionReason"], out)
for copied in (f"{spaced} (1).png", str(pathlib.Path(tmp, "주문 화면 (1).png"))):
    pathlib.Path(copied).write_bytes(b"png")
    for left, right in (("[시안](", ")"), ('"', '"'), ("<", ">"), ("`", "`")):
        code, out = gate("Write", {"file_path": send_file, "content": f"시안 {left}{copied}{right}"})
        check(f"관문 — 원본만 본 뒤 (1) 복사본을 {left}…{right} 로 보냄 → 막음({pathlib.Path(copied).name})", denied(out) and "(1).png" in out["permissionDecisionReason"], out)
code, out = gate("Write", {"file_path": send_file, "content": f"시안 [주문]({spaced}) · \"{spaced}\" · {spaced}"})
check("관문 — 감싼 원본 경로 · 맨 경로는 그대로 통과", out is None, out)
pathlib.Path(f"{spaced}.webp").write_bytes(b"webp")
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}.webp'"})
check("관문 — 근거 경로 뒤에 확장자를 붙인 다른 파일 → 막음", denied(out), out)
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}.'"})
check("관문 — 근거 경로 뒤 문장 마침표 → 같은 파일로 통과", out is None, out)
plan.write_text(f"# 계획\n## 지시\n````md\n## Checkpoint\n- Visual check: {spaced} — 예시\n````\n\n## Checkpoint\n- Status: in_progress\n")
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
check("관문 — Checkpoint 제목까지 든 예시 코드 블록은 근거 아님 → 막음", denied(out), out)
plan.write_text(f"# 계획\n## 지시\n    ```\n\n## Checkpoint\n- Visual check: {spaced} — 버튼 줄 맞춤\n")
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
check("관문 — 네 칸 들여쓴 ``` 예시는 펜스가 아님 → 뒤 근거 줄로 통과", out is None, out)
for name, before in (("네 칸 열고 세 칸 닫음", "1. 확인 절차\n    ```sh\n    ls\n   ```\n"), ("두 자리 번호", "10. 설명\n\n    ```sh\n    ls\n    ```\n"), ("겹목록 안 닫음", "10. 설명\n    - ```sh\n      ls\n")):
    plan.write_text(f"# 계획\n{before}\n## Checkpoint\n- Visual check: {spaced} — 버튼 줄 맞춤\n")
    code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
    check(f"관문 — 목록 안 울타리 뒤 근거 줄로 통과({name})", out is None, out)
for name, before, blocked in (("문단 뒤 2.", "설명\n2. 예시\n", True), ("목록의 둘째 항목", "1. 설명\n2. 예시\n", False), ("주석 바로 뒤 2.", "<!-- 메모 -->\n2. 예시\n", False), ("여러 줄 주석 바로 뒤 2.", "<!--\n메모\n```\n-->\n2. 예시\n", False)):
    plan.write_text(f"# 계획\n{before}   ```md\n## Checkpoint\n- Visual check: {spaced} — 예시\n   ```\n")
    code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
    check(f"관문 — 울타리가 속한 곳({name}) → {'막음' if blocked else '통과'}", denied(out) if blocked else out is None, out)
hidden = f"<!--\n```md\n## Checkpoint\n- Visual check: {spaced} — 예시\n```\n## Checkpoint\n- Visual check: {spaced} — 예시\n-->\n"
for name, evidence, blocked in (("근거 없음", "- Status: in_progress", True), ("근거 있음", f"- Visual check: {spaced} — 버튼 줄 맞춤", False)):
    plan.write_text(f"# 계획\n{hidden}## Checkpoint\n{evidence}\n")
    code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
    check(f"관문 — 여러 줄 주석 속 예시 뒤 실제 Checkpoint({name}) → {'막음' if blocked else '통과'}", denied(out) if blocked else out is None, out)
plan.write_text(f"# 계획\n## Checkpoint\n~~~\n## 예시 제목\n~~~\n- Visual check: {spaced} — 버튼 줄 맞춤\n## 지시\n")
code, out = gate("Bash", {"command": f"python3 scripts/lead-send.py p1 '[fe → 아테나] 시안 {spaced}'"})
check("관문 — Checkpoint 안 코드 블록 속 제목은 절 끝이 아님 → 통과", out is None, out)
plan.write_text(checkpoint(f"- Visual check: {shot} — 버튼 색을 금색으로"))
talk(("Read", shot))
talk(("Read", shot), ("Write", shot))
code, out = gate(*send(shot))
check("관문 — 열어 본 뒤 다시 고침 → 막음", denied(out), out)
# 다시 찍기(Bash 스크린샷)는 대화에 Write 로 안 남는다 — 파일 시각이 마지막 Read 뒤면 막는다
talk(("Read", shot), stamps=["2020-01-01T00:00:00.000Z"])
code, out = gate(*send(shot))
check("관문 — Read 뒤에 파일이 바뀜(다시 찍음) → 막음", denied(out), out)
talk(("Read", shot), stamps=["2999-01-01T00:00:00.000Z"])
code, out = gate(*send(shot))
check("관문 — Read 가 파일 시각보다 뒤 → 통과", out is None, out)
talk(("Read", shot), stamps=[None])
code, out = gate(*send(shot))
check("관문 — 시각 없는 Read 는 근거 아님(뒤에 다시 찍었는지 모름) → 막음", denied(out), out)
talk(("Read", shot), ("Read", shot), stamps=["2999-01-01T00:00:00.000Z", None])
code, out = gate(*send(shot))
check("관문 — 시각 없는 Read 앞의 시각 있는 Read 가 근거 → 통과", out is None, out)
talk(("Write", shot), ("Read", shot))
plan.write_text(checkpoint(f"- Visual check: {shot}"))
code, out = gate(*send(shot))
check("관문 — 달라진 점이 빔 → 막음", denied(out) and "달라진 점" in out["permissionDecisionReason"], out)
plan.write_text(checkpoint(f"- Visual check: {shot} — 여백 줄임"))
code, out = gate(*send(other))
check("관문 — lead-send 글의 그림에 근거 줄 없음 → 막음", denied(out) and "shot-b.png" in out["permissionDecisionReason"], out)
code, out = gate(*send(shot))
check("관문 — lead-send 글의 그림 = 근거 줄 그림 → 통과", out is None, out)
code, out = gate("Bash", {"command": "python3 scripts/lead-send.py p1 '[fe → 아테나] 끝'"})
check("관문 — 그림 없는 lead-send → 통과", out is None, out)
code, out = gate("Bash", {"command": f"open {other}"})
check("관문 — lead-send 가 아닌 Bash → 통과", out is None, out)
code, out = gate("Bash", {"command": f"rg 'lead-send.py' scripts ; ls {other}"})
check("관문 — lead-send.py 를 글자로만 찾는 명령 → 통과", out is None, out)
code, out = gate("Bash", {"command": f"ATHENA_X=1 python3 -u scripts/lead-send.py p1 '[fe → 아테나] 시안 {other}'"})
check("관문 — 환경값 · 옵션을 앞에 둔 lead-send 의 그림도 봄 → 막음", denied(out), out)
code, out = gate("Bash", {"command": f"pwd\npython3 scripts/lead-send.py p1 '[fe → 아테나] 캡처 {other}'"})
check("관문 — 여러 줄 명령의 둘째 줄 lead-send → 막음", denied(out), out)
code, out = gate("Bash", {"command": f"pwd # 위치\npython3 scripts/lead-send.py p1 {other}"})
check("관문 — 주석 다음 줄의 lead-send → 막음", denied(out), out)
code, out = gate("Bash", {"command": f"python3 \\\n  scripts/lead-send.py p1 \\\n  '[fe → 아테나] 시안 {other}'"})
check("관문 — 역슬래시 줄 연속으로 나눈 lead-send → 한 줄과 같게 막음", denied(out) and "shot-b.png" in out["permissionDecisionReason"], out)
code, out = gate("Bash", {"command": f"python3 scripts/lead-\\\nsend.py p1 \"시안 {str(other)[:-6]}\\\n{str(other)[-6:]}\""})
check("관문 — 낱말 · 큰따옴표 안에서 끊은 줄 연속도 이어 봄 → 막음", denied(out) and "shot-b.png" in out["permissionDecisionReason"], out)
code, out = gate("Bash", {"command": f"echo 'x\\\n' ; echo \\\\\npython3 scripts/lead-send.py p1 {other}"})
check("관문 — 작은따옴표 안 역슬래시 · 겹 역슬래시 뒤 줄바꿈은 줄 연속이 아님 → 다음 줄 lead-send 막음", denied(out), out)
code, out = gate("Bash", {"command": f"rg -n 'lead-send.py' notes.md\nls {other}"})
check("관문 — 여러 줄 조사 명령(lead-send.py 는 글자로만) → 통과", out is None, out)
code, out = gate("Write", {"file_path": str(pathlib.Path(tmp, "docs/send/api.md")), "content": f"시안 {other}"})
check("관문 — items/<아이템>/send 밖의 send/*.md → 통과", out is None, out)
code, out = gate("Write", {"file_path": repo_send_file, "content": f"시안 {other}"})
check("관문 — 작업 레포의 docs/knowledge/items/*/send/*.md(본체 밖) → 통과", out is None, out)
code, out = gate("Write", {"file_path": send_file, "content": f"시안 {other}"})
check("관문 — 역할 넘김 파일 Write 의 그림에 근거 줄 없음 → 막음", denied(out), out)
code, out = gate("Edit", {"file_path": send_file, "old_string": "x", "new_string": f"시안 {other}"})
check("관문 — 역할 넘김 파일 Edit 의 새 글 그림 → 막음", denied(out), out)
code, out = gate("MultiEdit", {"file_path": send_file, "edits": [{"old_string": "x", "new_string": "글"}, {"old_string": "y", "new_string": f"시안 {other}"}]})
check("관문 — 역할 넘김 파일 MultiEdit 의 새 글 그림 → 막음", denied(out), out)
code, out = gate("Edit", {"file_path": send_file, "old_string": f"시안 {other}", "new_string": "글"})
check("관문 — 그림을 빼는 Edit → 통과", out is None, out)
code, out = gate("Write", {"file_path": str(pathlib.Path(tmp, "notes.md")), "content": f"시안 {other}"})
check("관문 — 넘김 파일이 아닌 Write → 통과", out is None, out)
for label, kwargs in (("ATHENA_SEND_GATE=off", {"extra": {"ATHENA_SEND_GATE": "off"}}), ("아테나 본체(ATHENA_AGENT 없음)", {"agent": None})):
    plan.write_text("# 계획\n")
    code, out = gate(*send(shot), **kwargs)
    check(f"관문 — {label} → 막지 않음", code == 0 and out is None, (code, out))
code, out = gate(*send(shot), extra={"ATHENA_PLAN": ""})
check("관문 — 묶인 계획서가 없는 세션 → 막지 않음", code == 0 and out is None, (code, out))
plan.unlink()
code, out = gate(*send(shot))
check("관문 — 묶인 계획서가 사라짐 → 막고 다시 묶으라고 안내", code == 0 and denied(out) and "ATHENA_PLAN" in out["permissionDecisionReason"], (code, out))
# 계획서 done 쓰기 관문(done-gate) — 서버 계획서에 Live check 줄 없이 done 을 쓰면 막는다(판정은 scripts/lib/live-check.mjs CLI)
shutil.copyfile(f"{src}/scripts/hooks/done-gate.py", pathlib.Path(body, "scripts/hooks/done-gate.py"))
json.dump({"repos": [{"name": "api", "agents": ["api-be"]}, {"name": "app", "agents": ["fe"]}]}, open(f"{body}/testpack/pack.json", "w"))
done_command = next(hook["command"] for entry in fe["hooks"]["PreToolUse"] for hook in entry["hooks"] if "done-gate.py" in hook["command"])
server_plan = pathlib.Path(body, "plans/task/server.md")
def done_gate(tool, tool_input, agent="fe", path=server_plan):
    env = {key: value for key, value in os.environ.items() if key != "ATHENA_AGENT"}
    if agent:
        env["ATHENA_AGENT"] = agent
    payload = {"hook_event_name": "PreToolUse", "tool_name": tool, "cwd": tmp, "tool_input": {"file_path": str(path), **tool_input}}
    result = subprocess.run(done_command, shell=True, input=json.dumps(payload), text=True, capture_output=True, env=env, timeout=30)
    text = result.stdout.strip()
    return result.returncode, (json.loads(text)["hookSpecificOutput"] if text else None)
head = "# 계획\n- Agent: api-be\n## Checkpoint\n- Status: in_progress\n"
server_plan.write_text(head)
code, out = done_gate("Edit", {"old_string": "- Status: in_progress", "new_string": "- Status: done"})
check("done 관문 — 서버 계획서 · Live check 줄 없이 Edit 로 done → 막음 · 종료 0", code == 0 and denied(out) and "Live check" in out["permissionDecisionReason"], (code, out))
code, out = done_gate("Write", {"content": head.replace("in_progress", "done")})
check("done 관문 — Write 로 done → 막음", denied(out), out)
code, out = done_gate("MultiEdit", {"edits": [{"old_string": "in_progress", "new_string": "done"}, {"old_string": "# 계획", "new_string": "# 계획 끝"}]})
check("done 관문 — MultiEdit 로 done → 막음", denied(out), out)
code, out = done_gate("Edit", {"old_string": "- Status: in_progress", "new_string": "- Status: done\n- Live check: 전 `GET /v1/x` 500 · 후 200"})
check("done 관문 — Live check 전 · 후 있음 → 통과", code == 0 and out is None, (code, out))
code, out = done_gate("Edit", {"old_string": "- Status: in_progress", "new_string": "- Status: ready_for_review"})
check("done 관문 — done 이 아닌 상태로 → 통과", out is None, out)
server_plan.write_text(head.replace("in_progress", "done"))
code, out = done_gate("Edit", {"old_string": "# 계획", "new_string": "# 계획 고침"})
check("done 관문 — 이미 done 인 계획서 고치기 → 통과", out is None, out)
front_plan = pathlib.Path(body, "plans/task/front.md"); front_plan.write_text(head.replace("api-be", "fe"))
code, out = done_gate("Edit", {"old_string": "in_progress", "new_string": "done"}, path=front_plan)
check("done 관문 — 프론트 계획서 → 통과", out is None, out)
other_md = pathlib.Path(tmp, "notes.md"); other_md.write_text(head)
code, out = done_gate("Edit", {"old_string": "in_progress", "new_string": "done"}, path=other_md)
check("done 관문 — plans/ 밖 md → 통과", out is None, out)
server_plan.write_text(head)
code, out = done_gate("Edit", {"old_string": "in_progress", "new_string": "done"}, agent=None)
check("done 관문 — 아테나 본체(ATHENA_AGENT 없음) → 막지 않음", code == 0 and out is None, (code, out))
sys.exit(fail)
PY
status=$?
[ $status -eq 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit $status
