# 添加首次目标管定位

[目标定位上下文](<../../src/application/actions/add-target-position.ts>)按[目标定位规格](<../spec/add-target-position.md>)承接 Target/lift。定位依次推进 move、lower 和 valve，父阶段保持 Target。[目标排液阀](<add-dispense-valve.md>)及[目标排液泵](<add-dispense-pump.md>)承接实际排液。[连续排液驱动](<add-dispense-driver.md>)串联定位至安全抬针。

## 本批内容与预算

[共用目标上下文](<../../src/application/actions/add-target-context.ts>)复制并冻结当前任务和设备。固定定义复核当前批次、药品来源和标定。目标位置须匹配固定 target_tube，唯一预算的 reserved_steps 须等于本批量。used_steps 等于累计已送量，定位期间保持原值。AddTargetPositionContext 浅继承共用上下文，只接受 Lift、Move 和 Lower，提供原定位决策。

未知液路或针筒状态返回锁定暂停。针筒版本、参考、能力和阀版本缺失时先返回未就绪。随后比较完整依赖、停止状态及精确内容。药品来源和体积须匹配本批，等价分数按有理数比较。

决策复用 nextTransferPosition。目标管深度来自固定布局，运动模式、许可、三轴参考和行程由原定位核心检查。完整业务依赖使用 intakeDependencyVersions，保留取液结算后的药品库存依据。

## 两实体与零位移

[目标定位预留](<../../src/application/tasks/add-target-position-transition.ts>)复用原完整定位单元。预留设置父、传输子进度和 inflight_unit，参与轴退为未知候选。原任务和设备作为结算基值保存在专用上下文。

完整成功终态与派发身份核对后，原投影更新设备。结算清空在途，并刷新完整目标依赖。选量、确认量、目标预算和药品库存保持原值，针筒内容及液路元数据保持原值。

[零位移推进](<../../src/application/tasks/add-target-position-advance.ts>)只接受 Advance 决策。已确认停止时只替换任务，停止未知时仍执行原零步运动。两条成功路径均可建立查询锚点。

## 查询与发送

[目标查询上下文](<../../src/application/tasks/add-target-position-query.ts>)使用固定阶段选择器。Lift 和 Lower 查询缺少的 Z 版本，Move 查询缺少的平台版本。查询复核相同药品内容、预算及设备依赖，只刷新设备和任务依赖。

[完整定位工厂](<../../src/application/tasks/position-reservation.ts>)在 Target 装配专用预留、纯进度和查询类。原私存匹配器、查询匹配及重放均使用同一工厂。

[目标定位执行器](<../../src/application/tasks/add-target-position-executor.ts>)和[查询执行器](<../../src/application/tasks/add-target-position-query-executor.ts>)浅继承原核心。专用范围核对当前任务版本、Target、动作身份及目标传输节点。来源定位范围保持 Source。

预留刷盘后发送原运动单元，原登记和终态持久化后才发布成功结算。同步失败或 UNKNOWN 保留原预留及药品内容。正式恢复中断目标定位，并保留预算占用。原成功结算不能推进恢复后的任务。

## 验证入口

[候选测试](<../../tests/application/add-target-position.test.ts>)覆盖三个定位阶段和布局深度。测试核对完整依赖、预算、药品内容及副本原值。零位移和 MZ0 分别验证。错误预算、来源或目标阻止构造；错误内容和旧依赖暂停；未知针筒锁定。

[发送及持久化测试](<../../tests/application/add-target-position-executor.test.ts>)通过[独立 Worker 夹具](<../../tests/fixtures/add-target-position.ts>)串联清洗、取液、抬针和目标准备。平台及 Z 查询补齐版本后完成目标下针，完整重放核对药品内容和目标预算。

故障测试覆盖同步前零发送、预留及结算同步失败、UNKNOWN 和正式恢复。运动两阶段伪造父阶段或来源依赖时，私存及合法哈希重放均拒绝。零位移推进和真实查询另验证预算及来源依赖篡改拒绝。重放使用当时保存的日志前缀，在本次设备发送结束后执行。当前任务版本下重用旧查询锚点仍被拒绝。

第 3 轮通过 6 个文件、53 项测试，其中新增 16 项。回归覆盖原来源定位、加水定位发送及目标准备提交。类型检查、构建及 115 份 Schema 生成通过。lint 为 0 条错误、106 条复杂度警告。新增状态、批次和前提校验函数的复杂度分别为 16、13 和 18，超过警告阈值 10。
