# 启动检查原子提交与重放

## 范围与提交结构

本模块把[启动纯检查](<startup-inspection.md>)接入 Accepted 原子开始、就绪完成/交接及暂停。只替换任务，设备、液路、库存及预算原值保持。原生使能、可靠回零、ARM及服务驱动仍由后续增量接入，正式服务维持[七类装配](<runtime-dropwise-service.md>)。

新增 StartupLifecycleOperation.Inspect=inspect 和 JournalEventType.StartupLifecycleCommitted=startup_lifecycle_committed。独立闭合 StartupInspectionCommit/Record 包含：

- task_id、action_id、operation_id 为必需关联字段；移除原生 unit、通信代次、Pico请求号及成员字段。
- payload 保存 operation、device_id、expected_device_version、parent_node_id、pause_id、now_ms 及可空 action_result。
- input_event_ids、settlement_keys 为空，changes 仅一个 Task 替换，expected_version 为正整数。
- 非空 action_result 固定为 Start 的完成进度，evidence_ids 为空。本步骤复用当前持久设备依据，没有新增设备执行或物理完成事件。

Schema 位于 contracts/src/startup-lifecycle-commit.ts。接入模拟业务类型、Journal业务事件、独立Schema生成、具体提交验证器、具体日志验证器及重放表；本地任务模式保持未支持语义。

## 原子开始与结果

prepareStartupInspectionCommit(input,identity)输入使用task、device、now_ms，身份包含commit_id、operation_id、parent_node_id、pause_id、correlation。与[ARM任务候选](<startup-arm-transition.md>)共用StartupTaskContext，捕获固定定义及首Start，全部预算已用及预留为0；时间不早于更新时间，并保持created_at、started_at、updated_at的合法顺序。

Accepted 必须为空进度、首下标0且尚未开始。Running 必须已有开始时间，进度为空或与原 initialStartupProgress 逐值相等。两者均要求无暂停、取消、在途及完成时间。准备只在候选中建立 Running 和规范Inspect，再调用原 inspectStartup；发布前原任务保持原值。

Ready 时保存 ActionResult 及 Done：若 Start 为末动作，任务 Succeeded、完成时间为本次时间并保留 Done；有后续动作则任务 Running、action_index=1、progress=null，ActionResult 保留已完成的启动进度。开始时间沿旧值或本次时间。

普通 DeviceNotReady 保存 Paused、locked=false、Resume/Cancel；设备未决影响保存 DeviceUnknown、locked=true、Cancel/Reconcile。两者保留规范Inspect，required_items为空、reconciliation_id为空。本入口不执行暂停恢复。

任务存储版本及 task_version 各增加1，动作下标或进度变化时 progress_seq 增加1。任务实体与原预算保持固定定义约束，最终候选经闭合Schema校验并冻结。提交身份或前提不满足沿原 StartupInspectionError.InvalidInput 拒绝。

## 私存重算与回执

新增 business-startup-inspection-matching：从当前私存读取原任务和指定设备，要求设备当前存储版本等于 expected_device_version，使用相同输入与身份调用原候选函数，并逐值比较完整草稿。范围包括状态、时间、动作身份、资源集合/下标、依赖、暂停权限、完成结果和预算原值。

在 BusinessCommitState 的原领域门禁中接入该匹配器。刷盘后才发布单任务替换，同内容幂等重试返回原回执；新身份旧草稿不重放执行。重放先使用具体记录Schema，再经同一当前私存重算；合法结构和合法哈希不代替领域匹配。Interrupted及非受控阶段不能通过重建身份继续启动。

## 文件与验证

先单独提交本规格及导航，再修改公共类型与生成器、业务验证/日志Codec/重放/私存领域门禁，新增应用候选与匹配器。测试新增 startup-inspection-commit 纯候选、持久化测试及纯内存日志夹具，复用已有初始化、受理、冻结/同步及合法哈希重放工具；不伪装成真实设备执行。

关键测试覆盖：Accepted 单Start完成、多动作交接、Running规范检查复用、普通/锁定暂停及规范时间；同步前原值、刷盘发布/幂等与完整重放；同步失败冻结保留原任务；任务阶段/资源与依赖/完成结果/暂停权限/设备版本及预算篡改在私存与合法哈希重放拒绝；Interrupted拒绝。只覆盖主流程及主要数据安全规则。

运行 npm run typecheck、npm run generate、npm run lint；定向回归原启动纯检查、滴加检查持久化及模拟日志重放。逐文件使用：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/startup-inspection-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

关键验证首次计入，最多3轮；第三轮仍失败则暂停协商。保留用户改动及旧运行数据，M1-G2全部验收后立即暂停人工审查。
