# M3 实机联调验收

按[交付验收与依赖](../spec/implementation-plan.md)分项判定。当前已验证的组合为 Windows 共享服务、RP2040 Pico、MicroPython 1.24.1 和 at-diag.1。该组合支持裸板诊断。

| 验收范围 | 当前结论与证据 |
|---|---|
| 设备身份与串口独占 | 已通过。按 Windows 设备实例 ID 匹配串口，已实测服务与维护工具双向争用、第二个串口句柄被拒绝，以及服务退出后释放占用。[共享服务实测](../../shared-service/docs/impl/runtime-service.md#裸板诊断服务) |
| 查询传输与失步恢复 | 已通过所测查询场景。实板覆盖查询登记、重复请求、CRC 错误、跳号、同号冲突和保活超时。软复位与硬复位后，旧会话请求均收到 NEED_SYNC，新同步从编号 0 建立基准。[复位与通信同步](../../firmware/docs/impl/README.md#复位与通信同步) |
| USB 物理断开与重连 | 已通过。同一服务实例在拔出后清空通信证据，插回后按设备实例 ID 重连，取得新通信代次和编号 1 的保活结果。[裸板诊断服务](../../shared-service/docs/impl/runtime-service.md#裸板诊断服务) |
| 文件回退与诊断启动 | 已通过。恢复后逐字节核对原始 8 个文件；启动验收使用重新部署的诊断固件。旧程序的整机启动行为仍待现场核对。[固件部署与正常启动](../../firmware/docs/impl/README.md#部署与正常启动) |
| B1、B2 停止反馈 | 待实机验收。裸板两路 UART 的状态查询均收到 0 字节。需逐板关联停止请求、原始应答与设备实际停止的独立观察，核对停机状态及其时间。[控制板 UART 采样](../../firmware/docs/impl/README.md#控制板-uart-采样) |
| 执行计量与真实运动 | 待实机验收。裸板计数查询均收到 0 字节，实际计数未知。需在具体通道核对运动前后计数、方向和范围，并用独立测量核对位移或液量，再按资源开放能力。[控制板接口](../../firmware/docs/spec/peripheral-hardware.md#接收格式与可查询信息)、[泵标定](../../firmware/docs/spec/pump-speed-calibration.md) |
