#!/usr/bin/env node
/**
 * indexnow_publish.mjs — 章节/页面发布后调用站点 IndexNow Worker
 *
 * 环境变量（只从环境读取，不落盘）：
 *   INDEXNOW_WORKER_URL    默认 https://shenye.72tool.com/indexnow/push
 *   INDEXNOW_PUBLISH_TOKEN 必须与 Worker Secret 一致
 *
 * 用法：
 *   node tools/indexnow_publish.mjs --chapter 1324/1
 *   node tools/indexnow_publish.mjs --url https://shenye.72tool.com/book/1324 --url https://shenye.72tool.com/chapter/1324/2
 *   node tools/indexnow_publish.mjs --urls-file urls.txt
 *
 * 也可作为模块：
 *   import { notifyIndexNow } from './indexnow_publish.mjs';
 *   await notifyIndexNow(['https://shenye.72tool.com/chapter/1324/1']);
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = 'https://shenye.72tool.com';
const DEFAULT_WORKER = SITE + '/indexnow/push';

function arg(name, fallback = '') {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
function has(name) { return process.argv.includes(name); }

export async function notifyIndexNow(urls, source = 'publish') {
  const clean = [...new Set((urls || []).map(u => String(u || '').trim()).filter(Boolean))];
  if (!clean.length) return { skipped: true, reason: 'no urls' };

  const token = process.env.INDEXNOW_PUBLISH_TOKEN || '';
  const endpoint = process.env.INDEXNOW_WORKER_URL || DEFAULT_WORKER;
  if (!token) {
    console.log('[indexnow] 未配置 INDEXNOW_PUBLISH_TOKEN，跳过站点推送（不影响主流程）');
    return { skipped: true, reason: 'no token' };
  }
  if (clean.length > 10000) {
    console.warn('[indexnow] 单次最多 10000 条，截断到前 10000 条');
    clean.length = 10000;
  }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'x-indexnow-token': token
      },
      body: JSON.stringify({ urls: clean, source })
    });
    const text = await res.text();
    if (!res.ok) {
      console.warn('[indexnow] Worker 返回 HTTP ' + res.status + ': ' + text.slice(0, 200));
      return { ok: false, status: res.status, body: text.slice(0, 200) };
    }
    const data = JSON.parse(text);
    const s = data.stats || {};
    console.log('[indexnow] 推送完成：新增 ' + (s.urlsNew ?? clean.length) +
      ' 条，接受 ' + (s.urlsAccepted ?? 0) + ' 条，失败 ' + (s.urlsFailed ?? 0) + ' 条');
    return { ok: true, stats: s };
  } catch (e) {
    console.warn('[indexnow] 请求异常：' + (e && e.message ? e.message : String(e)));
    return { ok: false, error: String(e) };
  }
}

function collectCliUrls() {
  const urls = [];

  for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] === '--url' && process.argv[i + 1]) urls.push(process.argv[i + 1]);
    if (process.argv[i] === '--chapter' && process.argv[i + 1]) {
      urls.push(SITE + '/chapter/' + process.argv[i + 1].replace(/^\/+|\.html$/g, ''));
    }
  }

  const file = arg('--urls-file', '');
  if (file) {
    const text = fs.readFileSync(path.resolve(file), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const u = line.trim();
      if (u && u.startsWith('http')) urls.push(u);
    }
  }

  return [...new Set(urls)];
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const urls = collectCliUrls();
  if (!urls.length) {
    console.error('用法：node tools/indexnow_publish.mjs --chapter 1324/1 [--url ...] [--urls-file ...]');
    process.exit(1);
  }
  notifyIndexNow(urls, has('--dry-run') ? 'dry-run' : 'manual').then(r => {
    if (!r.skipped && !r.ok) process.exitCode = 1;
  });
}
