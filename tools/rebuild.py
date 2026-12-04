#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
rebuild.py — 小说站统一构建入口

流程：
  1) build_books.py     : 由 R2 直链清单生成/更新 books.json（新书入库）
  2) auto_cover.py      : 给新入库的书按书名采集专属封面（存量书已标记，自动跳过）
  3) build_book_pages.js: 重建详情页 / 分类页 / sitemap

用法：
  python tools/rebuild.py                    # 完整构建
  python tools/rebuild.py --skip-books       # 跳过入库，只采集封面 + 重建页面
  python tools/rebuild.py --skip-cover       # 跳过封面采集
  python tools/rebuild.py --books-only       # 只跑入库

上传 TXT 前请单独跑自检：python tools/precheck_txt.py <目录>
"""

import os
import sys
import subprocess
import argparse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def run(cmd, cwd=ROOT):
    print('\n>>>', ' '.join(cmd), flush=True)
    r = subprocess.run(cmd, cwd=cwd)
    if r.returncode != 0:
        print('构建失败:', ' '.join(cmd), 'exit', r.returncode, file=sys.stderr)
        sys.exit(r.returncode)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--skip-books', action='store_true', help='跳过 build_books.py')
    ap.add_argument('--skip-cover', action='store_true', help='跳过 auto_cover.py')
    ap.add_argument('--books-only', action='store_true', help='只跑入库')
    args = ap.parse_args()

    if not args.skip_books:
        run([sys.executable, os.path.join(HERE, 'build_books.py')])
    if args.books_only:
        return
    if not args.skip_cover:
        run([sys.executable, os.path.join(HERE, 'auto_cover.py')])
    run(['node', os.path.join(HERE, 'build_book_pages.js')])
    # 生成的新页面需固化主题/广告脚本（已删除 middleware 运行时注入）
    run([sys.executable, os.path.join(HERE, 'staticify_middleware.py'), '--apply'])
    print('\n构建完成。', flush=True)


if __name__ == '__main__':
    main()
