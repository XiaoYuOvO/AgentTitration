# 模拟阀控制与原始事实

## 目标与范围

模拟 Pico 接入 VALVE、STATE VALVE 和阀能力页，为针筒取排液提供版本依据。行为遵守[原语字段](<../../../docs/spec/pico-protocol.md#结果字段>)和[操作门禁](<../../../docs/spec/at1-control.md#操作允许矩阵>)。

阀控制保存原始事实，并为[针筒 PMOVE](<simulated-syringe.md>)提供输出版本。液路、阀物理依据和动作进度由后续业务提交投影。独立服务继续支持等待和单 UV。

## 控制与状态

VALVE 使用 pulse_width_us、settle_ms、valve_version。先登记并发送 A，再检查普通槽、运动许可、IDLE、阀版本与数值范围。已有普通单元或停止事务时返回 BUSY；未就绪返回 NOT_ARMED；版本不符返回 VERSION_MISMATCH。拒绝不改变输出、版本或许可。

输出范围为 500 至 2500 µs，settle_ms 为 0 至 60000 ms。阀版本初始为 1，输出初始未知。接受前为开始和完成各保留一次版本增量。版本耗尽时拒绝。

接受时写出 PWM 输出并增加阀版本，进入 RUNNING，建立一个普通执行单元。finish_at 为受理时刻加 settle_ms。查询和保活继续，普通槽互斥。稳定等待完成前不生成成功终态。settle_ms=0 也由下一次调度完成。

完成时增加阀版本与全局状态版本，更新 last_terminal_id。许可仍有效时回到 IDLE；通信失步或 SYNC 撤销许可后完成则进入 HOLD。结果为 OK、NONE、F、OUTPUT，载荷保存当前 valve_version、applied_us 与实际 settle_elapsed_ms。重复编号重放原 A 和 R，输出与版本不重复变化。

STATE VALVE 使用单资源状态：resource_version 对应阀版本，ref_kind=NONE，估计位置与板计数未知，board_source=UNKNOWN。output_us 报告已写出的输出。busy 表示阀稳定等待尚未完成，age_ms 从输出或完成状态最近更新时间计算。STATE SYSTEM 与 SYNC 的活动操作为 VALVE，活动数量为 1。

无活动 HALT 继续要求普通槽为空，阀执行期间返回 TARGET_MISMATCH。停止完成不复位既有 PWM 输出。运行中定向 HALT 按后续停止片段接入。

## 模型与能力

普通单元使用浅抽象基类和具体泵、阀单元。具体类保留单个 NativeOperation 与对应命令参数，负责 busy 判断和终态。原生处理器静态表在受理时创建具体单元，调度直接调用已创建单元的行为。泵超时、计数与原期限保持原规则。

[普通单元及其最小上下文](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)独立于协议循环。PicoContext 继续负责登记、全局状态、编号缓存与调度。

CAPS 第 9 页报告 VALVE：unit=US，verified 和 can_move 为 true。min_position=500、max_position=2500，其余数值边界未知。can_home、can_abort、can_halt、can_report_executed_steps、ref_required 为 false。UV 能力投影范围保持原值。

## 事实与持久化

M1DeviceObservationSchema 增加 VALVE 终态，载荷为 valve_version、可空 applied_us 与 settle_elapsed_ms。STATE VALVE 沿用现有资源观测。正式解析器、唯一发送器和 JournalDevicePolicy 保存关联完整的意图、登记与观测。

原始事实保存后，可显式提交[管理阀输出投影](<valve-state-commit.md>)。投影更新输出与版本，针筒内容保留原依据。完整发布链重读验证事实与状态，初始日志保留原字节。

## 验证与交付

字节用例覆盖：

- 先 A 后 R，以及稳定等待期间查询。
- 许可与版本拒绝、普通槽互斥。
- 重复重放与失步后原等待继续。

CAPS 验证同步更新阀页。真实文件 Worker 与模拟 Pico 验证阀终态和状态事实进入恢复日志，再验证完整发布链。

代码入口为[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)与[M1 观测契约](<../../../contracts/src/device-observation.ts>)。验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件执行：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/simulation/simulated-pico.test.ts --pool=forks --maxWorkers=1
```

设备恢复与原 UV 执行路径继续回归。

方案与代码分开提交，每个功能最多 3 轮关键验证。测试仅使用内存和新临时运行目录。
