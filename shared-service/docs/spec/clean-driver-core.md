# 清洗连续驱动共用核心

## 范围与装配

CleanDriver 共用前、后置及独立清洗的阶段循环。[前置驱动](<pre-clean-driver.md>)、[后置驱动](<post-clean-driver.md>)、[独立驱动](<standalone-clean-driver.md>)与[滴加后置驱动](<dropwise-post-clean-driver.md>)通过具体 CleanDriverScope 装配，已有公开入口保持原行为。

共用核心放在 application/tasks/clean-driver*.ts。执行契约使用 CleanDriverStatus、CleanDriverCode 和有限失败联合。请求、范围、执行器与阶段服务按 CleanDriverAction（ActionType.Add | ActionType.Clean | ActionType.Dropwise）关联类型，默认 ActionType.Add。具体入口保留各自动作类型和原返回字段。

CleanDriverScope 定义 initial、read、executors 和固定阶段表。受控上下文提供固定定义、当前任务、当前设备、保留动作判别的未完成父进度和共用清洗视图，并提供位置决策与查询资格。固定定义由各范围复核，实时实体每步读回。

原具体执行器在驱动构造时固定装配。共用执行器视图只要求实际调用的方法，不要求继承相同基类。各范围保持自己的领域门禁。

## 阶段与领域归属

createCleanStages 构造覆盖全部 11 个 CleanStage 的静态处理器表。初始定位、取液阀、取液、原期限等待、排液阀、双泵和 Done 处理器共用。

LiftAfter 处理器由范围固定传入。前置使用原位置处理器。后置与独立范围各用具体子类，非末次交给所属循环提交，末次复用位置处理器。库存读取和循环草稿保留在所属模块。

位置决策表覆盖命令、纯推进及暂停。仅 DeviceNotReady、最近定位关联有效且原查询上下文允许时查询。已分类的资格错误返回不允许查询，其他异常阻塞。

定位成功后保存最近位置关联。阀、取液及双泵清空关联。边界暂停时，同一驱动实例保存当前关联，恢复后用原关联支持下一次位置查询。Done 返回当前任务及末次安全抬针关联，父阶段交接由调用方提交。

## 会话、版本与失败

核心构造时复制快照引用，执行时复制请求。单实例拒绝忙碌调用。初始身份、阶段及任务版本失配返回 Rejected；运行期间失配阻塞。

每步成功后，核心核对任务存储版本、task_version 和设备存储版本增量。运动、阀及泵的预留和结算使两个实体各增加 2。查询各增加 1。纯推进、到期等待和循环交接仅使任务增加 1。受[清洗控制](<service-clean.md#后台执行与完成>)约束的设备单元，已受理的暂停和恢复各增加一次任务版本。原执行器负责库存第三实体。新驱动只接受原始入口阶段。同一实例可从已结算的边界阶段继续。

未到原期限时返回 Waiting，携带当前任务、原期限和剩余毫秒数。该返回保持零写入和零发送。到期调用使用当前任务版本，从 Settle 继续。

同一实例跨等待保留固定定义、存储代次及通信代次。继续调用和每个阶段均检查普通授权及原通信代次。跨代次变化阻塞。核心保留原子执行器错误，阻塞后返回 DriverBlocked。

后置与独立循环提交在所属范围核对当前库存和刷盘回执。共用服务提供本次存储代次，回执代次须一致。核心随后检查普通授权、通信代次及发布版本。

## 验证

前置主流程采用独立 Worker。后置原 13 项连续驱动测试回归，核对提取前后的循环、等待和故障行为一致。

运行 `npm run typecheck`、`npm run generate`、`npm run lint`。关键测试使用：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/pre-clean-driver.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

关键验证最多 3 轮。方案与代码分别提交，用户既有变更和旧运行数据保留。
