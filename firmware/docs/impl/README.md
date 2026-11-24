# PicoPython 固件实现状态

板端[增量解码器](../../protocol/framing.py)和[通信会话](../../app/session.py)已在 RP2040 Pico、MicroPython 1.24.1 上从 RAM 运行。会话实现 SYNC、PING、CAPS 和 STATE，保持 UNARMED。诊断包已在同一裸板部署并通过复位启动验证。控制板应答、停止反馈与执行量仍待验收。

## 模拟双板联调

`at-bench.1` 在 Pico 的 RAM 中运行 AT1 [执行会话](../../app/bench_session.py)。[运动成员](../../app/bench_motion.py)验证参考、版本、行程、阀位和 Z 轴互锁。[模拟板](../../drivers/bench_boards.py)分别保存 B1 和 B2 的通道计数及停止状态。双 X 保留两路计数，阀输出和 B2 的 UV 通道仅存在于模型中。USB 主机停止读取或关闭串口时，板端仍推进原执行期限。结果按请求编号保留。

1. 停止占用串口的服务。使用 `python firmware/tools/pico.py bench-start --port COM9 --instance-id '<实例 ID>' --package '<诊断包>'` 核对板型和原包文件并装入联调会话。正常启动入口保留在闪存中。
2. 单轴调试使用 `bench-axis --port COM9 --instance-id '<实例 ID>' --resource WATER --steps -600 --stop`。工具仅接受新启动的联调会话，核对模拟参考、限量运动和计数。带 `--stop` 时，在运动登记后提交 HALT，比较原终态、双板停止反馈、RESULT 和位置。省略该选项时，工具等待有限运动结束并解除许可。每次独立调试先运行 `bench-start`。
3. 运行整条计划见[共享服务实验入口](../../../shared-service/docs/impl/runtime-service.md#裸板实验入口)。现场静止采样继续使用 `board-query`。退出实验或单轴调试后，运行 `bench-end`，参数与 `bench-start` 相同，再用 `status` 核对恢复后的诊断能力。完整备份回退仍使用 `rollback`。

## 裸板维护

Windows 维护工具使用 Python 3.10 及以上版本。安装[固定版本依赖](../../tools/requirements.txt)后，在仓库根目录运行 `python firmware/tools/pico.py list`。对所选板执行 `inspect --port COM9 --instance-id '<枚举所得实例 ID>'` 或 `ram-test`，两者均使用同一[工具入口](../../tools/pico.py)和设备参数。进入 raw REPL 会中断当前程序，检查结束后返回交互提示符。主机回归命令为 `python -B -m unittest discover -s firmware/tests -v`。

目标裸板通过 USB CDC 接收 14 帧，发出 21 帧，包括三次带独立校验值的 SYNC 回复、重复 PING 的登记确认和结果、CRC 错误及跳号后的恢复，以及能力页、平台和阀状态查询。共享服务读取了全部回复，通过原请求解码 10 个 R 帧。发送端使用二进制标准输出保留 LF。测试前后板上 8 个文件的 SHA-256 一致。此项验证使用维护模式的 RAM 入口。正常启动与同次运行的串口重开见下文。

## 无运动诊断包

[构建工具](../../tools/package_firmware.py)的 `build-package --revision HEAD --destination artifacts/m3-firmware` 从已提交源码构建 at-diag.1，`verify-package <ZIP>` 校验源码、配置与清单。[启动入口](../../main.py)加载诊断配置，由 [USB CDC 收发器](../../drivers/host_transport.py)处理控制事件并推进批量端点。维护模式的 RAM 测试通过内置 CDC 验证同一解码器与会话。12 个 CAPS 页均报告未验证，位置和控制板计数报告未知。

## 板端文件备份

维护工具的 `backup --port COM9 --instance-id '<枚举所得实例 ID>' --destination <维护目录>` 在主机原子发布 ZIP。`verify-backup <ZIP>` 可在断开 Pico 后复核文件树、长度与 SHA-256。实测的 RP2040 裸板共备份 8 个文件，其中 main.py 的 SHA-256 为 `fa32bee8236a5f9630c04267eb7e726817aca5ef83db777f995f9718637bb701`，与研究样本不同。维护时使用对应实板的备份。备份保存在操作者指定的维护目录。

## 部署与正常启动

使用同一工具入口，`deploy --package <ZIP> --backup <备份 ZIP>` 持有设备互斥对象，先核对当前文件树，再暂存原启动入口，回读核对各成员，最后发布 main.py。指定 `--reset` 后，工具复位并按原设备实例重新查找端口，核对首次 SYNC、PING、STATE SYSTEM 和全部 CAPS 页。上述操作均需指定端口和实例 ID。`status` 直接在运行中的诊断固件上查询。`verify-device --package <ZIP> --reset` 在停机维护中校验包成员，再复位验证启动。`rollback --package <ZIP> --backup <备份 ZIP>` 按现场备份恢复原文件树，恢复后的启动由操作者另行确认。主机测试覆盖部署和回退期间各文件变更点中断后继续执行。

COM9 上的 RP2040 Pico 已验证部署中断后的启动入口。仅设置 RAM 标记的入口可以正常启动。在首次重命名及新入口发布前两次中断事务、分别硬复位，两次标记均未执行。新入口发布后、维护目录清理前再次硬复位，首次 SYNC、PING、STATE SYSTEM 和 12 个能力页通过。随后用同组包与备份续办，核对完整目标文件树。见本机 `artifacts/m3-review-deployment.json`。当前运行包见[集中联调基线](../../../docs/impl/hardware-acceptance.md#集中联调基线)。

共享服务的[裸板诊断宿主](../../../shared-service/docs/impl/runtime-service.md#裸板诊断服务)已在同一板上通过 USB 拔插验证。实板回退后，主机重新读取原始文件树，将 8 个文件共 41,488 字节逐字节与部署前备份比较，全部一致。随后重新部署相同诊断包，再复位一次。首次 SYNC 返回 at-diag.1、UNARMED、上一请求编号 0，12 个能力页均报告未验证。旧入口仅验证文件恢复，本次启动验收针对诊断固件。回读摘要和重新启动报文分别存于本机 `artifacts/m3-service-rollback-readback.json` 和 `artifacts/m3-service-diag-restored.json`。

实板以当前状态版本和配置版本请求 ARM，返回登记确认及 `REJECTED / UNSUPPORTED`。随后 STATE SYSTEM 报告 UNARMED、运动许可关闭、活动槽为空。停止保活后，固件报告 HEARTBEAT_TIMEOUT，后续查询收到 NEED_SYNC。重新同步后，原编号的重复 PING 返回原结果，下一编号的 STATE 成功。原始报文保存于本机 `artifacts/m3-pico-arming-and-timeout.json`。

## 复位与通信同步

在 COM9 的 at-diag.1 上分别执行一次 MicroPython 软复位和一次 RP2040 硬复位。每次复位前完成 SYNC 和 PING，再进行一次 SYNC 并保留旧会话的下一请求编号。复位后以该编号发送 PING，实板返回 NEED_SYNC，预期下一编号为 1。使用新 challenge 握手后，快照报告上一接收编号 0、模式 UNARMED，随后编号 1 的 PING 成功。

在两次复位后的运行中，主机均先发送编号 2 的 PING，再在读取其登记确认前发送 SYNC。收到的顺序均为编号 2 的 A、编号 2 的 R、本次 challenge 的同步结果。以已登记编号 2 提交另一项查询，实板返回 ID_CONFLICT，后续编号 3 的 PING 收到 NEED_SYNC。重新握手时上一接收编号仍为 2，随后编号 3 的 PING 成功。

该实测覆盖查询应答与同步回复的顺序，以及握手完成后发生复位的情况。共享服务解码器离线校验了 24 个请求帧和 32 个回复帧，其中含 10 次 challenge 匹配的同步。原始记录保存在本机 `artifacts/m3-pico-reset-barriers.json`。

诊断固件已验证 512 字节查询、513 字节超限恢复、连续 32 对 A/R 后的同步顺序，以及同编号 ARM 参数 `2,1` 和 `02,01` 的等价重放。共享服务在裸板硬复位后清空诊断证据，以新通信代次恢复，首次 PING 编号为 1。记录见 `artifacts/m3-usb-frame-boundaries.json`、`artifacts/m3-review-replay-reopen.json` 和 `artifacts/m3-review-service-reconnect.json`。

在 COM9 正常启动入口，主机先握手并完成编号 15 的 PING，再写入下一帧的前缀，关闭串口 156 ms 后重开。板端持续供电。重开的首个 PING 收到 `NEED_SYNC,16,16,5`。新 challenge 的快照返回上一编号 15，重发编号 16 收到 A 和 R。

同一固件在三批测试中各接收 2048 个 PING，末尾追加独立 challenge 的 SYNC。主机逐行独立计算 CRC，核对登记编号、终态、事件次序及最后快照中的登记编号。

| 主机暂停读取 | 已登记 PING | 收齐的 A/R 帧数 | 保活超时事件 | 返回 NEED_SYNC 的请求 |
|---|---:|---:|---:|---:|
| 0 秒 | 2048 | 4096 | 0 | 0 |
| 5 秒 | 2048 | 4096 | 0 | 0 |
| 10 秒 | 187 | 374 | 1 | 1861 |

5 秒及 10 秒恢复读取时，Windows 已分别缓冲 12348 和 12339 字节。三批回复均按序通过校验，末尾 SYNC 均成功。10 秒批次的超时事件位于最后一项已登记请求的 R 之后。结果和各批接收字节的 SHA-256 见本机 `artifacts/m3-cdc-acceptance.json`。

维护工具通过 CDC SEND_BREAK 切换至内置 CDC，完成 RAM 协议测试和板端文件摘要核对。随后回读诊断包、复位，在同一端口确认 UNARMED 和 12 个能力页。共享服务按同一设备实例重新握手，在同一通信代次取得连续编号 15 和 16 的保活结果。记录见本机 `artifacts/m3-cdc-repl-probe.json`、`artifacts/m3-cdc-verified.json` 和 `artifacts/m3-cdc-service.json`。

握手中复位单独测试：在 RAM 中由包内解码器收下 SYNC 的前 18 字节，核对缓冲长度后硬复位。重新连接后向正常启动入口发送原握手剩余字节，收到 BAD_CRC；编号 1 的 PING 收到 NEED_SYNC。新 challenge 返回 UNARMED 和上一编号 0，随后编号 1 的 PING 成功。记录见本机 `artifacts/m3-sync-prefix-reset.json`。

## 控制板 UART 采样

### B1 手动 REPL

现场人员可在 Pico 的 MicroPython 维护 REPL 中使用 [b1_repl.py](../../tools/b1_repl.py) 操作 B1。进入普通提示符 `>>>` 后按 Ctrl+E，粘贴整个脚本，再按 Ctrl+D 结束粘贴。脚本只在 RAM 中定义函数，首次调用时打开 UART0（TX GPIO0、RX GPIO1，115200、8N1）。使用同一串口终端完成操作；复位后需重新加载脚本。

| REPL 调用 | 行为 |
|---|---|
| `send("ALLRunStatus,1,0")` | 发送一条 ASCII 原始命令，打印发送帧，返回以 CRLF 结束的原始回复字节。操作名和参数按手册填写。也接受带 `#`、`*` 的帧体，或带正确校验的完整帧。 |
| `stop_all()` | 对地址 1 发送一次四通道 STOP（掩码 `1111`），使电机停止并禁能、失去保持力。核对匹配的 OK 回包和独立的全轴状态查询，四路均禁能时返回 `"0000"`。 |
| `enable_all()` | 对地址 1 发送一次四通道 ENABLE（掩码 `1111`），按同一方式复核，四路均使能暂停时返回 `"1111"`。 |

校验覆盖 `#` 至 `*` 并取字节和低八位，详见[控制板协议](../spec/peripheral-hardware.md#代码已使用的命令)。发送使用原始字节，保留参数符号和大小写。短写、接收超时、残帧或快捷命令复核失败时报告错误；工具不会自动重发控制命令。普通原始命令的回包由操作者按手册判读。现场用状态与计数查询核实链路，快捷命令用主机模拟回包验证。此手动入口只连接 B1，适用于操作者在场调试。

COM16 手动入口实测中，首次打开 UART 遇到残留字节 `FF`，工具提示 `command not sent` 并返回该字节。后续一次状态回复的 `#` 之前有一个额外字节 `49`，`send` 保留了原始内容；帧内四路状态为 `0000`。独立计数查询取得 `2000,2000,45345,-2000` 并通过帧校验。手动判读时需区分残留字节、有效帧和现场机械状态。

### 只读采样与回环

在停机维护中运行 `pico.py board-query --port COM9 --instance-id '<枚举所得实例 ID>' --controller B1 --query status`。控制板可选 B1 或 B2，查询可选 status、counter、fault、limits 和 axis-counter，单轴计数另需指定 `--axis`。采样模块在 RAM 中记录发送和两秒内各批接收的原始字节。采样后用 `verify-device --package <ZIP> --reset` 校验文件并重新启动诊断固件。

裸板实测覆盖两路 UART 的两种查询。每路状态查询写入 20 字节，计数查询写入 16 字节，四次均完整写入。接收窗口为 2,000,386 至 2,000,403 µs，均收到 0 字节。无应答记录的 received_bytes 为 0、rx_silent 为 true，没有停止结论或计数值。维护后已复核诊断包成员并复位，首次 SYNC 确认 UNARMED、上一请求编号 0。原始记录保存在本机 `artifacts/m3-uart-B1-status.json`、`artifacts/m3-uart-B1-counter.json`、`artifacts/m3-uart-B2-status.json` 和 `artifacts/m3-uart-B2-counter.json`。

裸板上的 `pico.py uart-loopback` 使用与 board-query 相同的设备参数。在 COM9 的 RP2040 上，两路 UART 各逐字节收回 20 字节状态查询和 16 字节计数查询。四次发送前缓冲均为空，采样均完整，单次采样结束时可用堆均为 213168 字节。随后通过外部采样入口在 B2 发出 20 字节，收到 0 字节。诊断包文件回读与复位启动核对通过。原始记录为本机 `artifacts/m3-rp2040-uart-loopback.json`、`artifacts/m3-post-loopback-B2-status.json` 和 `artifacts/m3-loopback-final-startup.json`。

四轴现场查询使用同一入口。按已知通信配置指定 `--address` 和 `--baud-rate`，选择 `--query fault`、`--query limits` 或 `--query axis-counter --axis 2`。主机测试逐字节核对手册的五条只读请求。COM9 裸板按地址 1、115200 发出故障和限位查询；另按地址 2、9600 发出轴 2 计数查询。三次均完整写入，各收到 0 字节。此处的地址和速率是测试输入。原始记录位于本机 `artifacts/m3-four-axis-fault.json`、`artifacts/m3-four-axis-limits.json`、`artifacts/m3-four-axis-axis-counter.json`。同次回环与诊断启动复核分别见 `artifacts/m3-four-axis-loopback.json`、`artifacts/m3-four-axis-final-startup.json`。

## 四轴现场入口

在 Windows 上通过远端桥接维护时，在连接 Pico 的物理主机运行 `firmware/tools/enter-maintenance.ps1 -Port <物理 COM 口>`。工具取得设备实例锁，打开串口后复核绑定；收到本次空闲诊断握手后，再次核对绑定并发送 BREAK。重新绑定枚举出的串口，读取维护提示以确认切换。

从[裸板归零回放配置](../../tests/fixtures/xyz-home-profile.json)复制一份工作文件，将 `instance` 替换为 `pico.py list` 枚举的设备实例。运行 `replay-start --profile <工作文件>` 并提供端口、实例和诊断包。随后执行 `pico.py replay-home --port <端口> --instance-id <实例>`。工具只接受新启动的 at-replay.1，通过 USB 核对 Z、XY 归零、按编号重读、归零中途 HALT 与双板停止。标准输出提供帧和耗时。结束后使用 `bench-end` 恢复诊断，以 `status` 独立核对。实板单轴和裸板结果见[实机验收](../../../docs/impl/hardware-acceptance.md)。

逐轴验收后，维护工具提供两步交接，使用同一个 RAM 现场执行器。两步均独占指定 Windows 设备实例并核对 `at-field.1`、配置版本、UNARMED 和空活动槽。

两步的静态查询都要求两板报告 IDLE、COMMAND 和前四个电机计数。B1 第五个计数槽为 `?`，B2 接受有符号 32 位计数或四路回放的 `?`。检查第五个计数槽只验证板级反馈，其实体接线另行核对。

1. `field-prepare --profile <已验收配置> --positions <JSON> --authorize-once` 中的 JSON 将轴名映射到操作者现场测得的整数步位置。每块参与使能的板必须列齐该配置的已验收轴。工具先查询两板静止状态与各轴能力，再按板 ENABLE，逐轴读取版本并建立 REF。需要液路交接时，另指定 `--outlet-us <已验收脉宽>`，工具在许可内设置阀位，等待配置的稳定时间并 DISARM。两步间由操作者独立核对实际通路和针筒已空。
2. `field-handover --snapshot <运行目录中的固定快照> --operator <姓名> --outlet-us <现场确认的脉宽> --confirm-empty --output <新文件>` 只读查询两板、针筒和阀。工具把实例、快照摘要、通信序号、资源版本、针筒计数、脉宽和声明时间写入新文件。服务停机时将该文件发布为运行目录的 `config/field-handover.json`，随即启动现场服务。两步均需 `--port` 和 `--instance-id`。系统复位、设备被其他客户端使用或声明超过十分钟时重新核对。

`field-start` 与 `replay-start` 均需 `--package`、`--port` 和 `--instance-id`。维护工具先独占已绑定设备，回读诊断包，再向 RAM 装载执行器。上电入口仍为 `at-diag.1`。现场入口使用 UART0、UART1，默认地址 1、115200 波特，初始能力集为空。先用上一节的 `board-query` 取得原始字节。现场 UART 按[实测查询格式](../spec/peripheral-hardware.md#接收格式与可查询信息)接收 B1 四路和 B2 五路回包。五路 B2 总线只接受查询。四轴回放保留原有逗号分隔的样本；运动受理回放使用带校验的原命令回显及 OK、CRLF。

裸板维护命令 `replay-check` 用 RAM 中的模拟串口核对泵中断、丢回复恢复和四轴归零。归零检验从非零计数依次执行 Z 与 XY 的 HOME，核对两路 X 及 Y、Z 的零计数和 HOME 参考。另一次 XY 回放屏蔽一路 X 的触限输入，核对原期限到达后结果为 UNKNOWN、参考失效及双板停止反馈。RAM 自检使用模拟时钟。USB 验收使用 `replay-start`、实际 AT1 帧和板端时钟，分别核对正常终态、RESULT 重读和在途 HALT。结束后核对诊断身份、UNARMED 和关闭的能力页。

现场单轴调试使用 `field-axis`。B1 按[实板受理回包](../spec/peripheral-hardware.md#接收格式与可查询信息)核对原命令至末个星号的全部字节。许可 JSON 的 `identity` 为 `at-field.1`，`instance` 为设备实例，`board`、`axis`、`address`、`baud` 指定板和通道。`dialect`、`sample` 和 `safe_stop` 记录已确认的回包格式、原始采样依据和现场可安全禁能的依据。`trigger` 为该通道限位触发电平，`direction` 为 +1 或 −1。`max_steps`、`max_speed` 和 `max_ms` 是本次许可上限。操作者按本次现场净空签发许可。B1 通道 3（Z）上行单次许可可达 −20000 脉冲，期限最长 10000 ms。B1 通道 2（Y）正向最多 +2000 脉冲。常规点动的其余方向、通道及回放单次最多 1000 脉冲，除 B1 的 Z 上行外期限最长 5000 ms，速度最高 360。B1 电机 3 正向长段下降另需本次净空许可：许可字段 `z_descent` 依次给出本段预期起始计数、减速点和已核对的下端计数。板端在发出 RUN 前匹配起始计数。在减速点之前每段最多 128000 脉冲、速度最高 1800；到达减速点后每段最多 32000 脉冲、速度最高 360；两区均按单段期限执行，最长 15000 ms。每段目标计数须在所属区域内。首次提速用 32000 脉冲（5 mm）确认实际下降平顺，再走长段；现场放液定位在下端前至少 5 mm 减速，并在停泵时确认针尖悬空。主机等候覆盖板端执行期限、保护性停止确认和回包时间。

```powershell
python firmware/tools/pico.py field-axis @deviceArgs --package $diagPackage --permit $permit --controller B2 --axis 1 --steps $steps --speed $speed --timeout-ms $timeout --authorize-once
```

现场在同一许可下连续分段移动时，先使能参与通道一次。每段自然结束后保持使能暂停，核对位置、限位、故障及下一段起点，再发下一段运动。整组结束时停止并核对禁能；中断、超时或实测偏离预期时立即停止该组，复核实际终态。独立单次点动只使能指定通道。驱动核对状态、故障、方向限位与起始计数，发送一次有限 RUN，再读取停止状态与末计数。按 Ctrl+C 申请该通道 STOP。返回的 `measured` 为控制板电机计数差，实际位移、保持力和出液量由现场测量。`--replay` 使用身份为 `at-replay.1` 的许可并在 RAM 模拟 UART 字节。结束维护后用 `bench-end @deviceArgs --package $diagPackage` 恢复诊断固件，再以 `status @deviceArgs` 核对。

业务配置通过 `field-start --profile <JSON>` 提供。`boards` 分别声明地址、波特率、已核对的 `dialect`、`sample` 和 `stop_all_test`。`axes` 逐项绑定板、通道、方向、行程、单段步数与速度上限、限位电平，以及接线、方向、限位、停止、计量与标定依据。`safe_z` 声明许可平移的 Z 坐标。`groups` 单独声明通过实测的并行组，`valve` 指定已测的 PWM 脉宽与最短等待。配置版本随现场依据变化。四轴映射和参数名称见 [field_profile.py](../../app/field_profile.py)。本机只为已验收的泵通道配置能力，接线见[外围硬件](../spec/peripheral-hardware.md)。

- [固件架构与板端职责](../spec/pico-firmware.md)
- [外围硬件与控制板接口](../spec/peripheral-hardware.md)
- [注射泵速度参数标定方案](../spec/pump-speed-calibration.md)
- [部署与实机验收](../spec/build-deployment.md)
- [模拟 AT1 实现](../../../shared-service/docs/impl/simulated-at1.md)
