# 独立清洗连续驱动

## 范围与结构

StandaloneCleanDriver 通过独立 CleanDriverScope 复用[清洗共用核心](<clean-driver-core.md>)，连续执行独立清洗的首次定位、全部液路循环和末次抬针，返回未完成 Done 及末次位置关联。调用方再提交[父动作收尾](<standalone-clean-completion.md>)。正式服务受理另行装配。

共用核心的请求、范围、执行器和阶段服务按 CleanDriverAction（ActionType.Add | ActionType.Clean）关联类型，默认 ActionType.Add，保留前后置入口。上下文的父进度保留具体动作及 completed=false 判别，clean 提供共用循环视图。具体执行器在构造时固定装配，完整 CleanStage 表保持静态。

新增代码位于 application/tasks/standalone-clean-driver*.ts，测试位于 tests/application/standalone-clean-driver.test.ts。沿用原生枚举、具体处理器及受控上下文，例如 `StandaloneCleanDriver extends CleanDriver<ActionType.Clean>`。

## 上下文、阶段与交接

初始调用接受[Accepted 原子启动](<standalone-clean-start.md>)，或已有 Inspect、Settle 进度，复核请求任务版本、独立父动作及节点身份。Accepted 在内存中提供 Inspect 候选，由原首次纯推进同时发布开始时间与 Lift。固定定义以 ValidatedTaskDefinition 捕获，并在等待续用和每步读回时复核。StandaloneCleanContext 核对运行状态、次数、废液位、空暂停取消及在途；具体阶段继续采用既有执行器前提。

独立上下文按静态阶段表提供位置决策。Inspect、Lift、Waste、Lower 使用 StandaloneCleanPositionContext；末次 LiftAfter 使用 StandaloneCleanLiftAfterContext。位置查询仅限原资格成立、最近位置关联有效且 DeviceNotReady；资格校验使用 StandaloneCleanPositionQueryContext。Done 复核 StandaloneCleanCompletionContext 的物理前提与完整依赖后返回。

LiftAfter 的非末次处理器读取本次清洗液库存并调用 prepareStandaloneCleanCycle；核对 Durable 或同提交 AlreadyCommitted 回执及本次存储代次后返回任务 +1、设备 +0，并清空位置关联。末次复用原位置处理器。其他液路阶段固定装配独立取液阀、取液泵、等待、排液阀与双泵执行器，继续使用原预留、结算和事实检查。

## 等待、版本和失败

共用核心核对每步任务与设备版本增量、普通授权、存储代次和通信代次。原期限到达前返回 Waiting，新实例可从已发布 Settle 继续原等待。手动边界暂停后，同一实例带当前任务版本从 Aspirate、ParallelDispense 或 LiftAfter 继续，并保留固定定义及原代次。

初始版本或身份失配返回 Rejected。循环提交未刷盘返回 CycleNotDurable；运行中失败或代次变化阻塞后续阶段。单实例忙碌调用返回 DriverBusy，请求在调用边界复制。UNKNOWN 和持久化故障保留原执行器语义，阻塞后再次调用返回 DriverBlocked。

驱动成功保持 Clean/completed=false 的 Done，不改库存、液路完成动作或任务终态。调用方以当前任务设备提交父收尾，分别验证末动作成功和下一动作交接。

## 验证与交付

采用实际 AT1 和独立模拟 Pico，从 Inspect 连续完成两次清洗。共享与独立来源均验证精确库存、原预算、空针筒、安全高度、原期限及完整重放；检查首次定位、两次双泵和零发送父收尾。等待前后重复调用应保持原期限和原状态，新实例从 Settle 可继续。

关键负例覆盖初始版本与节点失配、忙碌调用、存储或通信代次变化、非末次循环刷盘失败、双泵 UNKNOWN 后停止。回归前、后置驱动及独立收尾。仅补主要路径与实际问题回归。

按顺序运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/standalone-clean-driver.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

遵守[项目约定](<../../../AGENTS.md>)，先单独提交方案再编码，保留用户改动及旧运行数据。关键验证从第 1 轮计数，最多 3 轮；通过后继续服务接入。
