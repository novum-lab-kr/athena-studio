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
# pm 만 — 흐름 원본(sketches/*.flow.json)을 archify 로 그리는 훅(item-sketch.py) · 다른 역할 · 레포 에이전트에는 없다
pathlib.Path(f"{body}/.claude/agents/strategy.md").write_text("---\nname: strategy\ndescription: x\n---\nbody\n")
json.dump({"repos": [{"name": "app", "agents": ["fe"]}], "roles": ["pm", "strategy"]}, open(f"{body}/testpack/pack.json", "w"))
for mode in ("inline", "context"):
    check(f"역할 pm — {mode} 에 item-sketch 훅", "item-sketch.py" in commands(settings(mode, "pm")["hooks"].get("PostToolUse", [])))
    strategy = commands(settings(mode, "strategy")["hooks"].get("PostToolUse", []))
    check(f"역할 strategy — {mode} 에 item-sketch 훅 없음 · item-workspace 는 있음", "item-sketch.py" not in strategy and "item-workspace.py" in strategy, strategy)
    check(f"레포 에이전트 fe — {mode} 에 item-sketch 훅 없음", "item-sketch.py" not in commands(settings(mode, "fe")["hooks"].get("PostToolUse", [])))
# 훅 동작 — 가짜 본체(items 는 팩 폴더 링크) · 가짜 archify(부른 인자를 적고 'bad' 가 든 원본은 실패 JSON)
(item_body / "core/scripts/hooks").mkdir(parents=True)
shutil.copyfile(f"{src}/scripts/hooks/item-sketch.py", item_body / "core/scripts/hooks/item-sketch.py")
sketches = item_body / "data/pack/knowledge/items/tea-box/sketches"; sketches.mkdir()
fake_archify = pathlib.Path(tmp) / "archify"; (fake_archify / "bin").mkdir(parents=True)
calls = pathlib.Path(tmp) / "archify-calls.jsonl"
(fake_archify / "bin/archify.mjs").write_text(r"""
import fs from 'node:fs'; const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_ARCHIFY_CALLS, JSON.stringify({ args, cwd: process.cwd(), archifyEnv: Object.keys(process.env).filter((key) => key.startsWith('ARCHIFY_')) }) + '\n');
const [command, type, input, output] = args;
if (fs.readFileSync(input, 'utf8').includes('bad')) {
  console.log(JSON.stringify({ ok: false, command, stage: 'render', error: 'x', diagnostics: [{ code: 'layout/constraint', severity: 'error', message: 'Edge "page" references unknown target "nope".' }] }));
  process.exit(1);
}
fs.writeFileSync(output, '<html>' + type + '</html>');
console.log(JSON.stringify({ ok: true, command, type, output }));
""")
fake_home = pathlib.Path(tmp) / "home"; fake_home.mkdir()
def sketch_run(path, agent="pm", archify=str(fake_archify)):
    env = {key: value for key, value in os.environ.items() if key not in ("ATHENA_AGENT", "ATHENA_ARCHIFY_DIR")}
    env.update({"HOME": str(fake_home), "FAKE_ARCHIFY_CALLS": str(calls), "ARCHIFY_BRAND_ALLOW_PRIVATE": "1"})  # 진짜 ~/.agents/skills/archify 를 찾지 않게
    if agent:
        env["ATHENA_AGENT"] = agent
    if archify:
        env["ATHENA_ARCHIFY_DIR"] = archify
    calls.write_text("")
    result = subprocess.run(["python3", str(item_body / "core/scripts/hooks/item-sketch.py")], input=json.dumps({"tool_name": "Write", "tool_input": {"file_path": str(path)}}),
                            text=True, capture_output=True, env=env)
    text = result.stdout.strip()
    context = json.loads(text)["hookSpecificOutput"]["additionalContext"] if text else None
    return result.returncode, context, [json.loads(line) for line in calls.read_text().splitlines()]
