# 滴加启动与检查提交

## 目标与边界

滴加首次检查通过单任务提交保存开始时间、来源或目标阶段选择以及暂停原因。候选沿用[滴加首次检查](<dropwise-inspection.md>)，整动作量化与均衡分份保持原值。本模块负责应用候选、闭合业务事件、私存与完整重放，由[完整滴加驱动](<dropwise-driver.md>)调用；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 输入与原子启动

prepareDropwiseInspectionCommit 接收当前 task、device、now_ms，以及 commit_id、operation_id、parent_node_id、pause_id、correlation。身份使用 UUID。以 ValidatedTaskDefinition 固定定义并复核 current，保留原计划、配置与动作身份。

入口任务为 Accepted 或 Running，暂停、在途及 finished_at 为空，无取消意图。Accepted 位于首动作，started_at 和 progress 为空；Running 已有 started_at，progress 为空或等于当前父节点的完整初始 Inspect。当前动作预算、标定、总脉冲和首份前提复用 DropwiseInspectionContext。创建、更新、开始与本次时间有序，所有版本递增须可精确表示。

候选内部建立 Running/Inspect 后调用 inspectDropwise。Accepted 的开始和检查合为一次提交；Running 保留 started_at，支持后续动作的空进度交接。运行状态和进度不符时抛 DropwiseInspectionError。

## 发布与暂停

Advance 保存 Source 或 Target 结果。Pause 保存 Inspect，状态改为 Paused，pause_id 来自调用方。暂停原因与 locked 沿用纯决策：

| 原因 | 锁定 | 允许操作 |
|---|---|---|
| DeviceUnknown | true | Cancel、Reconcile |
| PreconditionFailed、SourceUnavailable | false | Resume、Cancel |

required_items 为空，reconciliation_id 为空，后续操作遵守[任务生命周期](<task-lifecycle.md>)。提交将任务存储 version、task_version 各增加 1；progress 变化时 progress_seq 增加 1，否则保持原值。updated_at 使用本次时间。动作下标、预算、设备及库存保持原值。

## 契约与重算

contracts/src/dropwise-lifecycle-commit.ts 中的 DropwiseLifecycleOperation.Inspect 序列化值为 inspect，使用 DropwiseLifecycleCommitted（dropwise_lifecycle_committed）事件。DropwiseInspectionCommitSchema 与 DropwiseInspectionRecordSchema 均闭合，采用单任务替换结构；payload 包含操作、空 action_result、设备身份及预期存储版本、父节点、暂停身份及 now_ms。input_event_ids 与 settlement_keys 为空。生命周期联合及后续来源准备变体见[来源准备提交](<dropwise-intake-commit.md>)。

correlation 绑定当前任务、动作及 operation_id，移除 unit_id、communication_generation、pico_request_id 和 member_index。原生事实与库存字段不属于该契约。

静态具体校验器接入业务提交与日志编码，具体业务重放处理器复用原公共提交流程。私存匹配器读取当前任务和设备，先核对设备存储版本，再用原入口重建候选并逐值比较；任务存储版本由原 CAS 核对。重放采用相同匹配，合法哈希仍须通过业务重算。生成脚本导出提交与记录 Schema，并同步公共业务联合类型。

同步前保持原任务可见，成功后一次发布；相同 commit_id 与内容返回原回执。旧候选换新身份仍须复核当前实体。同步失败保留旧任务并冻结后续写入。正式恢复后的 Interrupted 任务拒绝旧检查候选。

## 结构与验证

候选放在 application/tasks/dropwise-inspection-commit.ts；私存重算放在 infrastructure/persistence/business-dropwise-inspection-matching.ts，契约及静态装配只增加本操作。沿用现有 TypeScript 枚举、具体变体、私有受控上下文和冻结规则，无新增依赖。

应用测试与 fixtures 覆盖 Accepted 原子开始、Running 后续动作保留原开始时间、空/可信同来源余液的阶段选择，以及普通和锁定暂停。持久化关键测试覆盖零发送、完整重放、重复回执、同步前原状态可见、排队旧候选拒绝、同步失败冻结、预算/份状态/暂停及旧设备版本篡改在私存和合法哈希重放中拒绝，以及正式恢复后的旧候选。

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/dropwise-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

回归原滴加纯检查、添加检查提交与模拟重放主要路径。先单独提交方案再编码；本功能关键验证从第 1 轮计数，最多 3 轮。保留用户改动与运行数据。
