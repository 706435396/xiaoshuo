#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""采集主流程：列表页 → 书籍页 → 章节页 → 组装 TXT → 自检 → 输出。"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from core import (clean_text, make_chapter_head, auto_chunk, normalize_title,
                  safe_filename, CHAPTER_RE)
from fetcher import Fetcher
from extract import soup_of, one_text, many_links, next_page, chapter_content
from state import State


class Crawler:
    def __init__(self, cfg, state, fetcher=None):
        self.cfg = cfg
        self.s = cfg['settings']
        self.state = state
        self.fetcher = fetcher or Fetcher(self.s)
        self.logs = []

    def log(self, msg):
        print(msg, flush=True)
        self.logs.append(msg)

    # ---------- 列表页：发现书籍 ----------
    def discover_books(self, source):
        cfg = self.s
        books = []
        seen_pages = set()
        queue = list(source['list'].get('start_urls') or [])
        max_pages = int(source['list'].get('max_pages', cfg['max_list_pages']))
        base = source['base_url']
        book_rule = source['list'].get('book_links') or source['book'].get('link_rule')
        next_rule = source['list'].get('next_page')
        while queue and len(seen_pages) < max_pages:
            url = queue.pop(0)
            if url in seen_pages:
                continue
            seen_pages.add(url)
            html, err = self.fetcher.get(url, source.get('encoding'))
            if not html:
                self.log(f'  [列表失败] {url} -> {err}')
                continue
            soup = soup_of(html)
            for title, link in many_links(soup, book_rule, base):
                books.append((title, link))
            np = next_page(soup, next_rule, url)
            if np and np not in seen_pages:
                queue.append(np)
        # 按 URL 去重
        out, seen = [], set()
        for t, u in books:
            if u in seen:
                continue
            seen.add(u)
            out.append((t, u))
        self.log(f'  发现 {len(seen_pages)} 个列表页 / {len(out)} 本书')
        return out

    # ---------- 书籍页：发现章节 ----------
    def discover_chapters(self, source, book_url):
        html, err = self.fetcher.get(book_url, source.get('encoding'))
        if not html:
            return None, err
        soup = soup_of(html)
        b = source['book']
        title = one_text(soup, b.get('title_rule'), default='')[:100]
        author = one_text(soup, b.get('author_rule'), default='')[:60]
        intro = one_text(soup, b.get('intro_rule'), default='')[:600]
        chapters = []
        seen = set()
        queue = [book_url]
        max_pages = int(b.get('max_pages', 1))
        visited = 0
        while queue and visited < max_pages:
            url = queue.pop(0)
            if url in seen:
                continue
            seen.add(url)
            visited += 1
            page_html = html if url == book_url else self.fetcher.get(url, source.get('encoding'))[0]
            if not page_html:
                continue
            psoup = soup_of(page_html)
            for ctitle, curl in many_links(psoup, b.get('chapter_rule'), book_url):
                if curl not in seen and not any(c[1] == curl for c in chapters):
                    chapters.append((ctitle, curl))
            if max_pages > 1:
                np = next_page(psoup, b.get('next_page'), url)
                if np and np not in seen:
                    queue.append(np)
        return {'title': title, 'author': author, 'intro': intro, 'chapters': chapters}, None

    # ---------- 章节页：抓正文 ----------
    def fetch_chapter(self, source, url):
        html, err = self.fetcher.get(url, source.get('encoding'))
        if not html:
            return None
        soup = soup_of(html)
        c = source['chapter']
        title = one_text(soup, c.get('title_rule'), default='')
        body = chapter_content(soup, c.get('content_rule'))
        return title, clean_text(body)

    # ---------- 组装整本 TXT ----------
    def build_book(self, source, meta, book_url):
        title = safe_filename(meta['title'] or '未命名')
        author = clean_text(meta['author']).split('\n')[0]
        author = re.sub(r'^作者[：:]\s*', '', author).strip()
        intro = clean_text(meta['intro']).split('\n')[0]
        chapters = meta['chapters']
        if not chapters:
            return None, '未发现章节链接'
        limit = int(self.s['max_chapters_per_book'])
        chapters = chapters[:limit]

        lines = [title]
        if author:
            lines.append('作者：' + author)
        if intro:
            lines.append('简介：' + intro)
        lines.append('')

        ok = 0
        for i, (ctitle, curl) in enumerate(chapters, 1):
            got = self.fetch_chapter(source, curl)
            if not got:
                continue
            page_title, body = got
            if len(body) < int(self.s['min_chapter_chars']):
                continue
            # 目录标题优先，章节页标题兜底（很多站章节页 h1 重复/泛化）
            head = make_chapter_head(ctitle or page_title, i)
            lines.append(head)
            lines.append(body)
            lines.append('')
            ok += 1
        if not ok:
            return None, '所有章节正文抓取失败或过短'

        text = '\n'.join(lines)
        # 自检：禁止 PUA/替换符
        if re.search(r'[\ue000-\uf8ff\ufffd]', text):
            text = re.sub(r'[\ue000-\uf8ff\ufffd]', '', text)
            if re.search(r'[\ue000-\uf8ff\ufffd]', text):
                return None, '含不可恢复乱码字符'

        fname = title
        if author and '作者' not in fname:
            fname += ' 作者：' + safe_filename(author, 30)
        fname = safe_filename(fname) + '.txt'
        return {'title': title, 'author': author, 'filename': fname,
                'text': text, 'chapters': ok}, None

    # ---------- 跑单个源 ----------
    def run_source(self, source, out_dir, limit):
        count = 0
        for title, url in self.discover_books(source):
            if count >= limit:
                break
            key = normalize_title(title) or url
            if self.state.has_book(key):
                continue
            meta, err = self.discover_chapters(source, url)
            if not meta:
                self.log(f'  [书籍失败] {title or url} -> {err}')
                continue
            book_title = title or meta['title']
            key = normalize_title(book_title) or url
            if self.state.has_book(key):
                continue
            book, err = self.build_book(source, meta, url)
            if not book:
                self.log(f'  [组装失败] {book_title} -> {err}')
                continue
            path = os.path.join(out_dir, book['filename'])
            with open(path, 'w', encoding='utf-8-sig', newline='\n') as f:
                f.write(book['text'])
            self.state.add(key, url, book_title, book['chapters'])
            count += 1
            self.log(f'  [产出] {book["filename"]} | {book["chapters"]} 章 | {len(book["text"])} 字')
        return count

    def run(self, out_dir, limit=None, only=None):
        os.makedirs(out_dir, exist_ok=True)
        limit = limit or int(self.s['max_books_per_run'])
        total = 0
        for source in self.cfg['sources']:
            if not source.get('enabled'):
                continue
            if only and source.get('id') != only:
                continue
            self.log(f'\n=== 源: {source["id"]} ({source.get("name", "")}) ===')
            try:
                total += self.run_source(source, out_dir, limit - total)
            except Exception as e:
                self.log(f'  [源异常] {source["id"]}: {e}')
        self.state.save()
        return total
