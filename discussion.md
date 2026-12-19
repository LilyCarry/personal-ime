# Personal-IME 架构演进、Ranker 选型与 Rime 深度定制讨论纪要

> **历史档案说明**：本文档为 2026-12-02 早期架构与汇报讨论纪要（当时 `/` 仍指向演示页、`/play` 为主入口）。当前线上路由与规则已演进为 **60s WebSocket Arena（`/` 与 `/arena`）**、**7 页 `/present` 大屏演示** 以及 [docs/DEPRECATED_ENTRIES.md](docs/DEPRECATED_ENTRIES.md) 所述弃用方案。以下保留原始会议记录供回溯。

> 记录日期：2026-12-02  
> 适用范围：梳理现有仓库真实基线、商业输入法逆向与学术前沿参考、下一代「瞬时 Ranker + 停顿兜底生成」三层本地瀑布流架构，以及直接定制 `librime` C++ 内核的可行性与工程边界。

---

## 一、当前仓库真实基线核查

截至当前 `main` 分支，项目已具备以下核心模块与基础能力：

1. **规则剖析与现场验证闭环（目标一）**：
   - `profiler/`：包含 Rime 击键日志分析（`analyze_logs.py`）、24 条白名单规则校验（`rules_schema.py`）、500 条滑动窗口 + 15%/5% 迟滞防抖开关更新（`rule_updater.py`）与物理键盘噪声模拟（`noise_simulator.py`）。
   - `web/`：FastAPI 后端 + 交互式 1920x1080 大屏演示页（`/`）、扫码盲打 3 句测手癖页面（`/play`）与实时排行榜（`/board`）。
2. **端侧模型与 Rime 桥接原型（目标二）**：
   - `rime/rime_ice.custom.yaml` & `rime/lua/`：挂载了击键日志采集（`ime_logger.lua`）、800 字短期记忆（`recent_proc.lua` / `recent_filter.lua`）与本地 AI 注入滤镜（`ai_filter.lua`）。
   - `rime/bridge/ime_bridge.c`：基于 Windows Winsock2 的非阻塞 TCP 桥接库，直连本地 `127.0.0.1:18765`。
   - `model/`：提供 `Qwen3-0.6B-Base` LoRA + `8105.dict.yaml` 读音 Trie 约束 Beam Search 推理服务（`ime_server.py`），以及 ~29M 移动端字级 Transformer 训练/评估脚本（`train_mobile_small.py` / `eval_mobile.py`）。
3. **已知小细节对齐**：
   - `rime/lua/ai_filter.lua` 中实际监听的是输入末尾敲击单引号 `'`（正则 `^([a-z]+)'$`）触发 AI 推理，而 `web/static/index.html` 演示文案写成了反引号，后续文档与展示应统一。

---

## 二、闭源商业输入法逆向生态与学术论文参考

### 1. 社区对闭源输入法的逆向工程现状

目前开源社区对微信输入法（WeType）、搜狗输入法等商业产品的逆向集中在**静态词库提取**与**前端 UI/手势 Hook**，极少完整逆向出打字预测内核：

- **微信输入法（WeType）相关**：
  - 词库与敏感词解包：社区通过 DEX 逆向提取过内置词库（如 `cell_dict.ssrc.zh`）与本地敏感词分级机制；GitHub 上有 `taxueseek/ime-lexicon` 等 CLI 工具用于本地识别与导出微信输入法/豆包输入法个人词库。
  - Android LSPosed Hook 模块：`Costben/WeType-Enhance`（UI 美化、25 种下滑手势、剪贴板扩容）、`waoui/WeType-Swipe`、`NEORUAA/WeType_UI_Enhanced`、`CommandPrompt-Wang/BetterZUIKey-WeTypeExt`（含逆向笔记 `PRINCIPLE.md`）。
