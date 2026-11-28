# 实机运行资源 0.2.0

本包适用于同一台滴定装置、夹具及注射泵更换上位机或 USB 接口后的部署。field-manifest.json 含共享服务配置、布局、药品与来源、现场库存、已保存及已发布的轴标定和 Z 几何。初始绑定和视觉路径采用此前提供的目标机设置，可在接线完成后重新选择。服务凭据在目标机初始化时生成。

## 一键配置清单

1. 解压独立共享服务 ZIP 到 D:\AT1\service，确认该目录含 node.exe、agent-titration.cmd 和 app。解压运行资源 ZIP，把包含 Configure-Field.cmd 的文件夹放到 D:\AT1\field-resources。路径含空格也可使用。
2. 用 USB 将同一台装置的 Pico 接上目标机，确认已部署 AT1 固件，同时准备好 AITitration.UI.exe、模型目录和带 DirectShow 的 FFmpeg。模型目录内放置实验使用的同名 ONNX 和 JSON 文件。
3. 双击 Configure-Field.cmd。脚本读取 Windows 当前在线串口，仅列出 Pico 的 AT1 业务接口（VID_2E8A、PID_0005、MI_02）。只有一个业务口时自动选用，多个时输入对应 COM 号，例如 COM4。MI_00 是维护口。单板识别失败时可在 PowerShell 执行下列命令核对两个接口，然后重新插拔并重试。
4. 按提示输入视觉程序、模型文件夹和 FFmpeg 的绝对路径。回车使用方括号内的现值。两个程序均可输入完整文件名或所在目录。脚本会核实文件、目录存在，将视觉工作目录设为程序所在目录，同步写入两处设备实例 ID，重算快照 SHA-256，经 0.2.0 正式清单校验后替换同目录的 field-manifest.json。路径或端口有误可以重试。成功后可随时再次运行；原始清单可从 ZIP 重新解压到其他目录取得。

```powershell
Get-PnpDevice -PresentOnly -Class Ports | Format-Table -Wrap FriendlyName,InstanceId
```

服务安装在其他位置时，在 PowerShell 中执行：

```powershell
$env:AT1_SERVICE_HOME = 'E:\实验软件\service'
& 'D:\AT1\field-resources\Configure-Field.cmd'
```

## 部署共享服务运行目录

在目标机打开 PowerShell。首次部署使用新的本机目录，或使用新的目录名保留已有实验数据。清单的修改用于下一次初始化；已经运行的实例继续使用自己的配置、标定和账本。

```powershell
$cli = 'D:\AT1\service\agent-titration.cmd'
$manifest = 'D:\AT1\field-resources\field-manifest.json'
$runtime = 'D:\AT1\run-field'
& $cli init --runtime $runtime --field-manifest $manifest
```

确认返回 `status=initialized`、`code=ok` 后在该窗口启动：

```powershell
& $cli service run --pico-field --runtime $runtime
```

在第二个窗口检查服务模式、模型发现和启动异常：

```powershell
$env:AGENT_TITRATION_RUNTIME_DIRECTORY = 'D:\AT1\run-field'
$cli = 'D:\AT1\service\agent-titration.cmd'
& $cli service status --runtime $env:AGENT_TITRATION_RUNTIME_DIRECTORY
& $cli vision model list --runtime $env:AGENT_TITRATION_RUNTIME_DIRECTORY
& $cli service diagnostics --runtime $env:AGENT_TITRATION_RUNTIME_DIRECTORY
```

让现场 DSH 从设置了上述环境变量的窗口启动；WorkBuddy 的 at_lab 连接器使用同一 --runtime 路径。确认服务报告 pico_field、现场固件身份 at-field.1、配置版本与现场一致。在 DSH 摄像头设置中选择真实摄像头并检查画面。脚本校验文件和清单，实际视觉推理、USB 握手和动作准入由目标机核实。

## 本次迁移的现场状态

布局版本 5，3 个药品、3 个批次、4 个来源，4 个余量均为未知。请按现场实装量盘点。X、Y、注射泵发布修订分别为 2、1、1。Z 几何修订 5，针尖到底距 73 mm，横移上限 320000 脉冲。首次实机用孔前，在 DSH 核对实物夹具并重新标定、发布孔心；当前登记的行距 0.006143 mm、列距 0.006700 mm 与标称 30 mm 不符。使用液面下针前还需对当前 Z 工作下端重新测量并登记基准。
