Phigros Query（塔弦）

Phigros 成绩查询与图片生成器。提供 BestN 图片生成、单曲成绩图片、RKS 列表、新曲速递、服务统计等功能，支持移动端与深色模式。

本项目为非官方玩家项目，与南京鸽游网络有限公司及《Phigros》官方不存在授权、合作或运营关系。

站点主页：https://lilith.xtower.site

功能特性

- 登录入口（TapTap/联合查分等）
- 仪表盘：Best N 图片、单曲成绩图片、RKS 列表、新曲速递、玩家自报成绩渲染、服务统计
- 公告弹窗（Markdown，支持“稍后不再提示”）
- 深色模式（next-themes class 策略）

快速开始

开发环境：Node.js 18+（推荐 LTS）

安装依赖：

```bash
npm i
# 或 pnpm i
```

本地开发：

```bash
npm run dev
```

构建与启动：

```bash
npm run build
npm run start
```

环境变量

- `NEXT_PUBLIC_SITE_URL`（可选）：用于站点元数据 `metadataBase`
- `DISCORD_INVITE_URL`（可选）：站内固定路径 `/discord` 的目标邀请链接；优先使用该变量，并通过站内 `/go` 中间页统一外链跳转提示
- `NEXT_PUBLIC_DISCORD_INVITE_URL`（可选）：`DISCORD_INVITE_URL` 未设置时的回退配置，适合公开前端环境注入场景
- `UNIFIED_API_BASE_URL`（可选）：站内 `/api/unified/*` 代理的默认上游（未设置则使用内置默认值：`https://seekend.xtower.site`）
- `UNIFIED_API_LOCAL_BASE_URL`（可选）：本地上游地址（默认 `http://127.0.0.1:3930`）
- `UNIFIED_API_LOCAL_PROBE`（可选）：本地探针开关：`1` 强制开启；`0` 强制关闭；未设置则仅当请求 Host 为 `localhost/127.0.0.1/[::1]` 时自动启用
- `UNIFIED_API_LOCAL_PROBE_TIMEOUT_MS`（可选）：本地探针超时（毫秒，默认 `300`）
- `UNIFIED_API_LOCAL_PROBE_TTL_OK_MS` / `UNIFIED_API_LOCAL_PROBE_TTL_FAIL_MS`（可选）：探针结果缓存 TTL（毫秒，默认 `30000/3000`）
- `AUTH_SESSION_REVOCATION_DB`（可选）：会话撤销记录 SQLite 路径（生产默认 `/var/lib/lilith-xtower/revocations.db`）。优先于 JSON；基于 Node 内建 `node:sqlite`，无需额外依赖（Node ≥ 22.5；Node 22 可能需 `--experimental-sqlite`）。不可用时自动回退 JSON
- `AUTH_SESSION_REVOCATION_FILE`（可选）：会话撤销记录 JSON 路径（默认 `/var/lib/lilith-xtower/revocations.json`）。SQLite 不可用时的持久化后端；首次启用 SQLite 时会作为一次性导入源，导入后归档为 `.imported-<ts>`。用于 PM2 reload/重启后仍能拒绝已登出的旧会话
- `AUTH_SESSION_REVOCATION_BACKEND`（可选）：撤销存储后端，`auto`（默认，SQLite 优先）/ `sqlite` / `json`。存储文件应置于部署目录之外，避免部署时被 rsync --delete 清空
- `CACHE_ADMIN_TOKEN`（可选）：缓存 purge 管理端点 `/api/internal/cache` 的 Bearer Token；未设置时端点一律拒绝（503）。用法：`POST /api/internal/cache`，body `{"tags": ["qa"], "paths": ["/api/public/profile/xxx"]}`，可选 tag 见端点 `GET` 响应
- `CAP_API_BASE` / `CAP_SITE_KEY` / `CAP_SECRET_KEY`（可选）：Cap 验证码服务配置。当前登录接口未接入 Cap 校验（仅保留服务端 `verifyCapToken` 工具与安全契约测试）；登录接口已启用 `application/json` 内容类型校验与按客户端 IP 限流（30 次/分钟，`unknown` 共享桶放宽 10 倍）
- `TRUSTED_CLIENT_IP_HEADER`（可选）：显式指定唯一可信的客户端 IP 回源头。**ESA 部署推荐**：在阿里云 ESA 控制台「规则 → 转换规则 → 托管转换」开启「回源自动注入客户端真实 IP」后设为 `ali-real-client-ip`（由 ESA 边缘节点写入 TCP 建连的真实客户端 IP，不受客户端伪造影响）。未设置时默认解析 `X-Forwarded-For` 最后一跳的可公网路由 IP（对覆盖/追加两种回源语义均成立，客户端自带前缀不可信）；限流等安全控制均基于该值。前提：源站应仅放行 CDN 回源网段（ESA「源站防护」白名单），否则直连源站仍可伪造整个 XFF

固定跳转入口

- `/discord`：读取预配置好的 Discord 邀请链接；若已配置则跳转到站内 `/go` 外链提示页，未配置时展示降级说明页

Web Vitals 真实用户监测（RUM）
- 已集成基于 `web-vitals` 的 RUM，上报核心指标 LCP/CLS/INP/TTFB/FCP。
- 默认仅在生产环境启用，动态导入并在空闲时机注册，避免影响首屏关键路径。
- 采样率（可选）：在环境中设置 `NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE`（0~1，默认 1）。`rating !== 'good'` 的数据将强制上报，问题优先。
- 移动优先（可选）：设置 `NEXT_PUBLIC_WEB_VITALS_ONLY_MOBILE=true` 则仅在移动端设备上采样。
- 上报优先尝试 Umami 自定义事件：`umami.track('web-vitals', payload)`；若不可用，使用 `navigator.sendBeacon('/api/rum', ...)` 兜底。
- 服务器端接收端点：`/api/rum`（Edge Runtime），当前仅打印关键字段，可按需接入日志或持久化。
- 细节：
  - 端侧去重：同一 `name+id` 仅上报一次；`CLS` 微小增量（`delta < 0.001`）被过滤。
  - 视图分段：当路由变更（软导航）时生成 `viewId`，便于按“页面视图”聚合。

文档

- 更新日志见 `[CHANGELOG.md](docs/CHANGELOG.md)`

许可

详见 `LICENSE`。
