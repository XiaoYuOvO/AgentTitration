# 添加后置清洗的循环交接

[循环交接候选](<../../src/application/tasks/post-clean-cycle.ts>)按[循环交接规格](<../spec/liquid-path-and-cleaning.md>)承接双泵后的 LiftAfter。尚有下一次循环时，仅更新任务至 IntakeValve，保留废液位和下针深度。全部循环完成后，原抬针入口返回安全高度并进入清洗 Done。父添加保持 PostClean 和未完成。

## 当前上下文与来源

[PostCleanContext](<../../src/application/actions/post-clean-position.ts>)复核固定次数内的循环下标。原 create 继续限定第 1 次和药品来源。createIntake 为后续阀及取液准备固定清洗液来源，取液后的等待、排液阀和双泵使用各自专用入口。

[后续取液泵](<../../src/application/tasks/clean-intake-pump-context.ts>)读取当前清洗液库存后，再比较本次完整依赖，拒绝旧库存版本。清洗液在取液成功时扣除，WATER 仍仅在双泵成功时计新增用量。

[后置循环上下文](<../../src/application/tasks/post-clean-cycle-context.ts>)先捕获非末次 LiftAfter，再通过[共用现场检查](<clean-cycle-core.md>)复核完整双泵依赖、已知空针筒、两泵位置及停止依据。XYZ 保持在后置废液位，清洗液库存须匹配来源、批次和捕获版本。

交接将完整双泵依据转换为下一取液阶段的清洗液依赖，保留原库存版本。WATER 位置保持累积值，下一双泵阶段重新读取 WATER 资源及库存。

## 原子单任务提交

[生命周期契约](<../../../contracts/src/add-lifecycle-commit.ts>)增加 ContinuePostClean 及闭合提交、记录 Schema。操作保存设备与清洗液库存版本、原父节点及清洗节点，沿用 AddLifecycleCommitted 事件。

候选只增加循环下标、父节点序号、任务版本和进度序号，阶段改为 IntakeValve。总次数、清洗节点、已送量和预算保持原值。设备、库存及液路保持原值，交接发送次数为 0。

[私存匹配器](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)通过完整静态表选择循环分支，并从当前实体重算整个候选。[业务校验](<../../src/infrastructure/persistence/business-commit-validation.ts>)与[日志编码](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)共用生命周期校验工厂，完整重放使用同一私存匹配。

原双泵仍发布 LiftAfter，单元、三个事实和成功结算语义保持原值。循环交接使用新增生命周期记录，原三种生命周期记录保持原值。

## 最后一次与失败

[后置抬针上下文](<../../src/application/actions/post-clean-lift-after.ts>)只允许下标加 1 等于总次数时抬针。前置循环采用同一末次判断，具体交接见[前置多循环](<pre-clean-cycle.md>)。后置 Done 交给[父动作收尾](<add-completion.md>)。

[后置连续驱动](<post-clean-driver.md>)在非末次 LiftAfter 提交循环交接。循环提交同步前保持原发布值。同步失败保留 LiftAfter、原库存及预算。正式恢复中断任务，旧候选拒绝。后续液路沿用原发送门禁、预留及恢复规则。

## 验证入口

[候选测试](<../../tests/application/post-clean-cycle.test.ts>)核对共用及独立来源、清洗液依赖、旧库存拒绝、非末次和末次入口互斥。原药品来源继续只用于第 1 次取液。

[连续执行与持久化测试](<../../tests/application/post-clean-cycle-persistence.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/post-clean-cycle.ts>)运行共用来源 2 次、独立来源 3 次。次数和配置在初始化前固定，循环期间使用原 PING 续期。

各次交接为零发送，设备和库存保持原值。重复液路期间不新增 XY 或 Z 运动，末次只抬针 1 次。测试核对精确库存、两泵累积位置、已用预算及完整重放。

循环下标、总次数、预算、来源版本、下一阶段和库存版本的篡改分别经私存及合法哈希重放拒绝。同步门禁、同步失败和恢复后旧候选拒绝另有覆盖。

第 2 轮关键验证通过 11 个文件、86 项测试，其中新增循环交接测试 11 项。类型检查、构建及 117 份 Schema 生成通过。lint 为 0 条错误、114 条复杂度警告。
