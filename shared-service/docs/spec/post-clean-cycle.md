# 添加后置清洗的循环交接

## 范围

[后置双泵](<post-clean-parallel-pump.md>)成功后保留 LiftAfter。尚有循环时，独立单任务提交将清洗推进至下一次 IntakeValve。XYZ 保持在后置废液位和下针深度，全部液路循环结束后才由[末次抬针](<post-clean-lift-after.md>)返回安全高度。

范围承接全部添加已送满后的末批，支持固定 post_clean_count 的全部循环。父添加保持 PostClean 和未完成，末次抬针后交给[父动作收尾](<add-completion.md>)。[后置连续驱动](<post-clean-driver.md>)组织原液路和交接，完整添加驱动继续承接父流程。

## 上下文与来源

PostCleanContext 的共同边界接受 0 到 cycle_count-1 的下标。次数匹配固定动作，预算、已送量及废液位沿用原规则。原 create 及初始定位继续限定下标 0 和原药品来源。

新增 createIntake，仅接受 IntakeValve 或 Aspirate 和空期限。第 1 次使用原药品来源，后续使用固定清洗液来源。重复取液泵还须复核清洗液库存版本。Settle、DispenseValve 和 ParallelDispense 的专用入口接受当前合法循环，仍要求原清洗液捕获依据。

新增 createCycle，限定 LiftAfter、空期限、固定清洗液和 WATER 来源及尚有下一次循环。当前完整依赖须匹配 parallelPumpDependencyVersions。设备同步、空闲、许可有效且无未决影响，针筒已知为空，两泵位置和停止依据已知有效。XYZ 仍须参考有效并停止在后置废液位。

循环交接读取固定清洗液库存，要求唯一、已知、批次匹配、无未决影响，版本等于当前捕获依据。现场与库存检查由[共用循环上下文](<clean-cycle-core.md>)实现，后置类继续负责策略及非末次阶段捕获。下一阶段只保存这份清洗液来源，并使用 intakeDependencyVersions。原双泵中的 WATER 资源和来源在双泵阶段重新捕获。

## 单任务生命周期提交

AddLifecycleOperation 增加 ContinuePostClean，业务值为 continue_post_clean。闭合 AddPostCleanCycleCommit 和 Record 保存设备及清洗液库存身份与预期版本、原父节点、原清洗节点、原时间。日志事件沿用 AddLifecycleCommitted，action_result 为空，输入事实和结算键均为空。

preparePostCleanCycleCommit 使用受控上下文，只增加 cycle_index、父 node_index、任务版本和进度序号。清洗阶段变为 IntakeValve，清洗节点和总次数保持原值，期限为空。设备、库存、液路、预算及已送量保持原值，发送次数为 0。

私存通过完整 AddLifecycleOperation 静态匹配器表，从当前任务、设备和清洗液库存重算候选。重放使用相同 Schema、工厂和原 now_ms。原双泵单元、结算、三个事实及旧日志语义保持原值。

## 末次抬针与失败

PostCleanContext.createLiftAfter 改为只接受 cycle_index+1 等于 cycle_count 的 LiftAfter。[前置末次抬针](<pre-clean-cycle.md>)按固定配置限定最后一次；后置通过浅继承上下文的明确属性限定最后一次。Done 保持后置未完成状态，原前置 Source 交接不能采用该进度。

循环提交同步前保持原状态，同步失败继续保留 LiftAfter。过期实体、来源或依赖拒绝提交。正式恢复中断任务，旧循环提交拒绝。取排液失败仍沿用原预留、未知影响及恢复规则。

## 验证

候选覆盖共用和独立来源、两次连续循环、清洗液依赖切换及末次抬针。独立 Worker 在初始化前固定次数和配置，使用原阀、泵、原期限等待和双泵串联后续循环。实际计量、预算、设备及完整重放须匹配，循环交接为零发送。

循环下标、总次数、预算、来源版本及下一阶段篡改须经私存和合法哈希重放拒绝。提交同步门禁、失败及恢复后旧提交拒绝另有覆盖。回归原单循环、前置清洗、后置取排液及添加生命周期提交。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。方案与代码分别提交，验证轮数遵守项目约定。
