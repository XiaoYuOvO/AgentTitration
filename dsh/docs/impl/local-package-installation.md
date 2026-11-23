# 本地安装与验证

适用环境为 Windows x64、Node.js 24 和 DSH 0.2.0-rc.2。发布目录同时包含上位机 tgz 和 `manifest.json`。构建者从仓库运行[发布验收命令](../../../docs/spec/engineering-delivery.md#发布与版本)，安装方直接使用其中的 tgz。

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

将 `AGENT_TITRATION_RUNTIME_DIRECTORY` 设为本机运行目录的绝对路径。已有运行目录沿用现场配置。首次部署先用发布包的 `agent-titration init --runtime <运行目录>` 初始化，再用 `agent-titration service run --runtime <运行目录>` 启动服务。需要独立管理命令的用户，可在单独的 npm 工程安装同一 tgz，通过该工程的 `node_modules\.bin\agent-titration.cmd` 运行。服务及用途凭据的管理见[运行与发现](../../../shared-service/docs/spec/runtime-and-discovery.md)。

在同一环境启动 `dsh web`，通过启动时显示的本机地址打开页面。侧栏的“布局与药品”可直接打开药品目录。按 Tab 切换控件，按 Enter 打开条目或预览草稿。确认保存后，在目录核对名称和新版本。主题在 DSH 的“设置 → 通用设置 → 外观”切换。需要实验工具时选择 `agent-titration` 预设，操作指南见[实验 skill](../../skills/at-lab/SKILL.md)。

退出该 DSH 实例后执行 `dsh plugin --profile web remove agent-titration`。再次启动 DSH 后，插件面板和预设随该配置释放。共享服务有独立的任务生命周期。升级前按[停机与回退](../../../docs/spec/engineering-delivery.md#升级与回退)处置任务。

## 验证范围

- 独立安装验收从 tgz 启动 CLI、MCP 和模拟服务。在 DSH SDK 上验证六项 Remote 方法、文件往返、版本冲突、面板卸载和已受理任务的终态查询。
- DSH 实际界面验收使用独立配置和模拟运行目录，验证无实验会话时的侧栏入口、明暗主题、Tab 焦点、键盘预览和保存后的表格。DSH 插件管理器在另一份空配置安装、卸载同一 tgz，核对 Host、面板和 preset 注册。
