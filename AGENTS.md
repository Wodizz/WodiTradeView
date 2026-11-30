# WodiTradeView

这是 Windows x64 美股期权桌面终端。当前本地基线为 v1.2。使用者说明和行情指标计算口径见 README.md。

## 本地开发

- 在项目根目录运行 `.\build.cmd` 构建，运行 `.\WodiTradeView.exe` 查看界面。
- `src/Terminal.cs` 负责 WinForms、WebView2 和长桥行情桥接，`src/AiGateway.cs` 接入模型 API。
- `ui/` 包含界面、行情数据处理、图表和指标计算。UI 修改后重新启动终端即可查看。
- 用 Node.js 运行 `node tests/night-session.cjs` 和 `node tests/gamma-flip.cjs` 做回归验证。
- `bin/` 与项目根目录的 WebView2 DLL 是构建和运行需要的随附依赖。
- 模拟回放可离线使用。真实行情和模型服务需要在用户本机配置。不要将真实凭据写入项目。
