# Arena 美术资源与数值配置目录

本目录采用**配置驱动 + 无构建原生 ES 模块**结构组织 `厚德大道 2.5D 警匪追逐` 与 `3D 肉鸽抽卡` 所需的全部视觉原语、地图参数、卡池和掉落概率，供前端与后续 FastAPI 对战后端共同引用。

## 目录结构

```text
web/static/arena/
├── README.md                    # 本说明文档
├── preview.html                 # 实时模块化调试台（地图 / 3D抽卡概率 / 14卡池）
├── config/                      # 单一数据源 JSON 配置（改数值/文案/概率只改这里）
│   ├── rules.json               # 单局 60s、初距 14m、80m 终点追逐、WS 200ms 同步、4+1 槽位、防误触锁
│   ├── cards.json               # 全 14 张肉鸽卡牌定义（白 A / 蓝 S / 黄 SS / 彩 SSR）
│   ├── drop_rates.json          # 新手/赢家 3 选 1、败者复仇 2 选 1、弱势补偿、连胜抑制、SSR 保底
│   ├── endpoints.json           # 前后端 API / WebSocket 跨域端点解析配置
│   ├── word_bank.json           # Arena 对战词库与拼音配置
│   ├── map_houde.json           # 厚德大道 1600x720 S 弯样条控制点、校园地标与行道树坐标
│   └── theme.json               # 地图配色、四色卡面渐变/描边/光束配色、3D 飞入拍屏时间轴
├── art/                         # 零外部依赖 Canvas / SVG 矢量绘制库（ES Modules）
│   ├── primitives.js            # 圆角矩形、徽章、头顶击键气泡、圆点原语
│   ├── spline.js                # 等弧长 Catmull-Rom S 弯路径采样器
│   ├── landmarks.js             # 南门钟楼、厚德大道牌、眉湖、图书馆、核心教学楼与终点拱门
│   ├── map_adapter.js           # 地图适配层（支持矢量地标数组与图片底图+路径叠加）
│   ├── characters.js            # Q 版警察与抱键盘小偷（自动转向、滑倒星晕、无双光环）
│   ├── props.js                 # 2.5D 香蕉皮、道具图标与 14 张卡牌矢量图标映射
│   ├── track_renderer.js        # 解耦跑道渲染器（lobby / play / spectate / screen / atlas 模式）
│   └── card_vfx.js              # 3D 绕中轴旋转拍屏 WAAPI 引擎、按卡等级投影射线与粒子、飞槽动画
└── logic/
    ├── draft_roller.js          # 抽卡概率计算与弱势补偿随机器（读取 cards.json 与 drop_rates.json）
    └── human_ai.js              # 拟人化生物节律打字 AI 与大厅动态机器人生态（Hydrogen 等）
```

## 入口与演示页面

- `/` 与 `/arena`（[arena.html](../arena.html) / [arena.css](../css/arena.css) / [arena_entry.js](../js/arena_entry.js)）：移动端主入口（首次 2 步轻量引导、必填昵称+阵营偏好、风云榜约战/2.5D 观战与排队踢馆、`60s / 14m / 80m` 终点线 1v1 追逐、限 36 字全大厅大屏置顶大喇叭喊话、赛后 3D 肉鸽抽卡）。
- 已移除的历史独立键盘原型 `/arena-kb` 说明见 [../../../docs/DEPRECATED_ENTRIES.md](../../../docs/DEPRECATED_ENTRIES.md)。

## 想改什么 -> 改哪个文件

| 修改目标 | 对应文件 |
| :--- | :--- |
| 调整单局秒数、WS 同步频率、震动时长、速度上限 | `config/rules.json` |
| 新增/修改卡牌名称、描述、等级加成或整活持续时间 | `config/cards.json` |
| 调整白/蓝/黄/彩出率、连败补偿、连胜抑制或 SSR 保底局数 | `config/drop_rates.json` |
| 调整厚德大道弯道形状、增减校园地标或行道树位置 | `config/map_houde.json` |
| 修改角色配色、卡面渐变、光效颜色或 3D 旋转飞入耗时 | `config/theme.json` |
| 优化小人动作、地标立体造型或 3D 飞入冲击波效果 | `art/*.js` |

## 概率与防雪球规则摘要

1. **基础三池**（以 `config/drop_rates.json` 为准）：
   - `新手见面礼 starter（3选1）`：`A 白 48%` / `S 蓝 35%` / `SS 黄 14%` / `SSR 彩 3%`（整活权重 `x1.15`）。
   - `赢家强化池 winner（3选1）`：`A 白 34%` / `S 蓝 34%` / `SS 黄 20%` / `SSR 彩 12%`。
   - `败者复仇池 loser_revenge（2选1）`：`A 白 22%` / `S 蓝 35%` / `SS 黄 27%` / `SSR 彩 16%`，且整活干扰卡抽取权重 `x1.65`。
2. **动态补偿与防滚雪球**：
   - 位于当前榜单后 50%：`SS +5% / SSR +3%`，整活权重 `x1.35`。
   - 2 连败及以上：`SS +8% / SSR +5%`，整活权重 `x1.6`，且第 1 张卡保底至少 `S 蓝` 级。
   - 3 连胜及以上：`SS -3% / SSR -2%`，整活权重 `x0.85`（大屏同时挂悬赏）。
3. **兜底与去重**：
   - 单次抽卡不出现重复卡、单轮最多 1 张 `SSR`、连续 4 局未出 `SSR` 时第 5 局 `SSR` 权重翻倍。

## 本地预览

启动本地 FastAPI 服务（默认端口 `8000`，生产环境常为 `8088`）后在浏览器打开：
`http://127.0.0.1:8000/static/arena/preview.html`（手机通过 Tailscale 可访问 `http://<本机Tailscale_IP>:8000/static/arena/preview.html`）。
