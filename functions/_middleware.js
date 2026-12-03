/* ============================================================
 * 深夜文库 · 全站中间件（主题注入 + 广告脚本破缓存）
 * ============================================================
 * 作用：
 *   1. 对所有 HTML 响应注入 <link rel="stylesheet" href="/theme.css">，
 *      让 1505 个静态书页 / 分类页 / 合规页无需逐个改动即可统一换肤。
 *   2. 把页面里 /adboot.js、/adfoot.js 的引用加上版本号 ?v=5，强制破 CF 边缘缓存
 *      （源脚本已更新为"停用写死联盟广告"，但旧 URL 被 CDN 缓存 HIT 拿到旧版）。
 *   3. 全站注入 /popunder.js（首次访问插屏弹窗广告，代码来自后台 interstitial 区），幂等、只注一次。
 *   4. 全站注入 /mobile-adapt.css（移动端自适应增强：视口防溢出 + 排版/广告手机优化）。
 *
 * 设计要点：
 *   1. 只处理 content-type 含 text/html 的响应，API / JSON / 图片直接放行。
 *   2. 用 original.clone() 兜底：任何异常都返回原响应，绝不让中间件拖垮站点。
 *   3. 主题注入与脚本破缓存各自独立，互不因对方的 early-return 跳过。
 * ============================================================ */
const THEME_TAG = '<link rel="stylesheet" href="/theme.css" data-sy-theme="1">';
const AD_VER = '5'; // 升级此值即可全站强制刷新 adboot/adfoot 脚本缓存（v5: 彻底关闭 Popunder 弹窗）
const ADSLOTS_VER = '6'; // adslots.js/ads.js 渲染器版本（v6: 年龄门期间延后注入广告）
const POPUNDER_VER = '2'; // 旧插屏脚本版本；升级即全站破缓存（保持 v2）
const POPUP_VER = '5'; // 站内浮窗拦截器版本（v5: 受控 Popunder 手势窗口 + 预加载屏蔽 + Direct Link 白名单）
const POPUP_TAG = '<script src="/adpopup.js?v=' + POPUP_VER + '" data-sy-float="1"><\/script>';
const CONTROLLED_VER = '5'; // 受控广告（PC Popunder + 手机 Direct Link）版本（v5: 修正联盟脚本与放行监听顺序）
const CONTROLLED_TAG = '<script src="/controlled-ads.js?v=' + CONTROLLED_VER + '" data-sy-controlled="1"><\/script>';
const AGE_VER = '2'; // 年龄门版本（v2: 确认按钮点击隔离 + 派发 sy:age-ok）
const POPUNDER_TAG = '<script src="/popunder.js?v=' + POPUNDER_VER + '" data-sy-pop="1"><\/script>';
const MOBILE_VER = '2'; // 移动端自适应增强版本；升级即全站破缓存（v2: 手机首页优化-顶栏防裁切/分类提示/书卡间距）
const MOBILE_TAG = '<link rel="stylesheet" href="/mobile-adapt.css?v=' + MOBILE_VER + '" data-sy-mobile="1">';
const READER_VER = '2'; // 阅读体验增强（左右滑屏切章 + 字号/行距/夜间/翻页方式持久化）；仅 TXT 阅读页生效
const READER_TAG = '<script src="/reader-enhance.js?v=' + READER_VER + '" data-sy-reader="1"><\/script>';
const HOME_VER = '1'; // 手机首页增强（书架默认展开+空引导+分类横滑渐隐提示）；仅首页生效
const HOME_TAG = '<script src="/home-mobile.js?v=' + HOME_VER + '" data-sy-home="1"><\/script>';

