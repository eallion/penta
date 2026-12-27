# Penta Gallery

一个面向游戏截图与相册场景的开源图集应用：响应式画廊、筛选与灯箱、公开/私有可见性、Blob / S3 兼容图片上传、多账号管理后台、TOTP 2FA 与 Passkey 登录、深色/浅色主题与中英文界面。

项目基于 EdgeOne Makers 构建，使用静态资源 + Cloud Functions + PostgreSQL + Blob，无前端构建步骤。

## 特性

- **画廊**：统计、按年份/英雄/地图筛选、排序、大图模式、无限滚动、随机一条、PhotoSwipe 灯箱
- **主题与语言**：深色/浅色主题切换，默认跟随系统；中英文界面切换，默认跟随浏览器语言，偏好保存在本地
- **登录入口**：画廊顶部提供登录入口，不在页脚隐藏管理入口
- **图片**：新上传图片默认通过 EdgeOne Blob 预签名直传，也可启用通用 S3 兼容存储（AWS S3、Cloudflare R2、MinIO、腾讯云 COS S3 API 等）；支持外部图片 URL；历史 CDN 图片可使用图片处理参数生成 WebP 缩略图
- **可见性**：记录默认公开，可切换为私有；私有记录从公开 API 与画廊隐藏，私有图片需要登录后访问
- **管理后台**：记录增删改查、搜索排序、图片上传与预览、Public / Private 切换、Turnstile 配置、API Key 与 S3 存储配置
- **公开 API 保护**：可选 API Key 认证（默认关闭）；可选 API 绕过 Turnstile（开启 Turnstile 时默认绕过）
- **账号系统**：多账号、scrypt 密码哈希、HttpOnly Cookie 会话、用户管理
- **双重验证**：TOTP 2FA（二维码绑定、一次性恢复码、防重放）与 Passkey / WebAuthn 登录
- **性能**：PostgreSQL 索引与分页、计数函数、ETag/304、CDN 缓存头、响应式 WebP 图片
- **部署**：优先通过 EdgeOne Makers 控制台导入 Git 仓库部署；数据库迁移随部署自动执行

## 技术栈

- **运行时**：EdgeOne Makers Cloud Functions（Node.js 20+）
- **API**：Hono 4、Zod 4、`@hono/zod-validator`
- **数据库**：EdgeOne Makers PostgreSQL，`@edgeone/makers-pg`
- **存储**：EdgeOne Blob（`@edgeone/pages-blob`）或 S3 兼容存储（`aws4fetch` 预签名）
- **认证**：`@simplewebauthn/server`、`@simplewebauthn/browser`、`otpauth`、`qrcode`
- **前端**：Alpine.js 3、PhotoSwipe 5（均已 vendored）；原生 CSS 变量主题与轻量 i18n
- **测试**：Node.js 内置 `node:test`

## 架构

```mermaid
flowchart LR
  Browser[浏览器] --> Static[public/ 静态资源]
  Browser --> API[/api/* Cloud Functions/]
  Browser --> IMG[/img/* Cloud Functions/]
  API --> PG[(PostgreSQL penta_*)]
  API --> Blob[(Blob store)]
  API -. 可选 .-> S3[(S3 兼容存储)]
  IMG --> PG
  IMG --> Blob
```

- `public/`：画廊、管理后台、CSS、JS 与 vendored 依赖
- `cloud-functions/api/[[default]].js`：`/api/*` 入口，Hono 框架模式
- `cloud-functions/img/[[default]].js`：`/img/*` 入口，`onRequest` 处理器
- `lib/`：API、数据、图片、账号、2FA、Passkey 等共享逻辑
- `db/migrations/`：PostgreSQL 幂等迁移
- `edgeone.json`：静态资源缓存头与 PostgreSQL 迁移配置

## 目录结构

