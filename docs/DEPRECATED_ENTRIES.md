# 弃用与移除入口说明 (Deprecated & Removed Entries)

本文档记录 `personal-ime` Web 前端与接口中已弃用、隐藏或移除的历史入口，便于维护与排障。

## 1. `/play` (`web/static/play.html`) — 已弃用、界面隐藏

- **状态**：已弃用（Deprecated），已从所有前台导航与二维码入口隐藏；后端仍保留 `GET /play` 直出 `play.html`，避免历史测试与旧链接立即失效。
- **原用途**：早期单人盲打 3 句拼音诊断页，用于生成 Rime 模糊音配置并提交至 SQLite 排行榜。
- **替代方案**：由 `/` 与 `/arena`（`web/static/arena.html`，厚德大道 1v1 实时打字追逐 Arena）全面替代。

## 2. `/arena-kb` (`arena_kb.html` / `arena_kb.css` / `arena_kb.js`) — 已移除

- **状态**：已彻底删除前端静态文件及 `web/server/app.py` 中的 `/arena-kb` 路由（访问返回 `404`）。
- **原用途**：早期的独立 26 键虚拟键盘与道具交互原型页。
- **替代方案**：相关键盘交互与视觉能力已整合入 `/`（`/arena`）主游戏大厅与对战视图。

## 3. 旧版 SQLite 排行榜 (`/api/leaderboard`, `/api/reset`) — 大屏展示已切换

- **状态**：后端保留 `/api/leaderboard` 与 `/api/reset` 作为历史诊断数据接口，确保原有 API 单元测试与运营控制台旧榜清理能力继续兼容；展示端不再轮询该接口。
- **原用途**：服务于早期单人诊断页的 SQLite 历史成绩榜。
- **替代方案**：所有展示端（`/present`、`/stage`、`/board`）统一切换为轻量级 Arena 榜单轮询：
  - 榜单拉取：`GET /api/arena/stats`（通过 `web/static/arena/config/endpoints.json` 解析跨域 API 地址）。
  - 榜单重置：`POST /api/arena/admin/leaderboard/reset`（需携带 `X-Admin-Token` 请求头）。
