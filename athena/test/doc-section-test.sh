#!/usr/bin/env bash
# 절 하나만 찍는 명령 시험 — scripts/doc-section.mjs 를 임시 md 로 돌린다(몇 초 · 네트워크 없음)
#
# 사용: test/doc-section-test.sh    → 항목마다 ✔/✖, 하나라도 ✖ 면 1
#
# 보는 것: 정확한 제목 → 그 절과 하위 절만(같은 수준의 다음 제목 앞까지) · 따옴표 · ` 를 빼고 견줌 · 든 글이 하나뿐이면 그 절 ·
# 같은 제목 둘 · 든 것 여럿 · 없음 → 후보 목록 + 종료 1(아무 절도 안 찍음) · 코드 펜스 안 # 줄은 제목 아님 · ##### 는 제목 아님 ·
# --list(줄 번호 · 수준 · 글자 수) · 사용법 · 없는 파일 → 종료 2
. "$(dirname "$0")/_lib.sh"   # 통과 줄 숨기기 — ATHENA_TEST_VERBOSE=1 이면 전부
set -uo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
DOC="$TMP/doc.md"
cat > "$DOC" <<'MD'
# 문서

머리말

## 켜기 — 레포마다

켜기 본문

### 바로 머지 앞의 리뷰 (넓은 수정만)

리뷰 본문

```sh
# 이건 제목이 아니다
## 이것도 아니다
```

##### 다섯 칸은 제목으로 치지 않는다

### 보안 검토 문

보안 본문

## `ship.sh --auto-push`

push 본문

## 흐름

흐름 본문

## 흐름

두 번째 흐름
MD
FAIL=0
ok() { echo "  ✔ $1"; }
bad() { echo "  ✖ $1"; FAIL=1; }
run() { OUT="$(node "$SRC/scripts/doc-section.mjs" "$@" 2>"$TMP/err")"; CODE=$?; ERR="$(cat "$TMP/err")"; }

echo "▶ 절 찍기"
run "$DOC" "켜기 — 레포마다"
[ $CODE -eq 0 ] && printf '%s' "$OUT" | head -1 | grep -qx '## 켜기 — 레포마다' && printf '%s' "$OUT" | grep -q '리뷰 본문' && printf '%s' "$OUT" | grep -q '보안 본문' \
  && ! printf '%s' "$OUT" | grep -q 'push 본문' && ok "정확한 제목 → 그 절 + 하위 절 · 같은 수준 다음 제목 앞까지" || bad "정확한 제목: $CODE $OUT"
run "$DOC" "보안 검토 문"
[ $CODE -eq 0 ] && printf '%s' "$OUT" | grep -q '보안 본문' && ! printf '%s' "$OUT" | grep -q 'push 본문' && ok "마지막 하위 절은 상위 수준 다음 제목 앞에서 끝" || bad "마지막 하위 절: $OUT"
run "$DOC" "'바로 머지 앞의 리뷰'"
[ $CODE -eq 0 ] && printf '%s' "$OUT" | head -1 | grep -q '^### 바로 머지 앞의 리뷰' && printf '%s' "$OUT" | grep -q '이건 제목이 아니다' \
  && printf '%s' "$OUT" | grep -q '다섯 칸은' && ! printf '%s' "$OUT" | grep -q '보안 본문' && ok "따옴표 빼고 · 든 글 하나 → 그 절 · 펜스 안 # · ##### 는 절을 끊지 않음" || bad "든 글 하나: $CODE $OUT"
run "$DOC" "ship.sh --auto-push"
[ $CODE -eq 0 ] && printf '%s' "$OUT" | grep -q 'push 본문' && ok "\` 를 빼고 견줌" || bad "백틱: $CODE $OUT"

