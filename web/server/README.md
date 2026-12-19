# web/server — FastAPI 竞速后端与实时排行榜服务

为课堂现场互动打字追逐 Arena 与历史诊断页面提供 FastAPI 后端，负责 WebSocket 实时对战状态调度、文本审核、DeepSeek 点评代理、SQLite 历史诊断排行榜持久化以及 `web/static` 静态页面托管。服务默认关闭 FastAPI 自动文档端点（`/docs`、`/redoc`、`/openapi.json`）。

## 目录结构

- `app.py`：FastAPI 应用入口（CORS、静态目录挂载、核心 HTTP / WebSocket 路由、管理员鉴权与失败限流）
- `arena_hub.py`：厚德大道 Arena 实时对战中枢（房间匹配、Bot / Ghost 兜底、WebSocket 广播、排行榜与运营热配置）
- `moderation.py`：昵称与喊话文本净化、违禁词过滤与审核工具
- `deepseek_client.py`：DeepSeek API 异步调用与本地规则推荐降级封装
- `storage.py`：SQLite 持久化封装（`LeaderboardStorage`，服务于历史诊断接口）
- `loadtest_arena.py`：Arena WebSocket 并发压测脚本
- `requirements.txt`：后端运行与测试依赖
- `.env.example`：环境变量配置示例

## 环境变量

复制 `.env.example` 为 `.env` 或在启动前导出环境变量：

| 变量名 | 说明 | 默认值 |
| --- | --- | --- |
| `ADMIN_TOKEN` | 管理员接口（`/api/reset` 与 `/api/arena/admin/*`）鉴权口令（必填，未配置时返回 503） | 无 |
| `LEADERBOARD_DB_PATH` | SQLite 数据库文件路径 | `web/server/leaderboard.db` |
| `CORS_ORIGINS` | 允许跨域的 Origin 列表，多个以英文逗号分隔 | `*` |
| `DEEPSEEK_API_KEY` | DeepSeek API 密钥（未配置时自动降级本地规则推荐） | 无 |
| `DEEPSEEK_BASE_URL` | DeepSeek API 基础地址 | `https://api.deepseek.com` |
| `DEEPSEEK_MODEL` | DeepSeek 模型名称 | `deepseek-chat` |
| `DEEPSEEK_TIMEOUT_SEC` | DeepSeek 请求超时秒数（触发超时自动降级） | `6.0` |

## 启动方式

### 本地开发

在仓库根目录执行：

```bash
pip install -r web/server/requirements.txt
export ADMIN_TOKEN="your-secret-token"
uvicorn web.server.app:app --reload --host 127.0.0.1 --port 8000
```

### 阿里云 ECS 部署

在仓库根目录执行（建议配合 `systemd` / `supervisor` 或后台进程守护）：

```bash
export ADMIN_TOKEN="your-strong-production-token"
export LEADERBOARD_DB_PATH="/var/lib/personal-ime/leaderboard.db"
uvicorn web.server.app:app --host 0.0.0.0 --port 8000 --workers 1
```

## API 接口契约

### 1. 健康检查

- `GET /api/health`
- 响应 `200 OK`：

```json
{"status": "ok"}
```

### 2. 获取实时排行榜与最近点评轮播

- `GET /api/leaderboard?limit=30`（`limit` 范围 `1..200`，默认 `30`）
- `leaderboard` 按 `score DESC, created_at ASC` 排序。
- `recent_comments` 按 `created_at DESC` 取最近 10 条。
- 响应 `200 OK`：

```json
{
  "total": 12,
  "leaderboard": [
    {
      "id": 1,
      "nickname": "Carry",
      "cpm": 185.0,
      "accuracy": 96.5,
      "score": 178.5,
      "title": "后鼻音省电派",
      "comment": "...",
      "rules": ["ong=on", "in=ing"],
      "created_at": "2026-11-26T12:00:00Z"
    }
  ],
  "recent_comments": [
    {
      "id": 1,
      "nickname": "Carry",
      "title": "后鼻音省电派",
      "comment": "...",
      "rules": ["ong=on", "in=ing"],
      "created_at": "2026-11-26T12:00:00Z"
    }
  ]
}
```

### 3. 提交竞速分析与规则推荐

- `POST /api/analyze`
- 请求体 JSON：
  - `nickname`（必填）：参赛昵称
  - `target_text`（必填）：目标短文
  - `typed_input`（必填）：用户原始拼音敲击序列
  - `duration_sec`（必填，> 0）：耗时秒数
  - `target_pinyin`（可选，默认 `""`）：目标参考拼音
  - `backspaces`（可选，默认 `0`）：退格次数
  - `cpm`、`accuracy`、`score`（可选）：前端已计算时直接采用（自动做范围裁剪），未传则由后端自动计算
