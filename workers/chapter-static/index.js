// 静态章节服务 Worker：/chapter/{书号}/{章节号} → R2 预生成 HTML。
// 替代原 Pages Function 每次拉整本 txt 的重路径（历史上造成每天 1.5 万次 origin 503）。
// R2 无文件数上限，可承载全部 11.5 万个章节页。

// 未命中 R2 时回源到 Pages 域名（不能回源自定义域名，否则会再次命中本 Worker 形成循环）
const PAGES_ORIGIN = 'https://xiaoshuo-5hn.pages.dev';

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
  'X-Chapter-Source': 'r2-static'
};

function notFound(msg) {
  return new Response(
    '<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><title>章节未找到 | 深夜文库</title>' +
    '<body style="background:#0d0d0d;color:#ddd;font-family:system-ui;text-align:center;padding:60px">' +
    '<h2>' + msg + '</h2><p><a href="/" style="color:#ff9500">返回首页</a></p></body></html>',
    { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

// AI 爬虫限流：ClaudeBot 曾占全站约 90% 请求（~1.7 万/天），大量抓取章节页。
// 直接 429 拒绝，保护 R2 带宽与 Worker 调用配额。搜索引擎 bot（Googlebot/Bingbot）不受影响。
// 2026-12-04 扩充：GPTBot / Bytespider / CCBot 等常见 AI 训练爬虫同样限流。
const AI_CRAWLER_RE = /ClaudeBot|anthropic\.com|GPTBot|ChatGPT-User|OAI-SearchBot|Bytespider|CCBot|Amazonbot|Applebot-Extended|PerplexityBot/i;

function rateLimited() {
  return new Response('429 Too Many Requests: automated crawling is rate limited.\n', {
    status: 429,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Retry-After': '86400',
      'Cache-Control': 'no-store',
      'X-Rate-Limit-Reason': 'ai-crawler'
    }
  });
}

export default {
  async fetch(request, env) {
    const ua = request.headers.get('user-agent') || '';
    if (AI_CRAWLER_RE.test(ua)) return rateLimited();

    const { pathname } = new URL(request.url);
    const m = pathname.match(/^\/chapter\/(\d+)\/(\d+)\/?$/);
    if (!m) return notFound('章节地址无效');

    const key = m[1] + '/' + m[2] + '.html';
    try {
      const obj = await env.CHAPTER_HTML.get(key);
      if (!obj) {
        // 兜底：少数未预生成的章节回源到 Pages Function（若仍开启），避免直接 404
        const fallback = await fetch(PAGES_ORIGIN + pathname, {
          headers: { 'X-Chapter-Fallback': '1' }
        }).catch(() => null);
        if (fallback && fallback.ok) return fallback;
        return notFound('章节不存在：' + key);
      }
      // 读取 R2 对象的编码元数据，而不是无条件假设 gzip。
      // Workers binding 用驼峰 httpMetadata，REST/S3 写入的对象可能以下划线 http_metadata 暴露，
      // 两种命名都兼容；万一元数据缺失，再按对象魔数 sniff 兜底（1f8b=gzip）。
      const meta = (obj.httpMetadata && obj.httpMetadata.contentEncoding) ||
                   (obj.http_metadata && obj.http_metadata.contentEncoding) || '';
      let enc = meta;
      if (!enc) {
        const probe = await env.CHAPTER_HTML.get(key, { range: { offset: 0, length: 2 } });
        if (probe) {
          const b = new Uint8Array(await probe.arrayBuffer());
          if (b[0] === 0x1f && b[1] === 0x8b) enc = 'gzip';
        }
      }
      const headers = { ...HTML_HEADERS };
      let body = obj.body;
      // Cloudflare 边缘会按浏览器 Accept-Encoding 改写 Content-Encoding（gzip → br），
      // 但不会重新压缩 body，导致浏览器拿到 br 头 + gzip 正文而解压失败。
      // 因此这里先把 R2 中的 gzip 解压为纯 HTML，交给边缘按客户端能力正常压缩。
      if (enc === 'gzip') {
        body = body.pipeThrough(new DecompressionStream('gzip'));
      } else if (enc) {
        headers['Content-Encoding'] = enc;
      }
      return new Response(body, { status: 200, headers });
    } catch (e) {
      return notFound('章节读取失败：' + (e && e.message ? e.message : '未知错误'));
    }
  }
};
