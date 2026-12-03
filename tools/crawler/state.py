#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""采集状态：已抓书名/URL 记录，用于断点续跑与去重。"""
import json
import os
import time


class State:
    def __init__(self, path):
        self.path = path
        self.data = {'version': 1, 'updated_at': 0, 'books': {}, 'urls': {}}
        if os.path.exists(path):
            try:
                with open(path, encoding='utf-8') as f:
                    d = json.load(f)
                if isinstance(d, dict):
                    self.data.update(d)
            except Exception:
                pass

    def has_book(self, key):
        return key in self.data['books']

    def has_url(self, url):
        return url in self.data['urls']

    def add(self, book_key, url, title, chapters):
        now = int(time.time())
        self.data['books'][book_key] = {'title': title, 'at': now, 'chapters': chapters}
        if url:
            self.data['urls'][url] = now
        self.data['updated_at'] = now

    def save(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.path)) or '.', exist_ok=True)
        tmp = self.path + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(self.data, f, ensure_ascii=False, indent=1)
        os.replace(tmp, self.path)

    def seed_from_books_json(self, path):
        """用现有 books.json 的书名做种子，避免重复抓站内已有书。"""
        if not os.path.exists(path):
            return 0
        n = 0
        try:
            with open(path, encoding='utf-8') as f:
                books = json.load(f)
            for b in books:
                from core import normalize_title
                k = normalize_title(b.get('title'))
                if k and k not in self.data['books']:
                    self.data['books'][k] = {'title': b.get('title'), 'at': 0, 'chapters': 0, 'seed': True}
                    n += 1
        except Exception:
            pass
        return n
