# 清洗循环交接的共用现场检查

## 目的与范围

前置多循环需要复用后置循环的现场与库存检查。本轮先从 PostCleanCycleContext 提取共用核心，保持原后置入口、提交结果和错误行为。前置次数和服务准入仍沿用单循环限制。

## 职责

application/tasks/clean-cycle-context.ts 定义 CleanCycleInput、CleanCycleState 和受保护的 CleanCycleContext。输入包含任务、设备、库存及本次时间。State 只包含固定定义、当前任务、设备、父进度及清洗进度。

共用上下文使用泛型保留具体 before 类型，构造函数受保护。具体类先完成所属策略和阶段捕获，再调用共用构造。共用核心依次核对原阀许可、完整双泵依赖、已知空针筒、两泵位置与停止、废液位、清洗液来源及当前库存。

检查及顺序保持原值。库存必须唯一、结构有效、已知、来源和批次匹配、无未决影响，版本等于父捕获值。保存的库存继续深复制冻结。下一轮依赖仍由 intakeDependencyVersions 构造，只保留清洗液来源。

PostCleanCycleContext 浅继承共用类，create 继续先调用 PostCleanContext.createCycle。PostCleanCycleInput 保留为共用输入类型的别名。before 仍为具体 PostCleanContext，inventory 和 dependencies 的类型与行为保持原值。

清洗策略、循环次数、非末次阶段和来源规则继续属于具体领域上下文。共用核心只检查交接现场，不选择策略或发送命令。原 ContinuePostClean、草稿、Schema、静态匹配及重放保持原值。

## 验证

原测试保持不变，回归后置循环候选、连续执行与持久化、后置驱动、完整添加和单添加服务。核对原候选、同步门禁、篡改拒绝、完整重放和故障保留。

运行类型检查、构建、Schema 生成和 lint。测试按文件使用 forks、单 Worker 和 8 GiB 堆上限。重构与新增前置多循环分开提交；本轮最多 3 轮关键验证。
