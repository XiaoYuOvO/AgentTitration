# 添加启动与检查提交

## 目标与范围

添加检查通过单任务提交保存启动时间、阶段选择或暂停原因。提交复用[添加检查决策](<add-inspection.md>)，为完整添加驱动提供正式入口。当前服务准入仍由已装配的驱动决定。

## 输入与受控边界

prepareAddInspectionCommit 接收当前任务、设备及 now_ms。调用方提供 commit_id、operation_id、parent_node_id、clean_node_id、pause_id 和 correlation。身份均为 UUID；清洗节点区别于父节点。纯检查不分配身份。

固定定义通过 ValidatedTaskDefinition 建立。入口检查以下前提：

- 当前动作为添加，任务为 Accepted 或 Running，暂停及在途为空。
- 取消意图为 false，finished_at 为空，全部预算预留为 0。
- 当前动作预算唯一匹配固定请求量及针筒标定，已用量为 0。
- Accepted 位于首动作，started_at 及进度均为空。
- Running 已有 started_at，进度为空或等于当前父节点的初始 Inspect 进度。
- 创建、更新、开始及本次时间顺序有效；递增后的版本可精确表示。

Accepted 的启动与本次检查合并为一次提交。Running 保留原 started_at。候选先在内部建立 Running/Inspect，再调用原 inspectAdd；固定计划与配置保持原值。

## 结果与暂停

Advance 保存原 Source 或 PreClean 结果。Pause 保存初始 Inspect 进度，任务转为 Paused，pause_id 使用调用方身份。暂停原因及 locked 沿用纯决策：

| 条件 | 暂停原因 | 锁定 | 允许操作 |
|---|---|---|---|
| 已知非空 | PreconditionFailed | false | Resume、Cancel |
| 来源不可用 | SourceUnavailable | false | Resume、Cancel |
| 废液位不可用 | PreconditionFailed | false | Resume、Cancel |
| 余量未知或存在未决影响 | DeviceUnknown | true | Cancel、Reconcile |

暂停不新建物理核对案例。required_items 为空，reconciliation_id 为空，原设备未知状态及未决影响保持原值。锁定状态禁止普通恢复，后续处置遵守[任务生命周期](<task-lifecycle.md>)。

每次提交将存储 version 和 task_version 增加 1。progress 变化时 progress_seq 增加 1，否则保持原值。updated_at 使用本次时间。动作下标、预算、库存及设备均保持原值。

## 闭合契约与重算

AddLifecycleOperation 增加 Inspect，序列化值为 inspect。AddInspectionCommit 和 AddInspectionRecord 使用原 add_lifecycle_committed 事件。payload 保存操作、空 action_result、设备身份及预期版本、3 个节点或暂停身份和本次时间。changes 仅包含一个任务替换，input_event_ids 与 settlement_keys 为空。

correlation 绑定任务、当前动作及本次 operation_id。原生单元、通信代次、Pico 编号和成员下标从输入关联中移除。

业务提交校验器及日志校验器按完整静态操作表装配具体 Inspect 校验器。私存匹配器取得当前任务与设备，先检查设备存储版本，再重建完整候选并逐值比较。任务存储版本由原 CAS 核对。重放使用相同重算规则；合法哈希不能替代业务匹配。

同步前原任务保持可见。同步成功后一次发布任务。重复 commit_id 及相同内容返回原回执；旧候选换新身份仍须匹配当前实体。同步失败保留旧任务并冻结后续写入。正式恢复后的 Interrupted 任务拒绝旧检查候选。

## 代码与验证

契约放在 contracts/src/add-lifecycle-commit.ts。候选入口放在 shared-service/src/application/tasks/add-inspection-commit.ts。私存复用 business-add-lifecycle-matching.ts，Schema 装配及生成同步加入新变体。

应用测试覆盖首次启动、后续动作、阶段选择和暂停。持久化测试覆盖零发送、同步前可见性、排队旧候选、同步失败、业务篡改拒绝及恢复后的旧候选。成功跳过清洗后继续提交原首次取液准备，并核对完整重放。

运行 `npm run typecheck`、`npm run generate`、`npm run lint`。Vitest 按文件运行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。关键验证最多 3 轮，方案与代码分开提交。
