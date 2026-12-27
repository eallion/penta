# Penta Gallery

英雄联盟五杀（Pentakill）截图图集。部署在 EdgeOne Makers（原 EdgeOne Pages），数据存储于 EdgeOne KV，新上传图片存储于 EdgeOne Blob，历史图片继续使用腾讯云 COS（`images.eallion.com`）。

公开 API 的响应体与旧版本保持逐字节一致，可直接供博客构建等外部程序引用。

## 架构

```
Browser
  ├─ 静态页面 index.html / admin/index.html
  ├─ Alpine.js 3 + PhotoSwipe 5（已 vendored，无运行时 CDN 依赖）
  ├─ /api/*  → Edge Functions（Hono 5 + Zod 4）→ KV
  │              └─ pentas:all / pentas:private / config:* / lol:champions
  ├─ /img/*  → Edge Functions → Blob store "penta"
  └─ images.eallion.com（历史截图，COS 图片处理生成 WebP 缩略图）
```

- **EdgeOne Makers**：静态资源 + Edge Functions + KV + Blob + Cache API
- **Hono 5.0.6**：路由、CORS、Cache 中间件、ETag/304
- **Zod 4 + @hono/zod-validator**：查询参数与请求体校验
- **@edgeone/pages-blob 0.0.21**：Blob 预签名上传、读取、删除
- **Alpine.js 3.17.6 + @alpinejs/intersect**：画廊与后台交互
- **PhotoSwipe 5.4.4**：灯箱
- 无 Service Worker、无前端构建步骤、无运行时第三方 CDN 依赖

## 目录结构

```
/
├── index.html                    # 画廊首页
├── admin/index.html              # 管理后台
├── css/
│   ├── style.css                 # 画廊样式（暗色主题、Grid、灯箱）
│   └── admin.css                 # 后台样式
├── js/
│   ├── media.js                  # 图片 URL / srcset / 日期格式化
│   ├── gallery.js                # 画廊（Alpine、无限滚动、筛选、灯箱）
│   ├── admin.js                  # 后台（登录、CRUD、上传、可见性、设置）
│   └── vendor/                   # Alpine.js、Alpine Intersect、PhotoSwipe
├── edge-functions/
│   ├── api/[[default]].js        # /api/* 入口
│   ├── img/[[default]].js        # /img/* 入口
│   └── _lib/
│       ├── app.js                # Hono API 应用（公开 + 管理）
│       ├── images.js             # Blob 图片服务与访问控制
│       ├── data.js               # KV 数据、统计、查询、Data Dragon
│       ├── auth.js               # 管理员认证与密码哈希
│       └── bindings.js           # KV / Blob / executionContext 绑定
├── tests/
│   ├── api.test.mjs              # node:test API 测试
│   ├── mock-server.mjs           # 本地 mock 服务器（内存 KV/Blob）
│   ├── mock-kv.mjs / mock-blob.mjs
│   └── fixtures/                 # 线上公开 API 响应快照
├── edgeone.json                  # EdgeOne Makers 配置
├── package.json
└── README.md
```

## 功能

### 画廊首页

- **统计**：Pentas / Champions / Years
- **筛选**：Year、Champion、Map、Sort（Newest / Oldest）
- **大图模式**：列数减半，状态保存在 `localStorage`
- **无限滚动**：每页 20 条，Alpine `x-intersect` 触底加载
- **随机一条**：`/api/pentas/random`，用 PhotoSwipe 打开
- **PhotoSwipe 灯箱**：caption 显示 `name — title — date — map`，支持键盘、滑动、缩放
- **响应式图片**：`srcset` 480/800/1200w WebP（COS 图片处理），灯箱使用 1920w WebP q85；Blob 图片直接使用原图
- **Turnstile 人机验证**（可选）：配置后首次访问显示验证，通过后 24 小时内免验证
- 暗色主题、骨架屏、空状态、错误重试、`prefers-reduced-motion`

### 管理后台 `/admin/`

- 密码登录，token 存于 `sessionStorage`
- 表格搜索、按 ID / Champion / Title / Map / Date 排序
- 新增、编辑、删除记录
- 输入 Hero ID 自动填充 Champion / 中文名 / 称号（Data Dragon）
- 图片上传：Blob 预签名 PUT 直传，自动填入 `/img/...` URL 并预览
- **Public / Private** 一键切换
- 设置：Turnstile 开关与 Site Key、修改密码
- 提示：若控制台设置了 `ADMIN_PASSWORD`，其优先级高于后台修改的密码

### 公开 / 非公开

- 每条记录默认公开；后台可切换为私有
- 私有记录不会出现在 `/api/pentas`、`/api/pentas/stats`、`/api/pentas/random`、`/api/pentas/:id`（返回 404），仅在 `/api/admin/pentas` 中可见
- 私有记录的 Blob 图片 `/img/<key>` 需要管理员 `Authorization: Bearer {token}`，否则返回 404；未被任何记录引用的 Blob 图片同样按私有处理
- 历史 `images.eallion.com` 图片：私有记录只隐藏元数据，外部 CDN URL 本身无法撤回；如需彻底隐藏请删除或替换该图片
- 公开 API 响应体与旧版本逐字节一致（`tests/fixtures/` 来自线上抓取）

