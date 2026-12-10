#!/usr/bin/env bash
# 팀원 최초 설정: athena.config.json 의 레포들을 repos/<name> 심볼릭 링크로 연결하고 도구를 점검한다.
# 사용: scripts/setup.sh [--root <레포들이 있는 폴더>] [--links-only]   (기본: athena.config.json 의 reposRoot, 보통 hermes 상위 폴더)
#   --links-only  레포 링크만 — 도구 점검은 하지 않는다
#                 (세션 시작 훅 setup-check.py 가 빠진 링크를 이어 줄 때 쓴다 — 공용 도구를 말없이 바꾸지 않게)
set -uo pipefail
ATHENA_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ATHENA_DIR"
ROOT_OVERRIDE=""; LINKS_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT_OVERRIDE="${2:-}"; shift 2 ;;
    --links-only) LINKS_ONLY=1; shift ;;
    *) echo "모르는 옵션: $1" >&2; exit 2 ;;
  esac
done

CONFIG_ROOT="$(python3 -c 'import sys; sys.path.insert(0, "scripts/lib"); from athena_config import load; print(load(".")["reposRoot"])')"
REPOS_ROOT="${ROOT_OVERRIDE:-$CONFIG_ROOT}"
case "$REPOS_ROOT" in /*) ;; *) REPOS_ROOT="$ATHENA_DIR/$REPOS_ROOT" ;; esac
REPOS_ROOT="$(cd "$REPOS_ROOT" 2>/dev/null && pwd)" || { echo "❌ 레포 루트가 없습니다: ${ROOT_OVERRIDE:-$CONFIG_ROOT}"; exit 1; }

mkdir -p repos
echo "레포 루트: $REPOS_ROOT"
missing=0
# 레포 위치 — 보통 <레포 루트>/<이름>. 폴더로 묶여 있으면 athena.config.json 의 repoPaths(이 컴퓨터 설정 · /setup 이 적는다)
while IFS=$'\t' read -r name rel; do
  [ -n "$name" ] || continue
  target="$REPOS_ROOT/${rel:-$name}"
  link="repos/$name"
  if [ -d "$target/.git" ] || [ -f "$target/.git" ]; then
    [ -L "$link" ] && rm "$link"
    ln -s "$target" "$link"
    printf '  ✔ %-22s → %s\n' "$name" "$target"
  else
    printf '  ✖ %-22s 없음 (%s) — clone 후 다시 실행\n' "$name" "$target"
    missing=$((missing+1))
  fi
done < <(python3 -c 'import sys; sys.path.insert(0, "scripts/lib"); from athena_config import load; c = load("."); paths = c.get("repoPaths") or {}; print("\n".join(r["name"] + "\t" + paths.get(r["name"], "") for r in c["repos"]))')

if [ "$LINKS_ONLY" = 1 ]; then
  [ "$missing" -gt 0 ] && exit 1
  exit 0
fi

failed=0
echo
echo "도구 점검:"
for tool in git node pnpm; do
  if command -v "$tool" >/dev/null 2>&1; then
    ver="$("$tool" --version 2>/dev/null | head -1)"
    printf '  ✔ %-7s %s\n' "$tool" "$ver"
  else
    printf '  ✖ %-7s 없음\n' "$tool"
  fi
done

# 인증 정보는 출력하지 않고 종료 코드만 확인한다. 아테나 · 에이전트는 Claude Code 로만 켠다(2026-12-10) — claude 가 없거나 로그인 전이면 실패로 센다.
# codex 는 PR 자동 리뷰의 두 번째 리뷰어로만 쓴다 — 없어도 실패로 세지 않고 안내만 한다
if command -v claude >/dev/null 2>&1; then
  if claude auth status >/dev/null 2>&1; then printf '  ✔ claude 로그인됨\n'
  else printf '  ✖ claude 로그인 필요 — 이 폴더에서 claude 를 켜면 로그인을 묻는다\n'; failed=$((failed+1)); fi
else printf '  ✖ claude 없음 — 설치: curl -fsSL https://claude.ai/install.sh | bash\n'; failed=$((failed+1)); fi
if command -v codex >/dev/null 2>&1 && codex login status >/dev/null 2>&1; then printf '  ✔ codex 로그인됨(PR 자동 리뷰)\n'
else printf '  · codex 없음 또는 로그인 전 — PR 자동 리뷰는 claude 하나로 본다\n'; fi

echo
if [ "$missing" -gt 0 ]; then echo "⚠️  레포 $missing 개가 연결되지 않았습니다. 해당 에이전트는 동작하지 않습니다."; fi
if [ "$failed" -gt 0 ]; then echo "⚠️  도구 설치·패치 $failed 개가 실패했습니다(위 ✖ 줄). 고친 뒤 다시 실행하세요."; fi
if [ "$missing" -eq 0 ] && [ "$failed" -eq 0 ]; then echo "✅ 준비 완료. athena 폴더에서 로그인한 claude 를 실행하세요."; else exit 1; fi
