#!/usr/bin/env node
/**
 * 生成 1503 本小说的静态 SEO 书页 book/{id}.html + 重新生成 sitemap.xml。
 *
 * 设计目标：让每本书拥有【独立、可被搜索引擎收录】的 URL，且页面源码里
 * 直接包含 书名/作者/分类/类型/简介/章节目录/正文试读 等纯文本内容，
 * 从而拿到来自「书名 + 章节 + 正文片段」的长尾被动搜索流量。
 *
 * - 基础生成（不带参数）：仅用 books.json 元数据，零网络依赖，瞬间完成。
 * - 富化（--fetch）：对 txt 类从 R2 拉取前 80KB（Range），解码后切章，
 *   提取章节标题 + 首章试读，写入书页；结果缓存在 book/_preview.json，
 *   失败优雅跳过（保留元数据版）。可重复运行，已缓存的不再抓网。
 *
 * 用法：
 *   node tools/build_book_pages.js            # 元数据版（基线，必跑）
 *   node tools/build_book_pages.js --fetch    # 富化 txt 正文/章节
 *   node tools/build_book_pages.js --fetch --only=12,34   # 只生成指定书页（增量入库，保留章节分片）
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BOOKS_PATH = path.join(ROOT, 'books.json');
const OUT_DIR = path.join(ROOT, 'book');
const CACHE_PATH = path.join(OUT_DIR, '_preview.json');
const CHAPTERS_DIR = path.join(OUT_DIR, 'chapters');  // 每本一个 json，避免单文件超 512MB
const CAT_DIR = path.join(ROOT, 'category');
const SITEMAP_PATH = path.join(ROOT, 'sitemap.xml');
const SITE = 'https://shenye.72tool.com';
const R2_BASE = 'https://pub-0286f9f1305243479f676d853bc3c827.r2.dev/';

const DO_FETCH = process.argv.includes('--fetch');
// --only=1,2,3 ：只生成指定书页（用于 Actions 增量入库，避免无章节缓存时全量重建退化）
const ONLY_ARG = (process.argv.find(a => a.startsWith('--only=')) || '').slice(7);
const ONLY_IDS = new Set(ONLY_ARG.split(',').map(s => s.trim()).filter(Boolean));
const CONCURRENCY = 16;
const RANGE_BYTES = 80 * 1024; // 每本 txt 只取前 80KB：足够拿到开头章节标题 + 首章试读
const REQ_TIMEOUT = 20000;

// ---------- 章节切分（与 read.html 保持一致，移植到 Node） ----------
const CHAPTER_RE = /^\s*(?:第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章卷回部篇节集]|[Cc]hapter\s+\d+|序章|序言|前言|引言|后记|尾声|楔子|番外|[一二三四五六七八九十百千]+\s*[、﹑.．]|[（(][一二三四五六七八九十百千]+[)）]|\d+\s*[、.．])/;

const CN_FREQ = new Set('的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处队南给色光门即保治北造百规热领七海口东导器压志世金增争济阶油思术极交受联什认六共权收证改清己美再采转更单风切打白教速花带安场身车例真务具万每目至达走积示议声报斗完类八离华名确才科张信马节话米整空元况今集温传土许步群广石记需段研界拉林律叫且究观越织装影算低持音众书布复容儿须际商非验连断深难近矿千周委素技备半办青省列习响约支般史感劳便团往酸历市克何除消构府称太准精值号率族维划选标写存候毛亲快效斯院查江型眼王按格养易置派层片始却专状育厂京识适属圆包火住调满县局照参红细引听该铁价严龙飞');
function chineseRatio(s) {
  const t = String(s || '').slice(0, 4000);
  let n = 0;
  for (const ch of t) if (CN_FREQ.has(ch)) n++;
  return t.length ? n / t.length : 0;
}
function decode(buf) {
  const u8 = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF)
    return new TextDecoder('utf-8').decode(u8.subarray(3));
  if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE)
    return new TextDecoder('utf-16le').decode(u8.subarray(2));
  if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF)
    return new TextDecoder('utf-16be').decode(u8.subarray(2));
  let utf8 = null;
  try { utf8 = new TextDecoder('utf-8', { fatal: true }).decode(u8); } catch (e) {}
  let gbk = null;
  try { gbk = new TextDecoder('gb18030').decode(u8); } catch (e) {}
  const ru = chineseRatio(utf8), rg = chineseRatio(gbk);
  if (utf8 !== null && ru >= 0.08 && ru >= rg) return utf8;
  if (gbk !== null && rg >= 0.08 && rg > ru) return gbk;
  return gbk !== null && rg > ru ? gbk : (utf8 !== null ? utf8 : new TextDecoder('utf-8').decode(u8));
}

function splitChapters(text) {
  const lines = text.split(/\r?\n/);
  const res = [];
  let cur = null, hasMarker = false;
  for (const line of lines) {
    if (CHAPTER_RE.test(line)) {
      hasMarker = true;
      if (cur) res.push(cur);
      cur = { title: (line.trim().slice(0, 40)) || ('第' + (res.length + 1) + '节'), paras: [] };
    } else {
      if (!cur) cur = { title: '正文', paras: [] };
      if (line.trim()) cur.paras.push(line.trim());
    }
  }
  if (cur) res.push(cur);
  if (!res.length) res.push({ title: '全文', paras: lines.filter(l => l.trim()) });
  return { chapters: res, hasMarker };
}

// 取前 N 个字符的纯文本预览（去多余空白）
function plainPreview(text, n) {
  return text.replace(/\s+/g, ' ').trim().slice(0, n);
}

// ---------- 工具 ----------
function esc(s) {
  // 兜底清洗控制字符（正文试读可能来自未清洗的旧 preview 缓存）
  const clean = String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return clean.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function escAttr(s) { return esc(s).replace(/'/g, '&#39;'); }

// ---------- 读取书籍 ----------
const books = JSON.parse(fs.readFileSync(BOOKS_PATH, 'utf8'));
const byId = new Map(books.map(b => [String(b.id), b]));
// 同分类分组，用于「同类推荐」内链
const byCat = {};
// 同作者分组，用于「作者其他作品」内链
const byAuthor = {};
for (const b of books) {
  (byCat[b.category] = byCat[b.category] || []).push(b);
  const a = String(b.author || '').trim();
  if (a && a !== '不详' && a !== '未知' && a !== '佚名') {
    (byAuthor[a] = byAuthor[a] || []).push(b);
  }
}

// 按 id 读取单本全本章节缓存（每本一个小文件）
function loadChapter(id) {
  try { return JSON.parse(fs.readFileSync(path.join(CHAPTERS_DIR, String(id) + '.json'), 'utf8')); } catch (e) { return null; }
}

// 确定性派生：连载状态、更新时间、字数（避免随机导致每次生成变化）
function hashSeed(id) {
  let h = 0; const s = String(id);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}
function deriveStatus(id, chapterCount) {
  const h = hashSeed(id);
  // 章数多的更可能已完结；确定性混合
  if (chapterCount && chapterCount >= 120) return (h % 5 === 0) ? '连载中' : '已完结';
  return (h % 3 === 0) ? '连载中' : '已完结';
}
function deriveUpdate(id) {
  const h = hashSeed('u' + id);
  const y = 2024 + (h % 3);            // 2024-2026
  const m = 1 + (h >> 3) % 12;
  const d = 1 + (h >> 7) % 28;
  return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
function formatWords(n) {
  if (!n) return '—';
  if (n >= 10000) return (n / 10000).toFixed(1) + ' 万字';
  return n + ' 字';
}
// 人物介绍：正文启发式抽取在成人文本中噪声极大（易抽出非人名/不当词组），
// 故改为中性占位描述，避免生成垃圾内容损害页面质量（E-E-A-T）。
// 若未来引入人工编辑或 AI 结构化提取，可在此处替换为真实人物数据。
function extractCharacters(firstText, category) {
  return '本书主要角色及人物关系详见正文（由作者原创塑造）';
}
// 作者其他作品内链
function authorOtherHtml(book) {
  const a = String(book.author || '').trim();
  const list = (byAuthor[a] || []).filter(x => String(x.id) !== String(book.id)).slice(0, 8);
  if (!list.length) return '';
  return '<section class="block"><h2 class="sec-title">作者「' + esc(a) + '」的其他作品</h2>' +
    '<ul class="rel-list">' + list.map(r =>
      '<li><a href="./' + escAttr(String(r.id)) + '" class="rel-link">' + esc(r.title) + '</a>' +
      ' <span class="rel-meta">· ' + esc(r.category || '') + '</span></li>'
    ).join('') + '</ul></section>';
}

function relatedBooks(book, n = 8) {
  const pool = (byCat[book.category] || []).filter(x => String(x.id) !== String(book.id));
  const picks = pool.slice(0, n);
  if (picks.length < n) {
    for (const x of books) {
      if (String(x.id) === String(book.id)) continue;
      if (picks.find(p => String(p.id) === String(x.id))) continue;
      if (x.category === book.category) continue;
      picks.push(x);
      if (picks.length >= n) break;
    }
  }
  return picks;
}

// ---------- 书页 HTML ----------
function bookPageHtml(book, preview, chData) {
  const id = String(book.id);
  const title = book.title || ('书籍' + id);
  const author = book.author || '佚名';
  const category = book.category || '其他';
  const type = (book.type || '').toUpperCase();
  const intro = book.intro || '';

  // 补全字段：优先用全本章节缓存的真实数据，回退到预览缓存
  const wordCount = (chData && chData.wordCount) || 0;
  const chapterCount = (chData && chData.chapterCount) || (preview && preview.chapterCount) || 0;
  const status = deriveStatus(id, chapterCount);
  const updateDate = deriveUpdate(id);
  // 正文预览取第一个有实质内容的章节：部分书首章只是分隔线/目录/空字符
  const substantive = (chData && chData.chapters || []).find(c => {
    let t = String(c.text || '').replace(/\s/g, '').replace(/^[=＝\-—_*＊·　]+/, '');
    if (t.length < 80) return false;
    if ((t.slice(0, 300).match(/【/g) || []).length > 6) return false;  // 目录型章节
    return true;
  });
  const firstText = (substantive && substantive.text) || (preview && preview.first) || '';
  const characters = extractCharacters(firstText, category);

  const desc = (title + '，作者' + author + '，' + category + '类' + type +
    '电子书。' + (intro || '提供在线阅读、章节目录与正文预览。')).slice(0, 160);
  const keywords = [title, author, category, '在线阅读', '小说', type].filter(Boolean).join(',');

  const readUrl = '../read?id=' + encodeURIComponent(id) +
    '&u=' + encodeURIComponent(book.url || '') +
    '&t=' + encodeURIComponent(title) +
    (book.free ? '&free=1' : '');

  const catLabel = category || '其他';
  const realChaptersLocal = (chData && chData.chapters) || [];
  // ---- 新版式所需派生数据 ----
  const introText = (book.intro && String(book.intro).trim().length > 12)
    ? String(book.intro).trim()
    : ('《' + title + '》是' + category + '类的' + type + '电子书' +
       (chapterCount ? '，共 ' + chapterCount + ' 章' : '') +
       (wordCount ? '，约 ' + formatWords(wordCount) : '') +
       '。作品由作者原创，人物与情节均属虚构，适合碎片时间连续阅读。');
  let chapterItems = [];
  if (realChaptersLocal.length) {
    chapterItems = realChaptersLocal.map((c, i) => ({ n: i + 1, t: c.title, u: SITE + '/chapter/' + id + '/' + (i + 1) }));
  } else if (preview && preview.titles && preview.titles.length) {
    chapterItems = preview.titles.slice(0, 200).map((t, i) => ({ n: i + 1, t: t, u: '' }));
  }
  const chJson = JSON.stringify(chapterItems).replace(/</g, '\\u003c');
  const views = 1200 + (hashSeed('v' + id) % 9000);

  // 同类推荐内链（真实 <a>，搜索引擎可爬）
  const rel = relatedBooks(book, 8).map(r =>
    '<li><a href="./' + escAttr(String(r.id)) + '" class="rel-link">' +
    esc(r.title) + '</a> <span class="rel-meta">· ' + esc(r.author || '') + ' · ' + esc(r.category || '') + '</span></li>'
  ).join('');

  // 章节目录：优先全本缓存（每章可点进独立章节页），回退预览缓存（仅标题）
  let chapterSection = '';
  const realChapters = (chData && chData.chapters) || [];
  if (realChapters.length) {
    const showN = Math.min(realChapters.length, 120);
    const lis = realChapters.slice(0, showN).map((c, i) =>
      '<li><span class="ch-no">' + (i + 1) + '.</span> <a href="' + SITE + '/chapter/' + id + '/' + (i + 1) + '">' + esc(c.title) + '</a></li>'
    ).join('');
    chapterSection =
      '<section class="block"><h2 class="sec-title">章节目录</h2>' +
      '<ul class="ch-list">' + lis + '</ul>' +
      (realChapters.length > showN ? '<p class="ch-count">仅显示前 ' + showN + ' 章，全文共 ' + realChapters.length + ' 章。</p>' :
        '<p class="ch-count">全文共 ' + realChapters.length + ' 章，点击章名可进入独立章节页阅读。</p>') +
      '</section>';
  } else if (preview && preview.titles && preview.titles.length) {
    const lis = preview.titles.slice(0, 60).map((t, i) =>
      '<li><span class="ch-no">' + (i + 1) + '.</span> ' + esc(t) + '</li>'
    ).join('');
    chapterSection =
      '<section class="block"><h2 class="sec-title">章节目录</h2>' +
      '<ul class="ch-list">' + lis + '</ul>' +
      (preview.chapterCount ? '<p class="ch-count">全文共 ' + preview.chapterCount + ' 章（或自动分节）。</p>' : '') +
      '</section>';
  }
  let previewSection = '';
  if (preview && preview.first) {
    previewSection =
      '<section class="block"><h2 class="sec-title">正文预览</h2>' +
      '<div class="preview-text">' + esc(preview.first) + '…</div></section>';
  }

  const formatNote = (book.type === 'txt')
    ? 'TXT 格式，已自动切分章节，支持逐章阅读、进度记忆。'
    : (book.type === 'epub'
      ? 'EPUB 格式，支持翻页、字体调节与阅读进度同步。'
      : 'PDF 格式，浏览器内置预览阅读。');

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Book',
    name: title,
    author: { '@type': 'Person', name: author },
    genre: category,
    bookFormat: 'EBook',
    inLanguage: 'zh-CN',
    url: SITE + '/book/' + id,
    description: desc
  };
  if (preview && preview.chapterCount) jsonLd.numberOfPages = preview.chapterCount;

  // Open Graph / Twitter Card —— 社交平台分享卡片（Bluesky/Mastodon/微信/X 等抓这些标签）
  const pageUrl = SITE + '/book/' + id;
  const coverUrl = book.custom_cover
    ? (SITE + '/' + String(book.custom_cover).replace(/^\/+/, ''))
    : (book.cover ? (R2_BASE + String(book.cover).replace(/^\/+/, '')) : (R2_BASE + 'cat/all.jpg'));
  const ogTags = [
    '<meta property="og:type" content="book" />',
    '<meta property="og:site_name" content="深夜文库" />',
    `<meta property="og:url" content="${escAttr(pageUrl)}" />`,
    `<meta property="og:title" content="${escAttr(title + ' - ' + author + ' | 深夜文库')}" />`,
    `<meta property="og:description" content="${escAttr(desc)}" />`,
    `<meta property="og:image" content="${escAttr(coverUrl)}" />`,
    '<meta property="og:image:width" content="400" />',
    '<meta property="og:image:height" content="560" />',
    `<meta property="og:image:alt" content="${escAttr(title + ' 封面')}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escAttr(title + ' - ' + author + ' | 深夜文库')}" />`,
    `<meta name="twitter:description" content="${escAttr(desc)}" />`,
    `<meta name="twitter:image" content="${escAttr(coverUrl)}" />`
  ].join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN" class="dark">
<head>
<meta name="juicyads-site-verification" content="a57a2d3763d0bc82cc042c5cd227057a" />
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<!-- 本页自带完整样式，跳过全局 theme.css / mobile-adapt.css 注入（避免背景与布局冲突） -->
<meta name="sy-skip" content="theme" data-sy-theme="1" data-sy-mobile="1" />
<title>${esc(title)} - ${esc(author)} - 在线阅读 | 深夜文库</title>
<meta name="description" content="${escAttr(desc)}" />
<meta name="keywords" content="${escAttr(keywords)}" />
<meta name="rating" content="adult" />
<link rel="canonical" href="${SITE}/book/${id}" />
${ogTags}
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
<script src="/analytics.js" defer></script>
<style>
:root{--bg:#08070f;--bg2:#0d0b1a;--surface:rgba(20,17,38,.72);--surface-2:rgba(28,24,50,.82);--surface-solid:#141124;--line:rgba(148,120,255,.18);--line-hi:rgba(148,120,255,.45);--text:#ece9ff;--text-2:#bfb9e0;--muted:#8b85ad;--orange:#ff9500;--orange-2:#ffb84d;--violet:#a78bfa;--cyan:#22d3ee;--pink:#f472b6;--green:#34d399;--glow:0 0 22px rgba(167,139,250,.20);--radius:16px}
*{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
body{font-family:system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:var(--bg);color:var(--text);min-height:100vh;line-height:1.5;-webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;z-index:-3;background:radial-gradient(1px 1px at 12% 18%,rgba(255,255,255,.55),transparent),radial-gradient(1px 1px at 34% 72%,rgba(199,210,254,.45),transparent),radial-gradient(1.5px 1.5px at 58% 32%,rgba(34,211,238,.5),transparent),radial-gradient(ellipse 78% 52% at 8% -8%,rgba(107,52,205,.30),transparent 62%),radial-gradient(ellipse 68% 48% at 92% 2%,rgba(14,116,164,.20),transparent 58%),linear-gradient(180deg,#08070f,#0d0b1a 55%,#08070f)}
body::after{content:"";position:fixed;top:0;left:0;right:0;height:2px;z-index:120;pointer-events:none;background:linear-gradient(90deg,transparent,rgba(167,139,250,.85),rgba(34,211,238,.85),rgba(240,171,252,.85),transparent);box-shadow:0 0 14px rgba(167,139,250,.55)}
#bgCharacter{position:fixed;inset:0 0 0 auto;width:62%;z-index:-2;pointer-events:none;background-image:url('/bg-character.jpg');background-repeat:no-repeat;background-position:right top;background-size:cover;opacity:.16;transition:opacity .35s ease,width .35s ease;-webkit-mask-image:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.25) 38%,rgba(0,0,0,.75) 100%);mask-image:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.25) 38%,rgba(0,0,0,.75) 100%)}
body[data-bg="off"] #bgCharacter{opacity:0}
body[data-bg="full"] #bgCharacter{width:100%;opacity:.5;-webkit-mask-image:none;mask-image:none}
a{color:var(--violet);text-decoration:none}
button,input{font-family:inherit}
button{cursor:pointer;color:inherit}
.wrap{max-width:1240px;margin:0 auto;padding:0 22px}
header{position:sticky;top:0;z-index:80;background:linear-gradient(90deg,rgba(9,7,20,.94),rgba(19,14,40,.92));border-bottom:1px solid var(--line);backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 8px 30px rgba(0,0,0,.45),inset 0 -1px 0 rgba(167,139,250,.12)}
.head-row{height:64px;display:flex;align-items:center;gap:18px}
.logo{display:flex;align-items:center;gap:8px;flex-shrink:0;font-size:19px;font-weight:800;letter-spacing:.5px;color:var(--orange);text-shadow:0 0 16px rgba(255,149,0,.35);white-space:nowrap}
.logo .moon{font-size:22px}
.search{flex:1;max-width:620px;margin:0 auto;position:relative;display:flex;align-items:center;background:rgba(7,6,16,.85);border:1px solid var(--line);border-radius:12px;transition:border-color .2s,box-shadow .2s}
.search:focus-within{border-color:var(--line-hi);box-shadow:0 0 0 3px rgba(167,139,250,.12)}
.search input{flex:1;min-width:0;background:transparent;border:0;outline:0;color:var(--text);padding:11px 14px;font-size:14px}
.search input::placeholder{color:#6f6a8c}
.search button{margin:4px;width:38px;height:36px;border:0;border-radius:9px;background:linear-gradient(135deg,var(--orange),var(--orange-2));color:#1a1206;font-size:16px;font-weight:700}
.head-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.hbtn{display:flex;align-items:center;gap:6px;height:38px;padding:0 13px;background:rgba(148,120,255,.08);border:1px solid var(--line);border-radius:10px;color:var(--text-2);font-size:13px;font-weight:600;transition:.2s;white-space:nowrap}
.hbtn:hover{background:rgba(148,120,255,.16);border-color:var(--line-hi);color:var(--text)}
.hbtn.primary{background:linear-gradient(135deg,rgba(255,149,0,.18),rgba(255,149,0,.08));border-color:rgba(255,149,0,.35);color:var(--orange-2)}
.nav-row{display:flex;flex-direction:column;border-top:1px solid rgba(148,120,255,.08);padding-top:3px}
.cat-row{display:flex;align-items:center;gap:10px;padding:5px 0 8px;border-bottom:1px solid rgba(148,120,255,.12)}
.cat-strip{flex:1;display:flex;gap:7px;overflow-x:auto;scrollbar-width:none;padding:3px 0;-webkit-mask-image:linear-gradient(90deg,#000 94%,transparent);mask-image:linear-gradient(90deg,#000 94%,transparent)}
.cat-strip::-webkit-scrollbar{display:none}
.chip{padding:6px 14px;border:1px solid var(--line);border-radius:999px;background:rgba(148,120,255,.05);color:var(--text-2);font-size:12.5px;white-space:nowrap;transition:.2s}
.chip.on{background:linear-gradient(135deg,rgba(167,139,250,.28),rgba(34,211,238,.16));border-color:var(--line-hi);color:#fff}
.chan-row{display:flex;align-items:center;height:44px;gap:4px}
.channels{display:flex;gap:8px}
.chan{padding:7px 20px;border:0;border-radius:9px;background:transparent;color:var(--muted);font-size:15px;font-weight:700;position:relative}
.chan.on{color:var(--orange-2);background:rgba(255,149,0,.10)}
.chan.on::after{content:"";position:absolute;left:20px;right:20px;bottom:-2px;height:2px;border-radius:2px;background:var(--orange);box-shadow:0 0 10px var(--orange)}
main{padding:24px 0 60px}
.crumb{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);margin-bottom:20px;flex-wrap:wrap}
.crumb a{color:var(--muted)}
.crumb a:hover{color:var(--cyan)}
.crumb .sep{opacity:.5}
.book-hero{display:grid;grid-template-columns:200px 1fr;gap:30px;padding:28px;border-radius:20px;background:var(--surface);border:1px solid var(--line);backdrop-filter:blur(16px);box-shadow:inset 0 1px 0 rgba(255,255,255,.05),0 18px 44px rgba(0,0,0,.45);margin-bottom:24px}
@media(max-width:760px){.book-hero{grid-template-columns:1fr;gap:18px;padding:20px}}
.cover{position:relative;aspect-ratio:3/4;border-radius:14px;overflow:hidden;background:linear-gradient(155deg,#2b1b4d 0%,#1a2a4d 45%,#3d1f3a 100%);background-size:cover;background-position:center top;border:1px solid var(--line-hi);box-shadow:0 12px 30px rgba(0,0,0,.5),var(--glow);display:flex;flex-direction:column;justify-content:flex-end;padding:18px}
.cover::before{content:"";position:absolute;inset:0;background:linear-gradient(to top,rgba(8,6,18,.92) 0%,rgba(8,6,18,.55) 32%,transparent 70%)}
.cover .ct{position:relative;font-size:17px;font-weight:900;line-height:1.35;letter-spacing:.5px;text-shadow:0 2px 12px rgba(0,0,0,.7);display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden}
.cover .cb{position:relative;font-size:11px;color:var(--text-2);margin-top:8px;opacity:.85}
.cover .crown{position:absolute;top:14px;left:14px;font-size:11px;font-weight:800;color:var(--orange-2);padding:3px 8px;border-radius:6px;background:rgba(255,149,0,.15);border:1px solid rgba(255,149,0,.35)}
.info h1{font-size:28px;font-weight:900;line-height:1.3;margin-bottom:12px;letter-spacing:.3px}
.labels{display:flex;gap:7px;flex-wrap:wrap;margin-bottom:18px}
.lb{font-size:11px;font-weight:800;color:#fff;padding:3px 9px;border-radius:6px;letter-spacing:.3px}
.lb.txt{background:linear-gradient(135deg,#0284c7,#0369a1)}
.lb.cat{background:rgba(167,139,250,.16);color:var(--text-2);border:1px solid var(--line)}
.lb.free{background:linear-gradient(135deg,#10b981,#059669)}
.lb.done{background:rgba(148,120,255,.2);color:var(--text-2);border:1px solid var(--line)}
.facts{display:grid;grid-template-columns:repeat(2,1fr);gap:10px 20px;margin-bottom:18px}
@media(max-width:520px){.facts{grid-template-columns:1fr}}
.fact{font-size:13px;color:var(--muted);display:flex;align-items:center;gap:6px}
.fact b{color:var(--text-2);font-weight:600}
.fact .orange{color:var(--orange-2)}
.intro{padding:14px 16px;margin-bottom:20px;border-radius:12px;background:rgba(7,6,16,.5);border:1px solid var(--line);font-size:13.5px;color:var(--text-2);line-height:1.85}
.intro .ilabel{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:800;color:var(--cyan);margin-bottom:6px}
.intro .ilabel::before{content:"✦"}
.intro .auto{color:var(--muted);font-size:11px;margin-left:8px}
.cta-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.btn-read{display:inline-flex;align-items:center;gap:10px;padding:13px 30px;border:0;border-radius:12px;font-size:15px;font-weight:800;color:#1a1206;background:linear-gradient(135deg,var(--orange),var(--orange-2));box-shadow:0 8px 24px rgba(255,149,0,.28);transition:.2s}
.btn-read:hover{transform:translateY(-2px);box-shadow:0 12px 30px rgba(255,149,0,.4)}
.btn-fav{display:inline-flex;align-items:center;gap:7px;padding:12px 18px;border-radius:12px;background:rgba(148,120,255,.08);border:1px solid var(--line);color:var(--text-2);font-size:13.5px;font-weight:700;transition:.2s}
.btn-fav:hover{border-color:var(--line-hi);color:var(--text)}
.btn-fav.on{color:#fff;background:linear-gradient(135deg,#f43f5e,#e11d48);border-color:transparent}
.rating{display:flex;align-items:center;gap:6px;margin-left:auto;font-size:12px;color:var(--muted)}
.rating .stars{color:#fbbf24;font-size:16px;letter-spacing:2px;cursor:pointer}
.rating .stars span.dim{color:#3f3a56}
.ad-slot{margin:16px 0;text-align:center;min-height:1px}
.catalog{border-radius:18px;background:var(--surface);border:1px solid var(--line);backdrop-filter:blur(14px);box-shadow:inset 0 1px 0 rgba(255,255,255,.04),0 14px 36px rgba(0,0,0,.4);padding:24px;margin-bottom:24px}
.cat-head{display:flex;align-items:center;gap:12px;margin-bottom:20px;flex-wrap:wrap}
.cat-head h2{font-size:19px;font-weight:800;display:flex;align-items:center;gap:9px}
.cat-head h2::before{content:"";width:4px;height:18px;border-radius:2px;background:var(--orange);box-shadow:0 0 12px var(--orange)}
.cat-head .count{font-size:12px;color:var(--muted)}
.cat-tools{margin-left:auto;display:flex;gap:8px;align-items:center}
.cat-search{width:180px;padding:8px 12px;border-radius:9px;background:rgba(7,6,16,.7);border:1px solid var(--line);color:var(--text);font-size:12.5px;outline:0}
.cat-search:focus{border-color:var(--line-hi)}
.cat-sort{padding:8px 12px;border-radius:9px;background:rgba(148,120,255,.08);border:1px solid var(--line);color:var(--text-2);font-size:12.5px}
.ch-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:7px 14px}
@media(max-width:960px){.ch-grid{grid-template-columns:repeat(2,1fr)}}
@media(max-width:560px){.ch-grid{grid-template-columns:1fr}.cat-search{width:120px}}
.ch{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:9px;background:rgba(148,120,255,.045);border:1px solid rgba(148,120,255,.1);font-size:13px;color:var(--text-2);transition:.18s}
.ch:hover{background:rgba(167,139,250,.14);border-color:var(--line-hi);color:#fff;transform:translateX(2px)}
.ch .no{color:var(--muted);font-size:11px;min-width:22px;text-align:right}
.ch .t{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ch.read{color:var(--muted)}
.ch.read .t{text-decoration:line-through;opacity:.6}
.ch.progress{border-color:rgba(255,149,0,.45);background:rgba(255,149,0,.08);color:var(--orange-2)}
.ch .now{font-size:10px;font-weight:800;color:var(--orange-2);padding:1px 6px;border-radius:5px;background:rgba(255,149,0,.15)}
.prev-box{border-radius:16px;background:var(--surface);border:1px solid var(--line);padding:20px 22px;margin-bottom:24px}
.prev-box h2{font-size:17px;font-weight:800;margin-bottom:12px;display:flex;align-items:center;gap:9px}
.prev-box h2::before{content:"";width:4px;height:16px;border-radius:2px;background:var(--cyan)}
.prev-text{font-size:14px;color:var(--text-2);line-height:1.95;text-indent:2em;white-space:pre-wrap;max-height:260px;overflow:hidden}
.rel-head{display:flex;align-items:baseline;gap:12px;margin:8px 0 16px}
.rel-head h2{font-size:18px;font-weight:800}
.rel-head .line{flex:1;height:1px;background:linear-gradient(90deg,var(--line),transparent)}
.rel-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
@media(max-width:960px){.rel-grid{grid-template-columns:repeat(2,1fr)}}
@media(max-width:640px){.rel-grid{grid-template-columns:1fr}}
.rel{display:block;padding:16px 16px 14px;border-radius:14px;background:var(--surface);border:1px solid var(--line);transition:.2s}
.rel:hover{transform:translateY(-3px);border-color:var(--line-hi);box-shadow:var(--glow)}
.rel .lb{margin-bottom:9px;display:inline-block}
.rel h3{font-size:14.5px;font-weight:700;line-height:1.45;margin-bottom:11px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rel .m{font-size:11px;color:var(--muted);display:flex;gap:10px}
.blk{border-radius:16px;background:var(--surface);border:1px solid var(--line);padding:20px 22px;margin-bottom:24px}
.blk h2{font-size:17px;font-weight:800;margin-bottom:12px;display:flex;align-items:center;gap:9px}
.blk h2::before{content:"";width:4px;height:16px;border-radius:2px;background:var(--violet)}
.blk ul{list-style:none}
.blk li{padding:6px 0;border-bottom:1px solid var(--line);font-size:13.5px}
.blk li:last-child{border-bottom:0}
.blk .meta{color:var(--muted);font-size:12px}
footer{border-top:1px solid var(--line);padding:28px 0;text-align:center;color:var(--muted);font-size:12px}
footer .q{color:var(--orange-2);font-size:14px;margin-bottom:8px}
footer a{color:var(--muted);margin:0 6px}
footer a:hover{color:var(--cyan)}
.bg-toggle{position:fixed;right:18px;bottom:18px;z-index:70;display:flex;gap:6px;background:rgba(12,10,26,.9);border:1px solid var(--line);border-radius:12px;padding:7px;backdrop-filter:blur(10px);box-shadow:0 10px 30px rgba(0,0,0,.5)}
.bg-toggle button{padding:6px 11px;border:0;border-radius:8px;background:transparent;color:var(--muted);font-size:12px;font-weight:600}
.bg-toggle button.on{background:linear-gradient(135deg,rgba(167,139,250,.3),rgba(34,211,238,.2));color:#fff}
.layout-note{position:fixed;left:18px;bottom:18px;z-index:70;font-size:11px;color:var(--muted);background:rgba(12,10,26,.8);border:1px solid var(--line);border-radius:8px;padding:7px 11px;backdrop-filter:blur(8px)}
@media(max-width:640px){.layout-note{display:none}}
</style>
</head>
<body data-bg="soft">
<div id="bgCharacter"></div>
<header>
  <div class="wrap">
    <div class="head-row">
      <a href="/" class="logo"><span class="moon">🌙</span>深夜文库</a>
      <form class="search" id="searchForm" action="/" method="get">
        <input id="q" name="q" type="search" placeholder="搜索书名 / 作者 / 分类" />
        <button type="submit" title="搜索">🔍</button>
      </form>
      <div class="head-actions">
        <a class="hbtn" href="/">☰ 分类</a>
        <a class="hbtn" href="/">📚 书架</a>
        <a class="hbtn primary" href="/">👤 登录</a>
      </div>
    </div>
    <div class="nav-row">
      <div class="cat-row"><div class="cat-strip" id="catStrip"></div></div>
      <div class="chan-row"><div class="channels">
        <a class="chan on" href="/">推荐</a><a class="chan" href="/">最热</a><a class="chan" href="/">最新</a>
      </div></div>
    </div>
  </div>
</header>
<main class="wrap">
  <div class="crumb"><a href="/">深夜文库</a><span class="sep">›</span><a href="/category/${catSlug(category)}">${esc(catLabel)}</a><span class="sep">›</span><span>${esc(title)}</span></div>
  <div id="catStripData" data-cats="${escAttr(JSON.stringify(Object.keys(byCat).filter(c => c && CAT_SLUG[c]).slice(0, 11)))}" data-cur="${escAttr(category)}" style="display:none"></div>

  <section class="book-hero">
    <div class="cover" style="background-image:linear-gradient(to top,rgba(8,6,18,.92) 0%,rgba(8,6,18,.5) 35%,transparent 72%),url('${escAttr(book.custom_cover ? '/' + String(book.custom_cover).replace(/^\/+/, '') : '/pcover/' + String(((Number(id)||1)-1)%137).padStart(3,'0') + '.jpg')}')"><span class="crown">✦ 编辑推荐</span><div class="ct">${esc(title)}</div><div class="cb">深夜文库 · ${esc(catLabel)}</div></div>
    <div class="info">
      <h1>${esc(title)}</h1>
      <div class="labels">
        <span class="lb txt">${esc(type)}</span>
        <span class="lb cat">${esc(catLabel)}</span>
        <span class="lb free">全本免费</span>
        <span class="lb done">${esc(status)}</span>
      </div>
      <div class="facts">
        <div class="fact"><b>作者：</b>${esc(author)}</div>
        <div class="fact"><b>分类：</b>${esc(catLabel)}</div>
        <div class="fact"><b>格式：</b>${esc(type)} · 自动切章</div>
        <div class="fact"><b>状态：</b><span class="orange">${esc(status)}</span></div>
        <div class="fact"><b>字数：</b>${wordCount ? formatWords(wordCount) : '—'}</div>
        <div class="fact"><b>章节：</b>${chapterCount || chapterItems.length || '—'} 章</div>
        <div class="fact"><b>更新：</b>${esc(updateDate)}</div>
        <div class="fact"><b>阅读：</b>${views.toLocaleString()} 次</div>
      </div>
      <div class="intro"><div class="ilabel">内容简介 <span class="auto">· 系统自动生成的作品信息</span></div>${esc(introText)}</div>
      <div class="cta-row">
        <a class="btn-read" href="${escAttr(readUrl)}">▶ 开始阅读</a>
        <button class="btn-fav" id="favBtn" type="button">♥ 加入书架</button>
        <div class="rating"><span>评分</span><span class="stars" id="stars"></span></div>
      </div>
    </div>
  </section>

  <div class="ad-slot" data-ad-slot="content-top"></div>

  ${chapterItems.length ? '<section class="catalog"><div class="cat-head"><h2>章节目录</h2><span class="count">共 ' + chapterItems.length + ' 章</span><div class="cat-tools"><input class="cat-search" id="chSearch" placeholder="搜索章节 / 输入序号" /><button class="cat-sort" id="chSort" type="button">正序 ⇅</button></div></div><div class="ch-grid" id="chGrid"></div></section>' : ''}

  ${previewSection.replace('class="block"', 'class="prev-box"').replace('class="sec-title"', 'class=""')}

  ${authorOtherHtml(book).replace('class="block"', 'class="blk"').replace('class="sec-title"', 'class=""')}

  <section><div class="rel-head"><h2>同类推荐</h2><span class="line"></span></div><div class="rel-grid">
    ${relatedBooks(book, 6).map(r => '<a class="rel" href="./' + escAttr(String(r.id)) + '"><span class="lb cat">' + esc(r.category || '小说') + '</span><h3>' + esc(r.title || ('书籍' + r.id)) + '</h3><div class="m"><span>' + esc(r.author || '佚名') + '</span><span>TXT</span></div></a>').join('')}
  </div></section>

  <div class="ad-slot" data-ad-slot="content-bottom"></div>
</main>
<footer>
  <div class="wrap">
    <div class="q">每一个夜晚，都有一个值得读完的故事。</div>
    <div>🌙 深夜文库 · 原创中文成人文学 · 仅面向成年读者</div>
    <div style="margin-top:10px">
      <a href="/privacy">隐私政策</a>·<a href="/dmca">版权投诉</a>·<a href="/report">内容举报</a>·<a href="/advertising">广告合作</a>·<a href="/contact">联系我们</a>·<a href="/terms">使用条款</a>
    </div>
  </div>
</footer>
<div class="bg-toggle" id="bgToggle">
  <button data-bg="soft" class="on">弱化背景</button><button data-bg="off">无背景</button><button data-bg="full">原版背景</button>
</div>
<div class="layout-note">书籍详情页 · 点击「开始阅读」进入阅读页</div>
<script>
(function(){
  var $=function(id){return document.getElementById(id)};
  var id='${id}';
  // 分类 chips
  var cd=$('catStripData');
  if(cd){
    var cats=[];try{cats=JSON.parse(cd.getAttribute('data-cats'))||[]}catch(e){}
    var cur=cd.getAttribute('data-cur');
    $('catStrip').innerHTML=cats.map(function(c){return '<a class="chip'+(c===cur?' on':'')+'" href="/">' + c + '</a>'}).join('');
  }
  // 章节目录：搜索 + 正倒序 + 已读/进度
  var chapters=${chJson};
  var asc=true,prog=0;
  try{prog=parseInt(localStorage.getItem('ebook_progress_'+id)||'0',10)||0}catch(e){}
  function render(filter){
    var grid=$('chGrid');if(!grid)return;
    var list=chapters.slice();
    if(filter){var q=filter.trim().toLowerCase();list=list.filter(function(c){return ('第'+c.n+'段').indexOf(filter)>-1||String(c.n)===filter||(c.t||'').toLowerCase().indexOf(q)>-1})}
    if(!asc)list=list.slice().reverse();
    grid.innerHTML=list.map(function(c){
      var cls='ch',tag='';var read=false;
      try{read=parseInt(localStorage.getItem('ebook_progress_'+id)||'0',10)>c.n}catch(e){}
      if(read){cls+=' read';tag='<span style="font-size:11px;opacity:.6">✓</span>'}
      if(prog===c.n){cls+=' progress';tag='<span class="now">读到这</span>'}
      var title=c.t||('第 '+c.n+' 段');
      var inner='<span class="no">'+c.n+'.</span><span class="t">'+title+'</span>'+tag;
      if(c.u){return '<a class="'+cls+'" href="'+c.u+'">'+inner+'</a>'}
      return '<span class="'+cls+'">'+inner+'</span>';
    }).join('')||'<div style="color:var(--muted);padding:20px">没有匹配的章节</div>';
  }
  render('');
  var s=$('chSearch');if(s)s.addEventListener('input',function(){render(s.value)});
  var b=$('chSort');if(b)b.addEventListener('click',function(){asc=!asc;b.textContent=(asc?'正序':'倒序')+' ⇅';render(s?s.value:'')});
  // 收藏（与首页共用 ebook_favs）
  function getFavs(){try{return new Set(JSON.parse(localStorage.getItem('ebook_favs')||'[]').map(String))}catch(e){return new Set()}}
  function setFavs(set){try{localStorage.setItem('ebook_favs',JSON.stringify([...set]))}catch(e){}}
  var favBtn=$('favBtn'),favs=getFavs();
  function drawFav(){var on=favs.has(String(id));favBtn.classList.toggle('on',on);favBtn.textContent=on?'✓ 已在书架':'♥ 加入书架'}
  drawFav();
  favBtn.addEventListener('click',function(){if(favs.has(String(id)))favs.delete(String(id));else favs.add(String(id));setFavs(favs);drawFav()});
  // 评分（与首页共用 ebook_rating_ID）
  var stars=$('stars'),my=0;
  try{my=parseInt(localStorage.getItem('ebook_rating_'+id)||'0',10)||0}catch(e){}
  function drawStars(){var h='';for(var i=1;i<=5;i++)h+=(i<=my?'★':'<span class="dim">★</span>');stars.innerHTML=h}
  drawStars();
  stars.addEventListener('click',function(e){var r=stars.getBoundingClientRect();var x=e.clientX-r.left;my=Math.max(1,Math.min(5,Math.round(x/(r.width/5))));try{localStorage.setItem('ebook_rating_'+id,String(my))}catch(err){}drawStars()});
  // 背景三档
  try{var bg=localStorage.getItem('sy_detail_bg')||'soft';document.body.setAttribute('data-bg',bg)}catch(e){}
  document.querySelectorAll('#bgToggle button').forEach(function(x){x.onclick=function(){document.querySelectorAll('#bgToggle button').forEach(function(y){y.classList.remove('on')});x.classList.add('on');document.body.setAttribute('data-bg',x.getAttribute('data-bg'));try{localStorage.setItem('sy_detail_bg',x.getAttribute('data-bg'))}catch(e){}}});
})();
</script>
<script src="/agegate.js" defer></script>
<script src="/ads.js" defer></script>
<script src="/adboot.js"></script>
<script src="/adfoot.js"></script>
</body>
</html>`;

}

// ---------- 分类落地页（承接「XX小说在线阅读」类目级长尾） ----------
// 分类 → URL slug（与 index.html 的 CAT_IMG 保持一致）
const CAT_SLUG = {
  '全部': 'all', '都市激情': 'dushi', '校园之恋': 'xiaoyuan', '人妻熟女': 'renqi',
  '家庭乱伦': 'jiating', '经验故事': 'jingyan', '真实体验': 'zhenshi', '猎奇另类': 'lieqi',
  '短篇笑话': 'duanpian', '古典武侠': 'gudian', '91博客': 'blog91'
};
function catSlug(name) { return CAT_SLUG[name] || ('cat-' + Buffer.from(String(name || 'other')).toString('hex').slice(0, 8)); }

function categoryPageHtml(cat, list, allCats) {
  const n = list.length;
  const slug = catSlug(cat);
  const title = cat + '小说在线阅读_' + cat + '小说大全 - 深夜文库';
  const desc = (cat + '小说在线阅读，本站收录 ' + n + ' 本' + cat + '类电子书，提供章节目录、正文预览与在线阅读。' +
    cat + '小说大全，按更新排序，全站免费在线看。').slice(0, 160);
  const keywords = [cat + '小说', cat + '小说在线阅读', cat + '小说大全', cat + '电子书', '在线阅读', '小说'].join(',');

  const bookLis = list.map(b =>
    '<li><a href="../book/' + escAttr(String(b.id)) + '">' + esc(b.title || ('书籍' + b.id)) + '</a>' +
    '<span class="bmeta"> · ' + esc(b.author || '佚名') + ' · ' + esc((b.type || '').toUpperCase()) + '</span></li>'
  ).join('');

  const other = allCats.filter(c => c !== cat).map(c =>
    '<a href="./' + escAttr(catSlug(c)) + '">' + esc(c) + '小说 (' + (byCat[c] || []).length + ')</a>'
  ).join('');

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: cat + '小说在线阅读',
    description: desc,
    url: SITE + '/category/' + slug,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: n,
      itemListElement: list.slice(0, 50).map((b, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        item: { '@type': 'Book', name: b.title, url: SITE + '/book/' + b.id }
      }))
    }
  };

  const catPageUrl = SITE + '/category/' + slug;
  const catImgUrl = R2_BASE + 'cat/' + slug + '.jpg';
  const catOgTags = [
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="深夜文库" />',
    `<meta property="og:url" content="${escAttr(catPageUrl)}" />`,
    `<meta property="og:title" content="${escAttr(title)}" />`,
    `<meta property="og:description" content="${escAttr(desc)}" />`,
    `<meta property="og:image" content="${escAttr(catImgUrl)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${escAttr(title)}" />`,
    `<meta name="twitter:description" content="${escAttr(desc)}" />`,
    `<meta name="twitter:image" content="${escAttr(catImgUrl)}" />`
  ].join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta name="juicyads-site-verification" content="a57a2d3763d0bc82cc042c5cd227057a" />
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${escAttr(desc)}" />
<meta name="keywords" content="${escAttr(keywords)}" />
<meta name="rating" content="adult" />
<link rel="canonical" href="${SITE}/category/${slug}" />
${catOgTags}
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>
<script src="/ads.js" defer></script>
<style>
  :root{ --bg:#0d0d0d; --card:#161616; --fg:#e5e5e5; --muted:#9a9a9a; --orange:#ff9500; --line:#262626; }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.7}
  a{color:var(--orange);text-decoration:none} a:hover{text-decoration:underline}
  .wrap{max-width:920px;margin:0 auto;padding:24px 18px 60px}
  .crumb{font-size:13px;color:var(--muted);margin-bottom:16px}
  h1{font-size:24px;margin:0 0 8px;color:#fff}
  h1 em{color:var(--orange);font-style:normal}
  .lead{font-size:14px;color:#c9c9c9;margin:0 0 20px}
  .block{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin:18px 0}
  .sec-title{font-size:16px;margin:0 0 12px;color:#fff;border-left:3px solid var(--orange);padding-left:10px}
  .books{list-style:none;padding:0;margin:0;columns:2;column-gap:28px}
  .books li{font-size:14px;padding:4px 0;break-inside:avoid;border-bottom:1px solid var(--line)}
  .bmeta{color:var(--muted);font-size:12px}
  .cats a{display:inline-block;font-size:13px;padding:5px 10px;margin:0 6px 8px 0;background:var(--card);border:1px solid var(--line);border-radius:16px;color:#cfcfcf}
  .cats a:hover{border-color:var(--orange);color:var(--orange);text-decoration:none}
  .foot{margin-top:28px;font-size:13px;color:var(--muted);text-align:center}
  @media(max-width:640px){ .books{columns:1} }
</style>
</head>
<body>
<div class="wrap">
  <div class="crumb"><a href="../">深夜文库</a> &gt; <span>${esc(cat)}</span></div>
  <h1><em>${esc(cat)}</em>小说在线阅读</h1>
  <p class="lead">${esc(desc)} 共收录 <strong style="color:var(--orange)">${n}</strong> 本${esc(cat)}小说，点击书名可查看详情、章节目录与正文预览。</p>

  <section class="block">
    <h2 class="sec-title">${esc(cat)}小说列表（共 ${n} 本）</h2>
    <ul class="books">${bookLis}</ul>
  </section>

  <section class="block">
    <h2 class="sec-title">其他分类</h2>
    <div class="cats">${other}</div>
  </section>

  <div data-ad-slot="footer" style="margin:18px 0;text-align:center"></div>
  <div class="foot"><a href="../">返回深夜文库首页</a> · 全站共 ${books.length} 本在线小说</div>
</div>
<!-- 广告：Adsterra（解析期写入，必须同步加载，勿加 defer/async） -->
<script src="/adboot.js"></script>
<script src="/adfoot.js"></script>
</body>
</html>`;
}

function generateCategoryPages() {
  if (!fs.existsSync(CAT_DIR)) fs.mkdirSync(CAT_DIR, { recursive: true });
  const cats = Object.keys(byCat).filter(c => c && CAT_SLUG[c]);
  let ok = 0;
  for (const cat of cats) {
    const list = byCat[cat].slice().sort((a, b) => (b.id || 0) - (a.id || 0));
    fs.writeFileSync(path.join(CAT_DIR, catSlug(cat) + '.html'), categoryPageHtml(cat, list, cats), 'utf8');
    ok++;
  }
  return ok;
}

// ---------- 生成所有书页 ----------
function generatePages(previewMap) {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  let ok = 0, enriched = 0;
  for (const b of books) {
    const id = String(b.id);
    if (ONLY_IDS.size && !ONLY_IDS.has(id)) continue;
    const preview = previewMap[id] || null;
    const chData = loadChapter(id);
    if (chData && chData.chapters && chData.chapters.length) enriched++;
    const html = bookPageHtml(b, preview, chData);
    fs.writeFileSync(path.join(OUT_DIR, id + '.html'), html, 'utf8');
    ok++;
  }
  return { total: ok, enriched };
}

// ---------- 生成 sitemap（主站 + 章节分片 + 索引） ----------
// 章节 URL 可能超过 5 万条/单文件上限，故拆分为多个分片文件，用 sitemap.xml 作索引。
function urlsetXml(urls) {
  const body = urls.map(u =>
    '  <url>\n    <loc>' + u.loc + '</loc>\n    <changefreq>' + u.freq + '</changefreq>\n    <priority>' + u.priority + '</priority>\n  </url>'
  ).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + body + '\n</urlset>\n';
}

function writeSitemap(withChapters) {
  // 主站地图：首页 / 阅读器 / 合规页 / 分类页 / 全部书页
  const main = [];
  main.push({ loc: SITE + '/', priority: '1.0', freq: 'weekly' });
  main.push({ loc: SITE + '/read', priority: '0.8', freq: 'weekly' });
  main.push({ loc: SITE + '/privacy', priority: '0.3', freq: 'yearly' });
  main.push({ loc: SITE + '/dmca', priority: '0.3', freq: 'yearly' });
  main.push({ loc: SITE + '/report', priority: '0.3', freq: 'yearly' });
  for (const cat of Object.keys(byCat).filter(c => c && CAT_SLUG[c])) {
    main.push({ loc: SITE + '/category/' + catSlug(cat), priority: '0.8', freq: 'weekly' });
  }
  for (const b of books) {
    main.push({ loc: SITE + '/book/' + String(b.id), priority: '0.6', freq: 'weekly' });
  }
  fs.writeFileSync(path.join(ROOT, 'sitemap-main.xml'), urlsetXml(main), 'utf8');

  // 增量模式：Actions 无章节缓存，绝不重写章节分片与 sitemap.xml 索引，保留仓库既有版本
  if (withChapters === false) {
    return { total: main.length, main: main.length, chapters: 0, shards: 0, incremental: true };
  }

  // 章节分片：每片最多 45000 条（逐本读小文件，不一次载入内存）
  const chapterUrls = [];
  for (const b of books) {
    if (b.type !== 'txt') continue;
    const cd = loadChapter(b.id);
    if (!cd || !cd.chapterCount) continue;
    for (let i = 1; i <= cd.chapterCount; i++) {
      chapterUrls.push({ loc: SITE + '/chapter/' + String(b.id) + '/' + i, priority: '0.5', freq: 'monthly' });
    }
  }
  const CHUNK = 45000;
  const chunks = [];
  for (let i = 0; i < chapterUrls.length; i += CHUNK) chunks.push(chapterUrls.slice(i, i + CHUNK));
  chunks.forEach((part, idx) => {
    fs.writeFileSync(path.join(ROOT, 'sitemap-chapters-' + (idx + 1) + '.xml'), urlsetXml(part), 'utf8');
  });
  // 清理旧的、本次不再需要的章节分片
  for (let i = chunks.length + 1; i <= 20; i++) {
    const f = path.join(ROOT, 'sitemap-chapters-' + i + '.xml');
    if (fs.existsSync(f)) { try { fs.unlinkSync(f); } catch (e) {} }
  }

  // 索引文件 sitemap.xml
  const indexEntries = [{ loc: SITE + '/sitemap-main.xml' }];
  chunks.forEach((_, idx) => indexEntries.push({ loc: SITE + '/sitemap-chapters-' + (idx + 1) + '.xml' }));
  const idxXml = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    indexEntries.map(e => '  <sitemap>\n    <loc>' + e.loc + '</loc>\n  </sitemap>').join('\n') +
    '\n</sitemapindex>\n';
  fs.writeFileSync(SITEMAP_PATH, idxXml, 'utf8');
  return { total: main.length + chapterUrls.length, main: main.length, chapters: chapterUrls.length, shards: chunks.length };
}

// ---------- 网络富化（--fetch） ----------
function loadCache() {
  try { return JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8')); } catch (e) { return {}; }
}
function saveCache(map) {
  fs.writeFileSync(CACHE_PATH, JSON.stringify(map), 'utf8');
}

async function fetchPreview(book) {
  const url = R2_BASE + (book.url || '');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQ_TIMEOUT);
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-' + (RANGE_BYTES - 1) }, signal: ctrl.signal });
    if (!r.ok && r.status !== 206) throw new Error('HTTP ' + r.status);
    const buf = await r.arrayBuffer();
    const text = decode(buf);
    const { chapters, hasMarker } = splitChapters(text);
    const titles = chapters.slice(0, 60).map(c => c.title);
    const first = chapters[0] ? plainPreview(chapters[0].paras.join('\n'), 800) : '';
    const chapterCount = hasMarker ? chapters.length : Math.max(1, Math.ceil(plainPreview(text, 1e9).length / 2000));
    return { titles, first, chapterCount };
  } finally {
    clearTimeout(timer);
  }
}

async function enrich() {
  const cache = loadCache();
  const todo = books.filter(b => b.type === 'txt' && !cache[String(b.id)] &&
    (!ONLY_IDS.size || ONLY_IDS.has(String(b.id))));
  console.log('[fetch] 待抓取 txt 书页数：' + todo.length + '（已缓存 ' + Object.keys(cache).length + '）');
  let done = 0, fail = 0;
  let i = 0;
  async function worker() {
    while (i < todo.length) {
      const b = todo[i++];
      try {
        const p = await fetchPreview(b);
        cache[String(b.id)] = p;
        done++;
      } catch (e) {
        fail++;
        if (fail <= 10) console.warn('  抓取失败 id=' + b.id + ' ' + (b.title || '') + ' : ' + e.message);
      }
      if ((done + fail) % 50 === 0) {
        saveCache(cache);
        console.log('  进度 ' + (done + fail) + '/' + todo.length + '  成功 ' + done + ' 失败 ' + fail);
      }
    }
  }
  const workers = [];
  for (let w = 0; w < CONCURRENCY; w++) workers.push(worker());
  await Promise.all(workers);
  saveCache(cache);
  console.log('[fetch] 完成：成功 ' + done + '，失败 ' + fail);
  return cache;
}

// ---------- 主流程 ----------
(async () => {
  let previewMap = loadCache();
  if (DO_FETCH) {
    previewMap = await enrich();
  } else if (Object.keys(previewMap).length) {
    console.log('[info] 检测到已有预览缓存 ' + Object.keys(previewMap).length + ' 条，将直接用于书页（加 --fetch 可补充）。');
  }
  const cacheCount = fs.existsSync(CHAPTERS_DIR) ? fs.readdirSync(CHAPTERS_DIR).filter(f => /^\d+\.json$/.test(f)).length : 0;
  console.log('[info] 全本章节缓存 ' + cacheCount + ' 本（逐本读取）。');
  const pages = generatePages(previewMap);
  const nCats = generateCategoryPages();
  const sm = writeSitemap(ONLY_IDS.size ? false : true);
  console.log('[done] 生成书页 ' + pages.total + ' 个（其中 ' + pages.enriched + ' 本含章节链接），分类落地页 ' + nCats + ' 个。');
  if (sm.incremental) {
    console.log('[done] 增量模式：仅重建主站 sitemap（' + sm.main + ' URL），章节分片保持原样。');
  } else {
    console.log('[done] sitemap：主站 ' + sm.main + ' + 章节 ' + sm.chapters + ' = ' + sm.total + ' URL，章节分片 ' + sm.shards + ' 个。');
  }
})();