- **搜狗输入法相关**：
  - `.scel` 细胞词库与 `.bin` 个人词库二进制结构已被社区彻底解析（如 `0x1540` 拼音表偏移、UTF-16LE 词条存储等）。代表工具包括 `studyzy/imewlconverter`（深蓝词库转换，支持 50 余种格式并可导出 Rime 词库）、`howl-anderson/scel2txt`、`wenerme/scel`、`fkxxyz/libscel`。
- **为何无法直接照搬逆向闭源内核**：
  - 静态词库容易迁移至 Rime `custom.dict.yaml`，但端侧编译混淆的 C++ 量化模型推理引擎极难逆向，且商业输入法针对重度简拼与长上下文补全的强项很大程度依赖云端大模型异步补强，服务端代码不在本地包内。

### 2. 工业界与学术界代表论文（核心可借鉴底座）

与其死磕反编译，直接参考已公开的工业级架构与中文输入法论文更为清晰：

1. **Google Gboard 奠基论文（2017）**：*Mobile Keyboard Input Decoding with Finite-State Transducers*（`arXiv:1704.03987`）
   - 核心思路：将触屏 2D 坐标空间误差（胖手指误触、漏键、插键、换序）、词典映射与 N-gram 语言模型统一编码进加权有限状态转换器（WFST，即 `C o L o G` 组合图搜索），实现毫秒级容错解码。
2. **Google Gboard 神经融合论文（EMNLP 2024 Industry Track）**：*Neural Search Space in Gboard Decoder*（`arXiv:2410.15575`）
   - 核心思路：解决静态 N-gram 记不住长上下文、端侧又塞不下重型自回归生成的问题——在运行时将神经网络语言模型（NN-LM）动态接入 FST 搜索空间，在保持亚毫秒级响应的同时突破上下文瓶颈。
3. **中文拼音转汉字（P2C）代表研究**：
   - *PERT: A New Solution to Pinyin to Character Conversion Task*（`arXiv:2205.11737`, 2022，华为诺亚方舟实验室）：面向工业级 P2C 任务的双向 Transformer 编码表征，弥补传统 N-gram/RNN 容量不足。
   - *Exploring and Adapting Chinese GPT to Pinyin Input Method*（ACL / `arXiv:2203.00249`, 2022）：研究将冻结中文 GPT 适配至拼音输入法，重点应对简拼/缩写拼音带来的高歧义。
   - *Open Vocabulary Learning for Neural Chinese Pinyin IME*（ACL 2019 / `arXiv:1811.04352`）：通过动态在线词表与采样机制解决神经输入法的新词泛化与个人习惯漂移问题。
   - *AttnInput: Revolutionizing Pinyin Input with Context-Aware RWKV Language Models*（2025）：利用线性复杂度的 RWKV 架构将拼音信息注入隐藏状态，支持逐键增量状态缓存，避免每次按键重算整句 Transformer KV Cache。

---

## 三、从“按需生成”转向“原生打分重排（Ranker）”的技术评估

### 1. 对标 Jev（System-1 决策模型）的可行性与局限

针对“跳过逐字生成文本、改用原生打分/选择模型做候选重排”的思路（如 TypeSafe AI 的 Jev System-1 模型，提供 `Noul` / `Choice` / `Score` 校准概率原语）：

- **思路契合点**：输入法本质上不需要自由聊天生成，而是在候选集合中做高确定性的概率打分与排序，理念高度一致。
- **在本地实时输入法场景下的硬伤**：
  1. **延迟与隐私冲突**：Jev 典型响应在 70~500ms（面向 RAG 与 Agent 动作路由），而输入法候选刷新要求控制在 10~30ms 以内；且托管 API 违背“击键数据不出本机”的隐私初衷。
  2. **专精性差距**：2026 年 10 月多篇 arXiv 实证评测（如 `arXiv:2610.32318` *System One Models Are Not Better Rerankers*、`arXiv:2610.34816`）表明，通用 System-1 决策微调模型在特定排序任务上未必优于针对特定领域微调的专用轻量 Reranker。
  3. **只管排序不管召回**：打分器无法凭空变出输入列表中不存在的汉字，严重错拼（如 `niaho` / `wmxqcf`）仍需前端先由容错词典或 Trie 展开召回，否则 Ranker 无从排起。

