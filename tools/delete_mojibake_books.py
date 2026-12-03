#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""删除无法恢复的乱码书籍（含书籍数据、详情、章节缓存、静态章节页）。

删除清单由 book/chapters/*.json 中残留的 PUA / U+FFFD 判定，
结果写入 tools/mojibake_deleted_ids.txt 供 R2 对象清理使用。
"""
import json
import os
import re
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CHAPTERS_DIR = os.path.join(ROOT, 'book', 'chapters')
BOOKS_PATH = os.path.join(ROOT, 'books.json')
PREVIEW_PATH = os.path.join(ROOT, 'book', '_preview.json')
STATIC_DIR = os.path.join(ROOT, 'chapter-static')
IDS_FILE = os.path.join(ROOT, 'tools', 'mojibake_deleted_ids.txt')
BAD_RE = re.compile('[\ue000-\uf8ff\ufffd]')

affected = []
for name in sorted(os.listdir(CHAPTERS_DIR)):
    if not re.fullmatch(r'\d+\.json', name):
        continue
    bid = name[:-5]
    with open(os.path.join(CHAPTERS_DIR, name), encoding='utf-8') as f:
        data = json.load(f)
    total = sum(len(BAD_RE.findall(c.get('text', ''))) for c in data.get('chapters', []))
    if total:
        affected.append(bid)

ids = set(affected)
# 已经删除过的两本若仍残留文件，也一并清理
ids |= {'85', '180'}

with open(BOOKS_PATH, encoding='utf-8') as f:
    books = json.load(f)
before = len(books)
books = [b for b in books if str(b.get('id')) not in ids]
with open(BOOKS_PATH, 'w', encoding='utf-8') as f:
    json.dump(books, f, ensure_ascii=False)

if os.path.exists(PREVIEW_PATH):
    with open(PREVIEW_PATH, encoding='utf-8') as f:
        preview = json.load(f)
    for bid in ids:
        preview.pop(bid, None)
    with open(PREVIEW_PATH, 'w', encoding='utf-8') as f:
        json.dump(preview, f, ensure_ascii=False)

removed_static = 0
for bid in ids:
    p = os.path.join(CHAPTERS_DIR, bid + '.json')
    if os.path.exists(p):
        os.remove(p)
    p = os.path.join(ROOT, 'book', bid + '.html')
    if os.path.exists(p):
        os.remove(p)
    p = os.path.join(STATIC_DIR, bid)
    if os.path.isdir(p):
        shutil.rmtree(p)
        removed_static += 1

with open(IDS_FILE, 'w', encoding='utf-8') as f:
    f.write('\n'.join(sorted(ids, key=int)) + '\n')

print('判定乱码书籍 %d 本；书籍总数 %d → %d；清理静态章节目录 %d 个' %
      (len(affected), before, len(books), removed_static))
print('删除清单：', ','.join(sorted(ids, key=int)))
