---
name: penta-bugfix
description: Use when diagnosing or fixing bugs in Penta Gallery, especially production issues with EdgeOne Makers, origin handling, static assets, Turnstile, API key auth, S3 uploads, i18n/theme, or admin UI.
---

# Penta 排障与修复注意事项

本 skill 记录 Penta 重构/升级过程中已经踩过的坑，以及修复时容易再次引入的回归。先复现，再定位根因，最后补回归测试。

## 诊断顺序

1. **本地复现**
   - 启动 mock：`node tests/mock-server.mjs`（默认 `http://127.0.0.1:8097`，管理员 `admin` / `test1234`）。
   - 用 Playwright 打开页面，监听 `console`、`pageerror`、`dialog`、失败请求；确认是否有原生 `confirm()/prompt()` 或控制台错误。
   - 对 API 问题先用 `curl` 看状态码、响应体、`Cache-Control`、`Set-Cookie`、`Origin` 校验结果。

2. **跑契约测试**
   - `node --test tests/`（Node 26）
   - `~/.local/share/mise/installs/node/20.20.2/bin/node --test tests/`（Node 20）
   - 公开 API 问题先看 `tests/fixtures/*.json` 是否逐字节一致；不要通过修改 fixture 来“修复”。

3. **检查生产差异**
   - 生产 API 入口 `basePath: ''`，测试默认 `/api`；确认中间件路径判断在两种模式下都正确。
   - 看请求头：`eo-pages-host`、`Origin`、`Referer`、`Host`、`X-Forwarded-*`。
   - 看部署：`makers deployment list --project-id pages-riwzygncemoy --json`、`makers deployment get ...`，确认 commit 与状态。
   - 新静态资源刚部署可能短暂 404，用 `?v=1` 复查；确认最终 200 再判断。

## 已踩过的坑与修复注意事项

### 1. 静态资源 404

- **原因**：加入 Hono 后 EdgeOne Makers 按 Hono 框架构建，静态资源只从 `public/` 收集；文件放在仓库根目录不会上传。
- **修复/注意**：
  - `index.html`、`admin/`、`css/`、`js/`、`favicon.png` 必须留在 `public/`。
  - `tests/mock-server.mjs` 也从 `public/` 读取。
  - 改完跑 `makers build`，检查 `.edgeone/assets` 是否包含新文件。
  - 不要为了“路径直观”把静态文件移回根目录。

### 2. 登录 `forbidden origin` / Cookie / WebAuthn 异常

- **原因**：生产 Cloud Functions 的 `host` 是内部地址 `pages-pro-...qcloudteo.com`，公开域名在 `eo-pages-host` 头。
- **修复/注意**：
  - `lib/http.js` 的 `getPublicOrigin()` 必须优先 `eo-pages-host`，并默认 `https`。
  - 不要改回只用 `host` / `x-forwarded-host`；否则 Origin 校验、Secure Cookie、上传 URL、WebAuthn RP ID/origin 都会坏。
  - 生产验证：正确 Origin 登录应返回 401 `invalid credentials`（说明 Origin 已通过），恶意 Origin 应 403 `forbidden origin`。

### 3. 原生 `confirm()` / `prompt()`

- **原因**：后台删除、重置密码、Passkey 命名等曾使用原生弹窗，样式不统一且难以测试。
- **修复/注意**：
  - 使用 `public/js/admin.js` 的 `dialog` 状态与 `openConfirm()` / `openPrompt()` / `confirmDialog()` / `cancelDialog()`。
  - 对应 HTML 在 `public/admin/index.html` 的 dialog modal；样式在 `public/css/admin.css`。
  - Playwright 监听 `page.on('dialog')`，出现原生 dialog 应视为回归。

### 4. CSS 选择器误伤

- **原因**：`.stats span` 会匹配按钮内部的 `<span>`，导致 Random 按钮背景异常。
- **修复/注意**：
  - 使用 `.stats > span` 只匹配直接子元素。
  - 新增嵌套结构时检查选择器作用域，尤其是按钮、标签、表格单元格内部。

### 5. `makers db sql` 返回 HTTP 566

- **原因**：网关对函数体内子查询、`setval` 子查询、`insert ... select ... on conflict` 等复杂 SQL 支持不稳定。
- **修复/注意**：
  - 不要用带子查询的 SQL 或 seed insert；用简单 SQL 或应用代码分步处理。
  - 迁移保持幂等；只操作 `penta_*` 对象，避免影响共享库 `eallion` 中其他项目的表。

### 6. `makers build` 把 `.env` 烘焙进构建产物

- **注意**：
  - 构建后删除 `.edgeone/.dev`、`.edgeone/cloud-functions`、`.edgeone/assets`（保留 `.edgeone/project.json`，如果存在）。
  - 不要提交 `.edgeone` 构建产物、`.env` 或任何密钥。
  - 构建前确认工作区没有意外 `.env`。

### 7. Turnstile 覆盖层与严格校验

- **鸡生蛋问题**：关闭 API Turnstile 绕过后，`/api/config/turnstile` 本身不能要求 `X-Turnstile-Token`，否则前端拿不到 siteKey。
- **响应兼容**：`GET /api/config/turnstile` 默认仍返回 `{siteKey}`；只有 `bypassTurnstile === false` 且 Turnstile 启用时才追加 `requireToken: true`，避免破坏既有 fixture。
- **Secret 优先级**：`TURNSTILE_SECRET_KEY` 环境变量优先于后台保存的 secret；后台 GET 只返回 `hasSecret`，不返回明文。
- **严格模式**：关闭绕过且 Turnstile 启用时，除 `/api/config/turnstile` 外的公开 API 需要有效 `X-Turnstile-Token`；没有 secret 时校验必然失败，需要配置环境变量或后台 Secret Key。
- **前端生命周期**：
  - 脚本 ready 时清除超时定时器，避免用户还在验证就误报“脚本加载失败”。
  - 重新渲染前用 `turnstile.remove(widgetId)` 移除旧 widget，避免重复渲染。
  - 覆盖层内保留主题/语言按钮，否则验证时无法切换。
  - `requireToken: true` 时忽略 24 小时本地验证缓存，每次会话都需要 token。