```text
.
├── public/                       # 静态资源目录
│   ├── index.html                # 画廊首页
│   ├── admin/index.html          # 管理后台
│   ├── css/
│   └── js/
│       ├── theme.js              # 深色/浅色主题
│       ├── i18n.js               # 中英文界面
│       └── vendor/               # Alpine.js、PhotoSwipe、SimpleWebAuthn
├── cloud-functions/
│   ├── api/[[default]].js        # /api/* 入口
│   └── img/[[default]].js        # /img/* 入口
├── lib/
│   ├── app.js                    # Hono API 应用
│   ├── api-auth.js               # API Key 与 Turnstile 校验中间件
│   ├── s3.js                     # S3 兼容预签名上传
│   ├── data.js                   # 图集数据、统计与查询
│   ├── images.js                 # Blob 图片服务与访问控制
│   ├── settings.js               # 配置与 Data Dragon 缓存
│   ├── accounts.js               # 用户、会话、恢复码、Passkey 存储
│   ├── auth-routes.js            # 登录、2FA、Passkey 登录、初始化
│   ├── account-routes.js         # 账号、2FA、Passkey、用户管理
│   ├── crypto.js / http.js       # 密码哈希、Cookie、Origin 校验
│   ├── totp.js / webauthn.js     # TOTP 与 WebAuthn 封装
│   └── clients.js                # PostgreSQL / Blob 客户端
├── db/migrations/
│   ├── 0001_penta.sql            # 图集与配置表
│   └── 0002_accounts.sql         # 账号、会话、2FA、Passkey 表
├── tests/
│   ├── api.test.mjs              # API 与账号系统测试
│   ├── mock-server.mjs           # 本地 mock 服务器
│   ├── mock-pg.mjs / mock-blob.mjs
│   └── fixtures/                 # 公开 API 响应快照
├── edgeone.json
├── package.json
└── README.md
```

## 面板部署

推荐在 EdgeOne Makers 控制台完成部署，无需本地构建服务器。

### 1. 创建项目

1. 在 EdgeOne Makers 控制台新建项目，导入本仓库的 Git 地址。
2. 构建配置保持默认即可：
   - 静态资源目录：`public/`
   - Functions 目录：`cloud-functions/`
   - Node.js 版本：20 或更高
   - 无需额外构建命令
3. 部署后，静态页面由 `public/` 提供，`/api/*` 与 `/img/*` 由 Cloud Functions 处理。

### 2. 绑定 PostgreSQL

1. 在项目的数据库面板创建或选择一个 PostgreSQL 数据库，绑定别名设为 `PENTA`。
2. 绑定后平台会注入 `PENTA_URL`、`PENTA_PUBLISHABLE_KEY`、`PENTA_SECRET_KEY`。
3. `edgeone.json` 已配置 `integrations.postgres.migrations: "db/migrations"`，部署时会自动执行迁移；也可以在数据库面板手动执行 `db/migrations/*.sql`。
4. 所有表、函数和索引均使用 `penta_` 前缀，可与同一数据库中的其他项目共存。

### 3. 绑定 Blob

1. 在存储面板创建或选择 Blob store，名称设为 `penta`，一致性选择 `strong`。
2. 新上传图片通过预签名 URL 直传，读取与删除由 Cloud Functions 完成。

### 4. 环境变量

| 变量 | 必填 | 说明 |
|------|------|------|
| `PENTA_URL` | 是 | PostgreSQL Data API 地址，绑定数据库后自动注入 |
| `PENTA_SECRET_KEY` | 是 | PostgreSQL service_role key，仅在服务端使用，禁止暴露到浏览器 |
| `PENTA_PUBLISHABLE_KEY` | 否 | 可公开的 anon key，本项目服务端不使用 |
| `TURNSTILE_SITE_KEY` | 否 | Cloudflare Turnstile site key；配置后画廊首次访问显示人机验证 |
| `TURNSTILE_SECRET_KEY` | 否 | Cloudflare Turnstile secret key；用于服务端校验 `X-Turnstile-Token`，也可在后台设置中保存 |
| `ADMIN_PASSWORD` | 否 | 为 `admin` 账号设置覆盖密码；设置后优先于数据库中的密码，可用于找回访问 |

### 5. 初始化管理员

- 首次部署且数据库中没有用户时，访问 `/admin/` 会进入初始化流程，创建首个管理员账号。
- 已有用户时直接使用原账号密码登录；如果忘记密码，可在控制台设置 `ADMIN_PASSWORD` 临时覆盖，或重置数据库中的密码哈希。
- Passkey 登录需要 HTTPS（`localhost` 除外）。

### 6. 自定义域名

在项目域名面板绑定自定义域名并按提示配置 DNS 与证书即可。公开站点与 `/admin/` 使用同一域名。

## 账号与安全

- **多账号**：用户名统一小写，支持创建、列表、重置密码、删除；当前账号角色均为 `admin`，不能删除当前账号或最后一个账号。
- **密码**：使用 Node.js `scrypt` 加盐哈希；兼容旧版 `sha256$` 哈希，首次登录自动升级为 scrypt。
- **会话**：登录后签发 HttpOnly Cookie `penta_session`（30 天，SameSite=Lax，HTTPS 下 Secure）；同时兼容 `Authorization: Bearer` 访问 API 与私有图片。
- **CSRF**：所有非 GET 请求校验 `Origin` 与公开 origin 一致；`/api/auth/*` 与 `/api/admin/*` 响应 `Cache-Control: no-store`。
- **TOTP 2FA**：支持二维码绑定、6 位验证码登录、8 个一次性恢复码、防重放与 5 次失败限制。
- **Passkey**：支持注册、列表、删除，以及输入用户名或 discoverable passkey 登录；Passkey 登录视为 MFA。
- **私有图片**：`/img/<key>` 下私有或未被引用的 Blob 图片需要登录会话或 Bearer，否则返回 404。
- **密码修改**：修改密码会注销该账号的其他会话；删除用户会级联删除其 Passkey、恢复码、会话与 challenge。