### 2. 现成开源 Ranker 与自训路线对比

#### (1) 现成可参考或直接使用的开源 Ranker

- **输入法专用（最对口）**：
  - `metasequoiaime/chinese-ime-lm`（Rust + C FFI 接口），并在 Hugging Face 发布了现成中文输入法重排权重：`msime/pinyin-ime-reranker-4M`（4.25M 参数，INT8 约 4.5MB，面向逐键毫秒级重排）和 `msime/pinyin-ime-reranker-25M`（24.9M 参数，约 25.5MB，面向桌面端高精度评估）。
  - `FuJiK0/rime-llm-reranker`：面向 Rime 的实时大模型重排插件实现参考。
- **通用轻量中文 Reranker（需领域微调）**：
  - `Qwen3-Reranker-0.6B`、`BAAI/bge-reranker-base`（~278M）、`BAAI/bge-reranker-v2-m3`（~568M），以及蒸馏压缩版 `CheezOne/reranker-cjk-small`（~140M，自带 ONNX FP32/INT8）。
  - 注意：通用 RAG Reranker 面向“Query-Passage 语义相关性”，不理解残缺拼音与口语短句接续，不可直接裸用，必须以输入法语料微调。

#### (2) 从零自训 Ranker（RTX 5060 实操方案）

在 RTX 5060 环境下完全可以自训 5M~30M 级轻量 Ranker，推荐两种训练范式：

1. **纯中文流利度打分器（类似 `msime` 路线）**：
   - 输入 `[前文 + 候选汉字]`，词表限定常用汉字，几百万句中文语料即可从随机初始化快速收敛，INT8 导出后推理仅需数毫秒；拼音错拼惩罚由前端 Trie 单独计算并与模型对数概率加权融合。
2. **上下文 + 按键联合对比重排（Pairwise / Listwise Ranking）**：
   - 输入 `[前文 + 原始按键串 + 候选汉字]`，利用 `profiler/noise_simulator.py` 批量构造“真实目标句 vs 同音/近音/邻键误触干扰句”作为负样本，使用 Margin / InfoNCE 排序损失训练。
   - **冷启动策略**：先用大规模通用语料 + 合成噪声预训通用重排底座，再用个人脱敏 Rime 日志做小步增量微调，防止仅靠数千条个人日志从零训练导致严重过拟合。

---

## 四、下一代架构演进：三层全本地瀑布流（瞬时 Ranker + 停顿生成）

为彻底消除“必须手动敲单引号才能触发 AI”的别扭交互，同时兼顾日常盲打的零阻塞手感与高容错兜底，规划演进为三层瀑布流：

1. **Tier 1 · 毫秒级基础召回（< 1ms）**：
   - 原生 Rime 雾凇词库 + `recent_filter.lua`（800 字短期记忆）+ `rule_updater.py` 维护的 500 滑窗个人模糊音规则。
2. **Tier 2 · 瞬时常驻 Ranker 重排（10~20ms）**：
   - 每次按键实时将前 20~30 个候选（可选叠加轻量邻键容错展开）送入轻量本地 Ranker 并行打分重排，直接将符合当前语境与个人习惯的词组推至首选，日常高速打字零感知。
3. **Tier 3 · 停顿 / 异常兜底深度生成（250~400ms 触发）**：
   - 若出现以下任一信号，自动唤醒后端 `Qwen3-0.6B LoRA + 8105 Trie` 约束生成深度候选：
     - **停顿触发**：用户输入完一串按键后停顿超过 250~400ms 未选词上屏（预期候选列表中未命中理想结果）；
     - **零等待兜底触发**：原生词库无法拼出完整词组（断音、退化为纯单字），或用户主动翻页至第二页仍未上屏。

