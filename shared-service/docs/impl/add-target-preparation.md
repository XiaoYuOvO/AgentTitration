# 添加首次目标批次准备

[目标准备上下文](<../../src/application/tasks/add-target-context.ts>)按[目标准备规格](<../spec/add-target-preparation.md>)承接 Aspirate/done。准备只替换任务，生成 Target/lift，并预留已吸入本批脉冲的目标预算。[目标管定位](<add-target-position.md>)承接 Target/lift，实际排液随后接入。

## 当前前提与候选

[取液抬针上下文](<../../src/application/actions/add-intake-lift.ts>)通过 createDone 捕获已完成抬针的当前批次。原 create 继续限定 LiftAfter。共用来源上下文复核来源、完整确认量及唯一预算。药品内容按精确有理数核对。

AddTargetContext 在本次决策中检查同步、空闲和运动许可。Z 须在参考有效且停止已确认的安全高度 0。针筒须具有可信参考、位置、能力和停止依据。完整依赖须匹配，返回行程须覆盖原本批脉冲。固定目标管通过原位置解析器取得布局深度。

[纯准备候选](<../../src/application/tasks/add-target-preparation.ts>)使用新目标节点。原取液节点和父节点均不能复用。目标传输方向改为 Dispense，确认量清零，选量保持原 batch_steps。父阶段改为 Target，node_index 增加 1。

候选只修改唯一预算的 reserved_steps。used_steps 和累计已送量保持原值。任务的存储版本、task_version 和 progress_seq 各增加 1。完整任务通过 Schema 后深复制冻结。

## 契约和提交

[添加生命周期契约](<../../../contracts/src/add-lifecycle-commit.ts>)为 PrepareTarget 定义具体草稿及记录。payload 保存设备版本、父子节点及本次时间，changes 恰好替换一个已有任务。目标分支不接收库存版本字段。

[草稿入口](<../../src/application/tasks/add-lifecycle-draft.ts>)固定任务、动作及操作关联，并清理原生关联字段。原取液准备继续使用原具体 Schema。模拟业务联合使用完整 AddLifecycleCommitSchema 和 AddLifecycleRecordSchema。

[运行校验分派](<../../src/infrastructure/persistence/add-lifecycle-validation.ts>)使用完整静态操作表。取液与目标准备由具体类分别编译，草稿和记录复用同一分派。生成入口输出两个具体变体及生命周期联合。

[私存匹配器](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)按操作选择具体匹配类。目标匹配器先读取当前任务和设备，再核对设备预期版本。原纯候选重算全部预算、进度和依赖，完整草稿须与提交同值。

## 发布、重放与恢复

同步前查询保留 Aspirate/done 和零目标预算占用。刷盘成功后只发布 Target/lift 任务及本批预算预留。设备、库存和针筒内容保持原值，也不新增设备发送。

同内容重试返回原回执，排队的其他旧候选拒绝。同步失败保留此前已发布值，并阻塞后续普通提交。原重放入口使用相同业务校验，合法哈希不能使伪造预算或依赖生效。

正式恢复中断原任务，已发布的目标预算占用保留。尚未提交的旧准备不能推进恢复后的任务。已提交准备使用新的提交 UUID 重投时同样拒绝。

## 验证入口

[候选测试](<../../tests/application/add-target-preparation.test.ts>)承接真实取液及抬针候选。测试核对目标节点、完整批次量、预算及版本增量。副本隔离先确认输入修改成功，再核对候选保持原值。正负方向均复核返回行程。

[持久化测试](<../../tests/persistence/add-target-commit.test.ts>)通过[独立 Worker 夹具](<../../tests/fixtures/add-target.ts>)完成清洗、来源准备、定位、切阀、取液和抬针。测试核对准备阶段零发送、设备和库存原值，以及完整重放和同内容重试。

故障测试覆盖同步前旧值、旧候选排队及同步失败。阶段、目标、预算、来源依赖和设备版本伪造在私存及合法哈希重放中拒绝。恢复用例分别验证未提交旧准备和已发布预算保留。闭合变体拒绝库存字段及原生关联。

第 2 轮通过 6 个文件、48 项测试，其中新增 12 项。回归覆盖来源准备提交、取液后抬针及加水生命周期。类型检查、构建及 115 份 Schema 生成通过。lint 为 0 条错误、103 条复杂度警告。新增 ready 函数复杂度为 11，超过警告阈值 10。
