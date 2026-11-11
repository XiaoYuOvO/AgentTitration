# 首次完整添加驱动

## 范围与入口

AddDriver 串联首次完整批次的添加。入口为 Accepted 的空进度、Running 的空进度或初始 Inspect。原检查提交决定跳过清洗、前置清洗或暂停。正次数后置清洗沿用全部原循环。

本轮沿用取液、排液及父收尾的首次批次约束。Source 选量必须等于动作总量。选量不足时，在发布取液准备前返回 MultipleBatchesRequired 并阻塞。任务保留 Source，药品取液发送数为 0。多批次及正式服务装配随后接入。

驱动构造依赖沿用原设备执行器并增加 next_id。请求绑定当前任务版本、添加动作身份、动作下标和父节点。返回 Succeeded、Waiting、Paused、Rejected 或 Blocked。

## 固定定义与会话

AddDriverContext 从 ValidatedTaskDefinition 取得当前固定任务。当前设备经结构检查后复制。领域候选按需使用当前库存。父进度须对应原动作、下标及父节点，未完成且无在途、暂停或取消。

初始只接受空进度、Inspect，或 PreClean/PostClean 中的 Settle。Accepted 的开始条件和预算沿用[检查提交](<add-inspection-commit.md>)。Running 空进度可承接前一动作完成后的交接。

Waiting 返回原期限、剩余毫秒数及当前任务。调用方用当前任务版本到期继续。同一实例跨等待保存固定定义、原请求身份、存储代次及通信代次。新实例也可从当前持久化 Settle 继续，原领域上下文仍检查任务和设备前提。

单实例拒绝忙碌调用。构造时复制快照引用，执行时复制请求。初始版本、身份或入口阶段失配返回 Rejected。运行期间失配或跨代次变化使实例阻塞。

## 父阶段静态分派

全部 AddStage 使用完整静态处理器表和具体类。阶段表在模块装配时固定。

| 阶段 | 行为 |
|---|---|
| Inspect | 提交原 prepareAddInspectionCommit；暂停时返回已刷盘 Paused |
| PreClean | 调用原 PreCleanDriver；Done 后通过原 CleanPositionExecutor.advance 发布 Source |
| Source | 构造原首次取液准备并核对全量；刷盘后调用 AddIntakeDriver |
| Aspirate | 通过原 prepareAddTargetCommit 发布 Target |
| Target | 调用原 AddDispenseDriver，完成定位至安全抬针 |
| Dispense | 核对已送满，通过原批次收尾发布 PostClean |
| PostClean | 按需调用原 PostCleanDriver，随后提交 completeAddTaskCommit |
| Done | 拒绝重复执行；完成结果由原父完成提交返回 |

清洗返回 Waiting 时立即结束本次调用。父推进只更新任务，药品和后置清洗继续使用各自原执行器。子驱动失败保留原错误和预留，不继续派发下一阶段。

## 发布、完成及故障

每个阶段前检查普通存储授权及通信代次。生命周期候选刷盘后，驱动核对回执代次及当前任务、设备与候选替换逐值相同。当前固定任务及原父身份在读回时继续检查。

子驱动成功或等待后，当前任务须逐值等于返回任务。成功必须推进任务存储版本，子驱动继续负责内部每步版本、设备和库存结算。父推进另核对任务两个版本加 1、设备保持原值。

检查返回 Paused 时，预算及物理状态保持原值，暂停原因及权限沿用原候选。返回后解除忙碌。UNKNOWN 和未刷盘成功结算保留原预留并使驱动阻塞，后续调用返回 DriverBlocked。

父完成返回原刷盘回执和当前任务。末动作使任务 Succeeded；后续动作存在时保留 Running 并交接下标。本驱动只执行请求绑定的当前添加动作。

## 文件与验收

执行契约、上下文、服务装配、阶段表及驱动放在 application/tasks/add-execution.ts、add-driver-context.ts、add-driver-runtime.ts、add-driver-stages.ts 和 add-driver.ts。原领域候选及单元保持原值。

独立 Worker 主流程覆盖跳过前清洗与零后清洗、前清洗与 2 次后清洗，以及后续动作交接。核对预算、药品库存、清洗库存、空针筒和完整任务、设备、库存重放。

长流程夹具每 500 ms 发送原 PING，维持模拟器的 3000 ms 心跳期限。检查原期限提前调用时，先暂停心跳并等待在途 PING 结束，再断言零新增日志和零发送。夹具关闭时清除计时器并等待在途心跳。PING 失败记录登记票据、通信状态及存储授权。

关键测试覆盖以下行为：

- 检查保存普通暂停或锁定暂停。
- 节点、任务版本或多批次失配阻止后续执行。
- 同步前保持原发布值，忙碌调用拒绝。
- 生命周期写入失败或 UNKNOWN 取液阻断排液。
- 跨等待存储或通信代次变化使实例阻塞。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 `--pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`，Node 堆上限为 8 GiB。方案与代码分别提交。

本功能已执行 3 轮关键验证。经用户明确批准，补充 PING 诊断及周期心跳后可执行第 4 轮。该授权仅覆盖本功能的这一轮额外验证。