## API 文档

### 公开 API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/pentas` | 分页查询，支持筛选和排序 |
| GET | `/api/pentas/stats` | 统计数据 + 筛选选项（years / champions / maps） |
| GET | `/api/pentas/random` | 随机一条（`Cache-Control: no-store`） |
| GET | `/api/pentas/:id` | 单条详情 |
| GET | `/api/config/turnstile` | 返回 Turnstile site key（`no-store`） |
| GET | `/api/lol/champion/:id` | 英雄中英文信息（Data Dragon，KV 缓存 24h） |

`GET /api/pentas` 查询参数：

| 参数 | 说明 | 示例 |
|------|------|------|
| `limit` | 每页数量（默认 50） | `limit=20` |
| `page` | 页码（默认 1） | `page=2` |
| `sort` | 排序方向 | `asc` 或 `desc`（默认 `desc`） |
| `year` | 按年份筛选 | `year=2025` |
| `champion` | 按英雄筛选 | `champion=LeeSin` |
| `map` | 按地图筛选 | `map=嚎哭深渊` |
| `title` | 按称号筛选 | `title=盲僧` |
| `name` | 按中文名筛选 | `name=李青` |

返回格式：

```json
{
  "data": [
    {
      "id": 70,
      "heroId": "81",
      "name": "伊泽瑞尔",
      "champion": "Ezreal",
      "title": "探险家",
      "date": "2022-02-08T16:32:04",
      "screenshot": "ec2d1f01-5246-4b12-b479-e6cbe304dd13.jpg",
      "imageUrl": "https://images.eallion.com/images/penta/screenshot/20220208-Ezreal.jpg",
      "map": "嚎哭深渊"
    }
  ],
  "pagination": {
    "page": 1,
    "limit": 20,
    "total": 133,
    "totalPages": 7
  }
}
```

缓存与协商：

- 公开 GET 响应：`Cache-Control: public, max-age=30, s-maxage=60`
- 弱 ETag（`W/"<sha1>"`），`If-None-Match` 命中返回 `304`
- CORS：`Access-Control-Allow-Origin: *`
- 错误响应：`Cache-Control: no-store`

### 管理 API

