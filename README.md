# 极简电子书静态网站（epub.js 在线阅读器）

一个**纯静态、无后端、无 Node 构建**的电子书索引网站，可直接部署在 **GitHub + Cloudflare Pages**。
内置 [epub.js](https://github.com/futurepress/epub.js/) 在线阅读器，支持 epub 在线渲染、pdf 浏览器内置预览，以及 **txt 纯文本直接阅读（自动切分章节）**。
采用 MIT 协议，**仅做书籍索引，不内置任何电子书实体文件**，合规优先。

## 特性

- 原生 HTML + Tailwind CSS v3（CDN）+ 原生 JavaScript，无 Vue/React 等重型框架
- PC + 移动端自适应，支持暗黑 / 浅色一键切换（主题保存到 `localStorage`）
- 首页：实时搜索（书名 / 作者 / 分类）、分类标签筛选、卡片布局、前端分页（每页 12 本）、空状态提示
- 阅读页：epub.js 渲染，含上一页 / 下一页、字体缩放、背景切换、目录跳转、返回首页；pdf 自动调用浏览器预览
- 书库数据与代码分离：`books.json` 手动增删，电子书文件走外部直链（R2 直链优先）

## 文件清单

| 文件 | 说明 |
| --- | --- |
| `index.html` | 首页：书籍列表、搜索、分类、分页 |
| `read.html` | 阅读页：epub.js 阅读器（pdf 走浏览器预览，txt 走内置纯文本阅读器） |
| `tools/txt_to_epub.py` | 纯标准库脚本：把 txt 小说转成合规 EPUB（自动切章，无需 pip 安装） |
| `books.json` | 书库数据，手动维护 |
| `_headers` | Cloudflare Pages 缓存策略（Brotli 由 CF 自动压缩） |
| `404.html` | 404 页面 |
| `sitemap.xml` | 站点地图（替换域名后用于 SEO） |
| `README.md` | 本部署文档 |
| `_redirects` | Cloudflare Pages 简单跳转规则 |

## 迭代新增功能（v2）

- **阅读进度记忆**：epub 阅读位置（CFI）自动存入 `localStorage`（key 为 `ebook_progress_<id>`），首页对应书籍显示「续读」徽标，再次打开自动跳到上次页码；阅读器顶部显示「已读 X%」。
- **favicon**：内联 SVG 图标（data URI），无需额外二进制文件，规避中文/空格文件名问题。
- **图片懒加载 + 封面占位**：封面 `loading="lazy"` + `decoding="async"`，加载失败自动显示「无封面」占位图。
- **排序**：首页提供「最新」（id 倒序）/「热门」（`hot` 字段：`true` 排最前，数值越大越靠前，`false` 或省略则回退 id 倒序）切换按钮。
- **`_redirects`**：Cloudflare Pages 简单 301 跳转（如 `/home` → `/`），按需增删。
- **轻量访问统计**：纯前端 `localStorage` 计数，页脚显示「本机访问 N 次」，**不接入任何第三方**。如需站级真实统计，建议在 Cloudflare Pages 控制台开启「Web Analytics」（Cloudflare 自有，非第三方）。

## 迭代新增功能（v3，纯前端 / 无后端）

- **本地收藏**：点击卡片右上角 ♥ 收藏，数据存 `localStorage`（key `ebook_favs`）；首页排序栏新增「收藏」按钮，仅显示已收藏书籍。
- **本地评分**：每张卡片底部 5 颗星点击打分（再次点击同一颗星可取消），数据存 `localStorage`（key `ebook_rating_<id>`）；阅读页顶部也有同样的收藏 / 评分控件。
- **阅读器多配色**：背景切换按钮在 默认 / 羊皮纸 / 护眼绿 / 夜间 四种主题间循环，按钮文字实时显示当前主题名。
- **阅读进度备份 / 恢复**：阅读页顶部「⤓」导出全部收藏、评分、阅读进度为 JSON 文件；「⤒」导入该 JSON 恢复，方便换设备 / 清缓存前备份。
- **首页随机推荐**：首页顶部「随机推荐」区块展示 4 本随机书，点击「换一批」刷新；搜索 / 分类 / 收藏筛选时自动隐藏。

> 以上功能全部基于 `localStorage`，不依赖任何后端与第三方服务，符合纯静态、零构建定位。

> 说明：本项目本身**无需构建**，Cloudflare Pages 自带的 GitHub 监听即可自动部署。仓库内附 `.github/workflows/deploy.yml` 仅为**备用附加校验**（推送时校验 `books.json` 语法），默认不影响部署；待手动 commit 跑稳后再考虑是否开启校验流水线。

## 本地预览

由于浏览器对 `file://` 下的 `fetch('books.json')` 有跨域限制，**不能直接双击打开 `index.html`**，
需要启动一个本地静态服务器：

```bash
# 进入项目目录
cd ebook-static-site

# 方式一：Python（推荐，无需安装额外依赖）
python -m http.server 8080

# 方式二：Node
npx serve .
```

然后浏览器访问 `http://localhost:8080/` 即可预览。

## GitHub 上传步骤

1. 在 GitHub 新建一个仓库（如 `ebook-site`），**无需**添加 `.gitignore`、构建配置。
2. 将本目录下的全部文件（`index.html`、`read.html`、`books.json`、`_headers`、`404.html`、`sitemap.xml`、`README.md`）上传到仓库根目录。
3. 提交并推送到 GitHub。

> 提示：可用 GitHub 网页端直接拖拽上传，或用 Git 命令行。保持这些文件在仓库根目录，无需子目录。

## Cloudflare Pages 部署参数（重点）

在 Cloudflare Pages 控制台 **Create a project → 连接 GitHub 仓库** 后，构建设置如下：

| 配置项 | 值 |
| --- | --- |
| Build command（构建命令） | **留空**（不填） |
| Framework preset（框架） | **None** |
| Build output directory（输出目录） | `/`（根目录） |

> 因为是纯静态、无构建，Cloudflare 会直接把仓库源码作为站点文件发布。
> 保存后点击 **Save and Deploy** 即可。后续每次 push 到 GitHub 都会自动重新部署。

部署完成后，记得把 `sitemap.xml` 里的 `https://your-domain.pages.dev` 替换成你的真实域名，并提交。

## 如何新增 / 修改书籍

> **上传 TXT 前先自检**：`python tools/precheck_txt.py "<待上传目录>"`。
> 会检查编码（UTF-8/BOM/UTF-16/GB18030）、不可恢复乱码（PUA/U+FFFD 直接判禁止）、
> 双重编码、章节标记、文件名；有禁止项就不要入库（否则会被当乱码删书）。
> **推荐编码：UTF-8（带或不带 BOM 均可）**，其次 GB18030/GBK，或带 BOM 的 UTF-16；
> 无 BOM 的 UTF-16 站点识别不了。章节标题独立成行（如「第1章 标题」），不要写在一行里。
> 文件名决定书名/作者/分类/封面关键词，建议 `书名_作者：xxx.txt`，且不要写 `custom_cover` 字段。
>
> **推荐走统一构建入口**：`python tools/rebuild.py`。
> 它会依次执行 `build_books.py`（新书入库）→ `auto_cover.py`（给新书按书名采集专属封面）→ `build_book_pages.js`（重建详情页/分类页/sitemap）。
> 已有的 1388 本已打标记，不会被重复采集；新书字段里**不要**写 `custom_cover`，脚本会自动补。
> 单独操作：`python tools/auto_cover.py --dry-run`（预览关键词）、`--limit 5`（小批量）、`--force`（重采）。
> 依赖：Python 标准库 + Pillow（无需 requests）。封面存于 `pcover/book/<id>.jpg`，随仓库部署到 Pages。
>
> **自动更新（无需手动跑）**：`.github/workflows/auto-cover.yml` 会在 `books.json` 推送后自动给新书补采封面，
> 并每天北京时间 09:30 / 21:30 定时兜底重试失败的书；采集成功后只给对应详情页打封面补丁（不重建全书页，
> 避免章节缓存缺失导致页面退化），提交后 CF Pages 自动部署。也可在 Actions 页手动触发。
> 新书入库只需更新 `books.json` 并 push，封面会自动补齐。
>
> **后台批量上传（最省事）**：打开 `/admin-upload.html`，输入管理密码（`AD_PASS`，默认 `shenye2026`），
> 拖拽/多选 TXT 即可。前端先做硬规则预检，服务端再做完整自检（拒收不可恢复乱码），
> 通过后写入 R2 `book/<中文文件名>.txt`，并登记到公开对象 `_pending/uploads.json`。
> `.github/workflows/auto-import.yml` 每 10 分钟读取清单：更新 `books.json` → 采集封面 →
> **只生成新书详情页** → 提交部署。全程只用 Actions 内置 `GITHUB_TOKEN`，无需额外凭证。
> Pages 项目需在 `deployment_configs.*.r2_buckets` 里配置绑定 `EBOOK → ebook`（已配置）。
> 清单为追加式日志，后台显示的登记数不会因入库而清零，重复条目会自动去重，不会重复入库。
>
> **每日定时采集（通用爬虫）**：`tools/crawler/` 是一套配置驱动的通用爬虫，按
> 列表页 → 书籍页 → 章节页抓取并组装成合规 TXT，再经 `upload.py` 上传走上面的入库流水线。
> 默认 `sources.json` 的 `sources` 为空（不抓任何站），需先复制 `sources.example.json`
> 按目标站 HTML 结构改写选择器并设 `enabled: true`。启用前务必用
> `python tools/crawler/run.py --dry-run` 验证规则。
> - 依赖：`pip install requests beautifulsoup4`
> - 手动抓：`python tools/crawler/run.py --limit 5`（小批量）→ `python tools/crawler/upload.py`
> - 自动抓：`.github/workflows/auto-crawl.yml` 每天北京时间 02:17 抓 20 本并上传，
>   随后由 `auto-import.yml` 每 10 分钟自动入库、采封面、生成详情页。
> - 内置合规护栏：默认遵守 `robots.txt`、限速（`request_delay`）、明确 User-Agent、
>   按书名+URL 去重（与 `books.json` 已有书比对）；采集状态存 `state.json` 提交到仓库续跑。
> - 请遵守目标站服务条款与著作权法规，仅采集你有权使用的内容。

只编辑 `books.json`，保持数组结构，每条记录字段如下（**严格遵守**）：

```json
{
  "id": 1,
  "title": "书名",
  "author": "作者",
  "category": "文学",
  "cover": "cover/xxx.jpg",
  "intro": "简短简介",
  "type": "epub",
  "url": "book/xxx.epub"
}
```

字段说明：

- `id`：唯一数字，首页跳转与阅读页读取都依赖它，**不要重复**
- `title` / `author` / `category` / `intro`：展示用文本
- `cover`：封面图直链或路径；加载失败会自动显示「无封面」占位
- `type`：**支持 `epub`、`pdf`、`txt` 三种**（`txt` 走内置纯文本阅读器，自动按「第X章/卷/回/Chapter N/序章/楔子/番外」切分章节）
- `url` / `cover`：**只写相对路径（key）**，`https://pub-0286f9f1305243479f676d853bc3c827.r2.dev/` 前缀已由前端常量 `R2_BASE` 自动拼接 —— 这样能显著减小 `books.json` 体积。例如文件在 `book/xxx.epub` 就填 `"url": "book/xxx.epub"`；若填完整 `https://...` 直链也能兼容（前端 `resolveUrl` 会原样返回）。

> 📌 **批量补全（已用于 1500 本 txt 骨架）**：`url` 一律填 R2 相对路径；`title` 取文件名去扩展名；若文件名含「作者：xxx」会自动提取到 `author` 并从标题剔除；`category` 按标题关键词自动细分（言情情感 / 都市 / 校园青春 / 武侠 / 玄幻奇幻 / 同人 / 悬疑灵异 / 科幻末世 / 历史军事 / 游戏竞技 / 同人，未命中归「小说」）。规则见 `tools/build_books.py`（可复用）。

新增一本书 = 在数组中追加一个对象；删除 = 移除对应对象。改完保存即生效（Cloudflare 会按 `no-cache` 实时拉取 `books.json`）。

## TXT 纯文本小说支持（无需转换即可读）

很多小说素材是 `.txt`，本项目阅读器原生支持，无需任何转换：

1. 把 `type` 设为 `"txt"`，`url` 指向 `.txt` 公共直链（和其他格式一样放 R2）。
2. 阅读器进入后会自动：
   - **编码自适应**：优先 UTF-8，失败自动回退 GBK / GB18030（解决中文 txt 乱码）。
   - **自动切章**：按「第X章 / 第X卷 / 第X回 / Chapter N / 序章 / 楔子 / 番外 / 后记」等生成目录，顶部「目录」下拉可直接跳转。
   - **复用阅读体验**：背景配色（默认 / 羊皮纸 / 护眼绿 / 夜间）、字体缩放、整屏翻页、收藏、评分、进度备份全部可用。
   - **进度记忆**：按滚动百分比存入 `localStorage`（与 epub 同一套进度体系），再次打开自动定位。

> ⚠️ **txt 同样需要 CORS**：阅读器通过 `fetch` 拉取 txt 文本，R2 桶的 CORS 必须包含你的站点域名（与 epub 相同配置）。

### 想要最佳排版？把 txt 转成 epub（可选）

若追求 epub.js 的原生分页 / 流式重排，可用仓库自带脚本一键转换（**纯 Python 标准库，无需 pip install**）：

```bash
# 基础：输出与输入同名的 .epub
python tools/txt_to_epub.py 小说.txt

# 指定输出 / 书名 / 作者
python tools/txt_to_epub.py 小说.txt -o 小说.epub --title "小说名" --author "作者名"
```

转换后把 `.epub` 上传到 R2 的 `book/` 目录，并把该条目 `type` 改回 `"epub"` 即可，章节目录会自动生成、epub.js 目录跳转开箱即用。

### 进一步：TXT 体积优化（gzip 预压缩，省存储 + 省流量）

txt 是纯文本，体积大且出流量贵。仓库自带 `tools/upload_r2.py` 可在上传时**自动 gzip 预压缩**并设置 `Content-Encoding: gzip`：浏览器 `fetch` 会**透明解压**，前端代码零改动，存储和出流量通常省 70%~85%。

```bash
# 上传单个 txt（自动 gzip，键为 book/xxx.txt）
R2_ACCOUNT_ID=xxx R2_ACCESS_KEY_ID=xxx R2_SECRET_ACCESS_KEY=xxx R2_BUCKET=ebook \
  python tools/upload_r2.py novel.txt --key book/novel.txt

# 上传整个目录（保留结构，文本类自动 gzip）
... python tools/upload_r2.py ./books --prefix book

# 只预览压缩前后体积，不实际上传
python tools/upload_r2.py ./books --prefix book --dry
```

> 说明：凭证只从环境变量读取（不落盘）。`r2.dev` 公共域**不会**自动压缩，因此自己预压缩是最稳的做法；上传后浏览器端的 `fetch` 会按 `Content-Encoding` 自动解压，`read.html` 的 txt 阅读分支无需任何改动。

## 推荐存储方案：Cloudflare R2

电子书文件（epub / pdf / txt）与封面图建议存放在 **Cloudflare R2**，获取公共直链填入 `books.json`：

1. 在 Cloudflare 控制台创建 R2 存储桶（如 `ebooks`）。
2. 上传 epub / pdf / 封面图，设置为**公共访问**（Public），复制其 `https://<bucket>.<account>.r2.cloudflarestorage.com/...` 直链，或绑定自定义域。
3. 将直链填入 `books.json` 的 `url` / `cover`。

> ⚠️ **epub 必须开启 CORS**：epub.js 通过 XHR/fetch 读取 epub 文件，存储桶需允许跨域。
> 在 R2 桶的 CORS 设置中添加允许你的站点域名（`Access-Control-Allow-Origin: https://你的域名`）。
> pdf 走浏览器原生预览，对 CORS 要求较宽松，但仍建议开启。

## 合规提醒

- 本站**仅作索引**，仓库内不存放任何 epub / pdf 实体文件。
- 请**只上传你拥有版权或已获授权的作品**，严禁收录盗版内容。
- 若收到版权投诉，请第一时间下架对应条目并移除其存储链接。

## 部署前复查清单

手动 commit 上线前，逐项核对：

- [ ] `books.json` 里所有 `url` / `cover` 均为 **https** 直链，且不是网盘跳转页 / 中转页（应是文件本体可直接访问或下载）。
- [ ] 仓库内**文件名无中文、无空格**（源码文件均为 ASCII，含 `functions/api/` 下的 Functions 文件，已合规）。
- [ ] 每条 `type` 与文件后缀一致：`epub` 对应 `.epub`，`pdf` 对应 `.pdf`，`txt` 对应 `.txt`。
- [ ] `sitemap.xml` 里的 `https://your-domain.pages.dev` 已替换成你自己的真实域名。
- [ ] 本地先用 `python -m http.server 8080` 跑一遍，确认首页列表、搜索、分类、排序正常，且阅读器能加载 epub / 预览 pdf。
- [ ] （epub）R2 直链已开启 CORS（`Access-Control-Allow-Origin` 包含你的域名）。

## 用户登录与进度云同步（v3 进阶 · 需 Cloudflare KV）

本站核心仍是纯静态零后端，所有数据存浏览器 localStorage。若需要**跨设备同步**收藏 / 评分 / 阅读进度，可启用内置的轻量登录（基于 Cloudflare Pages Functions + KV，仍无传统后端、零构建）。

### 原理
- 登录接口：`/api/register`、`/api/login`、`/api/progress`（GET 拉取 / PUT 上传），由仓库 `functions/api/` 下的 Pages Functions 提供，自动随 Pages 部署生效。
- 存储：Cloudflare KV 命名空间 `USER_DATA`，保存用户（密码加盐 SHA-256）、会话 token（30 天）、以及每用户的进度 JSON。
- 前端：登录后收藏 / 评分 / 翻页会自动防抖上传；登录时拉取云端进度合并（云端优先）。token 存 localStorage，无需后端会话。

### Cloudflare 控制台配置（一次性）
1. **创建 KV 命名空间**：Cloudflare 控制台 → Workers & Pages → KV → 新建，命名为 `USER_DATA`，复制其命名空间 ID。
2. **绑定到 Pages 项目**：你的 Pages 项目 → Settings → Functions → KV 变量绑定 → 添加；变量名填 `USER_DATA`，选择刚建的命名空间。
3. 重新部署一次 Pages（绑定生效后 Functions 才能读写 KV）。

### 验证
- 首页右上角「登录」→ 注册一个用户名 + 密码（6 位以上）→ 收藏 / 评分几本书。
- 换浏览器或清缓存后，用同一账号登录 → 收藏 / 评分 / 阅读进度自动恢复。
- 未启用 KV 绑定时，登录接口会报错，前端自动降级为仅本地存储（不影响浏览）。

### 本地预览限制
Pages Functions 只能在 Cloudflare 边缘运行，**`python -m http.server` 不会执行它们**。本地调试登录功能请用：`npx wrangler pages dev --kv USER_DATA=<命名空间ID> .`（需本地安装 wrangler 并登录）。

### 安全说明
- 密码以「随机 salt + SHA-256」存储，不存明文；token 随机且 30 天过期。
- 登录是轻量自建，适合个人 / 小众站点；如需更严格账号体系（找回密码、邮箱验证、限流），建议接入专业认证服务。

## 开源协议

[MIT](https://opensource.org/licenses/MIT) —— 可自由使用、修改、分发，请保留版权声明。
