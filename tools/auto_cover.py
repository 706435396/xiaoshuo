#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
auto_cover.py — 按书名从 danryoku 采集专属封面（只处理新书）

设计要点：
  1. 只处理 books.json 中没有 custom_cover 字段的书；存量书（137 张循环图库）不受影响。
  2. 中文书名先经 MyMemory 免费接口译成英文关键词，再搜 danryoku（英文站，中文书名搜索无结果）。
     翻译失败或搜不到时，按分类回退到通用关键词，最后再回退到取模图库。
  3. NSFW 过滤：搜索结果文章带 category-nsfw 类目直接跳过；标题/图片 alt 命中敏感词跳过。
  4. 图片裁成 450x600（3:4）JPEG，存到 pcover/book/<id>.jpg，并写回 books.json 的 custom_cover 字段。
  5. 采集失败不写标记（保留无字段状态），供定时任务下次重试；成功后才写 custom_cover。
  6. 全程只依赖 Python 标准库 + Pillow（无需 requests），适合本地构建流程与 GitHub Actions。

用法：
  python tools/auto_cover.py --mark-existing # 首次使用：给存量书打标记（空 custom_cover），之后只采新书
  python tools/auto_cover.py                 # 处理所有「无 custom_cover 字段」的新书
  python tools/auto_cover.py --limit 5       # 只处理前 5 本（冒烟测试）
  python tools/auto_cover.py --dry-run       # 只预览不落盘
  python tools/auto_cover.py --force         # 连已有 custom_cover 的书也重采
  python tools/auto_cover.py --no-translate  # 跳过翻译，直接用分类兜底词
