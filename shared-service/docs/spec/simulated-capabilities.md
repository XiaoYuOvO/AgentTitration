# 模拟设备能力查询

## 范围

模拟 Pico 通过 CAPS 返回本次连接的能力描述。查询复用唯一发送器、连续编号和先登记后终态的规则。能力事实刷盘后，可通过[设备状态提交](<device-state-commit.md>)更新对应泵能力。

能力查询不建立停止、参考、运动许可或实机能力依据。[独立 UV 服务](<runtime-uv-service.md>)分别准备这些依据，存在恢复阻塞时保留软件等待分支。

## 能力页

CAPS 按[AT1 能力资源顺序](<../../../docs/spec/at1-engineering.md#资源与数字>)提供 12 页，每页 1 项。page 从 0 开始，next_page 指向下一页，末页为 -1。无效页登记后返回 BAD_ARGUMENT。查询不改变业务版本、许可或活动运动。

WATER 与 UV 报告已验证的模拟 PMOVE 能力。unit 为 STEP，can_move、can_report_executed_steps、ref_required 和 verified 为 true。can_home、can_abort 和 can_halt 为 false。位置范围为 -1000000000 至 1000000000 步，max_delta 为 1000000 步，速度范围为 1 至 10000 raw。

[针筒能力页](<simulated-syringe.md#模型与能力>)报告有限 PMOVE 与 0 至 200000 步位置范围。[Z 能力页](<simulated-z.md#能力与事实>)报告有限 MZ 与独立行程。[阀能力页](<simulated-valve.md#模型与能力>)报告 US 输出范围。[双泵组合能力](<simulated-pump-parallel.md#能力与保存>)提供 PAR_SYRINGE_WATER 的已验证模拟描述。[XY 与平台能力](<simulated-xy.md#查询能力与事实>)报告定位及对应轴边界。其余 3 项的能力位和 verified 为 false，unit 为 NONE，数值边界为未知。模拟能力表为固定数据，查询不动态注册处理器。

## 事实契约

M1DeviceObservationSchema 增加 CAPS 非拒绝终态，保留全部能力字段。拒绝终态沿用原分支。页与资源、单位、能力位及未知数值使用现有 AT1 类型和边界。

DeviceStateObservationSchema 接收成功泵、三轴、平台及阀 CAPS 终态。kind=terminal、operation=CAPS 和具体载荷保持关联。状态提交只更新一个已有设备，input_event_ids 只含该终态事件。payload 的 resource 使用结果资源。泵与平台按 STEP 字段投影，遵守[三泵能力](<pump-state-commit.md#能力契约>)与[平台能力](<platform-state-commit.md#能力与兼容>)。阀按 US 输出字段投影，遵守[阀能力状态投影](<valve-capability-commit.md>)。

发送意图的 CAPS page 必须等于返回 page。实例、通信代次、查询身份和日志顺序继续由私存事实匹配。STATE 与 CAPS 的来源匹配由具体投影类提供，按观测种类使用固定处理器表。

## 泵能力投影

[三泵投影](<pump-state-commit.md#能力契约>)共用成功、页链与数值校验。verified=true 保存对应泵的 can_move，verified=false 将旧能力退为候选。依据为 board_reported，引用本次日志事件。

该布尔值表示能力支持。实际运动仍检查本次参考与资源条件。其他能力、资源位置、停止、通信版本和液路保持原值。模拟 verified 不能改变 hardware_verified=false。

## 原子提交与验证

能力投影沿用原设备状态提交、刷盘发布和重放。未刷盘、页不匹配或旧实例事实不能成为当前依据。同步失败保留原状态。

关键验证覆盖 12 页及未支持资源、分页结束、查询不改变状态和运动期间查询。状态验证覆盖已验证能力、未验证失效、页匹配、原子性及整链重放。真实文件 Worker 与模拟 Pico 验证恢复后查询 UV 能力并提交。原 STATE、UV 和设备日志路径继续回归。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。方案与代码分开提交。
