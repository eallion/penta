---
name: penta-refactor
description: Use when refactoring, upgrading, or adding features to the Penta Gallery project (EdgeOne Makers + Hono + PostgreSQL + Blob/S3 + Alpine.js). Covers project invariants, safe refactor workflow, and verification.
---

# Penta 重构指南

本项目是部署在 EdgeOne Makers 上的图集应用：`public/` 静态前端（Alpine.js + PhotoSwipe）、`cloud-functions/api` 与 `cloud-functions/img` 两个入口、`lib/` 共享逻辑、PostgreSQL（`penta_*` 表）与 EdgeOne Blob / 可选 S3 兼容存储。

## 先读这些不变量

重构前先确认不会破坏以下契约：

1. **公开 API 响应逐字节兼容**
   - `tests/fixtures/*.json` 是公开 API 的契约，字段顺序、空值、错误体都不能变。
   - `penta_pentas.data` 用 `json` 而不是 `jsonb`，保证 key 顺序稳定。
   - 新增字段只在确实需要时添加；能条件返回的字段（例如 Turnstile 的 `requireToken`）不要无条件加到既有响应里。
   - 不要为了通过测试而修改或删除既有 fixture/断言。

2. **静态资源必须留在 `public/`**
   - EdgeOne Makers 按 Hono 框架构建时，静态资源从 `public/` 收集；移到仓库根目录会导致线上 404。
   - 新增 JS/CSS 后检查 `makers build` 的 `.edgeone/assets` 是否包含它们，并给 HTML 引用加 `?v=N` 缓存参数。

3. **两个 Cloud Functions 入口的导出形态不能变**
   - `cloud-functions/api/[[default]].js`：`export default app`（Hono 框架模式）。
   - `cloud-functions/img/[[default]].js`：`export function onRequest`（handler 模式）。
   - API 入口使用 `createApiApp({ basePath: '' })`，测试使用默认 `basePath: '/api'`；任何路由/中间件改动都要同时验证两种 basePath。

4. **公开 origin 统一走 `getPublicOrigin()`**
   - 生产 Cloud Functions 的 `host` 是内部地址，公开域名在 `eo-pages-host` 头。
   - `lib/http.js` 的 `getPublicOrigin()` 必须优先 `eo-pages-host`，并默认 `https`。
   - Cookie 的 `Secure`、上传 URL、WebAuthn RP ID/origin、同源 API 放行都依赖它，不要改回只用 `host`/`x-forwarded-host`。

5. **共享 PostgreSQL 只碰 `penta_*` 对象**
   - 数据库 `eallion` 被多个项目共用；只能操作 `penta_*` 表、函数、序列。
   - 迁移必须幂等；RLS 开启且只授权 `service_role`。
   - 不要修改生产 KV 备份数据；不要用带子查询的 `makers db sql`（网关会返回 HTTP 566）。

6. **配置放 `penta_settings`，默认关闭，密钥不回传**
   - 新功能（API Key、S3、Turnstile Secret 等）默认关闭或保持原行为；没有配置行时不能改变现有功能。
   - 读取配置的接口永远不返回 secret / keyHash；只返回 `hasSecret`、`keyPrefix` 等状态。
   - 更新时 secret 留空表示保留旧值；需要清除时显式支持 `clearSecret`。
   - 配置规范化与公开视图分离：`normalize*Config()` 处理内部值，`public*Config()` 只输出安全字段。

7. **API 认证中间件边界**
   - 只作用于公开 API（`/pentas*`、`/config/turnstile`、`/lol/champion/:id`）；`/admin/*` 与 `/auth/*` 继续走会话认证。
   - `OPTIONS` 预检直接放行；认证失败响应 `Cache-Control: no-store`。
   - 同源画廊请求通过 `Origin` / `Referer` 匹配公开 origin 放行；外部请求使用 `X-API-Key` 或 `Authorization: Bearer`。
   - API Key 目前只覆盖公开 GET 接口，实际是只读的；如果未来新增公开写接口，需要显式加只读限制或 scope。
   - Turnstile 严格模式下，`/api/config/turnstile` 必须豁免 token 校验，否则前端拿不到 siteKey，形成鸡生蛋问题。

8. **S3 兼容上传与 Blob 回退**
   - 使用 `aws4fetch` 生成预签名 PUT；签名包含 `Content-Type`，浏览器 PUT 时必须发送相同值。
   - `forcePathStyle` 默认开启（MinIO/R2/COS），AWS S3 虚拟主机风格可关闭；`publicBaseUrl` 可覆盖公开访问地址。
   - 未启用或配置不完整时回退 Blob；上传 token 返回 `provider: 'blob' | 's3'`。
   - S3 对象不会随记录删除自动删除；在文档和 UI 提示中说明。