## API

### 公开 API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/pentas` | 分页查询，支持筛选与排序 |
| GET | `/api/pentas/stats` | 统计数据与筛选选项 |
| GET | `/api/pentas/random` | 随机一条公开记录 |
| GET | `/api/pentas/:id` | 单条公开记录 |
| GET | `/api/config/turnstile` | Turnstile 配置 |
| GET | `/api/lol/champion/:id` | 英雄中英文信息（Data Dragon，缓存 24 小时） |

`GET /api/pentas` 查询参数：

| 参数 | 说明 | 示例 |
|------|------|------|
| `limit` | 每页数量，默认 50 | `limit=20` |
| `page` | 页码，默认 1 | `page=2` |
| `sort` | 排序方向：`asc` / `desc` | `sort=desc` |
| `year` | 按年份筛选 | `year=2025` |
| `champion` | 按英雄筛选 | `champion=LeeSin` |
| `map` | 按地图筛选 | `map=嚎哭深渊` |
| `title` | 按称号筛选 | `title=盲僧` |
| `name` | 按中文名筛选 | `name=李青` |

响应示例：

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
      "imageUrl": "https://cdn.example.com/penta/20220208-Ezreal.jpg",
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

- 公开 GET：`Cache-Control: public, max-age=30, s-maxage=60`
- 随机接口：`Cache-Control: no-store`
- 弱 ETag，支持 `If-None-Match` 返回 `304`
- CORS：`Access-Control-Allow-Origin: *`
- 错误响应：`Cache-Control: no-store`

### 公开 API 认证与 Turnstile

默认关闭，可在管理后台「设置 → API 访问」中开启：

- **API Key**：开启后，外部请求需要携带 `X-API-Key: <key>` 或 `Authorization: Bearer <key>`；未携带或无效返回 `401 {"error":"api key required"}`。
- **同源画廊**：来自本站画廊的同源请求（`Origin` / `Referer` 匹配公开 origin）无需 API Key，保证前台正常加载。
- **Turnstile 绕过**：默认开启。开启 Turnstile 时，API 请求默认绕过 Turnstile；关闭「API 请求绕过 Turnstile」后，除 `/api/config/turnstile` 外的公开 API 需要携带有效的 `X-Turnstile-Token`，服务端通过 Cloudflare `siteverify` 校验，失败返回 `403 {"error":"turnstile required"}`。
- **密钥管理**：后台生成或轮换 API Key，明文只在生成时显示一次，数据库仅保存 SHA-256 哈希与前缀。
- **配置接口**：`GET /api/config/turnstile` 在默认情况下响应保持 `{siteKey}`；当关闭 API Turnstile 绕过且 Turnstile 启用时额外返回 `requireToken: true`，供画廊获取验证 token。

> API Key 与同源放行用于限制普通外部客户端调用；如需更强的访问隔离，请结合网关、WAF 或独立鉴权层。

