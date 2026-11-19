# 完整滴加驱动

## 范围与结果

DropwiseDriver串联完整滴加：检查、来源准备与连续取液、目标准备与连续排液、份内续批、份间等待、下一份选择、可选[正次数后置清洗](<dropwise-post-clean-driver.md>)及[父动作完成](<dropwise-completion.md>)。总量、固定分份、容量分批和期限沿原领域入口，不重算分份或重计等待。

请求按ActionType.Dropwise绑定任务版本、动作身份、下标和父节点，构造依赖沿用WaterDispenseExecutorOptions。DropwiseExecutionStatus包含Succeeded、Waiting、Paused、Rejected及Blocked。Succeeded与Paused保存当前任务及刷盘回执，Waiting保存当前任务、原deadline_at和remaining_ms。

DropwiseExecutionCode包含DriverBusy、DriverBlocked、InvalidState、StateChanged、StorageUnavailable、StorageEpochChanged、CommunicationGenerationChanged、LifecycleNotDurable及ExecutionFailed，值沿对应小写snake_case。失败联合保留原来源/排液/清洗驱动及滴加检查、准备代码。

## 受控初始与读回

DropwiseDriverContext以固定ValidatedTaskDefinition捕获当前任务、结构有效的设备及now_ms。请求须绑定当前动作、下标和父节点。任务为Running，或未开始且空进度的Accepted；无暂停、取消、在途及完成时间。当前动作须为Dropwise，正次数沿[后置清洗连续驱动](<dropwise-post-clean-driver.md>)及[父完成入口](<dropwise-completion.md>)执行；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

初始只接受空进度、Inspect，或当前已持久化Dispense/Pump、PostClean/Settle等待点；任务版本必须匹配请求，父节点为UUID。运行期间读回复用固定定义，保持原父身份，允许原阶段表推进。当前父进度须未完成且pending为空。传输和清洗子请求分别使用对应子节点及当前任务版本，不把父节点当子节点。

同一实例跨等待保留固定定义、原父请求身份、存储代次及通信代次。身份或初始版本失配普通拒绝并保留原等待会话。新实例可从当前Dispense/Pump或PostClean/Settle接管，仍经原受控上下文检查；正式恢复的Interrupted任务不能继续。

## 完整静态阶段表

全部DropwiseStage在装配时固定分派具体类：

| 父阶段 | 行为 |
|---|---|
| Inspect | 原prepareDropwiseInspectionCommit开始任务、选择Source/Target，或刷盘后返回Paused |
| Source | 原prepareDropwiseIntakeCommit建立当前补取批次，再调用DropwiseIntakeDriver至Aspirate/Done |
| Aspirate | 原prepareDropwiseTargetCommit建立本份目标传输 |
| Target | 空传输先原目标准备，随后DropwiseDispenseDriver连续定位、切阀、排液和抬针，或返回Waiting |
| Dispense | Pump等待点先续接排液子驱动；Done后原批次收尾交接份内续批、Interval或PostClean，最终批正次数生成清洗节点，其余null |
| Interval | 立即原prepareDropwiseNextPortionCommit选择下一份Source/Target，准备耗时抵扣原期限 |
| PostClean | 正次数先后置子驱动至Done，Waiting保持原清洗期限；零次或Done再原completeDropwiseTaskCommit完成 |
| Done | 拒绝重复执行，完成结果由原完成提交返回 |

检查不自动新增前置清洗。当前份可跨容量批次，部分份收尾回Source/Target时保留份下标及两层计量，只在整份完成时建立下次期限。全部源库存、预算、液路和单元预留沿原执行器及私存重算。

## 发布与等待保护

每个阶段前及读回前检查普通存储授权、存储代次及通信代次。生命周期候选刷盘后核对回执代次，读回的固定任务及设备须逐值等于候选替换，单任务提交要求设备保持原值。最终双实体完成按原完成候选保存ActionResult和事件身份。

子驱动成功或等待后，父驱动读回任务须逐值等于返回任务。成功须推进任务存储版本。`Waiting` 结束本次调用，保留原期限和子驱动会话。到期后复核当前前提。药品取排液的定位运动、阀和泵成功结算后按[滴加任务控制](<service-dropwise.md#后台执行与原期限>)处理暂停或取消。恢复从原批次的下一阶段继续，份间等待沿用已保存的截止时间。

请求及快照引用复制，忙碌调用拒绝。检查返回Paused时保存原普通/锁定权限。运行期间首个错误保留原代码并阻塞实例，UNKNOWN或未刷盘结算保留原预留并停止后续派发。跨等待两类代次变化同样阻塞。

末动作完成使任务Succeeded；有后续动作时保持Running并交接下标，本驱动只完成请求绑定的当前滴加动作。后置清洗由[后置清洗连续驱动](<dropwise-post-clean-driver.md>)执行，正式单滴加入口按[单滴加运行装配](<runtime-dropwise-service.md>)调用本驱动；滴定沿独立方案推进。

## 文件与验收

新增application/tasks/dropwise-execution.ts、dropwise-driver-context.ts、dropwise-driver-runtime.ts、dropwise-driver-stages.ts及dropwise-driver.ts，沿原添加父驱动模式保持浅职责划分。无新增协议Schema、日志事件或业务提交。

独立模拟Pico从Accepted开始调用父驱动，覆盖已知足量余液直接复用、空内容实际补取、容量75nl跨批次与同份中途补取、末动作及后续Wait交接。按返回Waiting推进统一逻辑时钟继续，核对固定10份、总23步/575nl、库存精确扣减、预算、余液、液路完成记录及全日志重放。真实容量批次不以假进度替代，期望每次实际排液总和等于23步。

主要故障覆盖首次检查普通/锁定暂停、初始身份版本拒绝、同步前旧值及忙碌/输入隔离、生命周期失败或UNKNOWN取液阻止目标排液、Waiting重复早到零副作用、新实例接管以及等待跨存储/通信代次阻塞。回归来源连续、目标等待及父完成关键路径。

方案先单独提交再编码。运行npm run typecheck、npm run generate及npm run lint；Vitest按文件使用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。长流程每500ms PING，精确零日志前暂停并等待心跳，关闭时清理计时器。最多3轮关键验证，保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。
