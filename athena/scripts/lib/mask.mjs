// 비밀값 가리기 — 모양만 보고 가린다(규칙: 값은 어디에도 남기지 않는다). 배우기 검토(learn-review.mjs) · PR 자동 리뷰(pr-auto.mjs)가 같이 쓴다
//   maskSecrets(text) → { masked, count }
const SECRET_PATTERNS = [
  /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(_authToken=)[^\s"'\\]+/g,
  /\b(npm_)[A-Za-z0-9]{20,}/g,
  /\b(github_pat_)[A-Za-z0-9_]{20,}/g,
  /\b(glpat-)[A-Za-z0-9_-]{16,}/g,
  /\b(gh[pousr]_)[A-Za-z0-9]{20,}/g,
  /\b(eyJ)[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g,
  /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"']+:)[^\s@"']+(?=@)/gi,
  /(--(?:password|passwd|token|secret|api-key|auth)[\s=]+)[^\s"']+/gi,
  { name: true, pattern: /(\b[A-Z][A-Z0-9_]*(?:_AUTH|_KEY|_TOKEN|_SECRET|_PASSWORD|_PASS|_PAT)\s*=\s*["']?)[^\s"';]+/g },
  /\b(sk-(?:ant-)?)[A-Za-z0-9_-]{16,}/g,
  /\b(xox[abpr]-)[A-Za-z0-9-]{10,}/g,
  /\b(AKIA)[A-Z0-9]{16}/g,
  { name: true, pattern: /((?:token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;\\]{6,}/gi },
  /(Bearer\s+)[A-Za-z0-9._-]{16,}/g,
]
// 이름만 보고 가리는 패턴({ name: true })은 따옴표 없는 값이 코드 모양이면 그대로 둔다 — 함수 호출 · 색인(`re.compile(` · `keys[`) · 여는 괄호.
//   `DEDUP_KEY = re.compile(r'…')` 가 `DEDUP_KEY = ***'…')` 로 깨져 리뷰어가 없는 문법 오류를 지적했다(PR #205 · 2026-10-31).
//   따옴표 안 값 · 그냥 글자 값(`API_KEY=abc…`)은 지금처럼 가린다
const CODE_VALUE = /^(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*[([]|[{[(])/
const looksLikeCode = (prefix, value) => !/["']$/.test(prefix) && CODE_VALUE.test(value)
// `_KEY` 이름의 따옴표 안 값이 소문자 이름표(`'syung.dev-mode'` · `"theme"`)면 그대로 둔다 — 저장소 · 설정 키 이름이지 비밀값이 아니다.
//   `const DEV_MODE_KEY = 'syung.dev-mode'` 가 `'***'` 로 가려져 리뷰어가 "키 값이 ***" 라고 막음 지적을 냈다(슝 PR #236 · 2026-12-02).
//   숫자 · 대문자가 섞였거나 · 따옴표로 닫히지 않았거나 · 길면(마디 16자 · 마디 3개 · 전체 40자 넘음) 지금처럼 가린다 — 마디가 많은 소문자 암호구절(`correct-horse-battery-staple`)도 가린다. _TOKEN · _SECRET · _PASSWORD 등은 예외 없음
//   이름에 비밀값을 뜻하는 말이 들어 있으면(`SECRET_KEY` · `JWT_SIGNING_KEY` · `API_KEY` …) 값 모양과 상관없이 늘 가린다 — 말 목록은 넓게(애매하면 가린다 · PR #401 리뷰)
const PLAIN_LABEL = /^[a-z]{1,16}(?:[.:_-][a-z]{1,16}){0,2}$/
const SECRET_NAME = /SECRET|PRIVATE|API|ACCESS|AUTH|SIGN|PASS|TOKEN|CRED|CRYPT|CIPHER|HMAC|JWT|MASTER|CLIENT|LICEN[CS]E|SESSION|SALT|SEED|SSH|PGP|GPG|AES|RSA/
const looksLikeLabel = (prefix, value, after) => {
  const [, name = '', quote] = prefix.match(/([A-Z0-9_]*)_KEY\s*=\s*(["'])$/) ?? []
  return Boolean(quote) && !SECRET_NAME.test(name) && after === quote && value.length <= 40 && PLAIN_LABEL.test(value)
}

export const maskSecrets = (text) => {
  let masked = text
  let count = 0
  for (const entry of SECRET_PATTERNS) {
    const { pattern, name = false } = entry instanceof RegExp ? { pattern: entry } : entry
    masked = masked.replace(pattern, (whole, prefix, ...rest) => {
      const value = whole.slice(prefix.length)
      if (name && looksLikeCode(prefix, value)) return whole
      if (name) {
        // replace 콜백 끝 두 인자는 (위치, 원문) — 값 바로 뒤 글자로 따옴표가 닫혔는지 본다
        const offset = /** @type {number} */ (rest.at(-2))
        const source = /** @type {string} */ (rest.at(-1))
        if (looksLikeLabel(prefix, value, source[offset + whole.length])) return whole
      }
      count += 1
      return `${prefix}***`
    })
  }
  return { masked, count }
}

// maskSecrets 에 더해 값 이름만 보고(cookie · session_id · Basic …) 넓게 가린다 — 로그 · QA 결과 · Jev 로 보내는 글에 쓴다
const SECRET_WORD = String.raw`[\w-]*(?:pass(?:word|wd)?|token|secret|api[-_]?key|authori[sz]ation|auth(?!or)|credential|cookie|session[-_]?id|private[-_]?key|otp)[\w-]*`

/** @param {unknown} text */
export const maskText = (text) => maskSecrets(String(text ?? '')).masked
  // 이름은 낱말이 시작하는 자리에서만 찾는다 — 없으면 낱말 글자만 길게 이어진 줄(16진수 · 압축한 코드 6만 자)에서 자리마다 다시 훑어 몇 초가 걸린다(맞는 것은 같다 — 앞의 [\w-]* 가 낱말 처음까지 삼킨다)
  .replace(new RegExp(`(?<![\\w-])(${SECRET_WORD})=([^&;\\s"']+)`, 'gi'), '$1=***')
  .replace(new RegExp(`("${SECRET_WORD}"\\s*:\\s*)"[^"]*"`, 'gi'), '$1"***"')
  .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 ***')
  .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***')
