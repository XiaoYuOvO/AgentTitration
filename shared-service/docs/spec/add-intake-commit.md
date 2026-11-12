# 添加首次来源取液准备的提交与重放

## 范围

本功能将[首次来源准备候选](<add-intake-preparation.md>)接入模拟写入器及重放。当前添加已运行至 Source，传输子进度为空。入口按[多批次规则](<add-multiple-batches.md>)准备当前批次，来源定位及实际取液复用原发送链，正式服务准入保持已装配的计划子集。

## 闭合契约

contracts/add-lifecycle-commit.ts 定义 AddLifecycleOperation。PrepareIntake 的业务值为 prepare_intake，PrepareTarget 承接[首次目标批次准备](<add-target-preparation.md>)，FinishBatch 承接[首次批次收尾](<add-batch-finish.md>)。事件类型为 add_lifecycle_committed。取液草稿及记录分别采用 AddIntakeCommitSchema 和 AddIntakeRecordSchema。模拟业务联合使用完整生命周期联合，各运行校验通过静态操作表选择具体变体。

correlation 固定 task_id、action_id 和 operation_id。可保留客户端追踪字段，去除 unit_id、communication_generation、pico_request_id 及 member_index。input_event_ids 和 settlement_keys 均为空，changes 恰好包含一个已有任务替换。

payload 是闭合对象，包含 operation、action_result=null、device_id、expected_device_version、inventory_id、expected_inventory_version、parent_node_id、transfer_node_id 和 now_ms。所有实体预期版本为正整数，两个节点使用 UUID。

记录 payload 按原规则合并提交身份及实体变化。提交 Schema、事件校验器、Codec 和重放均只接收已装配操作；不新增设备事实或特定事件身份规则。

## 应用草稿

prepareAddIntakeCommit 接收当前任务、设备、库存及提交身份。父节点须匹配当前父进度，传输节点交给原 prepareAddIntake 校验。入口调用原纯候选，固定任务及动作关联，装配闭合提交并深复制冻结。

草稿只使用原纯候选的任务变化、设备与库存版本。预算、库存、设备及液路保持原值，生成草稿不会发布实体。

## 私存重算与同步发布

静态操作匹配表为 PrepareIntake 装配具体匹配类。匹配器从私存取得原任务、指定设备及库存，先核对设备和库存存储版本。随后使用私存全部库存及原节点和时间重算草稿，完整替换、来源依赖、选量及预算须同值。

错误父节点、被篡改的任务量或来源依赖、不同设备或库存版本均拒绝，不追加记录或发布实体。两个旧准备候选排队时，只有首个可生效。相同提交重试返回原回执，不重复增加版本。

写入与同步沿用原队列。同步前查询仍看到旧 Source 进度，同步成功后只发布任务。同步失败保留旧实体并关闭后续普通提交。输入与 readTask、readDevice、readInventory 的副本不能改变私存依据。

## 重放与恢复

新增事件通过原 BusinessCommitState.prepare 重建状态。合法哈希不能使伪造选量、预算、库存依赖或预期版本生效。失败记录之后的边界保持原值。

正式恢复继续中断原运行任务并失效物理依据，库存和零预算占用保留原值。恢复后不得用旧取液准备草稿推进。已有加水、定位、清洗及 UV 记录保持原格式。

## 代码与验证

契约位于 contracts/src/add-lifecycle-commit.ts，应用草稿位于 application/tasks/add-lifecycle-draft.ts，私存匹配位于 infrastructure/persistence/business-add-lifecycle-matching.ts。Schema 生成新增提交及记录入口。所有事件和操作使用原生枚举及静态完整处理器表。

关键验证覆盖两条 Source 入口的完整提交、版本增量和同内容重试。独立模拟 Pico Worker 完成清洗链后交接 Source，再提交准备候选并完整重放。设备、库存及预算保持原值，不新增设备发送。

故障验证覆盖同步门控、同步失败、旧候选排队、版本不符和副本隔离。选量、预算、来源及版本篡改在实时写入和合法哈希重放中均须拒绝。正式恢复后旧候选同样拒绝。

运行 npm run typecheck、npm run generate 和 npm run lint。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
