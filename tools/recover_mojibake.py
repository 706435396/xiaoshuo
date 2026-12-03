#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""修复 GBK 字节被按 GB18030 解码产生的乱码（PUA 私用区字符）。

用法：
  python tools/recover_mojibake.py --scan          # 只扫描，输出受影响书籍
  python tools/recover_mojibake.py --apply         # 就地修复 book/chapters/*.json
  python tools/recover_mojibake.py --apply --ids 5,20,129

原理：GB18030 把部分 GBK 双字节映射为 PUA（U+E000-U+F8FF）。
建立 2 字节 → PUA 的反向表，把 PUA 还原为原始字节，再按 GBK 解码。
"""
import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHAPTERS_DIR = os.path.join(ROOT, 'book', 'chapters')
PREVIEW_PATH = os.path.join(ROOT, 'book', '_preview.json')
BAD_RE = re.compile('[\ue000-\uf8ff\ufffd]')


def build_reverse_map():
    rev = {}
    for a in range(0x81, 0xff):
        for b in range(0x40, 0xff):
            raw = bytes([a, b])
            try:
                c = raw.decode('gb18030')
            except Exception:
                continue
            if len(c) == 1 and 0xe000 <= ord(c) <= 0xf8ff:
                rev.setdefault(c, raw)
    return rev


REV = build_reverse_map()


def repair(text):
    out = bytearray()
    for ch in text:
        if ch in REV:
            out += REV[ch]
        else:
            try:
                out += ch.encode('gbk')
            except Exception:
                out += ch.encode('gb18030', errors='replace')
    return out.decode('gbk', errors='replace')


def bad_count(s):
    return len(BAD_RE.findall(s or ''))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--scan', action='store_true')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--ids', default='')
    args = ap.parse_args()

    ids = [x.strip() for x in args.ids.split(',') if x.strip()]
    if not ids:
        ids = [f[:-5] for f in os.listdir(CHAPTERS_DIR) if f.endswith('.json')]

    affected, unrecoverable, recovered = [], [], []
    for bid in ids:
        path = os.path.join(CHAPTERS_DIR, bid + '.json')
        if not os.path.exists(path):
            continue
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        chapters = data.get('chapters', [])
        before = sum(bad_count(c.get('text', '')) for c in chapters)
        if not before:
            continue
        affected.append(bid)
        fixed = []
        for c in chapters:
            t = c.get('text', '')
            fixed.append(bad_count(repair(t)) if t else 0)
        after = sum(fixed)
        if after:
            unrecoverable.append((bid, before, after))
        else:
            recovered.append((bid, before))

    print('受影响书籍 %d 本；可完全恢复 %d 本；仍有残留 %d 本' %
          (len(affected), len(recovered), len(unrecoverable)))
    print('仍有残留（前 30）：', unrecoverable[:30])
    print('可完全恢复（前 30）：', recovered[:30])

    if args.apply:
        changed = 0
        for bid in ids:
            path = os.path.join(CHAPTERS_DIR, bid + '.json')
            if not os.path.exists(path):
                continue
            with open(path, encoding='utf-8') as f:
                data = json.load(f)
            chapters = data.get('chapters', [])
            before = sum(bad_count(c.get('text', '')) for c in chapters)
            if not before:
                continue
            for c in chapters:
                t = c.get('text', '')
                if t:
                    c['text'] = repair(t)
            after = sum(bad_count(c.get('text', '')) for c in chapters)
            if after < before:
                with open(path, 'w', encoding='utf-8') as f:
                    json.dump(data, f, ensure_ascii=False)
                changed += 1
        print('已写回 %d 个章节缓存文件' % changed)

        # 同步预览
        if os.path.exists(PREVIEW_PATH):
            with open(PREVIEW_PATH, encoding='utf-8') as f:
                preview = json.load(f)
            for bid in ids:
                entry = preview.get(bid)
                if entry and entry.get('first'):
                    entry['first'] = repair(entry['first'])
            with open(PREVIEW_PATH, 'w', encoding='utf-8') as f:
                json.dump(preview, f, ensure_ascii=False)
            print('已同步 _preview.json')


if __name__ == '__main__':
    main()
