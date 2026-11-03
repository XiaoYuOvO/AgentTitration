# 模拟阀控制与原始事实

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)通过固定处理器表接入 VALVE 和 STATE VALVE。行为遵守[阀控制规格](<../spec/simulated-valve.md>)。阀输出供后续针筒液路执行使用，独立服务当前仍开放等待与单 UV。

## 执行与状态

ValveHandler 在登记后复核普通槽和运动许可，再检查阀版本与输出范围。受理时写出 PWM 输出并增加阀版本，创建[阀执行单元](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)。普通槽保存具体单元，活动操作来自单元自身。

调度直接调用单元的 finish。泵单元保存 PMOVE 参数并计算原计数与超时结果。阀单元保存 VALVE 参数，等待 settle_ms 后才返回终态。阀完成时再次增加资源版本，并保存实际稳定时长。全局调度更新状态版本与 last_terminal_id。

STATE VALVE 在稳定等待期间报告新输出和 busy=true。完成后报告 busy=false。位置与计数保持未知，ref_kind 为 NONE。VALVE 成功终态的依据为 OUTPUT，STATE 查询的依据为 SW。查询和 PING 沿用原发送路径。

SYNC 或心跳失效会撤销运动许可。在途阀单元继续原稳定等待，完成后进入 HOLD。重复请求从原编号缓存重放 A 和 R，输出与版本保持原值。

[能力表](<../../src/infrastructure/simulation/simulated-capabilities.ts>)的阀页报告 US、已验证控制支持与 500 至 2500 µs 输出范围。其余字段遵守[能力规格](<../spec/simulated-capabilities.md>)。

## 保存与重读

[M1 观测契约](<../../../contracts/src/device-observation.ts>)接收关联完整的 VALVE 终态。[运行命令](<../../src/infrastructure/runtime/runtime-device-commands.ts>)复用唯一发送器和设备事实策略，分别保存意图、登记与观测。原始阀事实保存后，液路与库存保留原值。

[针筒 PMOVE](<simulated-syringe.md>)复核当前阀版本与输出。[管理阀投影](<valve-state-commit.md>)已提交输出依据，针筒液量仍由后续动作结算。原有 UV 状态提交和结算继续使用已刷盘依据。

## 验证入口

[字节测试](<../../tests/simulation/simulated-pico.test.ts>)覆盖：

- 登记后写出输出，稳定等待后返回成功。
- STATE 和 PING 在等待期间可用，普通槽互斥。
- 未就绪、旧版本和范围拒绝保持原输出版本。
- 重复请求重放，零稳定时间由下一次调度完成。
- SYNC 和心跳失效后，原等待完成并进入 HOLD。

[恢复集成测试](<../../tests/device/device-state-recovery.windows.test.ts>)使用真实文件 Worker 与模拟 Pico，保存阀终态和资源状态。测试从活动日志读回两类事实，再验证完整发布链、原设备状态和初始日志字节。[UV 执行器](<../../tests/device/uv-task-executor.windows.test.ts>)与[普通结果解析](<../../tests/device/ordinary-results.test.ts>)继续回归。

上述 4 个文件共 54 项测试通过。类型检查、构建与 83 份公共 Schema 生成通过。lint 为 0 条错误、51 条复杂度警告。
