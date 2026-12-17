#!/usr/bin/env python3
"""pane 에서 도는 Claude 대화의 모델 이름 — delegate.sh 가 작은 수정을 Opus pane 에 이어 보냈는지 알릴 때 쓴다.

사용: python3 pane_model.py <아테나 루트> <pane id>   → 모델 이름 한 줄. 모르면 아무것도 안 찍는다
pane 기록(state/pane-sessions/<pane>.json)의 세션 id 로 대화 기록을 찾아 마지막 답의 message.model 을 읽는다. 대화 본문은 찍지 않는다."""
import json
import os
import pathlib
import re
import sys

TAIL_BYTES = 2_000_000  # 긴 대화도 끝부분만 읽는다 — 큰 도구 결과 몇 개가 끼어도 마지막 답이 들어온다


def last_model(transcript):
    """대화 기록 끝에서 가장 가까운 답의 모델 — 없으면 빈 글. <synthetic>(오류 안내처럼 모델이 쓰지 않은 답)은 건너뛴다"""
    with open(transcript, 'rb') as handle:
        handle.seek(max(0, os.path.getsize(transcript) - TAIL_BYTES))
        lines = handle.read().decode('utf-8', 'replace').split('\n')  # splitlines 는 글 안의 U+2028 에서도 줄을 끊는다
    for line in reversed(lines):
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or row.get('type') != 'assistant' or row.get('isSidechain'):
            continue
        message = row.get('message')
        model = message.get('model') if isinstance(message, dict) else None
        if isinstance(model, str) and re.fullmatch(r'[\w.:@\[\]/-]+', model):
            return model
    return ''


def pane_model(athena_dir, pane):
    """pane 기록이나 대화 기록이 없거나 깨졌으면 빈 글"""
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,32}', pane):
        return ''
    try:
        record = json.loads((pathlib.Path(athena_dir) / '.pack-data' / 'state' / 'pane-sessions' / f'{pane}.json').read_text(encoding='utf-8'))
        session = str(record.get('session') or '')
        if not re.fullmatch(r'[\w-]{8,64}', session):
            return ''
        projects = pathlib.Path(os.environ.get('CLAUDE_CONFIG_DIR') or pathlib.Path.home() / '.claude') / 'projects'
        found = sorted(projects.glob(f'*/{session}.jsonl'), key=lambda path: path.stat().st_mtime)
        return last_model(found[-1]) if found else ''
    except (OSError, ValueError, AttributeError):
        return ''


if __name__ == '__main__' and len(sys.argv) == 3:
    model_name = pane_model(sys.argv[1], sys.argv[2])
    if model_name:
        print(model_name)
