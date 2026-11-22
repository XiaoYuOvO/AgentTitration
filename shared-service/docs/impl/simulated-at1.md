# 模拟 Pico 与 AT1 字节传输

模拟范围和资源条件见[模拟 Pico 规格](<../spec/simulated-device.md>)。服务公开 `device_mode=simulated` 和 `hardware_verified=false`。软件对端使用正式 AT1 传输格式，与主机共享[设备发送器](<../../src/infrastructure/device/at1-device-port.ts>)。

## 独立字节对端

[模拟字节传输](<../../src/infrastructure/simulation/simulated-byte-transport.ts>)使用进程内 Worker 接通主机发送器。[模拟 Worker](<../../src/infrastructure/simulation/simulated-pico-worker.ts>)按批送入 AT1 字节，以单调时钟推进期限和运动。写入回执确认 Worker 已消费本批输入，AT1 登记与终态随后各自传回。需要测量串口行为时，[虚拟串口适配器](<../../src/infrastructure/device/virtual-serial-transport.ts>)使用 Windows 虚拟对接端口传输同类 AT1 字节。

[SimulatedPico](<../../src/infrastructure/simulation/simulated-pico.ts>)解码并校验通信状态和连续编号。SYNC 撤销运动许可并返回当前状态，PING 更新保活期限。登记普通请求时先发 A，再由固定处理器表执行或拒绝。仍保留的重复编号按内容判定，匹配时重发登记和已保存的终态，编号冲突与跳号触发失步。普通执行槽和停止请求各有身份。SYNC 和 STATE SYSTEM 共用普通执行槽、最近终态及控制请求的状态字段，按各自协议顺序组帧。SYNC 在撤销许可、刷新心跳和更新版本后读取这些字段。

## 能力与有限运动

[模拟能力页](<../../src/infrastructure/simulation/simulated-capabilities.ts>)统一提供 CAPS、行程和速度范围。STATE 返回系统、平台及资源快照，REF 更新模拟人工参考。模拟 Z 轴的 CAPS 页报告专用回零能力。HOME Z 在 IDLE 且已取得运动许可时更新逻辑零位、参考、平台版本和 Z 资源版本，后续 STATE Z 返回独立的板端计数。有限运动使用独立的[模拟执行单元](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)推进完成时间和截止点，结果报文保留请求位移、已发送位移和可确认计数。

- MXY 检查平台版本与 Z 安全高度。MZ 和 RMOVE 分别检查 Z 与 RACK 的参考、资源版本及行程。
- VALVE 使用微秒脉宽和结算时间。注射泵 PMOVE 检查阀已设置且版本匹配，水泵与 UV 使用各自的边界。
- 清洗的 PAR 支持注射泵与水泵两个成员。两者通过检查后才占用普通执行槽。在同一组内分别记录成员计数和效果，按组结算成功或超时。

## 停止与原始事实

ABORT 关联原单泵 PMOVE，核对目标后保存确认执行脉冲。原段已完整结束时复用保留的结构化终态。HALT 关联活动目标或无活动目标，协调 B1、B2 的停止确认；同目标 HALT 可升级在途 ABORT。停止确认和执行计数分别报告，原目标终态可为 UNKNOWN。RESULT 按编号返回保留的原终态或控制结果。

[JournalDevicePolicy](<../../src/infrastructure/device/journal-device-policy.ts>)把发送意图、登记和设备观测交给权威写入器。模拟终态随后由应用提交投影到设备与业务状态。存储故障时留存有界的未持久化证据供诊断。设备测试与虚拟串口验证通过独立字节对端完成，模拟反馈用于软件验证。