export async function onRequest(context) {
  const { next } = context;
  const original = await next();

  const ct = (original.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('text/html')) return original;

  // 消费前先留一份完整副本，出错时原样返回
  const fallback = original.clone();

  try {
    let html = await original.text();
    if (!html) return fallback;

    // --- 1) 广告脚本破缓存：给无版本号的引用加 ?v=N（幂等：已带 ? 的跳过） ---
    html = html
      .replace(/(["'])(\/adboot\.js)(?!\?)/g, '$1$2?v=' + AD_VER)
      .replace(/(["'])(\/adfoot\.js)(?!\?)/g, '$1$2?v=' + AD_VER)
      // adslots.js 首页写死 ?v=2、ads.js 看书页无版本号，统一加/升级版本号破缓存
      .replace(/(["'])(\/adslots\.js)(\?v=\d+)?/g, '$1$2?v=' + ADSLOTS_VER)
      .replace(/(["'])(\/ads\.js)(?!\?)/g, '$1$2?v=' + ADSLOTS_VER)
      .replace(/(["'])(\/agegate\.js)(\?v=\d+)?/g, '$1$2?v=' + AGE_VER);

    // --- 2) 主题注入 + 浮窗拦截器注入 ---
    // 浮窗拦截器必须尽早执行（早于联盟脚本），劫持 window.open 改为站内浮窗。
    if (!html.includes('data-sy-theme') && /<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, THEME_TAG + '\n</head>');
    }
    // 移动端自适应增强：放在 theme.css 之后，确保覆盖顺序正确
    if (!html.includes('data-sy-mobile') && /<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, MOBILE_TAG + '\n</head>');
    }
    if (!html.includes('data-sy-float') && /<head[^>]*>/i.test(html)) {
      html = html.replace(/(<head[^>]*>)/i, '$1\n' + POPUP_TAG);
    }

    // --- 3) 弹窗脚本注入：无 </body> 或页面已带标记则跳过（幂等） ---
    if (!html.includes('data-sy-pop') && /<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, POPUNDER_TAG + '\n</body>');
    }
    // 阅读体验增强：仅 TXT 阅读页内部生效（脚本自身判断 #txtContent 存在与否），全站注入幂等
    if (!html.includes('data-sy-reader') && /<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, READER_TAG + '\n</body>');
    }
    // 手机首页增强：仅首页内部生效（脚本自身判断 #catBar/#mobileShelf 存在与否），全站注入幂等
    if (!html.includes('data-sy-home') && /<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, HOME_TAG + '\n</body>');
    }
    // 受控广告：PC Popunder + 手机 Direct Link（脚本内部判断设备与后台开关），全站注入幂等
    if (!html.includes('data-sy-controlled') && /<\/body>/i.test(html)) {
      html = html.replace(/<\/body>/i, CONTROLLED_TAG + '\n</body>');
    }

    // 暗色重构版式手机端防溢出：仅命中新版首页/详情页（自带 sy-skip 标记），
    // 精简顶栏按钮组并收敛横向滚动，避免 head-actions 把 body 撑宽。
    const REDESIGN_MOBILE_CSS = '<style data-sy-redesign-mobile="1">' +
      'html,body{overflow-x:hidden}' +
      '@media(max-width:760px){' +
      '.head-row{gap:8px}.logo{font-size:16px}.logo .moon{font-size:18px}' +
      '.search{max-width:none}.search input{padding:9px 10px;font-size:13px}' +
      '.head-actions{gap:5px}.hbtn{height:34px;padding:0 9px;font-size:12px}.hbtn .ic{display:none}' +
      '#bgCharacter{width:100%!important;opacity:.08!important}.wrap{padding:0 14px}' +
      '.head-actions .hbtn:not(.primary){display:none!important}' +
      '}' +
      '@media(max-width:520px){.head-actions .hbtn:not(.primary){display:none}.head-actions{display:flex;gap:0}.hbtn.primary{padding:0 8px;font-size:12px}.logo{font-size:0;gap:0}.logo .moon{font-size:20px}.search{margin-left:0;max-width:none}}' +
      '<\/style>';
    if (html.includes('name="sy-skip"') && !html.includes('data-sy-redesign-mobile') && /<\/head>/i.test(html)) {
      html = html.replace(/<\/head>/i, REDESIGN_MOBILE_CSS + '\n</head>');
    }

    const headers = new Headers(original.headers);
    headers.set('content-type', 'text/html; charset=utf-8');

    return new Response(html, {
      status: original.status,
      statusText: original.statusText,
      headers
    });
  } catch (e) {
    return fallback;
  }
}
