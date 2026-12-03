#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""通用小说采集器入口。

用法：
  python tools/crawler/run.py                       # 按配置跑全部启用源
  python tools/crawler/run.py --limit 5             # 本次最多抓 5 本
  python tools/crawler/run.py --only SOURCE_ID      # 只跑指定源
  python tools/crawler/run.py --dry-run             # 只发现不落盘（调试规则）
  python tools/crawler/run.py --config <path> --state <path> --out <dir>

工作流：抓到的 TXT 落盘后，用 upload.py 上传到线上，再由 auto-import.yml 自动入库。
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)

from core import load_config, validate_config
from fetcher import Fetcher
from state import State
from crawler import Crawler


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--config', default=os.path.join(HERE, 'sources.json'))
    ap.add_argument('--state', default=os.path.join(HERE, 'state.json'))
    ap.add_argument('--out', default=os.path.join(HERE, 'out'))
    ap.add_argument('--limit', type=int, default=0)
    ap.add_argument('--only', default='')
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    cfg = load_config(args.config)
    errs = validate_config(cfg)
    if errs:
        print('配置校验失败：')
        for e in errs:
            print(' -', e)
        sys.exit(2)

    enabled = [s for s in cfg['sources'] if s.get('enabled')]
    if not enabled:
        print('没有启用的采集源。请编辑 tools/crawler/sources.json 并设 enabled: true。')
        sys.exit(0)

    state = State(args.state)
    seeded = state.seed_from_books_json(os.path.join(ROOT, 'books.json'))
    if seeded:
        print(f'已从 books.json 载入 {seeded} 本已有书作为去重种子')

    fetcher = Fetcher(cfg['settings'])
    crawler = Crawler(cfg, state, fetcher)

    if args.dry_run:
        for source in enabled:
            if args.only and source['id'] != args.only:
                continue
            print(f'\n=== 试跑源: {source["id"]} ===')
            books = crawler.discover_books(source)
            print('前 5 本：')
            for t, u in books[:5]:
                print(f'  {t} -> {u}')
            if books:
                meta, err = crawler.discover_chapters(source, books[0][1])
                print('首本书：', (meta and meta['title']) or err,
                      '| 章节数', len(meta['chapters']) if meta else 0)
        print('\n试跑完成（未落盘）。')
        return

    total = crawler.run(args.out, args.limit, args.only)
    print(f'\n完成：本次产出 {total} 本，输出目录 {args.out}')
    print('抓取统计：', fetcher.stats)


if __name__ == '__main__':
    main()
