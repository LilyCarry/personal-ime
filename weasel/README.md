# Weasel 0.17.4 原生无按键异步刷新补丁 (Issue #22 / #19)

本目录提供针对 [rime/weasel](https://github.com/rime/weasel) `0.17.4` 的可选原生补丁 [`0001-async-refresh-weasel-0.17.4.patch`](./0001-async-refresh-weasel-0.17.4.patch)，用于在 Windows 10/11 TSF 架构下实现**零 `SendInput` / 零全局键盘注入**的候选窗异步刷新（配合 `model/ime_server.py` 与 `rime/lua/ai_proc.lua` / `ai_filter.lua`）。

> **说明**：不打此补丁亦可直接使用原版 `weasel-0.17.4`；`model/ime_server.py` 会自动检测窗口类并回退到 `VK_F24` 方案。

---

## 为什么必须改 `WeaselPanel` + `WeaselTSF`（而非仅改 `WeaselServer`）

在 `rime/weasel` `0.17.4` 中：

1. **Windows 10/11 应用均运行在 TSF (`WeaselTSF.dll`) 模式下**：`RimeWithWeasel/RimeWithWeasel.cpp` 的 `RimeWithWeaselHandler::_UpdateUI` 在 `_IsSessionTSF(session_id)` 为真（`is_tsf == true`）时，会直接跳过 `_GetContext` 与 `m_ui->Update()` / `m_ui->Show()`。
2. **候选窗与 IPC 客户端归属于 `WeaselTSF.dll`**：候选界面由 `CCandidateList::_ui`（内部持有 `WeaselPanel`）在目标应用的 TSF UI 线程创建与绘制，`m_client`（`weasel::Client`）也在 `WeaselTSF` 内调用 `Rime` 会话与 `_UpdateComposition(_pEditSessionContext)`。
3. 因此，向 `WeaselServer.exe` 发送消息无法驱动 TSF 候选窗重绘；必须让 `WeaselPanel` 暴露确定窗口类名和自定义窗口消息，并在消息处理中回调 `WeaselTSF::HandleAsyncRefresh()`。

---

## 补丁改动清单 (`0001-async-refresh-weasel-0.17.4.patch`)

- `include/WeaselUI.h`：为 `weasel::UI` 新增 `asyncRefreshCallback()`、`SetAsyncRefreshCallback(std::function<void()> const& func)` 与成员 `_AsyncRefreshCallback`。
- `WeaselUI/WeaselPanel.h`：
  - 添加 `DECLARE_WND_CLASS(L"WeaselPanel")`，使 `FindWindowW(L"WeaselPanel", NULL)` 可稳定定位候选窗（原版使用 ATL 动态类名）。
  - 在 `BEGIN_MSG_MAP(WeaselPanel)` 中注册 `MESSAGE_HANDLER(m_asyncRefreshMsg, OnAsyncRefresh)`，并声明 `OnAsyncRefresh`、`_AsyncRefreshCallback` 与 `m_asyncRefreshMsg`。
- `WeaselUI/WeaselPanel.cpp`：在构造函数初始化 `_AsyncRefreshCallback(ui.asyncRefreshCallback())` 与 `m_asyncRefreshMsg(::RegisterWindowMessageW(L"WeaselAsyncRefresh"))`；实现 `OnAsyncRefresh` 调用 `_AsyncRefreshCallback()`。
- `WeaselTSF/WeaselTSF.h`：声明 `void HandleAsyncRefresh();`。
- `WeaselTSF/CandidateList.cpp`：
  - 在 `CCandidateList::StartUI()` 中绑定 `_ui->SetAsyncRefreshCallback([this]() { _tsf->HandleAsyncRefresh(); });`。
  - 实现 `WeaselTSF::HandleAsyncRefresh()`：检查 `_IsComposing() && _pEditSessionContext` 后，直接在 TSF UI 线程调用 `m_client.ProcessKeyEvent(weasel::KeyEvent(ibus::F24, 0))` 与 `_UpdateComposition(_pEditSessionContext)`（零 `SendInput`，零系统级按键注入）。

---

## 与 `model/ime_server.py` 的自动适配机制

`model/ime_server.py` 中的 `notify_weasel_async_refresh(req_id, mode="auto")`（CLI 通过 `--notify-mode` 控制，支持 `auto` / `weasel_msg` / `f24` / `none`，默认 `auto`）：

1. **`_post_weasel_panel_message(req_id)` 优先探测原生补丁**：
   - 调用 `user32.RegisterWindowMessageW("WeaselAsyncRefresh")` 与 `user32.FindWindowW("WeaselPanel", None)`。
   - 若找到窗口且 `IsWindowVisible(hwnd)` 为真，通过 `PostMessageW(hwnd, msg_id, req_id, 0)` 直接通知 `WeaselPanel::OnAsyncRefresh`，返回 `True`，全程不触碰 OS 键盘输入队列。
2. **原版 `weasel-0.17.4` 自动回退 `VK_F24`**：
   - 原版 `WeaselPanel` 没有注册 `"WeaselPanel"` 窗口类，`FindWindowW` 返回 `NULL`。
   - `mode="auto"` 下立即回退至 `_send_f24_keystroke()`，通过 Win32 `SendInput` 发送 `VK_F24`（`0x87`）按下与抬起；`rime/lua/ai_proc.lua` 在组合态拦截 `F24` 并触发 `ctx:refresh_non_confirmed_composition()`（不会泄露到宿主应用）。

---

## 基于 Fork + GitHub Actions 构建安装包

上游 `rime/weasel` 的 `0.17.4` 标签自带 `.github/workflows/commit-ci.yml`（以及 `.github/workflows/release-ci.yml`），可在推送分支后于 `windows-2019` Runner 上自动执行代码格式检查（`./clang-format.sh -i`）并构建 `weasel*.exe` 安装包与符号产物（`weasel-artifact-<ref>`）。

1. 在 GitHub 上 Fork `https://github.com/rime/weasel` 到你的账号（例如 `<your-user>/weasel`）。
2. 在本地克隆 Fork，基于 `0.17.4` 标签创建工作分支并应用补丁：

```powershell
git clone https://github.com/<your-user>/weasel.git
cd weasel
git fetch --tags
git checkout -b feat/async-refresh-0.17.4 0.17.4

# Windows 默认 core.autocrlf=true 可直接执行：
git apply ..\personal-ime\weasel\0001-async-refresh-weasel-0.17.4.patch
# 若本地 core.autocrlf=false 或在 Linux/macOS 下执行，请加上 --ignore-whitespace：
# git apply --ignore-whitespace ../personal-ime/weasel/0001-async-refresh-weasel-0.17.4.patch

git status
git add include/WeaselUI.h WeaselUI/WeaselPanel.h WeaselUI/WeaselPanel.cpp WeaselTSF/WeaselTSF.h WeaselTSF/CandidateList.cpp
git commit -m "feat(tsf,ui): add WeaselAsyncRefresh message handler for zero-input candidate refresh"
git push -u origin feat/async-refresh-0.17.4
```

3. 在 GitHub 仓库的 **Actions** 页面查看 **`Commit CI`**（`.github/workflows/commit-ci.yml`）运行结果（也可手动触发 `workflow_dispatch`）：
   - `lint` 任务会检查 `clang-format` 格式。
   - `build` 任务会编译并上传产物 `weasel-artifact-<git_ref_name>`，内含 `weasel-*.exe` 安装包与 `debug_symbols.7z`。
4. 下载产物中的 `weasel-*.exe` 安装包并运行安装（替换 `WeaselTSF.dll` 需要覆盖正在运行的 TSF COM 组件，直接运行安装程序最为稳妥），随后以默认 `--notify-mode auto` 启动 `python -m model.ime_server` 即可自动走 `WeaselAsyncRefresh` 窗口消息通路。