### 认证 API

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/auth/status` | 当前登录状态与是否需要初始化 |
| POST | `/api/auth/setup` | 无用户时创建首个管理员 |
| POST | `/api/auth/login` | 用户名密码登录；启用 2FA 时返回 `{requires2fa:true}` |
| POST | `/api/auth/2fa/verify` | 提交 TOTP 或恢复码完成登录 |
| POST | `/api/auth/passkey/options` | 获取 Passkey 登录选项 |
| POST | `/api/auth/passkey/verify` | 校验 Passkey 登录 |
| POST | `/api/auth/logout` | 退出登录 |

`/api/admin/login` 是 `/api/auth/login` 的兼容别名。

### 管理 API

需要登录会话 Cookie 或 `Authorization: Bearer <token>`。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/admin/me` | 当前用户、2FA 状态与 Passkey 数量 |
| GET/POST | `/api/admin/pentas` | 全部记录 / 新增记录 |
| PUT/DELETE | `/api/admin/pentas/:id` | 更新 / 删除记录 |
| GET | `/api/admin/visibility` | 返回 `{privateIds}` |
| GET | `/api/admin/upload-token` | 获取上传地址（S3 启用时返回 S3 预签名 PUT，否则返回 Blob 预签名） |
| GET/PUT | `/api/admin/config/turnstile` | 读取 / 保存 Turnstile 配置（含可选 Secret Key，读取时不返回明文） |
| GET/PUT | `/api/admin/config/api` | 读取 / 保存 API Key 认证与 Turnstile 绕过设置 |
| POST | `/api/admin/config/api/rotate` | 生成 / 轮换 API Key，明文仅返回一次 |
| GET/PUT | `/api/admin/config/s3` | 读取 / 保存 S3 兼容存储配置（读取时不返回 Secret Access Key） |
| PUT | `/api/admin/account/password` | 修改当前账号密码 |
| POST | `/api/admin/account/2fa/setup` | 生成 TOTP 密钥与二维码 |
| POST | `/api/admin/account/2fa/enable` | 校验验证码并启用 2FA，返回恢复码 |
| POST | `/api/admin/account/2fa/disable` | 校验密码并关闭 2FA |
| GET | `/api/admin/account/passkeys` | 当前账号 Passkey 列表 |
| POST | `/api/admin/account/passkeys/options` | 获取 Passkey 注册选项 |
| POST | `/api/admin/account/passkeys/verify` | 完成 Passkey 注册 |
| DELETE | `/api/admin/account/passkeys/:id` | 删除 Passkey |
| GET/POST | `/api/admin/users` | 用户列表 / 创建用户 |
| PUT | `/api/admin/users/:id/password` | 重置用户密码 |
| DELETE | `/api/admin/users/:id` | 删除用户 |

`/api/admin/config/password` 是 `/api/admin/account/password` 的兼容别名。

上传流程：

1. `GET /api/admin/upload-token?key=20261227-LeeSin&content-type=image/png`
2. 返回 `{uploadUrl, url, key, expires, provider}`，`provider` 为 `s3` 或 `blob`，`uploadUrl` 10 分钟内有效
3. 浏览器 `PUT uploadUrl`，`Content-Type` 与申请时一致
4. 将返回的 `url` 保存到记录的 `imageUrl`

S3 兼容存储配置字段：`enabled`、`endpoint`、`region`、`bucket`、`accessKeyId`、`secretAccessKey`、`publicBaseUrl`、`prefix`、`forcePathStyle`。`secretAccessKey` 仅保存在服务端；更新时留空表示保留现有密钥，`clearSecret: true` 可清除。`forcePathStyle` 默认开启，适合 MinIO / R2 / COS；AWS S3 虚拟主机风格可关闭。`publicBaseUrl` 可填写 CDN 或公开 Bucket 地址，留空时按 endpoint 与 bucket 推导。

## 数据与存储

### PostgreSQL

所有对象使用 `penta_` 前缀，启用 RLS 并仅授权 `service_role`。

| 对象 | 说明 |
|------|------|
| `penta_pentas` | 图集记录：`id`、`hero_id`、`name`、`champion`、`title`、`map`、`date`、`date_ts`、`year`、`screenshot`、`image_url`、`blob_key`、`is_public`、`data json`、`created_at`、`updated_at` |
| `penta_settings` | 配置表：`key`、`value json`、`updated_at` |
| `penta_users` | 用户账号与密码哈希、TOTP 状态 |
| `penta_recovery_codes` | 一次性恢复码哈希 |
| `penta_passkeys` | Passkey 凭据、公钥、计数器与名称 |
| `penta_sessions` | 会话 token 哈希、登录方式与过期时间 |
| `penta_login_challenges` | 2FA 登录 challenge 与尝试次数 |
| `penta_webauthn_challenges` | WebAuthn 注册/认证 challenge |

- `penta_pentas.data` 保存原始记录对象（`json` 而非 `jsonb`），保证公开 API 字段顺序稳定
- 列表按 `date_ts` 排序，`id` 作为并列时的稳定顺序
- 索引覆盖公开记录排序、筛选字段与 `blob_key`
- 计数与随机查询分别使用 `penta_count_pentas`、`penta_random_penta`

### Blob

- Store 名称：`penta`，一致性：`strong`
- Key 格式：`images/<日期>-<英雄>-<8位随机>.<ext>`
- 新上传通过 `createUploadUrl` 预签名直传，读取与删除通过 `@edgeone/pages-blob`
- 公开图片：`Cache-Control: public, max-age=60, s-maxage=60`
- 私有/未引用图片：需要登录，响应 `Cache-Control: private, no-store`
- 删除记录时尽力删除对应 Blob 图片

### S3 兼容存储

