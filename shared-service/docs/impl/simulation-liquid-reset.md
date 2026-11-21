# 模拟会话液路重置声明

[声明构造器](<../../src/application/device/prepare-simulation-liquid-reset.ts>)已接入显式空针筒声明，遵守[液路重置规格](<../spec/state-projection-commits.md>)。声明使用 simulation_declared 依据，hardware_verified 保持 false。

## 候选与证据

构造器复制并冻结输入，再检查本次设备和占用前提。设备要求模拟模式、同步代次和运动许可有效。针筒要求已知 MANUAL 参考、零位置及停止状态。阀版本及输出须已知，设备、任务和库存占用须满足规格。

候选将针筒内容设为精确 0 纳升。来源、批次和旧清洗跳过依据清空。声明事件 UUID 同时作为内容证据和实际日志 event_id。

设备实体、主机设备状态及液路版本各加 1。全部运动资源和库存保持原值。原未知内容候选由本次模拟初始条件替换。

## 私存复核与刷盘

[私存匹配器](<../../src/infrastructure/persistence/business-simulation-liquid-matching.ts>)读取已有设备、全部库存及未结束任务，重算完整草稿。[业务提交状态](<../../src/infrastructure/persistence/business-commit-state.ts>)按设备与通信代次保存重置索引。

写入器出队时重新检查私存。同步成功后，设备替换和代次索引一起发布。同步失败沿用存储冻结规则，设备和库存保留旧值。

[记录校验器](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)核对声明事件、服务实例及通信代次。新提交须通过每代次一次的门禁。同内容 commit_id 的重试与重放沿用[持久化幂等规则](<../spec/persistence-and-recovery.md>)，保留原索引。

## 重放与恢复

[重放处理器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)通过同一业务校验重建设备和代次索引。状态 fork 深复制索引，恢复交接使用该副本。

正式恢复将空针筒依据退为未知候选。候选保留原精确体积及 simulation_declared 依据。已有任务和库存的占用仍由恢复规则管理。

## 验证与装配边界

[声明测试](<../../tests/persistence/simulation-liquid-reset.test.ts>)共 11 项，覆盖以下路径：

- 精确空内容、实际事件身份、原资源与库存保留。
- 同步前不可见、同步失败、同内容去重及同代次拒绝。
- 排队受理任务后拒绝旧候选，私存拒绝省略的任务和库存占用。
- 设备内容、版本、依据及关联篡改，以及合法哈希的新提交重复重置。
- 完整重放、fork 索引隔离和正式恢复交接。

关键验证覆盖 7 个文件、66 项测试。新增排队用例后，第 2 轮声明测试通过。其余 6 个文件沿用第 1 轮结果，覆盖原业务提交、设备恢复、完整加水、单加水受理及文件 UV 执行。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、90 条复杂度警告。

[正式运行会话](<runtime-water-service.md>)在平台、针筒和阀准备后提交声明，再开放单加水。真实 CLI 重启路径核对新通信代次再次声明及库存累计扣减。
