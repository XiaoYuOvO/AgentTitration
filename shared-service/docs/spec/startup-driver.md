# 启动ARM与检查父驱动

## 本轮范围

StartupDriver串联[ARM端口执行](<startup-arm-executor.md>)与[Inspect原子提交](<startup-inspection-commit.md>)，覆盖已有可信准备的复用及Unarmed设备建立运动许可后的再次检查。成功表示首Start完成，任务可能结束或交接后续动作；暂停保存原规范Inspect及原权限。

当前模拟配置与CAPS均声明home=false，缺参考时保持暂停，不创建人工参考。[单Start正式受理](<service-start.md>)复用当前已准备会话及本父驱动。任务级使能、可靠回零及完整混合StartAction按后续增量接入；本父驱动不作为任意未准备设备的完整启动验收声明。

## 文件、类型与边界

新增application/tasks/startup-driver-execution.ts、startup-driver-context.ts、startup-driver.ts和同名测试/夹具，依赖现有TypeScript、TypeBox、Vitest、原端口和日志，无新增依赖或公共Schema修改。状态类按职责实现，不修改其他父驱动。

StartupDriverStatus为Succeeded、Paused、Rejected、Blocked，业务值为小写snake_case。StartupDriverCode为DriverBusy、DriverBlocked、InvalidState、StateChanged、ExecutionFailed、InspectionNotDurable、StorageUnavailable、StorageEpochChanged、CommunicationGenerationChanged；failure联合还保留原StartupArmRejectedCode/BlockedCode及StartupInspectionErrorCode。StartupDriverError保存有限code。

请求为原StartupArmExecutionRequest的task_id、expected_task_version、identity:ActionIdentity<ActionType.Start>及correlation。选项复用StartupArmExecutorOptions并增加next_id。结果以status判别：成功或暂停带持久任务与回执，拒绝仅DriverBusy/InvalidState，阻塞带有限failure。status返回active/blocked/code/stage；入口async execute(request: StartupDriverRequest): Promise<StartupDriverResult>串行运行，阻塞实例不继续推进。

## 受控上下文与会话

StartupDriverContext.read(options,request,fixed?)读回任务和设备，核对设备结构与实体身份；复用StartupTaskContext捕获固定首Start、Accepted/Running、规范Inspect、零预算占用及时间。请求首动作身份和下标必须相符，初始化还要求当前task_version等于expected_task_version。上下文拥有冻结任务、设备、固定定义及时间。

needsArm只在Synced、本次通信代次和协议版本有效、mode=Unarmed、armed可信false且无未决设备影响时成立；这是选择既有准备分支的状态条件，原ARM执行器仍完整复核实时前提。其他情况进入Inspect，由原检查决定完成或普通/锁定暂停。ARM本身不要求全部资源已有参考，各资源条件由后续检查按原契约复核。

初始授权须为Normal，保存storage_epoch及设备通信代次，代次允许null供未同步设备保存普通暂停；端口当前代次必须逐值相同。后续异步边界复核原epoch与端口及私存代次，变化阻塞，不对旧会话重新绑定。

## 推进与刷盘

1. 复制请求，捕获初始上下文并核对任务版本。非法输入返回Rejected，忙碌请求不改当前推进。其他可归类异常保留有限原码，未知异常为ExecutionFailed。
2. needsArm成立时分配ARM节点、unit、operation及两个不同commit UUID，按当前任务版本调用原StartupArmExecutor。返回非Succeeded即阻塞父驱动；成功后重新捕获同一固定定义和父节点，任务存储/task_version与设备版本须分别增加2，避免将外部改变当作子节点结果。
3. 读取当前时间和上下文，用新commit/operation/pause身份调用prepareStartupInspectionCommit。提交前复核会话，只有Durable或同内容AlreadyCommitted且commit身份一致才继续。
4. 提交后复核授权、回执epoch、当前任务逐值等于完整替换、设备逐值等于本次检查基线。任务Paused返回Paused并保留Inspect；否则返回Succeeded并将诊断stage置Done。

ARM和Inspect均使用原权威日志，不新增旁路或补偿写入。预算、库存、液路和参考不由父驱动改写；不跨父Start执行后续动作。finally清除active；没有等待期限或重启续跑状态，进程恢复继续遵守Interrupted门禁。

## 实施与验证

先单独提交本规格、ARM父子职责及导航，再新增代码和关键测试；实现后同步impl。当前未决用户决策：无。

关键验证：已准备设备不派发而直接完成/交接，Unarmed经真实ARM回到Inspect后完成；缺参考、未同步及未决影响分别普通/锁定暂停；非法首动作/版本/父节点派发前拒绝；业务sync前原值、忙碌和请求隔离；ARM失败或检查同步失败保留最后已发布值并阻塞；原会话epoch/代次变化阻塞；重复旧请求不重发；独立Pico Worker与整链重放保持原预算、库存和物理依据。

主Agent统一执行npm run typecheck、npm run generate、npm run lint，逐文件运行新父驱动、原ARM执行器、Inspect持久化及启动纯检查：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/startup-driver.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

从首轮计数，同功能最多3轮关键验证，第三轮仍失败则暂停协商。保留用户文件及旧数据，M1-G2全部验收后立即暂停人工审查。
