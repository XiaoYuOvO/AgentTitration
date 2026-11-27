# 受管视觉滴定的录像与裸 Pico 验收

验收在独立运行目录启动共享服务、MCP stdio 和 C# WPF 客户端。Pico 使用模拟板模式，业务口握手标识为 `at-replay.1`。FFmpeg 按录像帧率供帧，视觉客户端由正式的 Win32 共享内存读端取帧并执行 ONNX 推理。模型、录像、采集源和泵计量的职责见[验收契约](../../../docs/spec/managed-vision-acceptance.md)。

## 复现入口

在 Windows 主机安装 Node 项目依赖，构建 TypeScript 服务与 MCP，准备支持受管录像的 C# WPF 发布目录，以及可在命令行调用的 `ffmpeg` 和 `ffprobe`。分别指定视觉程序与模型描述。已通过本录像验收的程序位于视觉工程的 `AITitration.UI/bin/managed-replay/AITitration.UI.exe`；模型可以来自 `AITitration.UI/bin/Debug/net8.0-windows/models`。选择其他构建时核对同目录的 UI、Core、ML 程序集及原生 FFmpeg 库。旧 Debug 构建在启用录像时从程序根目录查找原生库，会在初始化封装器时报告 `Specified method is not supported`。每次新建运行目录前，先结束前一服务，再由管理口启动模拟模式，使板端请求序号与新目录匹配。业务口按 Windows 设备实例 ID 选择。模型描述与同名 ONNX 文件位于同一目录。

```powershell
npm run build
python firmware/tools/file_manager.py --port $managementPort simulation
node scripts/managed-vision-acceptance.mjs $businessInstance $recording $modelJson $visionExe
```

入口在终端输出本次运行目录。它先查询模型和可见摄像头，经 MCP 创建项目、预览并提交方案，再从同一采集源取得一次并发 JPEG。它通过 MCP 读取终点、查询产物并按原任务处理余液。每个已完成产物均须核对文件大小和 SHA-256。[验收入口](../../../scripts/managed-vision-acceptance.mjs) · [录像输入与模拟配置](../../../scripts/managed-vision-replay.mjs)

| 运行文件 | 可核对的事实 |
|---|---|
| `inputs.json` | 输入录像、模型描述与 ONNX 的路径和哈希，Pico 业务口身份与模拟快照身份 |
| `endpoint-result.json` | MCP 返回的完整终点对象，包括标签、样本、任务与项目身份、标定版本和确认脉冲 |
| `vision-result.json` | C# 生成的逐帧时间、体积、速度和类别概率 |
| `metering.json` | 逐段请求、速度、确认步数、来源库存及处置前余液 |
| `mcp.json`、`frames.json`、`acceptance.json` | MCP 调用、业务口收发、任务终态和产物索引 |

## DSH 会话与录像模拟板

DSH 与共享服务指向同一个独立验收目录。先构建当前服务、MCP 和 DSH 插件，使用管理口按上节启动裸 Pico 模拟板。运行以下命令启动持续服务。在命令末尾加 `--prepare-only` 可提前创建目录并核对输入文件，此时串口保持空闲。

```powershell
node scripts/dsh-vision-replay.mjs $runtime $businessInstance $recording $modelJson $visionExe
```

目录首次使用时应为空。重复启动核对同一设备、实验场景和输入文件，沿用已保存的目录、试剂和项目。启动成功后，`dsh-replay-ready.json` 保存共享服务、摄像头、模型和终点项目编号。默认场景使用录像中的 10 mL 预装样品与 0.1 mol/L 滴定剂。追加 `--acid-titration` 选择空管加样场景，可与 `--prepare-only` 同用。该场景初始供液格位空置，载物台使用 30 mm 正交网格，废液孔为 (1,0)，独立模拟试管容量为 25 mL。夹具公差只作为该模拟用例的输入。固定清洗水源使用模拟库存，登记后读回可用量。

空管全流程在 DSH 的同一模型会话中完成登记、规划、指定修订的模拟运行及分析。用本机布局中 (3,1) 的 0.1 mol/L 高锰酸钾和 (0,0) 的 0.25 mol/L 亚硫酸钠作为验收输入，另在可用格位登记 1 mol/L 硫酸。库存量属于本轮独立模拟声明。空管初始量为 0 mL，两个添加动作依次加入高锰酸钾和硫酸，然后用亚硫酸钠滴定。该场景使用与本次滴定剂浓度一致的独立视觉项目。录像项目的高锰酸钾样品体积为 10 mL，硫酸计入工作容积，作为样品浓度分母的体积取高锰酸钾加样量。验收核对预留及最终库存、板端确认量、视觉终点、任务状态和模型分析。结束时通过服务管理入口关闭实例或在前台按 Ctrl+C。[DSH 验收入口](../../../scripts/dsh-vision-replay.mjs)

