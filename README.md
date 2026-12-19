# personal-ime

端侧个性化中文输入法实验项目：融合**可量化的键盘规则自适应（冷启动诊断 + 无感切换）**、**现场互动打字竞速网页（替代 PPT + DeepSeek 风格点评 + 阿里云实时排行榜）**，以及**基于个人习惯的端侧小模型后训练（Qwen3-0.6B LoRA / 29M 字级 Transformer）**，最终接入 Windows 小狼毫（Rime / Weasel）。

## 目录架构

```text
personal-ime/
├── README.md                         # 项目总览与快速入口
├── CONTRIBUTING.md                   # 目录规范、分支与 PR 审阅指南
├── NEXT_STEPS.md                     # 部署与上台演示执行手册（历史基线见顶部说明）
├── discussion.md                     # 早期架构演进与 Ranker 选型讨论纪要
├── docs/
│   ├── ROADMAP.md                    # 双目标规划与 PR 任务清单（按功能分支推进）
│   ├── EVALUATION.md                 # 3 天真实双端日志画像与模型实测报告
│   ├── DEPRECATED_ENTRIES.md         # 已弃用/移除的 Web 入口与旧接口说明
│   └── GAME_MODE_DESIGN.md           # 早期互动打字街机模式设计档案
├── profiler/                         # [目标一核心] 日志分析、习惯画像与噪声参数化
│   ├── analyze_logs.py               # 双端（Win/Android）击键日志分析
│   ├── noise_simulator.py            # 词级省码 + 发音截断 + QWERTY 物理/时序误触模拟
│   ├── rules_schema.py               # 24 条标准拼音规则词表与 Rime algebra 导出
│   └── rule_updater.py               # 滑动窗口 + 滞回双阈值规则自动校准器
├── web/                              # [目标一展示/互动] 实时打字追逐 Arena + 大屏演示 + 管理后台
│   ├── README.md                     # 网页架构与路由说明
│   ├── server/                       # FastAPI 后端（Arena WebSocket / DeepSeek 代理 / 审核 / 管理）
│   └── static/                       # 原生静态页面（`/` & `/arena`、`/present` & `/stage`、`/board`、`/arena-admin`）
├── model/                            # [目标二核心] 数据集构建、小模型后训练、评估与本地推理
│   ├── build_dataset.py              # 结合噪声模拟器与通用语料构建训练/验证集
│   ├── train_mobile_small.py         # ~29M 移动端字级 Transformer 训练
│   ├── eval_mobile.py                # 29M 模型评估
│   ├── mobile_tier3.py               # 29M CPU INT8 Tier 3 默认兜底推理引擎（0 VRAM）
│   ├── train_qwen3_lora.py           # Qwen3-0.6B-Base 单字母分词 LoRA 后训练
│   ├── eval_qwen3_constrained.py     # 拼音 Trie 容错约束 Beam Search 评估
│   ├── ranker.py                     # Tier 2 通用上下文 Ranker（msime-8M/25M ONNX 前缀树打分与融合）
│   └── ime_server.py                 # 本地双层推理服务（TCP 127.0.0.1:18765：Tier 2 同步重排 + Tier 3 兜底）
├── rime/                             # 小狼毫（Rime / Weasel）插件端
│   ├── rime_ice.custom.yaml          # 雾凇拼音插件挂载配置
│   ├── bridge/
│   │   └── ime_bridge.c              # Lua <-> 本地 TCP 推理服务持久长连接 C 桥接库
│   └── lua/
│       ├── ime_logger.lua            # 击键/退格/重打/硬件连击采集插件
│       ├── rule_notify.lua           # 规则变更轻量候选提示插件
│       ├── ai_proc.lua               # 翻页感知处理器（首次翻页刷新触发 Tier 3）
│       ├── ai_filter.lua             # 双层本地 AI Filter（Tier 2 Ranker 重排 + Tier 3 按需/翻页兜底）
│       ├── recent_proc.lua           # 短期上下文记忆处理器
│       ├── recent_filter.lua         # 短期记忆召回 Filter
│       ├── recent_store.lua          # 短期记忆存储与模糊匹配核心
│       └── char_py.lua               # 单字拼音映射表
├── weasel/                           # 小狼毫（Weasel）C++ 定制相关目录
└── tests/                            # pytest 自动化单元测试与接口冒烟测试
```

## 两大独立目标

完整功能拆分与 PR 推进计划见 [docs/ROADMAP.md](docs/ROADMAP.md)：

1. **目标一：硬编码规则引擎 + 互动打字追逐网页**
   - 网页入口路由：`/` 与 `/arena` 指向 `arena.html`（厚德大道实时 1v1 打字追逐 Arena），`/present`（别名 `/stage`）为 7 页大屏演示 Deck（轮询 Arena Top 10 排行榜），`/board` 为轻量实时积分榜，`/arena-admin`（别名 `/admin`）为运营管理后台；早期单人诊断页 `/play` 已弃用（见 [docs/DEPRECATED_ENTRIES.md](docs/DEPRECATED_ENTRIES.md)）。
   - 后端保留 DeepSeek 点评与白名单规则推荐接口（如 `ong=on`、`l=r`、`in=ing`、`z=zh`）；
   - Rime 插件端支持后期日常使用中基于日志持续校准这些规则选项，实现无感切换并给予轻量提醒。
2. **目标二：基于个人习惯的端侧预测模型**
   - 从个人击键习惯出发，通过噪声模拟与本地周期性后训练（PC 端周末空闲跑 Qwen3-0.6B LoRA / 端侧 29M 字级 Transformer），结合拼音 Trie 容错约束解码，提供上下文级纠错与预测。

## 快速运行（在仓库根目录执行）

```powershell
# 1. 分析 Rime 击键日志
python -m profiler.analyze_logs

# 2. 构建个性化噪声训练集
python -m model.build_dataset

# 3. 模型训练与评估
python -m model.train_qwen3_lora
python -m model.eval_qwen3_constrained
python -m model.train_mobile_small
python -m model.eval_mobile

# 4. 启动本地实时推理服务（供小狼毫 ai_filter.lua 调用：Tier 2 Ranker + 默认 mobile29m CPU INT8 Tier 3，0 VRAM）
python -m model.ime_server
# 可选：切换 Tier 3 后端为 Qwen3-0.6B LoRA + 拼音 Trie（需要 GPU）
python -m model.ime_server --tier3-backend qwen3
# 仅启动纯 CPU Tier 2 上下文 Ranker（跳过 Tier 3）
python -m model.ime_server --ranker-only
```

### 编译 Rime C 桥接库（Windows）

```powershell
gcc -shared -O2 rime/bridge/ime_bridge.c "C:\Program Files\Rime\weasel-0.17.4\rime.dll" -lws2_32 -o ime_bridge.dll
```

## 开源致谢与第三方模型声明

- **Tier 2 通用上下文 Ranker**：集成了水杉输入法（[`metasequoiaime/chinese-ime-lm`](https://github.com/metasequoiaime/chinese-ime-lm)）开源发布的 `msime` 键击重排器权重（支持 `8M` 与 `25M` ONNX checkpoint，如 [`msime/pinyin-ime-keystroke-reranker-8M`](https://huggingface.co/msime/pinyin-ime-keystroke-reranker-8M)，`Apache-2.0`，冻结权重不参与个人数据训练；本地保留 `LICENSE` 与 `NOTICE` 语料署名）。
- **Rime 底座与词库**：基于 [Rime / Weasel](https://github.com/rime/weasel) 与 [雾凇拼音](https://github.com/iDvel/rime-ice)。