good = json.dumps({"diagram_type": "workflow", "title": "차 상자 주문"})
(sketches / "order.flow.json").write_text(good)
code, context, ran = sketch_run(item_body / "core/docs/knowledge/items/tea-box/sketches/order.flow.json")
check("흐름 그림 — 본체 경로로 쓰면 같은 자리에 HTML · 경로를 돌려줌", code == 0 and (sketches / "order.flow.html").exists() and (sketches / "order.flow.html").read_text() == "<html>workflow</html>"
      and context and "흐름 그림 만듦" in context and "order.flow.html" in context and "Artifact" in context, (code, context))
check("흐름 그림 — archify 를 인자 목록으로(deliver · 종류 · showcase · cwd 는 archify 폴더)", len(ran) == 1 and ran[0]["args"][:2] == ["deliver", "workflow"]
      and ran[0]["args"][4:] == ["--quality", "showcase", "--json"] and pathlib.Path(ran[0]["cwd"]).resolve() == fake_archify.resolve(), ran)
check("흐름 그림 — ARCHIFY_ 환경값은 archify 에 넘기지 않는다(사설 주소 허용 등)", len(ran) == 1 and ran[0]["archifyEnv"] == [], ran)
(sketches / "order.flow.html").unlink()
code, context, ran = sketch_run(sketches / "order.flow.json")
check("흐름 그림 — 링크를 푼 팩 경로도 받는다", code == 0 and (sketches / "order.flow.html").exists() and context and "흐름 그림 만듦" in context, (code, context))
(sketches / "bad-one.flow.json").write_text(json.dumps({"diagram_type": "workflow", "title": "bad"}))
code, context, ran = sketch_run(sketches / "bad-one.flow.json")
check("흐름 그림 — 검사 실패면 이유 줄을 돌려준다", code == 0 and context and "검사 실패(render)" in context and 'unknown target "nope"' in context and "layout/constraint" in context, (code, context))
(sketches / "broken.flow.json").write_text("{ 깨짐")
code, context, ran = sketch_run(sketches / "broken.flow.json")
check("흐름 그림 — 깨진 JSON 은 archify 를 부르지 않고 이유를 돌려준다", code == 0 and context and "JSON 을 읽지 못함" in context and ran == [], (code, context, ran))
(sketches / "odd.flow.json").write_text(json.dumps({"diagram_type": "mindmap"}))
code, context, ran = sketch_run(sketches / "odd.flow.json")
check("흐름 그림 — 모르는 diagram_type 은 부르지 않는다", code == 0 and context and "diagram_type" in context and ran == [], (code, context, ran))
code, context, ran = sketch_run(sketches / "order.flow.json", archify=str(pathlib.Path(tmp) / "no-archify"))
check("흐름 그림 — archify 없으면 한 줄만", code == 0 and context == "그림 못 만듦(archify 없음) — flow.json 은 그대로 두고 화면 틀로 넘어간다" and ran == [], (code, context))
for label, brand in (("{url, sha256} brand", {"url": "https://example.com/logo.svg", "sha256": "a" * 64}), ("http 문자열 brand", "https://example.com/logo.svg")):
    (sketches / "brand.flow.json").write_text(json.dumps({"diagram_type": "workflow", "nodes": [{"id": "pay", "brand": brand}]}))
    code, context, ran = sketch_run(sketches / "brand.flow.json")
    check(f"흐름 그림 — 바깥 주소 brand({label})는 archify 를 부르지 않고 거절", code == 0 and context and "brand" in context and "/nodes/0/brand" in context and ran == [], (code, context, ran))
