# web/ — 现场互动演示与打字竞速模块

本目录用于承载目标一的交互前端与轻量后端（计划通过 PR-1 与 PR-2 落地）：

- `server/`：FastAPI 轻量服务（部署至阿里云 ECS），负责 DeepSeek API 代理、规则 JSON 校验与实时竞速排行榜。
- `static/`：
  - `/` 与 `/arena`：厚德大道实时警匪打字追逐 Arena 主入口。
  - `/present`（`/stage`）：大屏演示页（左侧翻页展示项目原理，右侧常驻二维码与 Arena 实时排行榜）。
  - `/board`：手机/大屏轻量 Arena 实时积分榜。

已弃用或移除的历史入口（如 `/play`、`/arena-kb` 及旧版 SQLite 展示榜）说明见 [../docs/DEPRECATED_ENTRIES.md](../docs/DEPRECATED_ENTRIES.md)。

详细任务拆分见 [../docs/ROADMAP.md](../docs/ROADMAP.md)。
