# web/ — 现场互动演示与打字竞速模块

本目录用于承载目标一的交互前端与轻量后端：

- `server/`：FastAPI 轻量服务（部署至阿里云 ECS），包含 DeepSeek API 代理、规则 JSON 校验、SQLite 历史诊断排行榜，以及 Arena 实时对战引擎（`arena_hub.py`）与文本内容审核模块（`moderation.py`）。
- `static/`：
  - `/` 与 `/arena`：厚德大道实时警匪打字追逐 Arena 主入口（`arena.html`）。
  - `/present`（`/stage`）：7 页大屏演示页（左侧翻页展示项目原理，右侧常驻二维码与 Arena Top 10 实时排行榜，`index.html`）。
  - `/board`：手机/大屏轻量 Arena 实时积分榜（`board.html`）。
  - `/arena-admin`（`/admin`）：Arena 运营管理后台（`arena_admin.html`，需 `X-Admin-Token` 鉴权）。
  - `/static/arena/preview.html`：Arena 地图、3D 抽卡概率与 14 卡池可视化调试台。

已弃用或移除的历史入口（如 `/play`、`/arena-kb` 及旧版 SQLite 展示榜）说明见 [../docs/DEPRECATED_ENTRIES.md](../docs/DEPRECATED_ENTRIES.md)。

详细任务拆分见 [../docs/ROADMAP.md](../docs/ROADMAP.md)。
