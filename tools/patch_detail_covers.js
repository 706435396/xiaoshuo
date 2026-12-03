#!/usr/bin/env node
/**
 * patch_detail_covers.js — 给「已采到专属封面」的新书详情页打封面补丁
 *
 * 背景：GitHub Actions 里不能跑 build_book_pages.js 全量重建（缺章节缓存，
 * 会让线上书页丢失章节链接/预览）。本脚本只针对有 custom_cover 的书，
 * 精准替换详情页里的两处封面引用：
 *   1) .cover 的 background-image url（取模图 -> 专属图）
 *   2) og:image / twitter:image（R2 cover -> 站点专属图）
 * 幂等：已是专属封面则跳过，重复运行安全。
 *
 * 用法：node tools/patch_detail_covers.js [--dry-run]
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BOOKS = path.join(ROOT, 'books.json');
const SITE = 'https://shenye.72tool.com';
const dryRun = process.argv.includes('--dry-run');

const books = JSON.parse(fs.readFileSync(BOOKS, 'utf8'));
const targets = books.filter(b => b.custom_cover && String(b.custom_cover).trim());

let patched = 0, skipped = 0, missing = 0;

for (const b of targets) {
  const file = path.join(ROOT, 'book', String(b.id) + '.html');
  if (!fs.existsSync(file)) { missing++; continue; }

  const buf = fs.readFileSync(file);
  const crlf = buf.includes(Buffer.from('\r\n'));
  const raw = buf.toString('utf8').replace(/\r\n/g, '\n'); // 统一按 LF 处理
  const coverSrc = '/' + String(b.custom_cover).replace(/^\/+/, '');
  const coverUrl = SITE + coverSrc;

  let s = raw;

  // 1) 详情页 .cover 背景图：把 url('/pcover/NNN.jpg') 换成专属图。
  //    渐变含嵌套括号，用非贪婪跨括号匹配到 ,url('...') 为止。
  s = s.replace(
    /(background-image:linear-gradient[\s\S]*?,url\(')[^']*('\))/,
    (m, p1, p2) => p1 + coverSrc + p2
  );

  // 2) og:image / twitter:image 换专属图
  s = s.replace(
    /(<meta property="og:image" content=")[^"]*(")/,
    (m, p1, p2) => p1 + coverUrl + p2
  );
  s = s.replace(
    /(<meta name="twitter:image" content=")[^"]*(")/,
    (m, p1, p2) => p1 + coverUrl + p2
  );

  if (s === raw) { skipped++; continue; }
  if (!dryRun) {
    // 保持原换行风格，避免整文件 diff
    const out = crlf ? s.replace(/\n/g, '\r\n') : s;
    fs.writeFileSync(file, out, 'utf8');
  }
  patched++;
}

console.log(`[patch] 专属封面书: ${targets.length} | 已打补丁: ${patched} | 已是专属跳过: ${skipped} | 详情页缺失: ${missing}`);
if (dryRun) console.log('[patch] dry-run，未写盘');