## 指定录像的参考结果

`KMnO4_Na2SO3_4/record.mp4` 长 206.12 秒，640 × 480，25 fps。模型为 `kmno4.onnx`。终点条件为 `transparent` 概率超过 0.8 并持续 10 秒。本次完整回放从视觉开始至上报用时 202.245 秒，记录的末段连续超过阈值 10.019 秒，最后一帧为 0.96853。MCP 在视觉占用期间取得了同源 JPEG。19 张 JPEG、1 个逐帧 JSON 和 1 个 H.264 Matroska 录像通过哈希核对。录像按实际收到的帧以 25 fps 封装，解码得到 4,856 帧，容器时长 194.20 秒。判断保持时间使用运行中的时钟，逐帧时刻可在 JSON 中查询。

本次模拟配置采用 200,000 脉冲对应 5 mL，快慢档按原录像策略同比例缩放为 0.09 和 0.06 mL/min。终点判断与模拟泵独立推进，按每次运行的板端确认脉冲结算。

| 项目 | 完整回放结果 |
|---|---|
| 滴定剂库存 | 初始 10.00000 mL，一次吸入 5.00000 mL，最终 5.00000 mL，预留为零 |
| 确认排液 | 1,266 个已结算加液段，181,166 脉冲，共 4.52915 mL |
| 终点交接 | 停泵后余液 0.47085 mL，通过 MCP 提交模拟清空并恢复，任务成功 |
| 原始速度 | 逐段核对指令与回执，实际排液使用 9 个不同的 `speed_raw`，范围 6 至 60 |

本次体积、库存及基于体积计算的浓度为模拟名义量。实体泵小剂量、速度标定和现场相机表现需使用现场设备测量。[计量核对工具](../../../scripts/managed-vision-metering.mjs)

## 裸 Pico 业务串口异常

分别在入口命令末尾传入 `drop-result` 或 `reopen`。前者在首个视觉排液段丢弃一次串口终态回执，后者在收到同一段的 ACK 后关闭本机业务串口。每种场景使用独立目录，保留真实的 MCP、WPF、录像和 ONNX 路径。验收在 `fault-evidence.json` 保存原始板端回执、库存和重连命令。

两次都先吸入 200,000 脉冲，来源库存从 10 mL 单次扣到 5 mL。视觉首段各发送一次 `PMOVE -240`。重连后只发出 `SYNC`、`STATE`、原请求的 `RESULT` 和 `PING`。Pico 的原段终态均报告执行了 −240 脉冲。服务保留 `device_terminal_unavailable`，已用预算 0 脉冲、待核对预留 240 脉冲。板端终态供核对，任务在恢复处置前停在该段，两次试验均未产生新的排液或来源扣减。

## 主机异常回归

| 路径 | 复核结果 |
|---|---|
| C# 受管泵与本机 WebSocket 对端 | 在途终点停止、暂停和恢复沿用原逻辑操作。丢回复或断开时保留原段，延迟及重复回执只结算一次。补取后按最新速率请求新段，预算限制和多个内部终点交接各有回归。 |
| WPF、ONNX 和共享内存，使用主机泵回执 | 帧停止更新 5 秒或接收 EOF 时封闭加液，均只发出一段，取回原段停止计量并上报 `camera_error`。 |
| 预算耗尽时复核 | WPF 在没有新帧的观察期内保持等待，新帧完成推理后才回应。服务另行覆盖复核超时和预算结案。 |
| 写盘失败 | 用普通文件占用动作目录位置，WPF 将无法写入的产物登记为 `missing`，保留结构化终点及完成通知。 |

C# 仓库的 `tests/ManagedPumpRegression` 提供受管泵回归，`tests/VisionMediaReplay` 提供录像和模型核验。后者的 `windows_faults.py` 接收 WPF 可执行文件、录像和模型描述三个参数，使用 Python 模块 `aiohttp`、`cv2` 和 `win32event`，对应安装包为 `aiohttp`、`opencv-python` 和 `pywin32`。
