#!/usr/bin/env node
/** 比对 R2 ebook 桶与本地 chapter-static 目录，导出缺失的章节对象。 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ACCOUNT = process.env.CF_ACCOUNT_ID || '3efb7e6b865d29f140e7b3666aede365';
const BUCKET = 'ebook';
const HOST = ACCOUNT + '.r2.cloudflarestorage.com';
const ENDPOINT = 'https://' + HOST;
const ACCESS = process.env.R2_ACCESS_KEY_ID;
const SECRET = process.env.R2_SECRET_ACCESS_KEY;
const ROOT = path.resolve(process.argv[2] || '.');
const OUT = process.argv[3] || path.join(ROOT, 'tools', 'missing_chapters.txt');
const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
const sha = m => crypto.createHash('sha256').update(m).digest('hex');

function sign(method, key, query = '') {
  const amz = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amz.slice(0, 8);
  const uri = '/' + BUCKET + (key ? '/' + key.split('/').map(encodeURIComponent).join('/') : '');
  const payload = sha('');
  const ch = 'host:' + HOST + '\nx-amz-content-sha256:' + payload + '\nx-amz-date:' + amz + '\n';
  const sh = 'host;x-amz-content-sha256;x-amz-date';
  const cr = method + '\n' + uri + '\n' + query + '\n' + ch + '\n' + sh + '\n' + payload;
  const scope = day + '/auto/s3/aws4_request';
  const sts = 'AWS4-HMAC-SHA256\n' + amz + '\n' + scope + '\n' + sha(cr);
  let k = hmac('AWS4' + SECRET, day);
  k = hmac(k, 'auto'); k = hmac(k, 's3'); k = hmac(k, 'aws4_request');
  return {
    'x-amz-content-sha256': payload,
    'x-amz-date': amz,
    Authorization: 'AWS4-HMAC-SHA256 Credential=' + ACCESS + '/' + scope +
      ', SignedHeaders=' + sh + ', Signature=' + crypto.createHmac('sha256', k).update(sts).digest('hex')
  };
}

async function listKeys() {
  const keys = new Set();
  let token = '';
  do {
    const params = { 'list-type': '2', 'max-keys': '1000' };
    if (token) params['continuation-token'] = token;
    const q = Object.keys(params).sort().map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
    const res = await fetch(ENDPOINT + '/' + BUCKET + '?' + q, { headers: sign('GET', '', q) });
    if (!res.ok) throw new Error('LIST ' + res.status + ' ' + (await res.text()).slice(0, 200));
    const xml = await res.text();
    for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) keys.add(m[1]);
    const m = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
    token = m ? m[1] : '';
  } while (token);
  return keys;
}

const remote = await listKeys();
const local = [];
function walk(d) {
  for (const n of fs.readdirSync(d)) {
    const p = path.join(d, n);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else if (n.endsWith('.html')) local.push(path.relative(path.join(ROOT, 'chapter-static'), p).replace(/\\/g, '/'));
  }
}
walk(path.join(ROOT, 'chapter-static'));
const missing = local.filter(k => !remote.has(k));
fs.writeFileSync(OUT, missing.join('\n') + (missing.length ? '\n' : ''));
console.log('Remote objects', remote.size, 'Local chapters', local.length, 'Missing', missing.length);
console.log('Sample', missing.slice(0, 10));
