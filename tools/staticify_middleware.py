#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 functions/_middleware.js 的运行时注入内容写死进静态 HTML，
从而在保留页面完全一致的前提下删除 middleware（省掉每页 1 次 Pages Function 调用）。

注入逻辑与 _middleware.js 逐条对齐，用相同的 data-sy-* 标记保证幂等。
覆盖范围：根目录 *.html + book/*.html + category/*.html。
章节页由 chapter-static Worker 直接返回 R2 内容，本就不经 middleware，无需处理。

用法：
  python tools/staticify_middleware.py --dry-run          # 只报告，不改文件
  python tools/staticify_middleware.py --apply            # 实际写入
  python tools/staticify_middleware.py --file <path>      # 只处理单个文件（调试）
"""
import os
import re
import sys
import argparse

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 与 _middleware.js 完全一致的注入常量
AD_VER, ADSLOTS_VER, AGE_VER = '5', '6', '2'
POPUNDER_VER, POPUP_VER, CONTROLLED_VER = '2', '5', '5'
MOBILE_VER, READER_VER, HOME_VER = '2', '2', '1'

THEME_TAG = '<link rel="stylesheet" href="/theme.css" data-sy-theme="1">'
MOBILE_TAG = '<link rel="stylesheet" href="/mobile-adapt.css?v=' + MOBILE_VER + '" data-sy-mobile="1">'
POPUP_TAG = '<script src="/adpopup.js?v=' + POPUP_VER + '" data-sy-float="1"></script>'
POPUNDER_TAG = '<script src="/popunder.js?v=' + POPUNDER_VER + '" data-sy-pop="1"></script>'
READER_TAG = '<script src="/reader-enhance.js?v=' + READER_VER + '" data-sy-reader="1"></script>'
HOME_TAG = '<script src="/home-mobile.js?v=' + HOME_VER + '" data-sy-home="1"></script>'
CONTROLLED_TAG = '<script src="/controlled-ads.js?v=' + CONTROLLED_VER + '" data-sy-controlled="1"></script>'
REDESIGN_MOBILE_CSS = (
    '<style data-sy-redesign-mobile="1">'
    'html,body{overflow-x:hidden}'
    '@media(max-width:760px){'
    '.head-row{gap:8px}.logo{font-size:16px}.logo .moon{font-size:18px}'
    '.search{max-width:none}.search input{padding:9px 10px;font-size:13px}'
    '.head-actions{gap:5px}.hbtn{height:34px;padding:0 9px;font-size:12px}.hbtn .ic{display:none}'
    '#bgCharacter{width:100%!important;opacity:.08!important}.wrap{padding:0 14px}'
    '.head-actions .hbtn:not(.primary){display:none!important}'
    '}'
    '@media(max-width:520px){.head-actions .hbtn:not(.primary){display:none}.head-actions{display:flex;gap:0}.hbtn.primary{padding:0 8px;font-size:12px}.logo{font-size:0;gap:0}.logo .moon{font-size:20px}.search{margin-left:0;max-width:none}}'
    '</style>'
)


def detect_newline(raw_bytes):
    # git 仓库与 Pages 部署用的都是 LF（本地 core.autocrlf=true 才 checkout 成 CRLF）
    # 必须统一用 LF，才能与 middleware 运行时输出逐字节一致
    return '\n'


def transform(html, nl):
    """复刻 middleware 的所有注入步骤，返回 (新html, 改动标记列表)。"""
    changes = []

    # --- 1) 广告脚本破缓存版本号 ---
    def sub_once(pattern, repl, label):
        nonlocal html
        new, n = re.subn(pattern, repl, html)
        if n and new != html:   # 内容真的变化才算（避免写成相同值时误报）
            changes.append(label)
            html = new

    sub_once(r'(["\'])(/adboot\.js)(?!\?)', lambda m: m.group(1) + m.group(2) + '?v=' + AD_VER, 'adboot')
    sub_once(r'(["\'])(/adfoot\.js)(?!\?)', lambda m: m.group(1) + m.group(2) + '?v=' + AD_VER, 'adfoot')
    sub_once(r'(["\'])(/adslots\.js)(\?v=\d+)?', lambda m: m.group(1) + m.group(2) + '?v=' + ADSLOTS_VER, 'adslots')
    sub_once(r'(["\'])(/ads\.js)(?!\?)', lambda m: m.group(1) + m.group(2) + '?v=' + ADSLOTS_VER, 'ads')
    sub_once(r'(["\'])(/agegate\.js)(\?v=\d+)?', lambda m: m.group(1) + m.group(2) + '?v=' + AGE_VER, 'agegate')

    # --- 2) head 内注入：theme / mobile / popup / redesign css ---
    if 'data-sy-theme' not in html and re.search(r'</head>', html, re.I):
        html = re.sub(r'(</head>)', THEME_TAG + nl + r'\1', html, count=1, flags=re.I)
        changes.append('theme')
    if 'data-sy-mobile' not in html and re.search(r'</head>', html, re.I):
        html = re.sub(r'(</head>)', MOBILE_TAG + nl + r'\1', html, count=1, flags=re.I)
        changes.append('mobile')
    if 'data-sy-float' not in html and re.search(r'<head[^>]*>', html, re.I):
        html = re.sub(r'(<head[^>]*>)', lambda m: m.group(1) + nl + POPUP_TAG, html, count=1, flags=re.I)
        changes.append('popup')
    if 'name="sy-skip"' in html and 'data-sy-redesign-mobile' not in html and re.search(r'</head>', html, re.I):
        html = re.sub(r'(</head>)', REDESIGN_MOBILE_CSS + nl + r'\1', html, count=1, flags=re.I)
        changes.append('redesign-css')

    # --- 3) body 末尾注入：popunder / reader / home / controlled ---
    if '</body>' in html:
        for tag, marker, label in [
            (POPUNDER_TAG, 'data-sy-pop', 'popunder'),
            (READER_TAG, 'data-sy-reader', 'reader'),
            (HOME_TAG, 'data-sy-home', 'home'),
            (CONTROLLED_TAG, 'data-sy-controlled', 'controlled'),
        ]:
            if marker not in html:
                html = html.replace('</body>', tag + nl + '</body>', 1)
                changes.append(label)

    return html, changes


def collect_files(only=None):
    if only:
        return [os.path.abspath(only)]
    files = []
    for pattern in ('*.html', 'book/*.html', 'category/*.html'):
        import glob
        files += glob.glob(os.path.join(ROOT, pattern))
    return sorted(set(files))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--file', help='只处理单个文件')
    args = ap.parse_args()

    files = collect_files(args.file)
    need, already = 0, 0
    for path in files:
        raw = open(path, 'rb').read()
        nl = detect_newline(raw)
        html = raw.decode('utf-8', errors='replace')
        # 源本地可能是 CRLF（autocrlf），先规范成 LF 再处理，与 Pages 部署内容一致
        html = html.replace('\r\n', '\n')
        new_html, changes = transform(html, nl)
        if changes:
            need += 1
            rel = os.path.relpath(path, ROOT)
            print(('[需注入] ' if (args.dry_run or not args.apply) else '[已注入] ') +
                  rel + '  ' + ','.join(changes))
            if args.apply:
                open(path, 'wb').write(new_html.encode('utf-8'))
        else:
            already += 1

    print('\n汇总：共 %d 个文件 | 需注入 %d | 已完整(幂等) %d' % (len(files), need, already))
    if args.dry_run or not args.apply:
        print('（dry-run，未写入。加 --apply 实际执行）')


if __name__ == '__main__':
    main()