---

## 五、直接定制魔改 Rime（`librime` C++ / Weasel / Fcitx5）权衡分析

目前 `ai_filter.lua` 受限于 `librime-lua` 脚本层，存在两个硬约束：**被动按键驱动（用户停顿不动时 Lua 无法自发唤醒重绘候选框）**、**只能看到最终候选字符串而拿不到内部音节切分图（Lattice）**。直接拉取 `librime`（及 Windows 端 `weasel`）源码进行 C++ 级定制是更彻底的工程解：

### 1. 直接魔改 `librime` 的核心收益

1. **原生异步停顿刷新**：直接在前端或引擎事件循环挂载异步 Timer 与状态回调，后台算完后原生调用 UI 重绘刷新候选，不再需要外部模拟无害按键或窗口消息 Hack。
2. **深入 Lattice 音节切分图融合打分**：通过 C++ 编写自定义 `Translator` 与 `Filter`，直接读取按键流对应的音节图节点，把 Gboard 式的物理邻键容错代价与 Tier 2 Ranker 评分直接融入 Rime 原生权重体系（与用户词库、N-gram 分数自然合流）。
3. **进程内直跑 Tier 2 Ranker，甩掉 Python 常驻服务**：通过 C FFI 接入 Rust 模型（如 `chinese-ime-lm`）或在 C++ 插件中链接 `onnxruntime`，在输入法进程内数毫秒完成 Ranker 推理；仅将吃显存的 CUDA Tier 3 生成服务保留在外部守护进程按需通信。
4. **跨平台直通 Android 主力机**：现有 `ime_bridge.c` 强绑定 Windows Winsock2；若将核心逻辑沉淀为标准跨平台 `librime` C++ 模块，后续可通过 Android NDK 交叉编译直接部署到手机端的 `fcitx5-android` Rime 插件中，实现 PC 与移动端内核统一（未来还可扩展读取安卓前端触控 `(x, y)` 坐标实现真正的 2D 空间模型）。

### 2. 工程代价与稳定性红线

- **Windows 编译链复杂度**：首次搭建 `weasel` + `librime` 完整编译环境（Boost、LevelDB、yaml-cpp、OpenCC、Marisa-trie 等）门槛高于纯 Python/Lua，后续基于固定工具链做增量编译则较快。
- **进程隔离红线**：Windows 输入法 DLL 直接注入各宿主软件进程，C++ 插件或 `onnxruntime` 若发生内存越界或未捕获异常，会直接拖垮当前输入软件。因此：
  - Tier 2（轻量 C++/ONNX Ranker）必须严格做好空指针、超时与异常边界防护；
  - Tier 3（PyTorch / CUDA 大模型）坚决留在独立外部进程，即使崩溃也仅降级回落原生雾凇，绝不影响系统正常打字。

---

## 六、课程大作业汇报策略备忘（第 16 组）

- **时间弹性应对**：全班 20 组按每组 30 分钟计算总耗时达 10 小时，实操中大概率会在前几组后被压缩时长。当前 `index.html` 采用非线性拓扑跳转，若遇临场催促提速，可直接走主干捷径：`01 痛点 -> 03 中枢 -> 05 现场扫码互动 (/play) -> 09 真实翻车实测对比`。
- **台下互动与问答分设计**：全班每人需提 2 个问题凑平时分。汇报至第 05 页引导全班扫码打字后，听众基于自己的排行与点评自然会产生直观疑问；结尾提问避免堆砌底层术语，可重点引导至日常直觉问题（如与商业输入法隐私对比、离线内存与延迟控制、防止密码误录与防止个人模型学歪机制），同时可用 Google Gboard（2017/2024）与 ACL 中文拼音论文作为学术理论背书。
