#!/usr/bin/env node
/**
 * 把 tools/build_chapter_static.mjs 生成的 HTML 上传到 R2（S3 兼容 API）。
 * 凭证只从环境变量读取，绝不写入代码/文件：
 *   export R2_ACCESS_KEY_ID=...
 *   export R2_SECRET_ACCESS_KEY=...
 *   export CF_ACCOUNT_ID=3efb7e6b865d29f140e7b3666aede365
 *   node tools/upload_chapter_static.mjs --dir chapter-static --concurrency 16
 *
 * R2 桶名固定 ebook（与全本 txt 同桶）；对象 key 为 {书号}/{章节号}.html，
 * 与 workers/chapter-static/index.js 的读取逻辑一致。
 * HTML 以 gzip 存储（Content-Encoding: gzip），11.5 万页预估从 ~13GB 降到 ~3GB，避开 R2 免费 10GB 上限。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { notifyIndexNow } from './indexnow_publish.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_URL = 'https://shenye.72tool.com';

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
function has(name) { return process.argv.includes(name); }

const ACCOUNT = process.env.CF_ACCOUNT_ID || '3efb7e6b865d29f140e7b3666aede365';
const BUCKET = 'ebook';
const ENDPOINT = 'https://' + ACCOUNT + '.r2.cloudflarestorage.com';
const ACCESS = process.env.R2_ACCESS_KEY_ID;
const SECRET = process.env.R2_SECRET_ACCESS_KEY;
const DIR = path.resolve(arg('--dir', path.join(ROOT, 'chapter-static')));
const PREFIX = (arg('--prefix', '') || '').replace(/^\/+|\/+$/g, '');
const CONCURRENCY = Math.max(1, parseInt(arg('--concurrency', '16'), 10) || 16);
const LIMIT = parseInt(arg('--limit', '0'), 10) || 0;
const DRY_RUN = has('--dry-run');
const RETRIES = 3;

function hmac(key, msg) { return crypto.createHmac('sha256', key).update(msg).digest(); }
function sha256hex(msg) { return crypto.createHash('sha256').update(msg).digest('hex'); }

function authHeaders(key, body) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const host = ACCOUNT + '.r2.cloudflarestorage.com';
  const contentType = 'text/html; charset=utf-8';
  const contentEncoding = 'gzip';
  const payloadHash = sha256hex(body);

  const canonicalUri = '/' + BUCKET + '/' + key.split('/').map(encodeURIComponent).join('/');
  const canonicalHeaders =
    'content-encoding:' + contentEncoding + '\n' +
    'content-type:' + contentType + '\n' +
    'host:' + host + '\n' +
    'x-amz-content-sha256:' + payloadHash + '\n' +
    'x-amz-date:' + amzDate + '\n';
  const signedHeaders = 'content-encoding;content-type;host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest =
    'PUT\n' + canonicalUri + '\n\n' + canonicalHeaders + '\n' + signedHeaders + '\n' + payloadHash;
  const scope = dateStamp + '/auto/s3/aws4_request';
  const stringToSign =
    'AWS4-HMAC-SHA256\n' + amzDate + '\n' + scope + '\n' + sha256hex(canonicalRequest);
  const kDate = hmac('AWS4' + SECRET, dateStamp);
  const kRegion = hmac(kDate, 'auto');
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    'Content-Type': contentType,
    'Content-Encoding': contentEncoding,
    'Cache-Control': 'public, max-age=86400',
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: 'AWS4-HMAC-SHA256 Credential=' + ACCESS + '/' + scope +
      ', SignedHeaders=' + signedHeaders + ', Signature=' + signature
  };
}

function listHtml(dir) {
  const out = [];
  function walk(d) {
    for (const name of fs.readdirSync(d)) {
      const p = path.join(d, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name.endsWith('.html')) out.push(p);
    }
  }
  if (fs.existsSync(dir)) walk(dir);
  return out.sort();
}

(async () => {
  if (!DRY_RUN && (!ACCESS || !SECRET)) {
    console.error('缺少 R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY 环境变量');
    process.exit(1);
  }
  let files = listHtml(DIR);
  if (LIMIT > 0) files = files.slice(0, LIMIT);
  console.log('[upload-chapter-static] ' + (DRY_RUN ? 'DRY RUN ' : '') +
    '待上传 ' + files.length + ' 个文件；桶 ' + BUCKET + '；前缀 ' + (PREFIX || '(无)'));

  let i = 0, ok = 0, fail = 0, bytes = 0;
  const started = Date.now();
  const failures = [];
  const publishedUrls = [];

  async function worker() {
    while (i < files.length) {
      const file = files[i++];
      const rel = path.relative(DIR, file).replace(/\\/g, '/');
      const key = PREFIX ? PREFIX + '/' + rel : rel;
      try {
        const body = zlib.gzipSync(fs.readFileSync(file), { level: 9 });
        if (!DRY_RUN) {
          const headers = authHeaders(key, body);
          let res = null;
          for (let attempt = 0; attempt < RETRIES; attempt++) {
            res = await fetch(ENDPOINT + '/' + BUCKET + '/' + key.split('/').map(encodeURIComponent).join('/'), {
              method: 'PUT', headers, body
            });
            if (res.ok) break;
            await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
          }
          if (!res || !res.ok) throw new Error('R2 PUT ' + (res && res.status));
        }
        ok++; bytes += body.length;
        if (!DRY_RUN) publishedUrls.push(SITE_URL + '/chapter/' + rel.replace(/\.html$/, ''));
      } catch (e) {
        fail++;
        if (failures.length < 20) failures.push(key + '(' + (e && e.message || e) + ')');
      }
      const n = ok + fail;
      if (n % 500 === 0) {
        console.log('  进度 ' + n + '/' + files.length + '  成功 ' + ok + ' 失败 ' + fail +
          '  ' + (bytes / 1048576).toFixed(1) + 'MB  (' + ((Date.now() - started) / 1000).toFixed(0) + 's)');
      }
    }
  }

  const workers = [];
  for (let w = 0; w < CONCURRENCY; w++) workers.push(worker());
  await Promise.all(workers);
  await notifyIndexNow(publishedUrls, 'chapter-upload');

  console.log('[upload-chapter-static] 完成：成功 ' + ok + ' / 失败 ' + fail +
    '；' + (bytes / 1048576).toFixed(1) + 'MB；耗时 ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
  if (failures.length) console.log('  失败样例：' + failures.slice(0, 10).join(', '));
})().catch(e => { console.error('[upload-chapter-static] 致命错误：', e); process.exit(1); });