(sketches / "brand.flow.json").write_text(json.dumps({"diagram_type": "workflow", "nodes": [{"id": "pay", "brand": "stripe"}]}))
code, context, ran = sketch_run(sketches / "brand.flow.json")
check("흐름 그림 — 이름 글자 brand 는 그대로 archify 로", code == 0 and len(ran) == 1, (code, context, ran))
(sketches / "Bad Name.flow.json").write_text(good)
code, context, ran = sketch_run(sketches / "Bad Name.flow.json")
check("흐름 그림 — 이름 규칙 밖은 부르지 않고 안내", code == 0 and context and "소문자" in context and ran == [], (code, context, ran))
(sketches / "linked.flow.json").write_text(good); (sketches / "linked.flow.html").symlink_to(pathlib.Path(tmp) / "elsewhere.html")
code, context, ran = sketch_run(sketches / "linked.flow.json")
check("흐름 그림 — 결과 자리가 링크면 쓰지 않는다", code == 0 and context and "링크" in context and ran == [] and not (pathlib.Path(tmp) / "elsewhere.html").exists(), (code, context, ran))
outside = pathlib.Path(tmp) / "elsewhere/docs/knowledge/items/tea-box/sketches"; outside.mkdir(parents=True); (outside / "order.flow.json").write_text(good)
for label, path, agent in (("본체 밖의 items", outside / "order.flow.json", "pm"), ("sketches 밖", item_body / "data/pack/knowledge/items/tea-box/order.flow.json", "pm"),
                           ("아테나 본체(ATHENA_AGENT 없음)", sketches / "order.flow.json", None)):
    code, context, ran = sketch_run(path, agent)
    check(f"흐름 그림 아님 — {label} · 출력 없음 · 부르지 않음", code == 0 and context is None and ran == [], (code, context, ran))
# Codex는 exec_command도 Bash · tool_input.command로 전달한다(공식 Hooks 문서).
# 실제 설정의 명령을 공백 든 경로·하위 폴더에서 실행해 git 루트 경로 해석도 확인한다.
codex_body = pathlib.Path(tmp) / "codex body"
(codex_body / "scripts/hooks").mkdir(parents=True)
(codex_body / "nested").mkdir()
subprocess.run(["git", "init", "-q", str(codex_body)], check=True)
for name in ("secret-guard.py", "process-guard.py", "commit-guard.py"):
    shutil.copyfile(f"{src}/scripts/hooks/{name}", codex_body / "scripts/hooks" / name)
    pathlib.Path(body, "scripts/hooks").mkdir(exist_ok=True)
    shutil.copyfile(f"{src}/scripts/hooks/{name}", pathlib.Path(body, "scripts/hooks", name))
codex = json.loads(pathlib.Path(src, ".codex/hooks.json").read_text())
entries = [entry for entry in codex["hooks"].get("PreToolUse", []) if entry.get("matcher") == "Bash"]
check("Codex — Bash 실행 전 훅으로 연결", len(entries) == 1 and entries[0].get("matcher") == "Bash", entries)
handlers = [hook for entry in entries for hook in entry["hooks"]]
check("Codex — secret · process · server만 연결(commit은 기존 위임 설정에만)",
      [hook["command"].split("/")[-1].rstrip('"') for hook in handlers] == ["secret-guard.py", "process-guard.py", "server-guard.py"])
for name, denied, allowed in (
    ("secret-guard.py", "cat .env", "ps -axo pid=,comm="),
    ("process-guard.py", "pkill example", "echo pkill"),
    ("commit-guard.py", "git commit -m example", "git status --short"),
):
    # commit은 Codex 공통 설정에 추가하지 않고 기존 위임 대상(fe)의 훅으로만 시험한다.
    configured = [hook["command"] for hook in handlers if name in hook["command"]]
    command = configured[0] if configured else None
    if name == "commit-guard.py":
        command = next(hook["command"] for entry in fe["hooks"]["PreToolUse"] for hook in entry["hooks"] if name in hook["command"])
    for text, expected in ((denied, 2), (allowed, 0)):
        payload = {"session_id": "codex-test", "turn_id": "turn-test", "tool_use_id": "call-test",
                   "hook_event_name": "PreToolUse", "tool_name": "Bash",
                   "cwd": str(codex_body / "nested"), "permission_mode": "default",
                   "tool_input": {"command": text}}
        result = subprocess.run(command, shell=True, cwd=codex_body / "nested", input=json.dumps(payload),
                                text=True, capture_output=True) if command else None
        check(f"Codex 입력 — {name} {expected=}", result is not None and result.returncode == expected)
        if expected == 2:
            check(f"Codex 입력 — {name} 차단 이유는 stderr", result is not None and bool(result.stderr.strip()))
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
