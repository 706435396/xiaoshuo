#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""规则驱动的 HTML 抽取：CSS 选择器 + 正则兜底 + 链接规范化。"""

import re
from urllib.parse import urljoin

from bs4 import BeautifulSoup


def soup_of(html):
    return BeautifulSoup(html or '', 'html.parser')


def one_text(soup, rule, default=''):
    """rule 支持字符串(CSS 选择器) 或 {css, attr, regex, index}。"""
    if not rule:
        return default
    node = None
    if isinstance(rule, dict):
        if rule.get('regex'):
            m = re.search(rule['regex'], str(soup), re.S | re.I)
            if not m:
                return default
            return (m.group(1) if m.groups() else m.group(0)).strip()
        css = rule.get('css')
        idx = int(rule.get('index', 0))
        attr = rule.get('attr')
    else:
        css, idx, attr = rule, 0, None
    if css:
        try:
            found = soup.select(css)
        except Exception:
            found = []
        if found:
            node = found[idx] if idx < len(found) else None
    if node is None:
        return default
    if attr:
        return (node.get(attr) or '').strip()
    return node.get_text('\n', strip=True)


def many_links(soup, rule, base_url=''):
    """抽取链接列表，返回 [(标题, 绝对URL), ...]。"""
    if not rule:
        return []
    css = rule.get('css') if isinstance(rule, dict) else rule
    title_rule = rule.get('title') if isinstance(rule, dict) else None
    limit = int(rule.get('limit', 0)) if isinstance(rule, dict) else 0
    if not css:
        return []
    try:
        nodes = soup.select(css)
    except Exception:
        return []
    if limit > 0:
        nodes = nodes[:limit]
    out = []
    for n in nodes:
        href = n.get('href') or n.get('data-href') or ''
        if not href:
            continue
        url = urljoin(base_url, href)
        if url.startswith('javascript:'):
            continue
        title = one_text(n, title_rule) if title_rule else (n.get('title') or n.get_text(' ', strip=True))
        out.append((title.strip(), url))
    return out


def next_page(soup, rule, base_url=''):
    """抽取“下一页”链接，找不到返回 None。"""
    if not rule:
        return None
    css = rule.get('css') if isinstance(rule, dict) else rule
    if not css:
        return None
    try:
        nodes = soup.select(css)
    except Exception:
        return None
    for n in nodes:
        txt = n.get_text(' ', strip=True)
        if any(k in txt for k in ('下一页', '下页', '末页', '>', '›', '»')) or n.get('rel') == ['next']:
            href = n.get('href') or ''
            if href and not href.startswith('javascript:'):
                return urljoin(base_url, href)
    return None


def chapter_content(soup, rule):
    """抽取正文：优先 CSS 节点，其次 regex，返回纯文本。"""
    if not rule:
        return ''
    if isinstance(rule, dict) and rule.get('regex'):
        m = re.search(rule['regex'], str(soup), re.S | re.I)
        return (m.group(1) if m and m.groups() else m.group(0) if m else '')
    css = rule.get('css') if isinstance(rule, dict) else rule
    remove = rule.get('remove') if isinstance(rule, dict) else None
    if not css:
        return ''
    try:
        nodes = soup.select(css)
    except Exception:
        nodes = []
    if not nodes:
        return ''
    parts = []
    for node in nodes:
        if remove:
            for sel in remove:
                for bad in node.select(sel):
                    bad.decompose()
        parts.append(node.get_text('\n', strip=True))
    return '\n'.join(parts)
