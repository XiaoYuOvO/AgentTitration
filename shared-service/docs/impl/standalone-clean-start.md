# 独立清洗 Accepted 原子启动

[纯启动函数](<../../src/application/tasks/standalone-clean-start.ts>)按[启动规格](<../spec/liquid-path-and-cleaning.md>)为首动作 Accepted 空进度建立内存 Running/Inspect 候选。[原首次位置推进](<../../src/application/tasks/standalone-clean-position-advance.ts>)随后复用 Inspect 决策，在同一次单任务提交保存 Running、开始时间和 Lift，设备、库存与预算保持原值。

## 候选和发布

固定定义先通过 ValidatedTaskDefinition.current 核对。Accepted 限定首个 Clean，空进度、开始和完成时间，无暂停、取消及在途。父节点为请求 UUID，时间有效；进度固定 Standalone、Inspect、首次循环和未完成，次数、废液位及初始依赖来自固定动作和当前设备。

候选保持所有任务版本。首次推进增加任务存储版本、task_version、progress_seq 和 node_index 各 1，开始时间及更新时间取本次提交时间。同步前仍为 Accepted 空进度；同步失败保留原值，位置执行器阻塞，驱动停止后续发送。

## 调用与私存重建

[位置执行器](<../../src/application/tasks/position-executor.ts>)的 advance 将请求节点传给 parent_node_id。[独立身份范围](<../../src/application/tasks/position-executor-scope.ts>)允许 Accepted 的正确首动作和当前版本，查询继续要求已有合格进度。Accepted 在工厂中选择初始定位；直接运动继续由原上下文前提拒绝。

[独立驱动上下文](<../../src/application/tasks/standalone-clean-driver-context.ts>)使用同一内存候选决策，首次推进后读取已发布 Lift。固定定义、原期限、版本增量与代次检查继续由原驱动维护。

[私存匹配器](<../../src/infrastructure/persistence/business-position-advance-matching.ts>)从替换进度读取父节点，以当前私存任务设备、原时间和关联重新构造全部草稿。重放复用相同检查；合法哈希下的开始时间、循环、节点下标及依赖篡改仍被拒绝。原 Running 推进忽略初始化字段。

## 验证入口

[Accepted 启动测试](<../../tests/application/standalone-clean-start.test.ts>)从正式 TaskAccepted 空进度开始，使用实际 AT1 与独立模拟 Pico 完成两次液路、原期限等待、末次抬针及调用方父收尾，并核对完整实体重放。

关键路径包括：

- 首次记录为单任务位置推进，开始时间与 Lift 同时发布。
- 同步前保持 Accepted 且零发送，成功后继续；失败时原值保留并阻塞。
- 旧任务版本、错误动作和非法父节点在写入前拒绝，Accepted 直接运动及查询拒绝。
- 篡改私存和合法哈希重放拒绝，同内容重试和旧候选遵守原回执规则。

[共用运行夹具](<../../tests/fixtures/water-position-runtime.ts>)通过可选 accepted_only 使用已有正式受理保存入口，默认仍构造原 Running 进度。[单 Clean 服务受理](<service-clean.md>)已装配纯预检、连续驱动与父收尾；[正式运行时](<runtime-clean-service.md>)已提供该能力。
