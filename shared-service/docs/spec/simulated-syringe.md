# 模拟针筒运动与原始事实

## 范围与依赖

模拟 Pico 接入 PMOVE SYRINGE，为取排液动作提供有限运动。针筒运动依赖[阀输出](<simulated-valve.md>)、人工参考和运动许可。原语字段遵守[AT1 线协议](<../../../docs/spec/pico-protocol.md#操作与参数>)，依赖规则遵守[固件资源门禁](<../../../firmware/docs/spec/pico-firmware.md>)。

本片接入原始运动事实。液量、来源和库存由后续[液路业务提交](<liquid-path-state.md>)更新，独立服务继续开放等待与单 UV。

## 受理与执行

PMOVE SYRINGE 先登记并发送 A，再复核普通槽和运动许可。参考必须为 MANUAL，估计位置已知，pump_version 匹配当前资源版本。

针筒的 valve_version 必须匹配当前阀版本，且阀输出已知。旧版本或 0 返回 VERSION_MISMATCH；版本匹配但输出未知返回 INVALID_STATE。普通槽互斥保证阀稳定等待结束后才允许针筒运动。

针筒位置范围为 0 至 200000 步，单段绝对位移不超过 200000 步。速度为 1 至 10000 raw，timeout_ms 为 1 至 60000 ms。REF 与运动共用位置范围。运动前同时检查终点和累计计数边界。拒绝保持位置、计数和资源版本。

WATER 与 UV 的 valve_version 继续为 0，非 0 返回 BAD_ARGUMENT。两类泵保留原范围与原执行行为。

接受针筒运动后，复用现有泵执行单元。开始和完成各增加一次泵版本。完成按带符号位移更新位置和软件计数。终态保留 requested_steps、sent_steps 和 board_delta，依据为 SW。0 步终态为 effect=N，非 0 完整运动为 F。取排液的业务方向由固定资源配置与动作确定。

查询与 PING 在运动期间可用。重复编号重放原记录，累计位移不重复执行。超时沿用 UNKNOWN、参考失效和 FAULT；SYNC 或心跳失效撤销运动许可后，原运动按原期限推进。

## 模型与能力

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)在泵处理器中使用冻结的完整泵门禁表。具体类分别处理 SYRINGE、WATER 和 UV 的阀依赖。公共运动检查继续由 PMOVE 处理器负责。

[能力表](<../../src/infrastructure/simulation/simulated-capabilities.ts>)提供完整数值的只读泵范围。REF 与 PMOVE 从同一范围读取位置与位移限制，CAPS 从同一定义返回边界。

CAPS 第 4 页报告已验证的 SYRINGE STEP 能力。can_move、can_report_executed_steps、ref_required 和 verified 为 true。位置为 0 至 200000 步，max_delta 为 200000 步，速度为 1 至 10000 raw。can_home、can_abort 和 can_halt 为 false。

## 保存与验证

针筒运动沿用已有 M1 PMOVE 观测，STATE SYRINGE 沿用资源状态观测。发送意图保存泵与阀版本，终态按原实例和请求关联。原始事实保存不直接更新液路实体。

关键验证覆盖：

- 参考、阀输出和当前版本满足时，两个方向运动均完整完成。
- 运动期间查询与保活，重复请求不累计执行。
- 阀输出未知、版本失配，以及行程拒绝保留原状态。
- 切换阀输出后，旧阀版本拒绝，新版本可运动。
- WATER 与 UV 保持独立阀参数语义。

真实文件 Worker 与模拟 Pico 验证参考、阀切换和两个方向运动。活动日志必须保留意图、终态与资源状态；完整发布链重读通过，初始日志保留原字节。原 UV 执行器继续回归。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件执行 Vitest forks、单 Worker 和 8 GiB 堆上限。每轮验证计数，最多 3 轮。方案先单独提交，再修改代码。