- 支持 AWS S3、Cloudflare R2、MinIO、腾讯云 COS S3 API 及其他 S3 兼容服务
- 通过 `aws4fetch` 生成 10 分钟有效的预签名 PUT URL，浏览器直传，不经过 Cloud Functions
- Key 格式：`<prefix><日期>-<英雄>-<8位随机>.<ext>`，`prefix` 默认 `images/`
- 需为 Bucket 配置允许本站 `PUT` 与 `Content-Type` 的 CORS 规则
- 公开访问地址由 `publicBaseUrl` 或 endpoint/bucket 推导；私有 Bucket 需配置公开读或 CDN
- 删除记录不会自动删除 S3 对象（避免误删外部存储），可在对象存储侧按需清理

### 外部图片

- 已有外部图片 URL 可直接保存到 `imageUrl`，按原样展示
- 对配置的历史 CDN 图片，可使用 `imageMogr2` 生成 480/800/1200w WebP 缩略图，灯箱使用 1920w WebP
- 新上传默认走 Blob；启用 S3 兼容存储后走 S3，无需修改前台代码

## 性能

- 首屏 20 张图：原图合计约 **27.63 MB** → 480w WebP 约 **469 KB（约 60x）**，800w WebP 约 **998 KB（约 28x）**
- 灯箱 1920w WebP q85：比原图小 **1.8–10x**
- 公开 API：20 条约 4.6 KB；ETag/304 + CDN 缓存
- PostgreSQL：列表只取当前页 `data`，计数走 `penta_count_pentas`，筛选/排序命中索引
- 静态资源：`/js/*`、`/css/*` 设置 `max-age=86400`；无 Service Worker，使用浏览器缓存 + CDN

## 本地开发

```bash
npm install
npm test                      # node --test tests/，Node 20+
node tests/mock-server.mjs    # 本地 mock 服务器，默认 http://127.0.0.1:8097
npm run dev                   # makers dev，需要登录并关联项目
```

- mock server 默认管理员：`admin` / `test1234`（仅本地测试）
- `makers dev` 会连接真实 PostgreSQL / Blob，请勿在开发服务器上写入生产数据
- `makers build` / `makers validate` 用于本地构建与配置校验
- `.env` 已加入 `.gitignore`；可使用 `makers env pull -f .env` 拉取环境变量

## 测试

`npm test` 覆盖 15 个用例：

1. 14 个公开 API 响应与 fixture 逐字节一致
2. 缓存头、ETag、弱/强 `If-None-Match` 304、CORS、`no-store`
3. 私有记录从列表、统计、随机、按 ID 查询中隐藏
4. 管理员登录、Cookie 会话、`ADMIN_PASSWORD` 覆盖与 Origin 校验
5. 管理 CRUD 字段形状与公开/私有切换
6. 上传 token、Blob 图片读取、私有图片访问控制、孤儿图片、路径校验
7. Turnstile 配置与修改密码
8. Turnstile site key 环境变量回退
9. 首次初始化、退出登录
10. 2FA 设置、TOTP 登录、恢复码与防重放
11. Passkey 选项与账号 Passkey 管理
12. 用户创建、列表、重置密码与删除
13. 旧版 `sha256$` 密码首次登录升级为 scrypt
14. API Key 认证、同源放行、轮换与 Turnstile 绕过 / 严格校验
15. S3 兼容配置、预签名上传 token、虚拟主机风格与 Blob 回退

## 已知限制

- 私有记录若引用外部图片 URL，外部 CDN 地址本身仍可能被直接访问；私有化只隐藏元数据与 API 可见性
- 公开 Blob 图片缓存 60 秒，切换私有后 CDN 可能有最多约 60 秒延迟
- 上传后取消弹窗会留下未引用的 Blob 图片（按私有处理，公开不可访问，无自动清理）
- S3 上传依赖 Bucket CORS 配置；不同 S3 实现的 endpoint、path-style 与公开访问地址需按实际服务验证
- 删除记录不会自动删除 S3 对象
- 关闭 API Turnstile 绕过时，需要配置 `TURNSTILE_SECRET_KEY` 或后台 Secret Key，否则 API 请求无法通过校验
- API Key 的同源放行基于 `Origin` / `Referer`，主要用于方便画廊访问，不等同于强访问控制
- `ADMIN_PASSWORD` 环境变量优先于后台修改的密码
- Passkey 需要 HTTPS 安全上下文（`localhost` 除外）
- WebAuthn 依赖使 Cloud Functions 构建产物较大，冷启动表现取决于平台配置
- 使用 Git 集成部署时，`makers deploy` 直接上传可能受项目类型限制，优先使用控制台部署

## License

MIT
