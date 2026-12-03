#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""配置加载、文本清洗、去重键等公共工具。仅用 Python 标准库。"""
import json
import os
import re
import sys

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

DEFAULT_SETTINGS = {
    "user_agent": "NovelArchiver/1.0 (+https://shenye.72tool.com/contact.html)",
    "request_delay": 1.0,          # 每次请求之间的最小间隔（秒），请勿设为 0
    "timeout": 20,
    "retries": 2,
    "respect_robots": True,        # 强烈建议保持 true
    "max_list_pages": 5,
    "max_books_per_run": 20,
    "max_chapters_per_book": 3000,
    "min_chapter_chars": 60,
    "chars_per_chunk": 2000,       # 无章节标记时的自动分段长度
}

# 与站点 _txtcheck.js / precheck_txt.py 保持一致的硬禁止字符
BAD_CHARS = re.compile(r'[\ue000-\uf8ff\ufffd\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]')
ILLEGAL_FN = re.compile(r'[\\/:*?"<>|\r\n\t]')
CHAPTER_RE = re.compile(
    r'^\s*(?:第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章卷回部篇节集]|[Cc]hapter\s+\d+|'
    r'序章|序言|前言|引言|后记|尾声|楔子|番外|[一二三四五六七八九十百千]+\s*[、﹑.．]|'
    r'[（(][一二三四五六七八九十百千]+[)）]|\d+\s*[、.．])'
)


def load_config(path):
    with open(path, encoding='utf-8') as f:
        cfg = json.load(f)
    settings = dict(DEFAULT_SETTINGS)
    settings.update(cfg.get('settings') or {})
    cfg['settings'] = settings
    cfg['sources'] = cfg.get('sources') or []
    return cfg


def validate_config(cfg):
    errs = []
    if not isinstance(cfg.get('sources'), list):
        errs.append('sources 必须是数组')
        return errs
    for i, s in enumerate(cfg['sources']):
        for k in ('id', 'base_url'):
            if not s.get(k):
                errs.append(f'sources[{i}] 缺少 {k}')
        for sec in ('list', 'book', 'chapter'):
            if not isinstance(s.get(sec), dict):
                errs.append(f'sources[{i}] 缺少 {sec} 配置对象')
    return errs


def normalize_title(s):
    """用于去重的归一化书名：去空白/标点、去非法字符、转小写。"""
    s = BAD_CHARS.sub('', str(s or ''))
    s = re.sub(r'[\s\-_()（）\[\]【】·.,，。!！?？:：]+', '', s)
    return s.lower()


def safe_filename(s, maxlen=80):
    s = BAD_CHARS.sub('', str(s or '')).strip()
    s = ILLEGAL_FN.sub('', s)
    s = re.sub(r'\s+', ' ', s).strip(' .')
    return s[:maxlen] or '未命名'


def clean_text(s):
    """清洗正文：去 PUA/控制字符、统一空白、去空行、过滤常见广告行。"""
    s = s or ''
    s = re.sub(r'<br\s*/?>', '\n', s, flags=re.I)
    s = s.replace('\u3000', ' ').replace('\xa0', ' ')
    s = BAD_CHARS.sub('', s)
    lines = []
    for raw in s.splitlines():
        line = raw.strip()
        if not line:
            continue
        # 广告行过滤（短且含典型推广词）
        if len(line) < 120 and re.search(
                r'(请收藏|记住本站|最新网址|手机阅读|本站域名|请输入网址|www\.\S+\.(com|net|org)|'
                r'笔趣阁|最新章节请|用手机看|搜索.*小说)', line):
            continue
        lines.append(line)
    return '\n'.join(lines)


def make_chapter_head(title, index, fallback='正文'):
    """生成能被阅读页识别的章节标题（独立成行）。"""
    head = clean_text(title or '').split('\n')[0][:60] or fallback
    if not CHAPTER_RE.match(head):
        head = f'第{index}章 {head}'
    return head


def auto_chunk(text, size):
    """无章节标记时按字数自动分段，返回 [(标题, 正文), ...]。"""
    paras = [p.strip() for p in text.split('\n') if p.strip()]
    chunks, buf, count = [], [], 0
    for p in paras:
        if count and count + len(p) > size:
            chunks.append(('\n'.join(buf),))
            buf, count = [], 0
        buf.append(p)
        count += len(p)
    if buf:
        chunks.append(('\n'.join(buf),))
    return [(f'第{i + 1}章', c[0]) for i, c in enumerate(chunks)]
