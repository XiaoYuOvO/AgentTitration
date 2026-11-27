# 本地安装与验证

适用环境为 Windows x64、Node.js 24 和 DSH 0.2.0-rc.2。使用发布目录中的上位机 tgz 和 `manifest.json` 核对安装文件。

## 核对交付文件

在 PowerShell 中切换到收到的发布目录，运行以下命令。后续安装与卸载示例使用 DSH 的 `web` 配置。

```powershell
$release = Get-Content -Raw -LiteralPath .\manifest.json | ConvertFrom-Json
$package = Get-Item -LiteralPath (Join-Path $PWD $release.artifact.filename)
if ($package.Length -ne $release.artifact.byte_length -or
    (Get-FileHash -Algorithm SHA256 -LiteralPath $package.FullName).Hash -ne $release.artifact.sha256) {
    throw '安装包与发布清单不符'
}
dsh plugin --profile web add $package.FullName
```

## 运行与检查

将 `AGENT_TITRATION_RUNTIME_DIRECTORY` 设为本机运行目录的绝对路径。已有运行目录沿用现场配置。首次部署先用发布包的 `agent-titration init --runtime <运行目录>` 初始化，再用 `agent-titration service run --runtime <运行目录>` 启动服务。需要独立管理命令的用户，可在单独的 npm 工程安装同一 tgz，通过该工程的 `node_modules\.bin\agent-titration.cmd` 运行。使用 `agent-titration service status --runtime <运行目录>` 检查实例状态和执行模式。

在同一环境启动 `dsh web`，通过启动时显示的本机地址打开页面。侧栏的“实验工作台”可直接打开药品目录。按 Tab 切换控件，按 Enter 打开条目或预览草稿。确认保存后，在目录核对名称和新版本。主题在 DSH 的“设置 → 通用设置 → 外观”切换。需要实验工具时选择 `agent-titration` 预设，在该预设中加载 `at-lab` 规划指南；管理库存和执行任务时在同一预设按需发现工具。

本仓库使用 `run/start-dsh.ps1` 启动现场 DSH Web 实例。可用 `-DshCli` 指定 DSH CLI 的 JavaScript 入口；默认优先查找 PATH 上的 dsh 命令，随后查找已安装的 Desktop CLI。脚本将 `AGENT_TITRATION_RUNTIME_DIRECTORY` 设为 `run/`，将 `DSH_HOME` 设为 `run/dsh/`，并在 `127.0.0.1:51142` 监听。启动时显示本机访问地址。

退出该 DSH 实例后执行 `dsh plugin --profile web remove agent-titration`。再次启动 DSH 后，插件面板和预设随该配置释放。共享服务有独立的任务生命周期。升级前先结束任务、结算在途操作，关闭服务并备份运行目录和当前发布清单，再替换安装包。

## 验证范围

- 独立安装验收从 tgz 安装两个 Windows 命令入口。CLI 查询模拟服务状态，MCP 完成 stdio 握手和工具调用。DSH SDK 验证六项 Remote 方法、文件往返、版本冲突、面板卸载和已受理任务的终态查询。
- `test:package --dsh-host` 的预设检查仍要求在规划预设中执行模拟任务。该脚本固定查找旧执行工具及参数；统一预设的规划与模拟运行以[实际 DSH 会话](plan-workspace-acceptance.json)为据，通用 MCP 入口通过独立离线包验收。
- 复核实际桌面界面时，可使用独立配置和模拟运行目录，检查无实验会话时的侧栏入口、明暗主题、Tab 焦点、键盘预览和保存后的表格。在另一份空配置安装、卸载 tgz，可核对 Host、面板和 preset 注册。当前包已运行的自动化验收项目见随包的 `manifest.json`。
