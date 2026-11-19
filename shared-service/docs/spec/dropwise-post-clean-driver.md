# 滴加后置清洗连续驱动与父装配

## 范围

DropwisePostCleanDriver按固定正post_clean_count串联后置定位、取液阀、吸液、原期限等待、排液阀、PAR、循环交接及末次抬针。成功时保持父PostClean未完成及清洗Done，[完整滴加驱动](<dropwise-driver.md>)再沿原Complete收尾。复用[清洗共用核心](<clean-driver-core.md>)及[末次收尾](<dropwise-post-clean-lift-after.md>)，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 具体驱动与阶段读取

CleanDriverAction增加具体原生ActionType.Dropwise，已有泛型保留判别关联。DropwisePostCleanDriver浅继承CleanDriver<ActionType.Dropwise>，通过具体Scope装配全部原滴加后置执行器，成功/等待/错误契约沿CleanDriver并由所属模块以DropwisePostCleanDriver名导出。

DropwisePostCleanDriverContext保存固定ValidatedTaskDefinition、当前任务设备、父进度、清洗进度及now_ms。完整CleanStage静态读取器表按阶段使用原common.create、createIntake、createFilled、createDispenseValve、createParallel、createCycle/createLiftAfter；Done使用DropwiseCompletionContext核对固定全部次数、空内容和安全现场。

初始只接受Inspect或Settle，任务版本、动作身份/下标和清洗子节点须匹配。读回继续复用固定定义。原预算、最后一份、来源、当前阶段及无在途约束均由专用上下文提供；读取器只将已分类DropwiseIntakeError转为CleanDriver.InvalidState，其他异常保留阻塞。定位决策和查询资格沿原专用定位/查询上下文，末次抬针查询保持未支持。

完整静态阶段表复用createCleanStages<ActionType.Dropwise>。LiftAfter子类在非末次调用prepareDropwisePostCleanCycleCommit，仅读取当前清洗液库存，检查刷盘结果及存储代次；末次沿原定位处理器抬针。单步任务、task_version和设备版本增量、原发送门禁及原第三实体库存均沿核心规则。

## 等待、会话与故障

Settle 未到期时返回 Waiting 和原期限，提前重试只读。新实例可从已发布的 Settle 接续原等待。手动边界暂停后，原实例保留固定定义及存储和通信代次，从 Aspirate、ParallelDispense 或 LiftAfter 继续。到期重新核对实体、内容、库存和依赖。Done 核对父完成前提并返回当前任务及末次定位关联。

首次身份/版本失配普通Rejected，忙碌拒绝；运行错误保持原有限错误码并阻塞实例。未刷盘或UNKNOWN保持原预留与未知影响并停止派发；等待跨存储/通信代次同样阻塞。沿原CleanDriver避免重复实现发送、读回及续接生命周期。

## 完整父滴加驱动

DropwiseDriverContext取消零清洗限制，初始仍接受Inspect或Dispense/Pump等待点，另接受当前PostClean/Settle安全等待点。清洗子请求使用清洗节点，取排液子请求仍使用传输节点；父动作身份、固定定义、代次及版本保护保持。

最后一次真实批次收尾且固定post_clean_count为正时，DropwiseDriverStages生成新的clean_node_id；非最终批次或零次继续传null，交给原领域入口检查。原非空/未知余液、设备或预算错误保持拒绝，驱动不额外排余液。

父PostClean处理器在正次数且清洗未Done时调用后置子驱动；Waiting原样返回当前任务及原清洗期限，Done后才调用原completeDropwiseTaskCommit。父失败联合增加CleanDriverFailure，结果仍保留原Dropwise执行状态，不新增日志或Schema。父子读回须匹配返回任务，成功推进存储版本，授权及代次复核保持。

## 关键验证

独立Worker直接从Accepted调用父DropwiseDriver，使用播种前WATER原生参考和共用/独立来源；选用精确空初始内容以沿真实来源补取，保持SYRINGE0及默认5ml清洗行程，真实10份后才开始2次清洗。验证原滴加份间等待及两次清洗等待、2PAR和末次MZ、精确库存/预算、零提前完成、完成事件及全日志重放；后续Wait交接另有覆盖。

直接子驱动用既有真实10份后PostClean/Inspect夹具，保持未完成父与Done、定位关联及全重放。原Settle提前1ms重试零发送/零日志，新子或父实例安全接管并到期继续；等待存储/通信代次变化阻塞。关键故障覆盖循环提交或PAR失败阻断抬针和Complete、UNKNOWN保留占用、错误身份和忙碌。测试夹具只在播种前增加可选WATER初始参考/来源配置，旧默认行为保持；大Buffer使用equals。

回归零清洗完整滴加、原添加后置及前置连续驱动、已验证循环/末次收尾。先单独提交方案再编码；npm run typecheck、generate、lint及关键Vitest逐文件forks、单Worker、8GiB，最多3轮；保留用户变更和旧数据，M1-G2全验收后暂停人工审查。
