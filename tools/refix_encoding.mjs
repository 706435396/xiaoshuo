#!/usr/bin/env node
/**
 * 一次性修复：R2 上的 TXT 混用 UTF-8/UTF-16/GBK，旧解码器产出乱码缓存。
 * 从 R2 原始文件重新解码 + 切章，覆盖 book/chapters/{id}.json 与 book/_preview.json。
 * 用法：node tools/refix_encoding.mjs --ids 59,85,...   （或从 reports 自动读取）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decode, buildChapters, R2_BASE } from '../functions/chapter/_template.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOOKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'books.json'), 'utf8'));
const PREVIEW_PATH = path.join(ROOT, 'book', '_preview.json');
const CHAPTERS_DIR = path.join(ROOT, 'book', 'chapters');
const CONC = 8;
const TIMEOUT = 45000;

function argIds() {
  const i = process.argv.indexOf('--ids');
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1].split(',').map(s => Number(s.trim())).filter(Boolean);
  const ids = new Set();
  for (const f of ['C:/Users/Administrator/Desktop/小说/mojibake_report.json', 'C:/Users/Administrator/Desktop/小说/chapter_mojibake_report.json']) {
    try {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const x of (j.preview_bad || [])) ids.add(Number(x.id));
      for (const x of (j.chapters_bad || [])) ids.add(Number(x.id));
      for (const id of (j.all_bad_book_ids || [])) ids.add(Number(id));
    } catch (e) { console.warn('report read fail:', f, e.message); }
  }
  return [...ids].sort((a, b) => a - b);
}

function cnRatio(s) {
  const t = String(s || '').slice(0, 4000);
  let n = 0;
  for (const ch of t) if (ch >= '\u4e00' && ch <= '\u9fff') n++;
  return t.length ? n / t.length : 0;
}
function plainPreview(s, n) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, n); }

const ids = argIds();
console.log('[refix] 待修复书籍:', ids.length, ids.slice(0, 20).join(','), '...');
const preview = JSON.parse(fs.readFileSync(PREVIEW_PATH, 'utf8'));
const stats = { ok: 0, fail: 0, lowQuality: 0, skipped: 0 };
const failed = [];
const lowQuality = [];
let cursor = 0;

async function worker() {
  while (cursor < ids.length) {
    const id = ids[cursor++];
    const book = BOOKS.find(b => b.id === id);
    if (!book) { stats.skipped++; continue; }
    const url = R2_BASE + (book.url || '');
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error('R2 HTTP ' + res.status);
      const text = decode(await res.arrayBuffer());
      const r = cnRatio(text);
      if (r < 0.05) { lowQuality.push({ id, ratio: +r.toFixed(3), title: book.title, head: text.slice(0, 80) }); stats.lowQuality++; continue; }
      const { chapters, hasMarker } = buildChapters(text);
      if (!chapters.length) throw new Error('no chapters');
      const out = {
        chapters: chapters.map(c => ({ title: c.title, text: c.text })),
        chapterCount: chapters.length,
        wordCount: chapters.reduce((n, c) => n + c.text.length, 0),
        hasMarker
      };
      fs.writeFileSync(path.join(CHAPTERS_DIR, id + '.json'), JSON.stringify(out), 'utf8');
      preview[String(id)] = {
        titles: chapters.slice(0, 60).map(c => c.title),
        first: plainPreview(chapters[0].text, 800),
        chapterCount: chapters.length
      };
      stats.ok++;
    } catch (e) {
      failed.push({ id, title: book.title, error: String(e.message || e) });
      stats.fail++;
    } finally { clearTimeout(timer); }
    if ((stats.ok + stats.fail + stats.lowQuality) % 25 === 0) console.log('  进度', stats.ok + stats.fail + stats.lowQuality, '/', ids.length, JSON.stringify(stats));
  }
}

await Promise.all(Array.from({ length: CONC }, worker));
fs.writeFileSync(PREVIEW_PATH, JSON.stringify(preview), 'utf8');
fs.writeFileSync('C:/Users/Administrator/Desktop/小说/refix_result.json', JSON.stringify({ stats, failed, lowQuality }, null, 2), 'utf8');
console.log('[refix] 完成', JSON.stringify(stats));
if (lowQuality.length) console.log('[refix] 低质量（疑似源损坏）:', lowQuality.slice(0, 20).map(x => x.id + ':' + x.ratio).join(', '));
if (failed.length) console.log('[refix] 拉取失败:', failed.slice(0, 20).map(x => x.id + ':' + x.error).join(', '));