9. **前端主题与 i18n**
   - 主题：`theme.js` 在 CSS 前加载（非 defer），用 `data-theme` + CSS 变量，默认跟随 `prefers-color-scheme`，用户切换后写 `localStorage('penta_theme')`。
   - i18n：`i18n.js` 提供 `PentaI18n.t()`、`data-i18n` 属性与 `penta:langchange` 事件；Alpine 组件通过 `lang` + `t()` 响应式更新。
   - `document.querySelectorAll` 不会进入 `<template>` 内容；i18n 的 `apply()` 必须递归处理 `template.content`。
   - 动态错误信息用 key + 参数保存，不要只存翻译后的字符串，否则切换语言不会更新。
   - 避免硬编码深色颜色；新增样式优先使用 `style.css` 里的主题变量。

## 重构步骤

1. **先读契约**：读相关 `lib/*.js`、`public/js/*.js`、`tests/api.test.mjs` 与 `tests/fixtures/`，确认哪些响应形状、路由、配置默认值不能变。
2. **先补测试**：为新行为加测试；保留既有测试。公开 API 改动先跑 fixture 对比。
3. **小步提取**：把新逻辑放到独立模块（如 `lib/api-auth.js`、`lib/s3.js`），路由层只做参数校验、调用和响应；保持中间件顺序：`cors` → `sameOrigin` → db/blob 注入 → API 认证 → 缓存头 → 路由。
4. **配置读写成对**：新增设置时同时实现 `get*Config`、`normalize*Config`、`public*Config`、GET/PUT 路由与后台 UI；检查空值、保留 secret、清除 secret、非法 URL/缺失字段。
5. **前端渐进改造**：先加全局 `theme.js`/`i18n.js`，再给静态文本加 `data-i18n`，最后把 Alpine 动态文本改成 `t()`；弹窗/错误信息用 key。
6. **验证**：
   - `node --test tests/`（Node 26）
   - `~/.local/share/mise/installs/node/20.20.2/bin/node --test tests/`（Node 20）
   - `makers validate`
   - `makers build`，检查 `.edgeone/assets` 包含新静态文件、函数 bundle 包含新依赖
   - 清理 `.edgeone/.dev`、`.edgeone/cloud-functions`、`.edgeone/assets`（保留 `.edgeone/project.json`，如果存在）
   - 本地 `node tests/mock-server.mjs` + Playwright 验证主题、语言、登录入口、后台设置、上传、自定义弹窗、无 console 错误、无原生 dialog
7. **生产验证（仅在获得授权后）**：确认部署 commit 与状态；检查 `/`、`/admin/`、新静态资源、`/api/auth/status`、`/api/pentas`、`/api/config/turnstile`；新静态资源刚部署可能短暂 404，用 `?v=1` 复查。

## 常用重构技巧

- **路由前缀**：始终用 `const route = (path) => `${basePath}${path}``，不要硬编码 `/api`；生产 `basePath` 是空字符串。
- **中间件路径判断**：`isPublicApiPath(path, basePath)` 要同时支持 `basePath: ''` 和 `'/api'`；排除 `/admin`、`/auth` 时注意精确匹配与斜杠边界。
- **配置默认值**：读取时用 `value.enabled === true`、`value.bypassTurnstile !== false` 这类显式判断，避免旧数据/缺失字段改变默认行为。
- **密钥处理**：生成 API Key 用 `randomToken` + `sha256Hex`，只存 hash 与前缀；比较用 `timingSafeEqual`。S3/Turnstile secret 只在服务端保存，GET 只返回 `hasSecret`。
- **S3 URL 构造**：把 `buildS3ObjectUrl` / `buildS3PublicUrl` 独立出来，path-style 与 virtual-host 分别测试；预签名前设置 `X-Amz-Expires`，签名时 `allHeaders: true`。
- **前端 API 封装**：画廊用 `apiFetch()` 统一加 `X-Turnstile-Token` 与 `credentials: 'same-origin'`；403 时重新显示 Turnstile 覆盖层。
- **Turnstile 生命周期**：脚本 ready 时清除超时定时器；重新渲染前用 `turnstile.remove(widgetId)` 移除旧 widget；覆盖层内也放主题/语言按钮，避免验证时无法切换。
- **CSS 作用域**：`.stats > span` 这类直接子选择器要保留，避免误伤按钮内部 span；新增嵌套结构时检查选择器。
- **测试双环境**：`createApiApp({ basePath: '' })` 至少覆盖一次公开 API 认证、管理接口 401 与同源放行；mock server 用 `public/` 提供静态文件。

## 协作与发布约束

- **禁止擅自 `git push`**；需要推送前先请求授权。
- **rebase 前必须请求授权**；不要 force-push 已推送的 tag。
- 不要提交 `.env`、`.edgeone` 构建产物、`node_modules/`、临时脚本或任何密钥。
- 生产部署通过 CNB main 推送触发；未获授权时只做本地修改与验证。
- 不要把生产密码、API Key 明文、S3 secret、Turnstile secret、CNB token 打印到日志或回复中。
