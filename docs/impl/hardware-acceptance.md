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
| B1、B2 停止反馈 | 待实机验收。裸板两路 UART 的状态查询均收到 0 字节。需逐板关联停止请求、原始应答与设备实际停止的独立观察，核对停机状态及其时间。[控制板 UART 采样](../../firmware/docs/impl/README.md#控制板-uart-采样) |
| 执行计量与真实运动 | 待实机验收。裸板计数查询均收到 0 字节，实际计数未知。需在具体通道核对运动前后计数、方向和范围，并用独立测量核对位移或液量，再按资源开放能力。[控制板接口](../../firmware/docs/spec/peripheral-hardware.md#接收格式与可查询信息)、[泵标定](../../firmware/docs/spec/pump-speed-calibration.md) |

## 集中联调基线

当前裸板诊断包和维护工具对应提交 `12957263c9dd`。现场先用同一诊断包进行只读采样，再按资源核对控制板反馈、停止时刻和实际执行量。[裸板通信实测](../../firmware/docs/impl/README.md#复位与通信同步)

| 本机固定文件（仓库根目录下） | SHA-256 |
|---|---|
| `artifacts/m3-firmware/at-diag.1-12957263c9dd.zip` | `f427216d8d95964470b4af7532d5b3980dd3f532f7d4ef6619c23524078db720` |
| `artifacts/m3-backups/pico-20261123T171022Z-412e0e6a393347e3a1731884e5c1b7e5.zip` | `67ac2d0b1cc33cb6299cf967c6e5392f312737b0f1831b81d69fee6d80c34b68` |

此备份属于已验收的 COM9 裸板。更换 Pico 时按实例重新备份。现场准备两块控制板及各自电源、匹配实测电平的串口接口、连接图、限位与停止手段。测量需要能关联报文和机械停止时刻的串口采集与位移记录，以及量具、秤或量液器具。

## 现场顺序与采集

1. 记录每块板的铭牌、版本、通信地址、波特率、TTL 或 RS485 接口与实际接线。四轴手册列出轴 0 至 3；本次 Pico 原始备份的 main.py 第 489 至 491 行向 UART1 的轴 4 发送 UV 泵命令。先追踪该泵的驱动和接线。核实各轴行程或位置模式、细分、限位和急停失去保持力的影响，尤其是 Z 轴承托。[控制板协议和映射](../../firmware/docs/spec/peripheral-hardware.md)
2. 确认机构静止，退出占用串口的共享服务。运行 `python firmware/tools/pico.py list` 取得端口与实例。在仓库根目录的 PowerShell 中，按下面示例指定本次现场实际值。逐板采集 status、counter、fault、limits 及已接轴的 axis-counter，分别保存 JSON。核对回包的地址、轴序、校验、结束符和原始时间；出现无应答、短写、截断或与手册冲突时，记录该项待查。

   ```powershell
   $deviceArgs = @('--port', '<枚举端口>', '--instance-id', '<枚举实例 ID>')
   $boardArgs = @('--controller', 'B1', '--address', '<已核地址>', '--baud-rate', '<已核波特率>')
   python firmware/tools/pico.py board-query @deviceArgs @boardArgs --query status
   python firmware/tools/pico.py board-query @deviceArgs @boardArgs --query axis-counter --axis 0
   ```

3. 操作者确认机械范围、承托及独立停止手段后，在已确认的单板测试台上用匹配的控制端做有限行程与停止实验。同一时刻只有一个发送端；使用旁路采集同时记录发令、回包及独立测量时间。board-query 只作静态采样，其两秒观察窗口不适合测停止延迟。命令被受理、板报告暂停或急停、机构实际停止分别记录。按下表逐资源归档。

   | 资源 | 必须带回的独立证据 |
   |---|---|
   | B1 双 X、Y、Z | 逐轴确认方向、限位、电机脉冲与实测位移。双 X 两侧分别观察，Z 记录失去保持力后的位移。 |
   | B2 注射泵、水泵 | 逐路记录方向、运动前后计数、实际出口；用量具或称量与已知液体密度核对体积。 |
   | B2 相机滑台、试管架 | 对应轴号、位置或角度、可用范围及实际停止时刻。 |
   | UV 泵 | 先确认控制器、轴号和出口，再按泵通道核对计量。 |
   | GPIO2 舵机阀 | 确认供电、PWM 与实际阀位的关系，独立观察通路及到位时间。 |

4. 在确认停止并完成在途结算后安排整机恢复。若现场组合改变了已验证的 USB 路径，在此窗口复测拔插与重连。恢复诊断启动运行 `python firmware/tools/pico.py verify-device @deviceArgs --package <本次固件包> --reset`。核对首次 SYNC、系统状态、12 个能力页以及整机的物理参考。原始记录与器具、板版本和通道对应后，再确定可开放的资源、行程与停止期限。
