# M3 实机联调验收

按[交付验收与依赖](../spec/implementation-plan.md)分项判定。当前已验证的组合为 Windows 共享服务、RP2040 Pico、MicroPython 1.24.1 和 at-diag.1。该组合支持裸板诊断。

| 验收范围 | 当前结论与证据 |
|---|---|
| 设备身份与串口独占 | 已通过。按 Windows 设备实例 ID 匹配串口，已实测服务与维护工具双向争用、第二个串口句柄被拒绝，以及服务退出后释放占用。[共享服务实测](../../shared-service/docs/impl/runtime-service.md#裸板诊断服务) |
| 查询传输与失步恢复 | 已通过所测查询、拒绝重放、帧错和复位场景。共享服务在裸板硬复位后清空旧证据，以同一服务实例建立新代次并取得编号 1 的 PING。[复位与通信同步](../../firmware/docs/impl/README.md#复位与通信同步) |
| 供电持续时的 CDC 会话边界 | 已通过。COM9 留有半帧，关闭 156 ms 后重开。首个 PING 收到 `NEED_SYNC,16,16`，新 SYNC 返回上一编号 15，随后编号 16 的 PING 成功。[实板记录](../../firmware/docs/impl/README.md#复位与通信同步) |
| 串口仍在时的保活超时恢复 | 已通过。裸板持续供电，分别屏蔽整个 PING 回复及仅屏蔽最终结果。同一共享服务实例两次自动重开 COM9，以新 challenge 同步并恢复连续保活。Windows 的 177 次采样均识别到同一设备实例。[实测时序](../../shared-service/docs/impl/runtime-service.md#串口仍在时的保活超时恢复) |
| USB 输出积压 | 已通过。暂停读取 5 秒后，2048 个 PING 的 4096 个回复逐帧通过 CRC、编号和顺序核对。暂停 10 秒后，187 个已登记请求均收到 A/R，随后收到一次保活超时，余下 1861 个请求逐一返回 NEED_SYNC。[实板记录](../../firmware/docs/impl/README.md#复位与通信同步) |
| USB 物理断开与重连 | 已通过。同一服务实例在拔出后清空通信证据，插回后按设备实例 ID 重连，取得新通信代次和编号 1 的保活结果。[裸板诊断服务](../../shared-service/docs/impl/runtime-service.md#裸板诊断服务) |
| 文件回退与诊断启动 | 已通过。恢复后逐字节核对原始 8 个文件；启动验收使用重新部署的诊断固件。旧程序的整机启动行为仍待现场核对。[固件部署与正常启动](../../firmware/docs/impl/README.md#部署与正常启动) |
| B1、B2 静态查询 | 已通过原始字节采样。两板均为地址 1、115200、8N1。全轴状态、故障、限位、电机计数及轴 0 至 3 的单轴计数共 16 份回包，均完整并通过校验。B1 状态与故障均为 `0000`、限位为 `11111111`、四路计数皆为 0。B2 状态与故障均为 `00000`、限位为 `1111111111`、计数为 `0,2222846,0,0,0`，轴 1 单查读回 2222846。本机原始记录在 `artifacts/m3-field-COM16-20261124-174258/readonly-20261124-175259/`。[回包契约](../../firmware/docs/spec/peripheral-hardware.md#接收格式与可查询信息) |
| COM16 诊断恢复 | 远端将桥接重新绑定到 Pico 物理串口后，AT1 重新同步成功。10.031 秒内 11 次 PING 均成功，往返 31–62 ms，末次 STATE 为 SYNCED、UNARMED、无故障。本机记录在 `artifacts/m3-rebridge-20261124-175644/ping.json`。 |
| B1、B2 停止反馈 | 待实机验收。需逐板关联停止请求、原始应答与设备实际停止的独立观察，核对停机状态及其时间。[控制板 UART 采样](../../firmware/docs/impl/README.md#控制板-uart-采样) |
| 执行计量与真实运动 | 待实机验收。静态计数已有基线。需逐通道核对接线、运动前后计数、方向和范围，并用独立测量核对位移或液量，再按资源开放能力。[泵标定](../../firmware/docs/spec/pump-speed-calibration.md) |

## 进场前复核

B2 地址 1、115200 波特的通道 4 单查已取得 `#Pulse,1,4*+0*98` 和 CRLF。前后两次全轴查询均为 `0,2222846,0,0,0`，第五个计数与单查一致。两板限位初值分别为 `11111111` 和 `1111111111`。原始分片和时序见本机 `artifacts/m3-b2-counter-20261124-180929/baseline.jsonl`。通道 4 实际负载待现场追线。

现场人员在机构静止时分别手动触发 X、Y、Z 归零限位。B1 的三次释放均恢复为 `11111111`。下表位序从回包载荷左侧起按 1 计数。每次触发和释放的原始记录位于上述采样目录的 `{x,y,z}-watch.jsonl` 与 `{x,y,z}-release-observation.jsonl`。

| 现场开关 | B1 触发载荷 | 低电平位置 |
|---|---|---|
| X 共用归零开关 | `10101111` | 第 2、4 位同时变为 0，对应两个 X 通道 |
| Y 归零开关 | `11111011` | 第 6 位 |
| Z 归零开关 | `11111101` | 第 7 位 |

本项确认开关与输入位、触发与释放电平。运动指令的正负方向、机构到位位置和停止距离仍需分别测量。

B1 用 Modbus 功能码 03 读取十进制寄存器 150 至 153，四路均返回 0（脉冲行程模式）。首次 Y 轴试动只发出 ENABLE 和保护性 STOP，两次实板应答均以 `*OK` 结束。驱动当时未识别应答，报告 STOP_UNCONFIRMED。现场观察到微动，随后两次状态均为 `0000`，故障和计数均为零。本次没有 RUN。见上述目录的 `b1-run-modes.json`、`y-uart.json` 与 `post-y.jsonl`。

按实板格式识别受理后，B1 通道 2 单次执行 `RUN,1,2,100,360`。Y 状态依次为使能暂停、运行、使能暂停，四轴故障均为 0；Y 计数从 0 增至 100，其他三轴计数均为 0。该次为自然完成，实际方向和距离未从 100 步试动判定。本机原始记录在 `artifacts/m3-y-100-confirmed-20261124/y-uart.json`。

两板的 AT1 PROBE 已在 Pico RAM 中通过现场执行器和真实 UART 复核。B1 报告 IDLE、COMMAND 和 `0,0,0,0,?`，B2 报告 IDLE、COMMAND 和 `0,2222846,0,0,0`。RAM 会话保持 UNARMED；退出后重新桥接，COM16 已核对 `at-diag.1` 的 SYNC、PING 与 STATE。结果分别保存在本机 `artifacts/m3-rebridge-20261124-175644/ram-probe.json` 和 `artifacts/m3-field-COM16-20261124-174258/final-after-ram-probe.json`。

当前版本可进入控制板静态采样和逐资源测量。共享服务的实板入口是只读诊断宿主，`at-diag.1` 的运动许可关闭。整机通过 AT1 执行运动、停止和结算，需要能驱动已核实通道的固件及共享服务入口。用控制板配套工具完成的单板测量可提供开发依据，整机端到端验收另行判定。

| 核对项 | 本次结果 |
|---|---|
| 构建、部署与回退 | 固定源码提交重建的 ZIP 与现场包逐字节一致。主机用原始备份和现场包在内存文件系统做部署及回退，恢复全部 8 个原文件。替换备份设备实例或运行时版本均被拒绝。裸板当前 17 个文件与该备份加诊断包的目标树一致。先前实板回退的证据见[固件部署与正常启动](../../firmware/docs/impl/README.md#部署与正常启动)。 |
| 正常 CDC 入口 | 31、33 位及含非法字符的 32 位 SYNC 校验值均返回 BAD_ARGUMENT，随后首个 PING 返回 NEED_SYNC；合法的 32 位校验值恢复同步。已覆盖的旧编号在同步后返回 STALE_ID，下一连续编号可用。平台及九个单资源查询均保留未知位置或未知反馈。 |
| 当前固件的复位与期限 | MicroPython 软复位后首个旧会话 PING 返回 NEED_SYNC。通过当前 CDC 入口发送 SYNC 前 18 字节后触发硬复位，剩余字节未完成握手。两次新 SYNC 都报告上一编号 0，随后编号 1 的 PING 成功。独立 RAM 会话使用目标运行时的回绕时钟值，保活第 2999 ms 有效，第 3000 ms 产生一次超时事件。 |
| 编号耗尽 | 仅在裸板 RAM 测试会话中把上一编号置为 2147483646。共享服务发送器拒绝占用保留额度的 CAPS，最后一个 PING 使用 2147483647，下一 PING 返回 REQUEST_IDS_EXHAUSTED。新 SYNC 仍报告 2147483647。运动期间所需停止额度仍取决于真实操作期限。 |
| 双 UART 查询 | B1、B2 的故障、限位、轴 3 计数在 RP2040 片内回环中均逐字节匹配，6 次均无短写或截断；测试输入为地址 2、9600 波特。既有采样另覆盖状态和全轴计数。回环覆盖 Pico 侧 UART 与查询编码，实板地址、应答及计数语义留到现场核对。 |
| 诊断入口的引脚输出 | 裸板运行常规诊断入口并接受 SYNC、PING、STATE 及能力查询。RAM 观察器读取 GPIO0、1、2、4、5 的 OETOPAD 位，2392 ms 内的 240 个采样点均为零。原始采样见 `artifacts/m3-field-gpio.json`。通电瞬态、电平、阀位和负载运动须用现场仪器观察。[RP2040 引脚状态寄存器](https://github.com/raspberrypi/pico-sdk/blob/master/src/rp2040/hardware_regs/include/hardware/regs/io_bank0.h) |
| 主机模拟与标定方法 | 固件及维护工具 23 项回归通过；共享服务 10 个目标测试文件共 143 项通过，覆盖同步与原截止时间、双泵并行、停止竞争及未知结果。跨板平移加水在当前模拟器仍返回未支持。另用 3 档速度的合成往返计数复算标定方法，跨时钟回绕的 6 个单程恢复预设斜率，中段只有 2 个样本时无法拟合。实际速率系数和中断后的物理停止待测。 |

本机证据在 `artifacts/`。包、备份、串口报文、保活时钟及 UART 原始字节见 `m3-field-precheck.json`；复位报文、编号耗尽及恢复后的状态分别见 `m3-field-resets.json`、`m3-field-id.json`、`m3-field-final-status.json`。主机模拟结果及合成标定样本见 `m3-field-host-vitest.json`、`m3-field-calibration-fixture.json`。裸板已恢复常规诊断入口，在线查询为 UNARMED，12 个能力页均关闭。

## 集中联调基线

板上诊断包对应提交 `12957263c9dd`。本次现场 RAM 执行器与维护工具固定在 `d78d12ad`，共享服务现场入口固定在 `743e99dd`。现场先用诊断包进行只读采样，按资源核对控制板反馈、停止时刻和实际执行量，再进入已验收资源的计划交接。[裸板通信实测](../../firmware/docs/impl/README.md#复位与通信同步)

| 本机固定文件（仓库根目录下） | SHA-256 |
|---|---|
| `artifacts/m3-firmware/at-diag.1-12957263c9dd.zip` | `f427216d8d95964470b4af7532d5b3980dd3f532f7d4ef6619c23524078db720` |
| `artifacts/m3-backups/pico-20261123T171022Z-412e0e6a393347e3a1731884e5c1b7e5.zip` | `67ac2d0b1cc33cb6299cf967c6e5392f312737b0f1831b81d69fee6d80c34b68` |

此备份属于已验收的 COM9 裸板。更换 Pico 时按实例重新备份。现场准备两块控制板及各自电源、匹配实测电平的串口接口、连接图、限位与停止手段。测量需要能关联报文和机械停止时刻的串口采集与位移记录，以及量具、秤或量液器具。

## 裸板整机实验与故障验收

2026-11-24，Windows 共享服务通过 COM9 连接 RP2040 裸板，MicroPython 1.24.1 运行 `at-bench.1`。模拟 B1、B2 和阀全部位于板端 RAM。下表记录服务任务、权威日志和 USB 报文。

| 场景 | 核对结果 | 本机记录（artifacts 下） |
|---|---|---|
| 启动、添加 0.1 mL、加水 0.1 mL | 任务 `d72048d2-70cb-4261-be3d-f8f8fa0cd1ce` 成功。两项预算各确认 4000 步、预留归零。来源 0041 在日志 364 预留 100000 nL，在 368 结算一次，库存从 10.0 mL 降至 9.9 mL。报文包含平移、升降、泵、阀、试管架和双泵并行。 | `m3-bench-pico-flow-02/` |
| 任务中途取消 | 添加完成后在等待阶段取消，加水尚未开始。任务终态为 cancelled，两项预算分别使用 4000 和 0 步，预留均为零。 | `m3-bench-pico-cancel-02/` |
| 活动单轴 HALT | WATER 请求 −600 步，停止确认时实收模拟计数 −220。两板分别报告 CONFIRMED，原泵段返回 HALTED，RESULT 重读一致，系统进入 HOLD 并撤销许可。 | `m3-bench-axis-halt.json` |
| 登记回复丢失 | 屏蔽 56 号 PMOVE 的 A，原任务阻断原因为 device_not_registered。服务在原发送后 849 ms 发出新 SYNC，以 58 号 RESULT 取回 56 号终态。 | `m3-bench-pico-ack-02/` |
| 终态回复丢失 | 保留 A，屏蔽 R。服务在原发送后 61665 ms 发出新 SYNC，以 180 号 RESULT 取回原泵段终态。原任务阻断原因为 device_terminal_unavailable。 | `m3-bench-pico-result-01/` |
| 持续供电时串口重开 | 收到 56 号 A 后关闭主机串口。服务在原发送后 614 ms 发出新 SYNC，以 59 号 RESULT 核对原泵段。 | `m3-bench-pico-reopen-02/` |

三种通信故障均发生在前置清洗的第一条单泵命令。每次只发送一条 PMOVE，恢复后取得原终态并继续 PING，业务预算使用量保持为零。任务视图保留 running 和具体的 execution_blocked，设备就绪为 false。每份服务记录含 `bench-result.json`、`serial-trace.json` 和权威日志。退出 RAM 入口后再次核对诊断包文件，COM9 报告 `at-diag.1`、UNARMED 和 12 个关闭的能力页，见 `m3-bench-restored.json`。

诊断固件恢复后，以实验宿主再次打开同一 COM9。串口记录仅有一次 SYNC；收到 `at-diag.1` 后实验宿主返回 startup_failed。见 `m3-bench-diag-gate.json`。

现场复验基线为方案 `ffa0c7eb`、联调固件及维护工具 `2ceb824d`、共享服务及验收脚本 `0c585671`。主机通过 30 项固件与维护工具回归，设备端口、模拟 Pico 和诊断恢复用例通过 458 项。可选的 com0com 串口用例使用 `AT1_VIRTUAL_SERIAL_PAIR=COM8,COM7` 与 Vitest 的 `--pool=forks` 单独通过。现场运动能力仍按下列清单逐项验收。

## 四轴驱动与现场入口验证

COM9 裸 Pico 在 RAM 中分别运行 `at-replay.1` 和 `at-field.1`。回放入口经 USB 接收 AT1，驱动实际编解码四轴 ASCII 帧，内存字节流提供候选格式的分片回复。现场入口使用两路 GPIO UART。两次装载均以已回读的诊断包为基础。

| 验证 | 观测结果 |
|---|---|
| 双板 PROBE | 回放时每板返回四个计数，第五项未知。现场入口接裸板时两路均返回 BOARD_TIMEOUT，计数全部未知。 |
| 并行与计量 | 回放的 MXY 与水泵 PAR 返回两路 X 各 5 步、Y 9 步、水泵 20 步。独立注射泵返回 30 步。无活动目标的 HALT 核对两板分别 CONFIRMED。 |
| 维护入口 | 独占 COM9 的单轴回放在 B2 轴 1 请求 40 步，前后计数为 0 和 40，其他三路为 0。 |
| 默认准入与交接 | 现场身份的 12 个能力页全部关闭。ENABLE、ARM、PMOVE 分别返回 UNSUPPORTED、INVALID_STATE、NOT_ARMED。恢复诊断入口后重新 SYNC，返回 at-diag.1、UNARMED 和 12 个关闭页。 |

裸 Pico RAM 中的 `replay-check` 对同一水泵请求两次 40 步。第一段中途 ABORT，确认 20 步，终态 ABORTED。第二段屏蔽 RUN 受理回复，再令 AT1 会话失步。驱动停止两板后计数增加 20 步。重新 SYNC 返回 FAULT，以原编号 6 查询得到 `FAILED / BOARD_TIMEOUT / P / BOARD`，累计计数为 40。重放该编号返回相同终态。此项注入的是控制板回复丢失和 AT1 会话失步。

裸 Pico 另以模拟时钟核对阀的稳定等待。41 ms 登记请求，100 ms 写出模拟 PWM，111 ms 仍在执行，112 ms 返回 OK，稳定时间为 12 ms。维护端在 B2 轴 1 回放中将期限设为 1 ms，只读阶段到期，结果为 `move_written=false`、`measured=null`。主机回归核对了相同条件下唯一发出的四轴帧为状态查询。

主机 41 项固件与维护工具回归通过，包括丢失 STOP 回复后的 UNKNOWN、只读查询中途受理 HALT、泵段刚完成时的 ABORT，以及读到双 X 第二通道计数漂移后撤销 X 参考。两块实板的应答格式、停止行为、物理位移、真实液量及阀通路仍待现场验收。

主机现场入口回归通过标准输入输出连接共享服务、固件执行器和两个 `ReplayUart`。两个测试目录均保存合成清单、AT1 帧、任务结果与可重放日志。计数、库存和验收摘要均来自测试数据。

| 场景与本机证据目录 | 核对结果 |
|---|---|
| 完整计划 `artifacts/m3-field-host-vjAhXS` | 维护端建立参考并交接空针筒和阀位。服务启动时只发送 SYNC、PING、CAPS、STATE 和 PROBE，在资源状态查询前后核对两板计数。启动、加水 0.1 mL 和振荡一次全部完成，针筒预算结算 4000 步、预留 0 步。服务拒绝模拟提交、未验收的 UV 计划和库存耗尽后的再次提交。 |
| 丢失泵终态 `artifacts/m3-field-host-Ev7Dyi` | 对端已完成 4000 步，测试链路屏蔽了 62 号 PMOVE 的 OK 回复。共享服务自动重开连接，以新的 SYNC 建立通信，187 号 RESULT 查回原 62 号终态并恢复 PING。全程只发送一次 PMOVE，重连后未发 ARM。任务保持 `device_terminal_unavailable` 执行阻断，已用预算为 0，等待核对。两次运行停机后重新读取现场日志均通过校验。 |

## 集中硬件联调清单

1. **到场核对。** 记录每块板的铭牌、版本、通信地址、波特率、TTL 或 RS485 接口与实际接线。核对 Pico 实例、固件包、原板备份、供电、共地、引脚和通道。四轴手册列出轴 0 至 3；本次 Pico 原始备份的 main.py 第 489 至 491 行向 UART1 的轴 4 发送 UV 泵命令。先追踪该泵的驱动和接线。核实各轴行程或位置模式、细分、限位和急停失去保持力的影响，尤其是 Z 轴承托。[控制板协议和映射](../../firmware/docs/spec/peripheral-hardware.md)
2. 确认机构静止，退出占用串口的共享服务。运行 `python firmware/tools/pico.py list` 取得端口与实例。在仓库根目录的 PowerShell 中，按下面示例指定本次现场实际值。逐板采集 status、counter、fault、limits 及已接轴的 axis-counter，分别保存 JSON。核对回包的地址、轴序、校验、结束符和原始时间；出现无应答、短写、截断或与手册冲突时，记录该项待查。

   ```powershell
   $deviceArgs = @('--port', '<枚举端口>', '--instance-id', '<枚举实例 ID>')
   $boardArgs = @('--controller', 'B1', '--address', '<已核地址>', '--baud-rate', '<已核波特率>')
   $capture = New-Item -ItemType Directory -Path ("artifacts/field-B1-" + (Get-Date -Format yyyyMMdd-HHmmss))
   foreach ($query in 'status','counter','fault','limits') {
       python firmware/tools/pico.py board-query @deviceArgs @boardArgs --query $query > "$capture/$query.json"
       if ($LASTEXITCODE) { throw "采样失败：$query" }
   }
   python firmware/tools/pico.py board-query @deviceArgs @boardArgs --query axis-counter --axis 0 > "$capture/axis-0.json"
   if ($LASTEXITCODE) { throw '轴 0 采样失败' }
   ```

   轴 0 为示例，其余已接轴逐一采集；B2 使用自身的通信参数和单独目录。核对原始回包的地址、轴序、符号和校验覆盖区间。单轴 Pulse 示例存在校验差异，电机脉冲与编码器计数分别记录。[四轴回包依据](../../firmware/docs/spec/peripheral-hardware.md#接收格式与可查询信息)

3. 操作者确认机械范围、承托、回包格式及独立停止手段后，按[现场单轴入口](../../firmware/docs/impl/README.md#四轴现场入口)在单板测试台做有限行程与停止实验。使用一个发送端并旁路记录发令、回包及独立测量时间。分别记录命令受理、板报告暂停或急停、机构实际停止。按下表逐资源归档。

   | 资源 | 必须带回的独立证据 |
   |---|---|
   | B1 双 X、Y、Z | 逐轴确认方向、限位、电机脉冲与实测位移。双 X 两侧分别观察，Z 记录失去保持力后的位移。 |
   | B2 注射泵、水泵 | 逐路记录方向、运动前后计数、实际出口；用量具或称量与已知液体密度核对体积。 |
   | B2 相机滑台、试管架 | 对应轴号、位置或角度、可用范围及实际停止时刻。 |
   | UV 泵 | 先确认控制器、轴号和出口，再按泵通道核对计量。 |
   | GPIO2 舵机阀 | 确认供电、PWM 与实际阀位的关系，独立观察通路及到位时间。 |

4. **核对停止和执行量。** 分别采集有限运动的受理、运行、自然完成、PAUSE 保持、STOP 禁能及可安全取得的故障或限位反馈。对照轴掩码、脉冲计数和独立观察，记录从发令到板报告停止、到负载实际停止的两段时间；关联迟到或缺失的反馈，缺少依据的执行量保留未知。注射泵按[速度标定方法](../../firmware/docs/spec/pump-speed-calibration.md)保留往返原始样本，另以实际液量核对体积。记录阀位、实际出口、针筒余量与清洗液去向。

5. **联动与整机恢复。** 先取得单轴结果，再逐项验证双 X 同步、同板双泵及跨板平台与水泵组合。记录成员终态、部分完成量、组停止和故障锁定。核对在途单元失联或重新 SYNC 后的原截止时间、停止反馈与参考失效。逐项验收通过后按[现场计划交接](../../shared-service/docs/impl/runtime-service.md#现场计划交接)建立现场运行目录，重新确认参考、阀位、空针筒和库存。用管理端提交仅含已验收资源的计划，核对原始回包、独立测量、任务终态与库存结算。

6. **拔插、供电与交接。** 机构已确认停止且在途结算完成后，集中核对现场供电、断开和恢复。既有物理拔插记录早于当前运行时 CDC，在本次现场接线上补测一次，分别记录 Pico 是否复位、设备实例、首次 SYNC 和后续保活。回退使用该设备自己的备份，旧入口涉及实体输出时先取得现场授权。恢复诊断包可执行 `python firmware/tools/pico.py verify-device @deviceArgs --package <本次固件包> --reset`，核对 UNARMED、空活动槽和全部能力页。

每个现场结论关联固件提交、控制板版本、轴号及接线、负载和量具、发送与接收原始字节、独立测量及时间。单板测量、整机 AT1 结果和未确认项分别登记，再按资源确定可开放的行程、计量范围与停止期限。

带回的原始报文用于在主机回放分片、短帧、迟到应答、校验失败与双板应答关联。独立位移、体积及停止时间用于复核计数换算、速率拟合和停止期限。固件仲裁器和运动执行器接入后的软件回归可离线完成；真实运动开放仍以对应版本在该机构上的端到端记录为据。