"""

import os
import re
import sys
import json
import time
import html
import argparse
import urllib.parse
import urllib.request
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
BOOKS_PATH = os.path.join(ROOT, 'books.json')
OUT_DIR = os.path.join(ROOT, 'pcover', 'book')
CACHE_PATH = os.path.join(HERE, 'cover_translate_cache.json')

SITE = 'https://danryoku.com/'
IMG_HOST = 'img.danryoku.com'
TRANSLATE_API = 'https://api.mymemory.translated.net/get'
UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36'

COVER_W, COVER_H = 450, 600

# 分类 -> danryoku 搜索兜底词（站点以 cosplay 写真为主）
CATEGORY_FALLBACK = {
    '都市激情': 'cosplay girl',
    '校园之恋': 'cosplay schoolgirl',
    '人妻熟女': 'cosplay mature',
    '家庭乱伦': 'cosplay girl',
    '经验故事': 'cosplay',
    '真实体验': 'cosplay',
    '猎奇另类': 'cosplay',
    '短篇笑话': 'cosplay',
    '古典武侠': 'cosplay chinese',
    '91博客': 'cosplay',
    '玄幻奇幻': 'cosplay fantasy',
    '同人': 'cosplay anime',
    '科幻末世': 'cosplay scifi',
    '武侠': 'cosplay chinese',
    '历史军事': 'cosplay',
    '游戏竞技': 'cosplay game',
    '悬疑灵异': 'cosplay',
    '言情情感': 'cosplay girl',
    '都市': 'cosplay girl',
    '校园青春': 'cosplay schoolgirl',
}
DEFAULT_FALLBACK = 'cosplay'

# NSFW 标题关键词（小写匹配）
NSFW_WORDS = re.compile(
    r'\b(nsfw|nude|naked|porn|hentai|xxx|explicit|lewd|eros|orgy|fetish|bdsm|sex)\b',
    re.I,
)

# 翻译后搜索词里需要剔除的虚词
STOP_WORDS = re.compile(r'\b(the|a|an|of|and|my|his|her|with|in|on|at|to|for|is|are)\b', re.I)


def log(*args):
    print(*args, flush=True)


def http_get(url, timeout=25, referer=None):
    """返回 (bytes, final_url)；失败返回 (None, url)。"""
    headers = {'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9'}
    if referer:
        headers['Referer'] = referer
    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read(), resp.geturl()
    except Exception as e:
        log('  [http] 失败:', url[:110], '->', str(e)[:100])
        return None, url


def load_cache():
    if os.path.exists(CACHE_PATH):
        try:
            with open(CACHE_PATH, encoding='utf-8') as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def save_cache(cache):
    with open(CACHE_PATH, 'w', encoding='utf-8') as f:
        json.dump(cache, f, ensure_ascii=False, indent=1)


def translate(text, cache, no_translate=False):
    """中文书名 -> 英文搜索词。带磁盘缓存，失败返回空串。"""
    text = (text or '').strip()
    if not text:
        return ''
    if text in cache:
        return cache[text]
    if no_translate:
        cache[text] = ''
        return ''
    url = TRANSLATE_API + '?' + urllib.parse.urlencode({
        'q': text[:120], 'langpair': 'zh-CN|en',
    })
    body, _ = http_get(url, timeout=15)
    result = ''
    if body:
        try:
            data = json.loads(body.decode('utf-8'))
            result = data.get('responseData', {}).get('translatedText', '') or ''
            # 过滤 MyMemory 的占位符/错误响应
            if data.get('responseStatus') != 200 or 'MYMEMORY WARNING' in result.upper():
                result = ''
        except Exception:
            result = ''
    cache[text] = result
    return result


def build_keywords(book, cache, no_translate=False):
    """生成候选搜索词列表（按优先级）：整句翻译 -> 核心词 -> 分类兜底。"""
    title = re.sub(r'[《》「」【】\[\]（）()]', ' ', book.get('title') or '')
    title = re.sub(r'\s+', ' ', title).strip()
    en = translate(title, cache, no_translate)
    keywords = []
    if en:
        keywords.append(en.strip())
        core = STOP_WORDS.sub(' ', en)
        core = re.sub(r'[^A-Za-z0-9 ]+', ' ', core)
        core = re.sub(r'\s+', ' ', core).strip()
        if core and core.lower() not in [k.lower() for k in keywords]:
            keywords.append(core)
    fb = CATEGORY_FALLBACK.get(book.get('category') or '', DEFAULT_FALLBACK)
    if fb.lower() not in [k.lower() for k in keywords]:
        keywords.append(fb)
    # 最终兜底：通用 cosplay，保证新书总能拿到一张 SFW 实拍封面
    if DEFAULT_FALLBACK.lower() not in [k.lower() for k in keywords]:
        keywords.append(DEFAULT_FALLBACK)
    return keywords


def parse_search(html_text):
    """从搜索结果页提取 (文章URL, 标题, 是否NSFW)。"""
    results = []
    for m in re.finditer(r'<article\b([^>]*)>(.*?)</article>', html_text, re.S | re.I):
        attrs, block = m.group(1), m.group(2)
        is_nsfw = bool(re.search(r'category-nsfw', attrs, re.I))
        title_m = re.search(r'<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', block, re.S | re.I)
        if not title_m:
            continue
        url = html.unescape(title_m.group(1))
        title = html.unescape(re.sub(r'<[^>]+>', '', title_m.group(2))).strip()
        if NSFW_WORDS.search(title):
            is_nsfw = True
        results.append((url, title, is_nsfw))
    return results


def parse_article_images(html_text):
    """从文章页提取正文图片 URL（优先 data-lazy-src，排除站内 logo/头像）。"""
    urls = []
    for m in re.finditer(r'<img\b[^>]*>', html_text, re.I | re.S):
        tag = m.group(0)
        src = ''
        for attr in ('data-lazy-src', 'data-src', 'src'):
            am = re.search(attr + r'="([^"]+)"', tag, re.I)
            if am and am.group(1).startswith('http'):
                src = html.unescape(am.group(1))
                break
        if not src or IMG_HOST not in src:
            continue
        if 'avatar' in src.lower() or 'cropped-' in src.lower() or 'logo' in src.lower():
            continue
        alt = re.search(r'alt="([^"]*)"', tag, re.I)
        if alt and NSFW_WORDS.search(html.unescape(alt.group(1))):
            continue
        if src not in urls:
            urls.append(src)
    return urls


def crop_cover(src_path, dst_path):
    """居中偏上裁成 3:4，保存 JPEG。返回 True/False。"""
    try:
        im = Image.open(src_path).convert('RGB')
        w, h = im.size
        if w < 200 or h < 200:
            return False
        target_ratio = COVER_W / COVER_H
        if w / h > target_ratio:            # 太宽 -> 裁左右
            nw = int(h * target_ratio)
            x = (w - nw) // 2
            im = im.crop((x, 0, x + nw, h))
        else:                                # 太高 -> 裁上下（略偏上保留主体）
            nh = int(w / target_ratio)
            y = int((h - nh) * 0.38)
            im = im.crop((0, y, w, y + nh))
        im = im.resize((COVER_W, COVER_H), Image.LANCZOS)
        im.save(dst_path, 'JPEG', quality=85, optimize=True)
        return True
    except Exception as e:
        log('  [crop] 失败:', str(e)[:100])
        return False


def fetch_one_cover(book, cache, no_translate=False, delay=0.6):
    """返回 (cover_rel_path, note)；失败返回 (None, note)。"""
    keywords = build_keywords(book, cache, no_translate)
    log('  关键词:', ' | '.join(keywords[:3]))

    articles = []
    used_kw = ''
    for kw in keywords[:3]:
        url = SITE + '?s=' + urllib.parse.quote_plus(kw)
        body, _ = http_get(url)
        if not body:
            continue
        try:
            page = body.decode('utf-8', errors='replace')
        except Exception:
            continue
        articles = [a for a in parse_search(page) if not a[2]]
        if articles:
            used_kw = kw
            break
        time.sleep(delay)
    if not articles:
        return None, 'no_sfw_result'

    # 尝试前 3 篇文章，各取第一张可用图
    for art_url, art_title, _ in articles[:3]:
        log('  候选:', art_title[:52])
        body, _ = http_get(art_url)
        if not body:
            continue
        page = body.decode('utf-8', errors='replace')
        images = parse_article_images(page)
        if not images:
            continue
        for img_url in images[:3]:
            raw, _ = http_get(img_url, timeout=30, referer=art_url)
            if not raw:
                continue
            tmp = os.path.join(HERE, '_cover_tmp.img')
            try:
                with open(tmp, 'wb') as f:
                    f.write(raw)
                bid = str(book.get('id'))
                rel = 'pcover/book/' + bid + '.jpg'
                dst = os.path.join(ROOT, rel.replace('/', os.sep))
                if crop_cover(tmp, dst):
                    log('  采集成功:', rel, '| 搜索词:', used_kw)
                    return rel, 'ok:' + used_kw
            finally:
                if os.path.exists(tmp):
                    os.remove(tmp)
        time.sleep(delay)
    return None, 'no_usable_image'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0, help='只处理前 N 本（0=全部）')
    ap.add_argument('--dry-run', action='store_true', help='只预览不落盘')
    ap.add_argument('--force', action='store_true', help='重采已有 custom_cover 的书')
    ap.add_argument('--no-translate', action='store_true', help='跳过翻译，直接用分类兜底词')
    ap.add_argument('--delay', type=float, default=0.6, help='请求间隔秒数')
    ap.add_argument('--books', default=BOOKS_PATH,
                    help='books.json 路径（默认项目根目录的 books.json，测试时可指向副本）')
    ap.add_argument('--mark-existing', action='store_true',
                    help='给所有存量书打空 custom_cover 标记（只执行一次，之后只采新书）')
    args = ap.parse_args()

    with open(args.books, encoding='utf-8') as f:
        books = json.load(f)

    if args.mark_existing:
        marked = 0
        for b in books:
            if 'custom_cover' not in b:
                b['custom_cover'] = ''
                marked += 1
        with open(args.books, 'w', encoding='utf-8') as f:
            json.dump(books, f, ensure_ascii=False, indent=2)
        log('已标记存量书:', marked, '本（custom_cover 置空，不会被采集）')
        return

    # 只处理「完全没有 custom_cover 字段」的书 = 新入库的书；采集失败也写空字符串，避免反复重试
    pending = [b for b in books if args.force or 'custom_cover' not in b]
    if args.limit:
        pending = pending[:args.limit]

    log('待处理新书:', len(pending), '/ 总数:', len(books))
    if not pending:
        log('没有需要采集的书。')
        return

    if not args.dry_run:
        os.makedirs(OUT_DIR, exist_ok=True)
    cache = load_cache()
    stats = {'ok': 0, 'no_sfw_result': 0, 'no_usable_image': 0}
    changed = 0

    for i, book in enumerate(pending, 1):
        log('[%d/%d] id=%s %s' % (i, len(pending), book.get('id'), book.get('title')))
        if args.dry_run:
            log('  关键词:', ' | '.join(build_keywords(book, cache, args.no_translate)[:3]))
            continue
        rel, note = fetch_one_cover(book, cache, args.no_translate, args.delay)
        if rel:
            book['custom_cover'] = rel
            stats['ok'] += 1
            changed += 1
        else:
            # 失败不写标记：保留「无字段」状态，供下次定时任务重试。
            # 只有采集成功的书才写 custom_cover，避免网络波动导致永久跳过。
            stats[note] = stats.get(note, 0) + 1
        if i % 10 == 0:
            save_cache(cache)

    if not args.dry_run:
        save_cache(cache)
        if changed:
            with open(args.books, 'w', encoding='utf-8') as f:
                json.dump(books, f, ensure_ascii=False, indent=2)
            log('已写回 books.json:', args.books)
    log('统计:', json.dumps(stats, ensure_ascii=False))


if __name__ == '__main__':
    main()
