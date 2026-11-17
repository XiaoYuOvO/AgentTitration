# 启动ARM端口执行

## 目标与范围

本执行器将[ARM私存提交](<startup-arm-commit.md>)接入原DevicePort和DeviceFactRecorder，完成预留→派发→登记及原终态保存→结算。成功只恢复规范Inspect，[启动父驱动](<startup-driver.md>)串联后续[检查提交](<startup-inspection-commit.md>)决定完成、交接或暂停。正式Start服务、使能和可靠回零仍按后续增量接入，正式服务保持七类能力。

依赖现有TypeScript、TypeBox、Vitest、AT1端口及模拟Pico Worker，不新增依赖，不改变公开日志、Schema或普通执行器。仅新增application/tasks/startup-arm-execution.ts与startup-arm-executor.ts、同名fixture/application测试及impl说明。

## 类型与执行前提

StartupArmExecutionStatus为Succeeded、Rejected、Blocked，业务值为小写snake_case。StartupArmExecutionCode复用普通执行器同名语义：ExecutorBusy、ExecutorBlocked、InvalidState、CommunicationGenerationChanged、StorageUnavailable、ReserveNotDurable、StorageEpochChanged、ReservationInvalidated、DeviceNotRegistered、RegistrationNotDurable、DeviceTerminalUnavailable、ObservationNotDurable、SettleNotDurable、ExecutionFailed。结果为status判别联合；成功带结算DurableReceipt，失败带有限执行或原StartupArmErrorCode/StartupInspectionErrorCode。

请求包含task_id、expected_task_version、ActionIdentity<ActionType.Start>、独立arm_node_id、execution_identity(unit_id,operation_id)、reserve_commit_id、settle_commit_id及Correlation。identity.node_id为父Inspect节点。两提交UUID须有效且不同；任务版本、首动作身份及下标须匹配，Accepted或Running和规范Inspect由原StartupArmReservation复核。

选项包含SimulationBusinessPort、DevicePort、DeviceFactRecorder、authorization、service_instance_id、device_id、snapshot_refs及now。选项的快照引用和每次请求复制隔离。status返回active/blocked/code；单实例串行执行，忙碌请求拒绝，Blocked后不重试派发。

## 主路径

1. 读取当前授权、任务、设备及时间，要求Normal授权。记录storage_epoch，核对当前设备通信代次与端口一致。受控原候选生成ARM预留。
2. 使用本次task/action/unit/operation及通信代次覆盖调用方关联，移除member_index及旧Pico编号。按原草稿构造提交预留，只有Durable或同内容AlreadyCommitted且回执/当前授权epoch一致才继续。
3. 重新读回完整双实体预留、端口代次及授权。注册原终态监听后，submit原ARM命令、SYSTEM资源、原member_effects、snapshot_refs及单个原reserve_commit_id，target_operation_id=null。
4. 等待Registered，核对operation及通信代次，通过recorder保存登记。继续等待ticket终态；捕获同operation的首个原Terminal并尝试保存，即使登记保存失败也保留原终态或进入原策略故障缓冲。
5. 核对票据终态与登记的operation/代次/Pico编号、监听原结果逐值相同。要求原终态Saved、事实回执epoch及当前授权仍匹配；失败保持已发布预留与未知许可并阻塞。
6. 读取当前任务设备及通信代次，使用原预留settle(current,binding,saved,settle_commit_id)，保留原事实、实例和Pico编号绑定。提交完整结算，核对持久回执及epoch后返回Succeeded。原私存继续重算完整草稿及事实链。

监听在finally解除；active在finally清除。预留前的状态、身份或领域前提错误返回Rejected且不阻塞；存储授权失败和预留后的故障返回Blocked。可归类的领域错误保持有限原码，其他异常为ExecutionFailed。没有任何自动重发、失败许可释放或未知结果续跑。

## 验证与提交

先提交本规格、ARM范围条目及导航，再编码。遵守现有具体职责类及有限枚举，公共方法保留请求/结果关联，例如async execute(request: StartupArmExecutionRequest): Promise<StartupArmExecutionResult>。同功能最多3轮关键验证，第三轮仍失败则暂停协商；保留旧数据和用户文件。

关键用例：

- 精确命令、SYSTEM、None成员、原预留/快照及完整日志顺序，成功回Inspect，再用原检查提交完成或交接；预算、库存、液路及参考原值不变，整链重放一致。
- 预留sync前不派发、忙碌及请求隔离；旧任务身份/版本和提交ID派发前拒绝。
- 预留、登记、观测及结算同步故障；epoch/通信代次变化；UNKNOWN或拒绝结果保留未知许可及在途单元，重复调用不重发。
- 独立真实Pico Worker及原AT1端口经DISARM、SYSTEM建立Unarmed前提，再由本执行器完成ARM并回到Inspect。使用MemoryJournal验证业务刷盘语义，不声明真实硬件或正式Start入口完成。

主Agent统一执行npm run typecheck、npm run generate、npm run lint，再逐文件运行新执行器、ARM私存、ARM纯候选、Inspect持久化及普通阀执行器回归：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/startup-arm-executor.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

本轮未决用户决策：无。M1-G2全部验收通过后暂停人工审查。
