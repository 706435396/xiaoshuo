#!/usr/bin/env node
/**
 * 按 ID 清单删除 R2 ebook 桶中 {id}/ 前缀下的全部对象。
 * 凭证只从环境变量读取：R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / CF_ACCOUNT_ID
 * 用法：node tools/delete_r2_prefixes.mjs --ids tools/mojibake_deleted_ids.txt
 */
import fs from 'node:fs';
import crypto from 'node:crypto';

const ACCOUNT = process.env.CF_ACCOUNT_ID || '3efb7e6b865d29f140e7b3666aede365';
const BUCKET = 'ebook';
const HOST = ACCOUNT + '.r2.cloudflarestorage.com';
const ENDPOINT = 'https://' + HOST;
const ACCESS = process.env.R2_ACCESS_KEY_ID;
const SECRET = process.env.R2_SECRET_ACCESS_KEY;
const IDS_FILE = process.argv[process.argv.indexOf('--ids') + 1] || 'tools/mojibake_deleted_ids.txt';
const CONC = 16;

if (!ACCESS || !SECRET) { console.error('缺少 R2 凭证环境变量'); process.exit(1); }

const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
const sha = m => crypto.createHash('sha256').update(m).digest('hex');

function sign(method, key, query = '') {
  const now = new Date();
  const amz = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amz.slice(0, 8);
  const uri = '/' + BUCKET + (key ? '/' + key.split('/').map(encodeURIComponent).join('/') : '');
  const payload = sha('');
  const canonicalHeaders =
    'host:' + HOST + '\n' +
    'x-amz-content-sha256:' + payload + '\n' +
    'x-amz-date:' + amz + '\n';
  const signed = 'host;x-amz-content-sha256;x-amz-date';
  const canonical = method + '\n' + uri + '\n' + query + '\n' + canonicalHeaders + '\n' + signed + '\n' + payload;
  const scope = day + '/auto/s3/aws4_request';
  const sts = 'AWS4-HMAC-SHA256\n' + amz + '\n' + scope + '\n' + sha(canonical);
  let k = hmac('AWS4' + SECRET, day);
  k = hmac(k, 'auto'); k = hmac(k, 's3'); k = hmac(k, 'aws4_request');
  const sig = crypto.createHmac('sha256', k).update(sts).digest('hex');
  return {
    'x-amz-content-sha256': payload,
    'x-amz-date': amz,
    Authorization: 'AWS4-HMAC-SHA256 Credential=' + ACCESS + '/' + scope +
      ', SignedHeaders=' + signed + ', Signature=' + sig
  };
}

async function listKeys(prefix) {
  const keys = [];
  let token = '';
  do {
    const params = {
      'list-type': '2',
      'max-keys': '1000',
      prefix
    };
    if (token) params['continuation-token'] = token;
    const q = Object.keys(params).sort()
      .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(params[k])).join('&');
    const res = await fetch(ENDPOINT + '/' + BUCKET + '?' + q, { headers: sign('GET', '', q) });
    if (!res.ok) throw new Error('LIST ' + res.status + ' ' + (await res.text()).slice(0, 200));
    const xml = await res.text();
    const chunk = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1].replace(/&amp;/g, '&'));
    keys.push(...chunk);
    const m = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
    token = m ? m[1] : '';
  } while (token);
  return keys;
}

const ids = fs.readFileSync(IDS_FILE, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
console.log('[delete-r2] 待清理 ID', ids.length);
let all = [];
for (const id of ids) {
  const keys = await listKeys(id + '/');
  all.push(...keys);
  if (keys.length) console.log('  ' + id + ': ' + keys.length);
}
console.log('[delete-r2] 对象总数', all.length);

let i = 0, ok = 0, fail = 0;
async function worker() {
  while (i < all.length) {
    const key = all[i++];
    try {
      let res = null;
      for (let a = 0; a < 3; a++) {
        res = await fetch(ENDPOINT + '/' + BUCKET + '/' + key.split('/').map(encodeURIComponent).join('/'), {
          method: 'DELETE', headers: sign('DELETE', key)
        });
        if (res.ok || res.status === 404) break;
      }
      if (res && (res.ok || res.status === 404)) ok++; else fail++;
    } catch (e) { fail++; }
    if ((ok + fail) % 1000 === 0) console.log('  进度 ' + (ok + fail) + '/' + all.length);
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log('[delete-r2] 完成：成功 ' + ok + ' 失败 ' + fail);