echo "▶ 고르지 않음"
run "$DOC" "흐름"
[ $CODE -eq 1 ] && [ -z "$OUT" ] && printf '%s' "$ERR" | grep -q '2개다' && [ "$(printf '%s' "$ERR" | grep -c '## 흐름')" -eq 2 ] && ok "같은 제목 둘 → 후보 둘 · 종료 1 · 절 안 찍음" || bad "같은 제목 둘: $CODE $OUT $ERR"
run "$DOC" "문"
[ $CODE -eq 1 ] && [ -z "$OUT" ] && printf '%s' "$ERR" | grep -q '# 문서' && printf '%s' "$ERR" | grep -q '보안 검토 문' && ok "든 것 여럿 → 후보 · 종료 1" || bad "든 것 여럿: $CODE $ERR"
run "$DOC" "없는 제목"
[ $CODE -eq 1 ] && [ -z "$OUT" ] && printf '%s' "$ERR" | grep -q '찾지 못했다' && printf '%s' "$ERR" | grep -q '## 흐름' && ok "없음 → 제목 목록 · 종료 1" || bad "없음: $CODE $ERR"
run "$DOC" "이건 제목이 아니다"
[ $CODE -eq 1 ] && ok "펜스 안 # 줄은 제목으로 못 고름" || bad "펜스 안 제목: $CODE $OUT"

echo "▶ 목록 · 사용법"
run "$DOC" --list
[ $CODE -eq 0 ] && [ "$(printf '%s\n' "$OUT" | grep -c .)" -eq 7 ] && printf '%s' "$OUT" | grep -Eq '^ +9 +### 바로 머지 앞의 리뷰 \(넓은 수정만\)  \([0-9,]+자\)$' \
  && ! printf '%s' "$OUT" | grep -q '아니다' && ok "--list — 제목 7개 · 줄 번호 · 글자 수 · 펜스 · ##### 빼고" || bad "--list: $OUT"
run "$DOC"
[ $CODE -eq 2 ] && ok "제목 없이 → 종료 2" || bad "사용법 종료 코드 $CODE"
run "$TMP/none.md" "흐름"
[ $CODE -eq 2 ] && printf '%s' "$ERR" | grep -q '읽지 못했다' && ok "없는 파일 → 종료 2" || bad "없는 파일: $CODE $ERR"
echo "▶ 펜스 안 펜스"
# ```markdown 안의 ```js · ``` 는 닫는 펜스가 아니다(닫는 펜스 = 같은 문자 · 같거나 긴 길이 · 뒤에 공백만)
cat > "$TMP/nest.md" <<'MD'
# 문서

## 쓰는 법

````markdown
```js
## 예시
```
````

## 진짜 제목

진짜 본문
MD
run "$TMP/nest.md" --list
[ $CODE -eq 0 ] && [ "$(printf '%s\n' "$OUT" | grep -c .)" -eq 3 ] && printf '%s' "$OUT" | grep -q '## 진짜 제목' && ! printf '%s' "$OUT" | grep -q '예시' \
  && ok "--list — 펜스 안 펜스의 ## 는 제목 아님 · 뒤 진짜 제목은 나옴" || bad "펜스 안 펜스 --list: $OUT"
cat > "$TMP/nest3.md" <<'MD'
# 문서

```markdown
```js
## 예시
```

## 진짜 제목

진짜 본문
MD
run "$TMP/nest3.md" --list
[ $CODE -eq 0 ] && ! printf '%s' "$OUT" | grep -q '예시' && printf '%s' "$OUT" | grep -q '## 진짜 제목' \
  && ok "\`\`\`markdown 안 \`\`\`js 는 여는 펜스가 아니라 글 — 첫 \`\`\` 에서 닫힘" || bad "같은 길이 펜스 --list: $OUT"
run "$TMP/nest.md" "진짜 제목"
[ $CODE -eq 0 ] && printf '%s' "$OUT" | grep -q '진짜 본문' && ok "펜스 뒤 진짜 절을 찍는다" || bad "펜스 뒤 절: $CODE $OUT"
[ $FAIL -eq 0 ] && echo "✅ 통과" || echo "❌ 실패"
exit $FAIL