需要 `Authorization: Bearer {token}` 请求头（登录接口除外）。

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/admin/login` | 登录，body `{password}`，返回 `{token}` |
| GET | `/api/admin/pentas` | 全部记录（含私有） |
| GET | `/api/admin/visibility` | 返回 `{privateIds: [...]}` |
| POST | `/api/admin/pentas` | 新增记录，body 可含 `public: false` |
| PUT | `/api/admin/pentas/:id` | 更新记录，body 可含 `public: true/false` |
| DELETE | `/api/admin/pentas/:id` | 删除记录；若 `imageUrl` 为 `/img/...` 同时删除 Blob 图片 |
| GET | `/api/admin/upload-token` | 获取 Blob 上传地址，query：`key`、`content-type` |
| GET | `/api/admin/config/turnstile` | 读取 Turnstile 配置 |
| PUT | `/api/admin/config/turnstile` | 保存 `{enabled, siteKey}` |
| PUT | `/api/admin/config/password` | 修改密码，body `{currentPassword, newPassword}` |

上传流程：

1. `GET /api/admin/upload-token?key=20261227-LeeSin&content-type=image/png`
2. 返回 `{uploadUrl, url, key, expires}`（`uploadUrl` 10 分钟有效）
3. 浏览器 `PUT uploadUrl`，`Content-Type` 与申请时一致
4. 将 `url`（`/img/images/20261227-LeeSin-<8位随机>.<ext>`）保存到记录的 `imageUrl`

## 数据与存储

### KV 键

| 键 | 说明 |
|----|------|
| `pentas:all` | 全部记录 JSON 数组（字段：`id, heroId, name, champion, title, map, date, imageUrl`，部分记录含 `screenshot`） |
| `pentas:counter` | 最后一条记录的 ID，新增时自增 |
| `pentas:private` | 私有记录 ID 数组（新增键；不存在时视为全部公开） |
| `config:admin` | `{tokenValue, passwordHash?}` |
| `config:turnstile` | `{enabled, siteKey}` |
| `lol:champions` | Data Dragon 英雄映射缓存（TTL 86400） |

KV 绑定变量名必须为 `KV`（Edge Functions 全局变量，不在 `context.env` 上）。

### Blob

- Store 名称：`penta`，一致性：`strong`
- Key 格式：`images/<日期>-<英雄>-<8位随机>.<ext>`
- 新上传通过 `createUploadUrl` 预签名直传，读取与删除通过 `@edgeone/pages-blob`
- 公开图片：`Cache-Control: public, max-age=60, s-maxage=60`
- 私有/未引用图片：需管理员 token，响应 `Cache-Control: private, no-store`
- 删除记录时尽力删除对应 Blob 图片

### 历史 COS 图片

- 现有 `images.eallion.com` URL 保持不变
- 缩略图使用 COS 图片处理参数：`?imageMogr2/thumbnail/640x/quality/80/format/webp`
- 后台已移除 COS 配置与 COS 直传；`config:cos` KV 键不再使用
- 新上传统一走 Blob，不再需要 COS 密钥

> 为什么用 Blob + KV 而不是 PostgreSQL：当前账号 PostgreSQL 免费版配额 2/2 已满（favorite、links 占用），无法新建数据库。现有 KV 数据与配置无需迁移，Blob 负责新图片。

## 性能

基于线上 133 条数据实测：

- 首屏 20 张图：原图合计 **27.63 MB** → 480w WebP 约 **469 KB（约 60x）**，800w WebP 约 **998 KB（约 28x）**
- 灯箱 1920w WebP q85：比原图小 **1.8–10x**
- 公开 API：20 条约 4.6 KB；ETag/304 + Cache API + CDN 缓存；线上基线 TTFB 35–400 ms
- 静态资源：Alpine 约 56 KB、Alpine Intersect 约 2 KB、PhotoSwipe 约 75 KB（打开灯箱时按需加载）、画廊业务 JS 约 10 KB；`/js/*`、`/css/*` 由 `edgeone.json` 设置 `max-age=86400`
- 移除 Service Worker，改用浏览器 HTTP 缓存 + CDN + 响应式图片

## 本地开发

```bash
npm install
npm test                      # node --test tests/（8 个用例）
npm run dev                   # makers dev（需登录并已 link 项目，连接真实 KV/Blob）
node tests/mock-server.mjs    # 本地 mock 服务器，默认 http://127.0.0.1:8097
```

- `makers dev` 连接真实 KV/Blob，**不要**在开发服务器上调用写接口，以免污染线上数据
- `tests/mock-server.mjs` 使用内存 KV/Blob 与 `tests/fixtures/`，支持 `PORT`、`TURNSTILE_KEY` 环境变量
- `makers build` / `makers validate` 用于构建与配置校验
- 浏览器 UI 测试可使用 Playwright（未提交到仓库）

## 部署

- EdgeOne Makers 项目：`penta`（`pages-riwzygncemoy`），关联 CNB 仓库 `cnb.cool/eallion/penta`
- 推送到 CNB `main` 后，`.cnb.yml` 触发 EdgeOne Pages 构建部署；GitHub 仓库 `eallion/penta` 作为源码镜像与 PR 审核入口
- 绑定：KV 变量 `KV`；Blob store `penta`；环境变量 `TURNSTILE_SITE_KEY`、可选 `ADMIN_PASSWORD`
- `edgeone.json`：`entry: "."`，Edge Functions 入口 `edge-functions`，`/js/*` 与 `/css/*` 缓存头
- 注意：CNB 关联项目不支持 `makers deploy` 直接上传（`PROJECT_PROVIDER_UNSUPPORTED`），需通过 CNB `main` 推送部署

## 测试

`npm test` 覆盖：

1. 14 个公开 API 响应与线上 fixture 逐字节一致
2. 缓存头、ETag、弱/强 `If-None-Match` 304、CORS、`no-store`
3. 私有记录从列表、统计、随机、按 ID 查询中隐藏
4. 管理员登录、token 校验、`ADMIN_PASSWORD` 环境变量优先
5. 管理 CRUD 字段形状与公开/私有切换
6. 上传 token、Blob 图片读取、私有图片访问控制、孤儿图片、路径校验
7. Turnstile 配置与修改密码
8. Turnstile site key 环境变量回退

## 从旧版本迁移

- 旧版按路由拆分的 Edge Functions 合并为 `edge-functions/api/[[default]].js` + `edge-functions/_lib/*`
- 删除 `cloud-functions/`、`js/cos-upload.js`、`sw.js`、旧 `scripts/`
- 删除 COS 配置接口；`config:cos` KV 键不再使用
- 现有 KV 数据、管理员密码/token 不变，无需迁移
- 新增可选 KV 键 `pentas:private`；不存在时全部公开
- 公开 API 响应体不变（由 fixture 测试保证）

## 已知限制

- PostgreSQL 免费版配额已满（2/2），因此采用 Blob + KV
- 私有记录若引用外部 `images.eallion.com` 图片，CDN URL 本身仍可能被直接访问，仅元数据从公开 API/画廊隐藏
- 公开 Blob 图片缓存 60 秒，切换私有后 CDN 可能有最多约 60 秒延迟
- `ADMIN_PASSWORD` 环境变量优先于后台修改的密码
- 项目为 CNB 关联类型，无法用 `makers deploy -e preview` 做预览部署；Blob SDK 已在 `makers dev` 下用真实 Blob store 验证，生产边缘运行时待 CNB 部署后确认
- 上传后取消弹窗会留下未引用的 Blob 图片（按私有处理，公开不可访问，无自动清理）

## License

MIT
