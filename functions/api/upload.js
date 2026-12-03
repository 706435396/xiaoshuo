// POST /api/upload — 后台批量上传 TXT（需 X-Ad-Pass 管理密码）
// 流程：鉴权 → 服务端自检（拒收不可恢复乱码）→ 写 R2 book/<中文文件名>.txt
//       → 登记待入库清单到 R2 公开对象 _pending/uploads.json（供 Actions 用 curl 读取，零凭证）。
// 说明：R2 key 用文件名原文（中文不编码），与 books.json 中 URL 编码形式对应：
//       前端 R2_BASE + encodeURIComponent(key) 即可访问。
import { json } from './_shared.js';
import { checkText } from './_txtcheck.js';

const DEFAULT_PASS = 'shenye2026';
const PENDING_KEY = '_pending/uploads.json';
const MAX_SIZE = 40 * 1024 * 1024;      // 单文件上限 40MB
const MAX_BATCH = 60;                    // 单批最多 60 个文件

function authed(request, env) {
  const raw = request.headers.get('x-ad-pass') || '';
  const expected = ((env.AD_PASS || DEFAULT_PASS) + '').trim();
  return raw.trim() === expected;
}

// 生成 R2 key：book/<文件名原文>，去掉路径分隔符，防目录穿越
function toKey(filename) {
  let name = String(filename || '').split(/[\\/]/).pop().trim();
  name = name.replace(/^\.+/, '');
  return 'book/' + name;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!authed(request, env)) return json({ ok: false, error: '未授权：管理密码错误' }, 401);

  let form;
  try {
    form = await request.formData();
  } catch (_) {
    return json({ ok: false, error: '请求格式错误（需 multipart/form-data）' }, 400);
  }

  const files = form.getAll('files').filter(f => f && typeof f.arrayBuffer === 'function');
  if (!files.length) return json({ ok: false, error: '没有收到文件（字段名应为 files）' }, 400);
  if (files.length > MAX_BATCH) {
    return json({ ok: false, error: '单批最多 ' + MAX_BATCH + ' 个文件，请分批上传' }, 400);
  }

  // 先读一次清单，整批在内存里改，最后写一次 —— 避免并发覆盖丢记录
  let pending = [];
  try {
    const obj = await env.EBOOK.get(PENDING_KEY);
    if (obj) pending = await obj.json();
    if (!Array.isArray(pending)) pending = [];
  } catch (_) { pending = []; }

  const results = [];
  for (const f of files) {
    const name = f.name || '';
    const item = { name, status: 'skip', reason: '' };
    try {
      if (f.size > MAX_SIZE) {
        item.reason = '文件超过 40MB 上限';
        results.push(item);
        continue;
      }
      const buf = new Uint8Array(await f.arrayBuffer());
      const check = checkText(buf, name);
      item.encoding = check.encoding;
      item.ratio = check.ratio;
      item.chapters = check.chapters;
      if (!check.ok) {
        item.reason = check.errors.join('；');
        results.push(item);
        continue;
      }

      const key = toKey(name);
      // 写入 R2（覆盖同名）。公开域为 r2.dev，content-type 用纯文本。
      await env.EBOOK.put(key, buf, {
        httpMetadata: { contentType: 'text/plain; charset=utf-8' }
      });

      // 登记待入库：books.json 用 URL 编码形式，与本仓库现有数据保持一致
      const encodedKey = 'book/' + encodeURIComponent(name.split(/[\\/]/).pop().trim());
      if (!pending.some(p => p.key === encodedKey)) {
        pending.push({ key: encodedKey, title: name.replace(/\.txt$/i, ''), at: Date.now() });
      }

      item.status = 'ok';
      item.key = encodedKey;
      item.warns = check.warns;
      results.push(item);
    } catch (e) {
      item.reason = '上传失败：' + (e && e.message ? e.message : String(e));
      results.push(item);
    }
  }

  // 整批一次写回清单；公开可读，Actions 用 curl 即可取
  try {
    await env.EBOOK.put(PENDING_KEY, JSON.stringify(pending), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' }
    });
  } catch (e) {
    // 文件已上传成功，仅登记失败：在结果里标注，便于人工发现
    results.forEach(r => { if (r.status === 'ok') r.warn = '登记待入库失败，请手动触发入库或重试'; });
  }

  const okCount = results.filter(r => r.status === 'ok').length;
  return json({
    ok: okCount > 0,
    total: results.length,
    uploaded: okCount,
    rejected: results.length - okCount,
    results
  });
}

// GET /api/upload — 查看待入库数量（后台展示用）
export async function onRequestGet(context) {
  const { env } = context;
  if (!authed(context.request, env)) return json({ ok: false, error: '未授权' }, 401);
  let pending = [];
  try {
    const obj = await env.EBOOK.get(PENDING_KEY);
    if (obj) pending = await obj.json();
    if (!Array.isArray(pending)) pending = [];
  } catch (_) { pending = []; }
  return json({ ok: true, pending: pending.length, items: pending.slice(0, 30) });
}
