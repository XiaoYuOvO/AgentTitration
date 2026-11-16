# 滴加后置清洗循环交接

## 范围与阶段

[后置双泵](<dropwise-post-clean-parallel-pump.md>)完整成功后保持LiftAfter。仍有下一循环时，单任务生命周期提交将cycle_index加1并进入IntakeValve；XYZ保持固定后置废液位及下针深度，交接发送数为0。[后置清洗连续驱动](<dropwise-post-clean-driver.md>)串联固定正post_clean_count内的循环及[末次抬针](<dropwise-post-clean-lift-after.md>)，[完整滴加驱动](<dropwise-driver.md>)在清洗Done后完成父动作；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 专用上下文与来源

DropwisePostCleanContext共同捕获接受0到cycle_count-1的下标，仍复用最终份、固定总量、药品预算、Post策略、固定废液位、父子无在途及不同节点规则。原create继续限定下标0及原药品来源，初始定位保持首段范围。

新增createIntake，只接受IntakeValve或Aspirate及空期限：首循环采用原0/1药品来源捕获，后续采用唯一有效Fixed清洗液来源捕获。后置取液阀及吸液泵改用此入口，重复吸液仍复核清洗液实时库存版本。createFilled、createDispenseValve及createParallel接受当前合法循环，阶段、期限和清洗液来源规则保持。

新增createCycle，仅接受非末次LiftAfter、空期限以及完整固定清洗液和WATER来源捕获，复用cleanLiftSourcesMatch。同源捕获合并为1项，独立来源为2项。DropwisePostCleanCycleContext浅继承CleanCycleContext；共用CleanCycleState增加具体滴加父进度，不放宽判别类型。

共用核心核对完整parallelPumpDependencyVersions、同步/空闲/许可、无未决影响、已知精确空内容、两泵已知位置及停止依据、XYZ参考有效且停止在固定废液位深度。清洗液当前库存须唯一、已知、批次匹配、无未决影响、版本与捕获相等。交接后只保留这份清洗液来源，使用intakeDependencyVersions；WATER资源及来源由下一次双泵重新捕获。

## 单任务提交与重放

DropwiseLifecycleOperation新增ContinuePostClean，值为continue_post_clean。DropwisePostCleanCycleCommit/Record为闭合Schema，保存device_id/expected_device_version、inventory_id/expected_inventory_version、parent_node_id、clean_node_id及now_ms。事件沿用DropwiseLifecycleCommitted，action_result为空，input_event_ids和settlement_keys为空，changes只含任务。

prepareDropwisePostCleanCycleCommit(input,identity)先建立受控上下文并匹配父子节点，只增加cycle_index、父node_index、任务版本及进度序号，清洗阶段变为IntakeValve；清洗节点、总次数及空期限保持。设备、库存、液路、最终份、已送量、预算及父阶段保持。

私存和合法hash重放通过完整DropwiseLifecycleOperation静态匹配器及分支Schema，从当前任务、设备及清洗液库存重算候选，统一使用原now_ms；注册新Schema的生成入口。旧分支和日志语义保持。同步前维持原LiftAfter，失败不发布交接；过期实体、预算、来源或依赖拒绝，恢复中断后的旧提交拒绝。

## 关键验证

纯夹具由真实纯双泵成功得到LiftAfter。验证同源/独立来源依赖切换、任务单实体零发送交接，后续真实纯阀/吸液/等待/排液阀/双泵可完成第2次液路循环且末次不能再交接。失配次数、非末次阶段、非空/未知内容、库存与依赖、最终份及预算拒绝；旧初始定位入口仍拒绝后续循环。

运行复用Accepted真实10份及第1次完整后置液路，保持播种前WATER参考与来源配置。两次真实PAR合计清洗液10000000nl、WATER3500000nl；同源合扣13500000nl，独立来源分别扣减，最终份与药品预算保持。交接前后设备和库存逐项相等，发送增量0；下一循环复用原执行器及原期限，不写假进度。完整日志重放一致。关键故障覆盖交接同步门禁/同步失败、候选关键篡改私存与合法hash重放拒绝、恢复旧交接拒绝，大Buffer使用equals。

回归滴加原双泵/吸液/取液阀以及添加后置循环和原零清洗完成。先提交方案再编码，运行npm run typecheck、npm run generate和npm run lint，Vitest逐文件forks、单Worker、8GiB，最多3轮；保留用户文件和旧运行数据，M1-G2全验收后暂停人工审查。
