# 添加后置清洗连续驱动

## 范围与入口

PostCleanDriver 串联正次数后置清洗的定位、取排液、循环交接及末次抬针。入口承接全部药品已送满后的 PostClean/Inspect，结束时保留未完成父添加及清洗 Done。[父动作收尾](<add-completion.md>)由调用方单独提交。

驱动支持固定 post_clean_count 的全部循环。零次后置清洗直接交给原父收尾入口。[前置驱动](<pre-clean-driver.md>)按自身固定配置执行全部循环。两者复用[清洗共用核心](<clean-driver-core.md>)。

## 请求与上下文

请求按 ActionType.Add 绑定任务版本、动作身份、下标及清洗子节点。构造参数使用原执行器依赖和 next_id 工厂。驱动构造时复制快照引用，调用时复制请求，单实例拒绝忙碌调用。

PostCleanDriverContext 保存固定定义和本次当前实体。完整 CleanStage 静态读取器表分别采用原初始定位、取液、已填充清洗液、双泵及循环或末次抬针上下文。Done 使用 AddCompletionContext 核对末次清洗及安全现场。原领域保证继续核对预算、累计已送量、来源及完整依赖。

PostCleanContext 的已填充、双泵及循环工厂增加可选固定定义参数。AddCompletionContext 同样允许复用固定定义。已有单参数调用保留原行为，每次阶段读回核对原固定任务。

首次调用接受 Inspect 或 Settle。等待到期从原 Settle 继续。手动边界暂停后，同一实例从 Aspirate、ParallelDispense 或 LiftAfter 继续。任务版本须匹配请求，每次读回复核原动作和清洗节点。初始失配普通拒绝，运行期间失配阻塞。

## 固定分派与版本

PostCleanDriver 通过具体 PostCleanDriverScope 复用 CleanDriver。共用工厂构造全部 11 个 CleanStage 的静态表，后置范围固定传入 LiftAfter 子类。原执行器在构造时固定装配，循环提交保留在后置模块。

位置决策继续按命令、纯推进及暂停分派。只有 DeviceNotReady、已有定位关联且原查询上下文允许时才查询。已分类的位置错误表示查询资格不成立，其他异常阻塞。位置、查询及推进成功保存新关联，阀和泵清空关联。

每步成功后读回当前实体，核对任务存储版本、task_version 及设备版本增量。运动、阀、取液和双泵的任务及设备各增加 2；查询各增加 1；纯推进、等待到期和循环交接只使任务增加 1。原执行器负责库存第三实体及原事实。

LiftAfter 尚有下一次循环时，通过原 preparePostCleanCycleCommit 交接并保持废液深度。末次才调用安全抬针。循环提交核对存储授权、代次及回执，失败保留原任务并阻塞。

## 期限等待与返回

未到原 deadline_at 时，驱动返回 Waiting，包含当前任务、原期限及剩余毫秒数。该返回不新增日志，也不发送后续命令。实例解除忙碌，保持未阻塞。

调用方在原期限到达后，用当前任务版本再次调用。同一实例跨等待保留固定定义、存储代次和通信代次，变化时阻塞。驱动从 Settle 重建上下文，原 PostCleanWaitExecutor 重新检查期限、库存及完整依赖。提前调用返回同一期限，预算和实体保持原值。暂停或恢复中的时间规则继续遵守[原期限等待](<clean-wait.md>)。

Done 再次核对完成上下文并返回 Succeeded、当前任务及末次抬针关联。父添加仍为 PostClean，预算和已送量保持原值。故障返回 Blocked，保留原错误及当前阶段，后续调用返回 DriverBlocked。

PostCleanDriverStatus、PostCleanDriverCode 及有限失败联合由所属执行契约按原名导出共用契约。运行期间复核普通授权和通信代次，跨代次变化停止后续发送。UNKNOWN 及未持久化成功结算继续保留原三实体预留。

## 代码与验证

执行类型、上下文、阶段处理器及驱动放在 application/tasks/post-clean-driver-*.ts 和 post-clean-driver.ts。原设备执行器及循环提交继续复用，固定定义参数按原领域边界补齐。

独立 Worker 验证初始定位、2 次液路循环、真实期限等待及末次抬针。驱动返回后继续提交父收尾，并完整重放任务、设备及库存。核对实验预算原值、清洗库存扣减、两个成员及组的原事实、期间零重复定位。

关键拒绝覆盖身份或预算、同步前可见性、忙碌及请求隔离。验证查询、阀泵预留、循环交接或最终抬针失败阻断后续发送。等待前后存储或通信代次变化须阻塞。UNKNOWN 双泵保留占用且不再抬针。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。关键验证最多 3 轮，方案与代码分开提交。
