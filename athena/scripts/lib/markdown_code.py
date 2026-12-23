"""Markdown 코드 블록(울타리) 밖의 줄 고르기 — 계획서 글에 든 예시 줄 · 제목을 진짜 줄로 읽지 않게(visual_check.py · hooks/ask-to-request.py 가 같이 쓴다).

규칙(CommonMark · lib/live-check.mjs outsideCode 와 같다):
  - 닫는 울타리는 여는 것과 같은 글자 · 같거나 긴 길이 · 뒤에 글 없음
  - 울타리 앞 공백은 3칸까지 — 목록 항목 안에서는 그 항목의 내용 칸부터 센다(`10. ` 안이면 4칸이 0칸이다). 더 들여썼으면 예시 글이다
  - 내용 칸보다 덜 들여쓴 글이 나오면 항목이 끝나고 그 안에서 연 울타리도 같이 끝난다(빈 줄은 아니다). 바로 앞 문단을 이어 쓴 줄은 항목을 끝내지 않는다
  - 문단 바로 뒤의 목록 표시는 글이 있고 번호가 1 일 때만 목록이다 — `설명` 다음 줄의 `2. 예시` 는 문단이다(이미 연 목록의 다음 항목은 아무 번호나)
  - HTML 주석(`<!--` 부터 `-->` 가 있는 줄까지)은 문단이 아니다 — 안의 울타리는 글이고, 끝난 바로 다음 줄은 새 블록이다
"""
import re

# ```코드``` 처럼 한 줄에서 닫은 것은 울타리가 아니다
FENCE = re.compile(r'(`{3,}(?=[^`]*$)|~{3,})(.*)$')
MARKER = re.compile(r'(?:[-*+]|\d{1,9}[.)])(?: +|$)')
RULE = re.compile(r'([-*_])(?: *\1){2,} *$')
# 문단을 이어 쓴 줄이 될 수 없는 시작(제목 · 인용)
BLOCK = re.compile(r'#{1,6}(?: |$)|>')
COMMENT = re.compile(r'<!--')
# 문단 바로 아래에 오면 그 문단을 제목으로 만드는 밑줄
UNDERLINE = re.compile(r'(?:=+|-+)$')


def outside_code(text: str) -> list:
    """코드 블록 밖의 줄(원문 그대로 · 빈 줄 포함)"""
    kept, columns, fence, comment, paragraph, empty_item = [], [], '', False, False, False
    for line in text.split('\n'):
        spread = line.expandtabs(4).rstrip()
        rest = spread.lstrip(' ')
        indent = len(spread) - len(rest)
        if fence:
            if not rest or indent >= (columns[-1] if columns else 0):
                close = FENCE.match(rest)
                if (close and close.group(1)[0] == fence[0] and len(close.group(1)) >= len(fence)
                        and not close.group(2).strip() and indent <= (columns[-1] if columns else 0) + 3):
                    fence = ''
                continue
            fence = ''  # 항목이 끝났다 — 이 줄은 코드 밖 글로 다시 본다
        if comment:
            if not rest or indent >= (columns[-1] if columns else 0):
                comment = '-->' not in rest
                kept.append(line)
                continue
            comment = False  # 항목이 끝나면 그 안의 주석도 끝난다
        if not rest:
            if empty_item:
                columns.pop()  # 글 없는 항목은 빈 줄에서 끝난다
            paragraph = empty_item = False
            kept.append(line)
            continue
        empty_item = False
        # 네 칸 넘게 들여쓴 줄은 새 블록을 열지 못한다 — 열린 문단이 있으면 그 문단의 이어진 줄이다
        outer = next((column for column in reversed(columns) if column <= indent), 0)
        starts = indent - outer <= 3 and any(pattern.match(rest) for pattern in (FENCE, MARKER, RULE, BLOCK, COMMENT))
        leaves = bool(columns) and indent < columns[-1]
        if leaves and paragraph and not starts:
            kept.append(line)
            continue
        while columns and indent < columns[-1]:
            columns.pop()
        continues = paragraph and not leaves
        too_deep = indent - (columns[-1] if columns else 0) > 3
        if continues and (too_deep or UNDERLINE.match(rest)):
            paragraph = too_deep
            kept.append(line)
            continue
        column = indent
        while column - (columns[-1] if columns else 0) <= 3 and not RULE.match(rest):
            marker = MARKER.match(rest)
            if not marker:
                break
            mark = marker.group(0).rstrip(' ')
            spaces = len(marker.group(0)) - len(mark)
            after = rest[len(marker.group(0)):]
            if continues and column == indent and (not after or (mark[0].isdigit() and int(mark[:-1]) != 1)):
                break
            rest = after
            # 표시 뒤 공백이 다섯 칸 이상이거나 글이 없으면 내용 칸은 표시 다음 한 칸이다
            columns.append(column + len(mark) + (spaces if rest and spaces <= 4 else 1))
            column += len(mark) + spaces
        empty_item = not rest
        indented_code = column - (columns[-1] if columns else 0) > 3
        opened = None if indented_code else FENCE.match(rest)
        if opened:
            fence, paragraph = opened.group(1), False
            continue
        in_comment = not indented_code and bool(COMMENT.match(rest))
        comment = in_comment and '-->' not in rest
        paragraph = bool(rest) and not in_comment and not indented_code and not RULE.match(rest) and not BLOCK.match(rest)
        kept.append(line)
    return kept
