#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HTTP 抓取：限速、重试、robots.txt 遵守、编码探测。"""
import time
import urllib.robotparser
from urllib.parse import urlparse

import requests

from core import DEFAULT_SETTINGS


class Fetcher:
    def __init__(self, settings):
        self.s = settings
        self.session = requests.Session()
        self.session.headers.update({
            'User-Agent': settings.get('user_agent') or DEFAULT_SETTINGS['user_agent'],
            'Accept-Language': 'zh-CN,zh;q=0.9',
        })
        self._last = {}
        self._robots = {}
        self._allowed_cache = {}
        self.stats = {'requests': 0, 'failed': 0, 'robots_blocked': 0, 'bytes': 0}

    def _delay(self, url):
        host = urlparse(url).netloc
        d = float(self.s.get('request_delay', 1))
        if d <= 0:
            return
        gap = time.time() - self._last.get(host, 0)
        if gap < d:
            time.sleep(d - gap)
        self._last[host] = time.time()

    def _robots_ok(self, url):
        if not self.s.get('respect_robots', True):
            return True
        p = urlparse(url)
        base = f'{p.scheme}://{p.netloc}'
        if url in self._allowed_cache:
            return self._allowed_cache[url]
        rp = self._robots.get(base)
        if rp is None:
            rp = urllib.robotparser.RobotFileParser()
            rp.set_url(base + '/robots.txt')
            try:
                rp.read()
            except Exception:
                rp = None
            self._robots[base] = rp
        ok = True if rp is None else rp.can_fetch(self.s.get('user_agent') or '*', url)
        self._allowed_cache[url] = ok
        return ok

    def get(self, url, encoding=None):
        """返回 (text, None) 或 (None, 错误原因)。"""
        if not self._robots_ok(url):
            self.stats['robots_blocked'] += 1
            return None, 'robots.txt 禁止抓取'
        self._delay(url)
        last_err = ''
        for attempt in range(int(self.s.get('retries', 2)) + 1):
            try:
                r = self.session.get(url, timeout=self.s.get('timeout', 20))
                self.stats['requests'] += 1
                if r.status_code != 200:
                    last_err = f'HTTP {r.status_code}'
                    if 400 <= r.status_code < 500:
                        break
                    continue
                raw = r.content
                self.stats['bytes'] += len(raw)
                # 编码优先级：配置指定 > HTTP 声明 > 页面 meta > chardet/apparent > utf-8
                enc = encoding or 'auto'
                if enc and enc.lower() != 'auto':
                    text = raw.decode(enc, errors='replace')
                else:
                    text = self._decode_auto(raw, r)
                return text, None
            except Exception as e:
                last_err = str(e)[:150]
        self.stats['failed'] += 1
        return None, last_err

    @staticmethod
    def _decode_auto(raw, resp):
        # 先看 HTTP header charset
        ctype = resp.headers.get('Content-Type', '')
        m = None
        if 'charset=' in ctype.lower():
            m = ctype.lower().split('charset=')[1].split(';')[0].strip().strip('"')
        for enc in [m, resp.apparent_encoding, 'utf-8', 'gb18030']:
            if not enc:
                continue
            try:
                return raw.decode(enc)
            except Exception:
                continue
        return raw.decode('utf-8', errors='replace')