- 响应 `200 OK`（无论 DeepSeek 成功或本地降级，均会写入排行榜并返回）：

```json
{
  "record": {
    "id": 1,
    "nickname": "Carry",
    "cpm": 185.0,
    "accuracy": 96.5,
    "score": 178.5,
    "title": "后鼻音省电派",
    "comment": "...",
    "rules": ["ong=on", "in=ing"],
    "created_at": "2026-11-26T12:00:00Z",
    "rank": 1
  },
  "rank": 1,
  "rime_yaml": "patch:\n  speller/algebra/+:\n    ...",
  "rule_reasons": {
    "ong=on": "检测到后鼻音省尾倾向"
  },
  "fallback": false
}
```

### 4. 获取标准规则词表

- `GET /api/rules/catalog`
- 直接返回 `profiler.rules_schema.export_catalog()` 列表，供前端开关面板渲染。

### 5. 清空历史诊断排行榜

- `POST /api/reset`
- 请求头：`X-Admin-Token: <ADMIN_TOKEN>`
- 状态码：
  - `200 OK`：`{"ok": true, "deleted": 12}`
  - `401 Unauthorized`：缺少 `X-Admin-Token` 请求头
  - `403 Forbidden`：口令不匹配
  - `429 Too Many Requests`：同一客户端 IP 在 `60s` 窗口内鉴权失败达 `10` 次触发限流
  - `503 Service Unavailable`：服务端未配置 `ADMIN_TOKEN`

### 6. Arena 实时对战与管理接口摘要

以下接口服务于当前 `/`（`/arena`）、`/present`、`/board` 与 `/arena-admin`（`/admin`）：

- **公开 HTTP 接口**：
  - `GET /api/arena/stats`：获取 Arena Top 排行榜与在线统计快照（供 `/present`、`/board` 轮询）。
  - `GET /api/arena/public-config`：获取对外公开的规则/卡池/概率与公告配置。
- **实时 WebSocket 接口**：
  - `WS /ws/arena`：玩家端实时匹配、对局同步、道具/喊话与赛后抽卡通道。
  - `WS /ws/arena/screen`：大屏端观战与赛事状态推送通道。
- **管理后台接口（均需 `X-Admin-Token`，同享 60s 内 10 次失败 -> `429` 限流）**：
  - `GET /api/arena/admin/auth`、`GET /api/arena/admin/overview`
  - Bot 与玩家管理：`GET/POST /api/arena/admin/bots`、`DELETE /api/arena/admin/bots/{bot_id}`、`POST /api/arena/admin/bots/clear`、`DELETE /api/arena/admin/players/{player_id}`
  - 公告与喊话：`GET/POST /api/arena/admin/announcements`、`POST /api/arena/admin/announcements/clear`、`PUT /api/arena/admin/announcements/settings`、`DELETE /api/arena/admin/announcements/{announcement_id}`
  - 榜单与热配置：`POST /api/arena/admin/leaderboard/reset`、`GET /api/arena/admin/config`、`PUT /api/arena/admin/config/drop-rates`、`PUT /api/arena/admin/config/cards`、`PUT /api/arena/admin/config/rules`、`POST /api/arena/admin/config/simulate-draft`、`POST /api/arena/admin/config/reset-defaults`

### 7. 静态页面托管

- `GET /` 与 `GET /arena`：指向 `web/static/arena.html`（厚德大道实时打字追逐 Arena 主入口）
- `GET /present` 与 `GET /stage`：指向 `web/static/index.html`（7 页大屏演示页）
- `GET /board`：指向 `web/static/board.html`（轻量 Arena 实时积分榜）
- `GET /arena-admin` 与 `GET /admin`：指向 `web/static/arena_admin.html`（Arena 运营管理后台）
- `GET /play`：指向 `web/static/play.html`（**已弃用**，仅保留向后兼容，见 [../../docs/DEPRECATED_ENTRIES.md](../../docs/DEPRECATED_ENTRIES.md)）
- `GET /static/...`：挂载 `web/static` 静态资源目录（含调试台 `/static/arena/preview.html`）
- `/docs`、`/redoc`、`/openapi.json`：已显式禁用。

### 8. 供上游接口调用的写入方法（`storage.py`）

`app.state.storage.add_record(...)` 签名如下，返回包含 `id` 与当前 `rank` 的完整记录字典：

```python
record = app.state.storage.add_record(
    nickname="Carry",
    cpm=185.0,
    accuracy=96.5,
    score=178.5,
    title="后鼻音省电派",
    comment="...",
    rules=["ong=on", "in=ing"],
)
```

## 运行单元测试

在仓库根目录执行：

```bash
pytest tests/test_web_leaderboard.py -q
```
