# Weasel 0.17.4 原生无按键异步刷新补丁 (Issue #22 / #19 / #25)

本目录提供针对 [rime/weasel](https://github.com/rime/weasel) 的可选原生补丁 [`0001-async-refresh-weasel-0.17.4.patch`](./0001-async-refresh-weasel-0.17.4.patch)，同时配套维护了已集成该改动的公开 Fork：[`LilyCarry/weasel`](https://github.com/LilyCarry/weasel)（分支 `feat/async-refresh-hook`，基于 `master`），用于在 Windows 10/11 TSF 架构下实现**零 `SendInput` / 零全局键盘注入**的候选窗异步刷新（配合 `model/ime_server.py` 与 `rime/lua/ai_proc.lua` / `ai_filter.lua`）。

> **说明**：不安装补丁版亦可直接使用原版 `weasel-0.17.4`；`model/ime_server.py` 在默认 `--notify-mode auto` 下会先通过 `EnumWindows` 探测自定义 `WeaselPanel` 窗口，未命中时自动回退到 `VK_SELECT`（`0x29`）方案。

---

## 为什么必须改 `WeaselPanel` + `WeaselTSF`（而非仅改 `WeaselServer`）

在 `rime/weasel` `0.17.4` 中：

1. **Windows 10/11 应用均运行在 TSF (`WeaselTSF.dll`) 模式下**：`RimeWithWeasel/RimeWithWeasel.cpp` 的 `RimeWithWeaselHandler::_UpdateUI` 在 `_IsSessionTSF(session_id)` 为真（`is_tsf == true`）时，会直接跳过 `_GetContext` 与 `m_ui->Update()` / `m_ui->Show()`。
2. **候选窗与 IPC 客户端归属于 `WeaselTSF.dll`**：候选界面由 `CCandidateList::_ui`（内部持有 `WeaselPanel`）在目标应用的 TSF UI 线程创建与绘制，`m_client`（`weasel::Client`）也在 `WeaselTSF` 内调用 `Rime` 会话与 `_UpdateComposition(_pEditSessionContext)`。
3. 因此，向 `WeaselServer.exe` 发送消息无法驱动 TSF 候选窗重绘；必须让 `WeaselPanel` 暴露确定窗口类名和自定义窗口消息，并在消息处理中回调 `WeaselTSF::HandleAsyncRefresh()`。

---

## 补丁改动清单 (`0001-async-refresh-weasel-0.17.4.patch` / `feat/async-refresh-hook`)

- `include/WeaselUI.h`：为 `weasel::UI` 新增 `asyncRefreshCallback()`、`SetAsyncRefreshCallback(std::function<void()> const& func)` 与成员 `_AsyncRefreshCallback`。
- `WeaselUI/WeaselPanel.h`：
  - 添加 `DECLARE_WND_CLASS(L"WeaselPanel")`，使顶层枚举可按类名 `"WeaselPanel"` 稳定定位候选窗（原版使用 ATL 动态类名 `ATL:...`）。
  - 在 `BEGIN_MSG_MAP(WeaselPanel)` 中注册 `MESSAGE_HANDLER(m_asyncRefreshMsg, OnAsyncRefresh)`，并声明 `OnAsyncRefresh`、`_AsyncRefreshCallback` 与 `m_asyncRefreshMsg`。
- `WeaselUI/WeaselPanel.cpp`：在构造函数初始化 `_AsyncRefreshCallback(ui.asyncRefreshCallback())` 与 `m_asyncRefreshMsg(::RegisterWindowMessageW(L"WeaselAsyncRefresh"))`；实现 `OnAsyncRefresh` 调用 `_AsyncRefreshCallback()`。
- `WeaselTSF/WeaselTSF.h`：声明 `void HandleAsyncRefresh();`。
- `WeaselTSF/CandidateList.cpp`：
  - 在 `CCandidateList::StartUI()` 中绑定 `_ui->SetAsyncRefreshCallback([this]() { _tsf->HandleAsyncRefresh(); });`。
  - 实现 `WeaselTSF::HandleAsyncRefresh()`：检查 `_IsComposing() && _pEditSessionContext` 后，直接在 TSF UI 线程调用 `m_client.ProcessKeyEvent(weasel::KeyEvent(ibus::F24, 0))` 与 `_UpdateComposition(_pEditSessionContext)`（零 `SendInput`，零系统级按键注入）。

---

## 与 `model/ime_server.py` 的自动适配机制

`model/ime_server.py` 中的 `notify_weasel_async_refresh(req_id, mode="auto")`（CLI 通过 `--notify-mode` 控制，支持 `auto` / `weasel_msg` / `select` / `f24` / `none`，默认 `auto`）：

1. **`_post_weasel_panel_message(req_id)` 使用 `EnumWindows` 枚举全部可见 `WeaselPanel`**：
   - 调用 `user32.RegisterWindowMessageW("WeaselAsyncRefresh")` 获取消息 ID。
   - 调用 `user32.EnumWindows` 遍历所有顶层窗口（避免 `FindWindowW` 在多应用并存时只命中隐藏或非活动窗口的问题），对同时满足 `IsWindowVisible(hwnd)` 为真且 `GetClassNameW` 等于 `"WeaselPanel"` 的每个窗口投递 `PostMessageW(hwnd, msg_id, req_id, 0)`；只要至少成功投递一个窗口即返回 `True`，全程不触碰 OS 键盘输入队列。
2. **原版 `weasel-0.17.4` 自动回退 `VK_SELECT`（`0x29`）**：
   - 原版 `WeaselPanel` 使用 ATL 动态类名，`EnumWindows` 找不到 `"WeaselPanel"`，`_post_weasel_panel_message` 返回 `False`。
   - `mode="auto"` 下自动回退至 `_send_select_keystroke()`，通过 Win32 `SendInput` 发送 `VK_SELECT`（`0x29`）按下与抬起（避免 `VK_F24` 在部分系统/宿主下可能带来的热键或辅助功能干扰；如需旧方案也可显式指定 `--notify-mode f24`）。
   - `rime/lua/ai_proc.lua` 同时兼容 `F24` 与 `Select`：仅在非 `ascii_mode`、正在组词（`#raw > 0`）、`ai_pending_input == raw` 且 `ai_async_ready ~= raw` 时拦截 `Select`、设置 `ai_async_ready` 并调用 `ctx:refresh_non_confirmed_composition()` 返回 `1`；其余场景一律返回 `2`，确保原版 Weasel 鼠标点选候选（`VK_SELECT`）100% 不受影响。

---

## 基于 Fork (`LilyCarry/weasel`) + GitHub Actions 云端构建安装包

已维护的 Fork 仓库为 [`https://github.com/LilyCarry/weasel`](https://github.com/LilyCarry/weasel)，其中分支 `feat/async-refresh-hook` 基于 `master` 并合入了上述异步刷新补丁。仓库的 `.github/workflows/ci.yml` 会在 `push` / `pull_request` / `workflow_dispatch` 时运行：

1. `lint` 任务（`ubuntu-22.04`）：运行 `./clang-format.sh -i` 检查代码格式。
2. `build` 任务（`windows-2022`，矩阵 `variant: [msbuild, xmake]`）：编译安装器与符号文件，`msbuild` 变体会上传产物 `weasel-artifact-<git_ref_name>`，内含 `weasel-*-installer.exe`（来自 `.\output\archives\weasel*.exe`）与 `debug_symbols.7z`。

如需本地自行拉取 Fork 分支或重新打补丁：

```powershell
git clone https://github.com/LilyCarry/weasel.git
cd weasel
git checkout feat/async-refresh-hook
```

（若针对上游 `master` 手工合入补丁并提 PR 至 `master`，可在本地 `git checkout -b feat/async-refresh-hook origin/master` 后执行 `git apply ..\personal-ime\weasel\0001-async-refresh-weasel-0.17.4.patch` 并推送。）

从 GitHub **Actions** 页面下载 `feat/async-refresh-hook`（或对应 PR）生成的 `weasel-artifact-*` 产物，解压并运行其中的 `weasel-*-installer.exe` 完成安装后，以默认 `--notify-mode auto` 启动 `python -m model.ime_server` 即可自动走 `WeaselAsyncRefresh` 窗口消息通路。