### 8. API Key 认证

- **默认关闭**：没有 `api` 配置行时 `enabled: false`、`bypassTurnstile: true`，不能改变现有公开 API 行为。
- **边界**：中间件只作用于公开 API；`/api/admin/*`、`/api/auth/*` 仍走会话认证。API Key 不能访问管理接口。
- **只读**：目前公开 API 只有 GET，所以 API Key 实际只读；未来新增公开写接口时要显式加只读限制或 scope。
- **同源放行**：画廊同源请求通过 `Origin` / `Referer` 匹配公开 origin 放行；这是便利机制，不是强访问控制，文档中要说明。
- **错误响应**：401/403 都设置 `Cache-Control: no-store`；`OPTIONS` 预检直接放行，CORS 会反射 `Access-Control-Request-Headers`。
- **生产 basePath**：生产 `basePath: ''`，测试 `/api`；`isPublicApiPath()` 和中间件里的 `rest` 计算都要兼容两者。
- **密钥管理**：只存 SHA-256 哈希与前缀；明文只在生成/轮换时返回一次；不要打印或提交明文。

### 9. S3 兼容上传

- **签名**：`aws4fetch` 预签名 PUT 时 `allHeaders: true` 会签 `Content-Type`，浏览器 PUT 必须发送与申请 token 时相同的 `Content-Type`。
- **CORS**：Bucket 必须允许本站 `PUT` 与 `Content-Type`；否则浏览器直传失败，后台显示上传错误。
- **URL 风格**：`forcePathStyle` 默认开启（MinIO/R2/COS）；AWS S3 虚拟主机风格可关闭。`publicBaseUrl` 留空时按 endpoint/bucket 推导，私有 Bucket 需要公开读或 CDN。
- **Secret**：GET 不返回 `secretAccessKey`；更新时留空保留旧值，`clearSecret: true` 清除；启用时缺少 endpoint/bucket/accessKeyId/secret 应返回 400。
- **回退**：S3 未启用或配置不完整时回退 Blob；上传 token 返回 `provider`，不要破坏原有 Blob 字段。
- **删除**：删除记录不会自动删除 S3 对象，避免误删外部存储；文档和 UI 提示要说明。

### 10. i18n 与主题

- **模板内容**：`document.querySelectorAll` 不会遍历 `<template>` 内部；`i18n.apply()` 必须递归处理 `template.content`，否则 `x-if` 里的静态文本不会翻译。
- **动态文本**：Alpine 组件用 `lang` + `t()`；错误信息保存 key + 参数，切换语言才能更新。
- **主题闪烁**：`theme.js` 在 CSS 前以非 defer 方式加载，先设置 `data-theme`；默认跟随 `prefers-color-scheme`，用户切换后写 `localStorage('penta_theme')`。
- **CSS 变量**：浅色/深色都通过变量覆盖；新增样式不要硬编码深色背景/文字颜色。
- **覆盖层**：Turnstile 覆盖层会挡住页面头部按钮，覆盖层内要提供主题/语言切换。

### 11. 公开 API 与 fixture

- 公开 API 响应体必须与 `tests/fixtures/*.json` 逐字节一致（含 key 顺序）。
- `penta_pentas.data` 用 `json` 而非 `jsonb`。
- 新增字段优先条件返回；不要无条件改变既有响应结构。
- 不要删除/弱化既有测试来让测试通过。

### 12. 生产部署与 CDN

- 部署通过 CNB main 推送触发；`makers deploy` 对 CNB 关联项目可能返回 `PROJECT_PROVIDER_UNSUPPORTED`。
- 部署后检查 `makers deployment get` 的 commit 与 `Status: Success`。
- 新静态资源可能短暂 404，用 `?v=1` 复查；最终确认 `/`、`/admin/`、`/js/*`、`/css/*`、`/api/auth/status`、`/api/pentas`、`/api/config/turnstile` 都正常。
- 生产验证登录 Origin 时不要使用真实密码；用错误密码确认返回 401 `invalid credentials` 即可。

## 修复流程

1. 复现并记录失败现象（状态码、响应体、console、截图/请求）。
2. 找到根因，优先修共享 helper/中间件，不在多个调用点打补丁。
3. 加回归测试（API 测试或 Playwright 检查）；保留既有测试。
4. 跑 Node 20/26 测试、`makers validate`、`makers build`，清理 `.edgeone` 生成目录。
5. 本地 mock + Playwright 验证 UI：主题/语言、登录入口、后台设置、上传、自定义弹窗、无 console 错误、无原生 dialog。
6. 生产修复需先获得授权；验证生产页面与 API，不要打印/提交任何密钥。

## 协作约束

- **禁止擅自 `git push`**；需要推送前先请求授权。
- **rebase 前必须请求授权**；不要 force-push 已推送的 tag。
- 不要提交 `.env`、`.edgeone` 构建产物、`node_modules/`、临时脚本或任何密钥。
- 共享 PostgreSQL 只操作 `penta_*` 对象；不要修改生产 KV 数据。
