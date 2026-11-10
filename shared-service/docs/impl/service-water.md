# 单加水服务受理

[服务动作驱动](<../../src/application/service-task-drivers.ts>)已接入单加水计划，遵守[单加水受理规格](<../spec/service-water.md>)。装配方显式提供 single_water 和 water_factory 后，服务复用完整加水驱动。[正式运行会话](<runtime-water-service.md>)已显式装配 single_water。

## 纯前提检查

WaterServiceTaskDriver 构造固定受理候选及父节点身份，再调用 prepareWaterBatchCommit。可信余液不足时，驱动以当前库存调用 prepareWaterIntakeCommit。检查只构造候选，受理前保持任务、设备和库存原值。

[ServiceApplication](<../../src/application/service-application.ts>)将生命周期错误映射为有限 API 错误码。未配置能力时返回 UNSUPPORTED_ACTION，缺少工厂或未知内容时返回前提错误。默认能力保留全等待和单 UV。

## 原子启动及后台执行

[生命周期草稿](<../../src/application/tasks/water-lifecycle-draft.ts>)将 accepted 空进度任务的启动并入首次批次提交。候选同时保存 running、开始时间及 source/lift 或 target/lift。intake_required 只返回选择，原实体保持 accepted。

[完整驱动上下文](<../../src/application/tasks/water-context.ts>)允许 accepted 空进度入口。首次准备刷盘后，驱动继续使用已发布任务版本。写入器及重放从原 accepted 实体重算同一候选。

受理记录刷盘后，工厂接收应用串行提交端口和固定快照，创建[完整加水驱动](<water-driver.md>)。请求绑定受理版本 1、动作及父节点。重复请求返回原受理结果，工厂只启动一次。

父完成发布终态后释放实验名额。后台失败保留名额和原受理结果，任务查询的 execution_blocked 保存失败码。预留和未知影响仍由原执行器及存储策略管理。

## 验证入口与运行边界

[服务加水测试](<../../tests/application/service-water.test.ts>)使用独立模拟 Pico Worker，初始化已确认的设备与液路。测试不预建任务，服务从受理记录开始驱动加水。

关键路径覆盖空针筒与可信余液、首次启动原子发布、全部实体重放、请求去重及跨用途名额。受理刷盘前验证工厂未启动、无设备派发。默认能力、缺失工厂和未知内容在登记前拒绝。

故障测试覆盖首次准备和设备结算同步失败，以及后台阻塞后的名额保留。开始时间和阶段继续以已发布记录为准。

第二轮关键验证共 7 个文件、58 项测试通过，其中单加水受理 8 项。回归覆盖原服务应用、完整加水、生命周期提交、取液准备提交及真实 HTTP/CLI 和文件 UV 路径。

正式运行会话已通过[液路准备](<runtime-water-service.md>)取得空针筒依据，再显式装配单加水工厂。默认 ServiceApplication 的能力范围保持全等待和单 UV。
