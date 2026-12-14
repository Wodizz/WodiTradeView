# WodiTradeView

这是 Windows x64 美股期权桌面终端。当前本地基线为 v1.2。使用者说明和行情指标计算口径见 README.md。

## 本地开发

- 在项目根目录运行 `.\build.cmd` 构建，运行 `.\WodiTradeView.exe` 查看界面。
- `src/Terminal.cs` 负责 WinForms、WebView2 及本机行情桥接。`src/ibkr.py` 和 `src/ib_options.py` 负责 IBKR 行情，`ui/option-source.js` 负责期权选源。
- `ui/` 包含界面、行情数据处理、图表和指标计算。UI 修改后重新启动终端即可查看。
- 用 Node.js 运行 `node tests/night-session.cjs` 和 `node tests/gamma-flip.cjs` 做回归验证。
- `bin/` 与项目根目录的 WebView2 DLL 是构建和运行需要的随附依赖。
- 模拟回放可离线使用。真实行情需在用户本机配置。不要将真实凭据写入项目。

## GitHub 同步

- 用户要求以后修改本工程时同步 GitHub。每次完成一项修改并验证后，检查差异，只提交本次任务相关文件，推送到当前分支的上游并核对远端提交。默认仓库为 `Wodizz/WodiTradeView`，主分支为 `main`。
- 用户明确要求只改本地、暂不提交或暂不推送时，按当次要求执行。不要将无关改动、本机配置、凭据、缓存或打包产物加入提交。
- 保留远端已有提交，不强制推送。同步受阻时说明原因和本地提交状态。
