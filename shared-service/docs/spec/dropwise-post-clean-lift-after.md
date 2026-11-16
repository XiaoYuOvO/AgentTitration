# 滴加后置清洗末次抬针与父完成

## 范围

[循环交接](<dropwise-post-clean-cycle.md>)完成固定全部液路后，仅最后一次LiftAfter允许将Z抬至安全高度0并进入清洗Done。父滴加仍为未完成PostClean；[后置清洗连续驱动](<dropwise-post-clean-driver.md>)返回Done后，由[完整滴加驱动](<dropwise-driver.md>)调用[父完成提交](<dropwise-completion.md>)，发布滴加完成或交接下一动作。正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 当前捕获与运动

DropwisePostCleanContext新增createLiftAfter，限定LiftAfter、空期限、cycle_index+1等于固定cycle_count及完整清洗液/WATER来源捕获，复用cleanLiftSourcesMatch。同源合为1项，独立来源为2项，库存版本保持原捕获。原create/createIntake/createFilled及createCycle边界保持。

DropwisePostCleanLiftAfterContext使用专用捕获，复用PositionMotionContext的LiftAfter。完整依赖为parallelPumpDependencyVersions。针筒精确为空，两泵位置、停止依据及版本已知，无未决影响；未知内容或泵状态返回锁定DeviceUnknown，非空、已知未停止或依赖失配返回PreconditionFailed。运动核心复核当前同步、空闲、许可、XYZ参考、固定废液位XY、行程和版本。

Z非零时创建MZ到0。Z已为0且确认停止时使用position_advance；停止未知时沿用原MZ0。成功清洗阶段为Done，父最终份、已送量、预算和来源保持，无库存消费。

## 预留、装配与恢复

新增DropwisePostCleanLiftAfterReservation，复用原position单元、两实体预留及原成功事实投影。预留保持LiftAfter、设置两级pending及inflight并降级Z；完整MZ成功及递增Z版本后清除在途、刷新parallel依赖并进入Done。prepareDropwisePostCleanLiftAdvance提供单任务零发送入口，设备和库存保持。

定位工厂新增完整滴加后置CleanStage表，初始4阶段沿原定位工厂，LiftAfter选择具体抬针工厂，其余保持未支持。抬针查询未支持。DropwisePostCleanLiftAfterExecutor浅继承PositionExecutor，独立作用域限定PostClean/LiftAfter、当前任务版本及动作和清洗节点；旧初始定位/查询、来源、目标和添加抬针入口拒绝该阶段。

私存和重放沿同一定位工厂从当前实体及原position_before重算。原position_effect/advance格式保持。刷盘前零发送，同步失败保持原发布状态，UNKNOWN保持在途及未知Z；正式恢复中断任务并拒绝旧结算。

## 正次数父完成

DropwiseCompletionContext按固定post_clean_count决定状态前提。0次保持原目标管、无清洗进度、原药品来源和可信同批余液语义；正次数要求Post策略Done、末次下标、固定次数及废液位、空期限和在途、清洗节点不同于父节点，清洗液/WATER来源捕获完整。

正次数设备在固定后置废液位XY、安全Z0，针筒内容已知且精确为空、阀版本有效；SYRINGE和WATER的能力、参考、位置、停止、行程及版本有效，完整parallel依赖同当前设备。固定总量、最终份、药品预算及任务时间继续沿原已送量捕获规则。

completeDropwiseTaskCommit沿原Complete的两实体提交、完成事件绑定及全量重算。成功保留完整清洗Done、最终份和计量，更新last_completed_action为本滴加及完成事件；清洗后的空内容、last_source、失效记录、库存和资源保持。下一动作交接和原SameSource/WaterCompleted处理规则保持，无新Schema及操作分支。

## 关键验证

纯夹具从真实两循环最后一次PAR到达LiftAfter；覆盖共享/独立来源、MZ及MZ0/零发送advance、Done及正次数父完成、下一动作交接、药品预算及液路记录保持，以及中间循环、不完整来源、WATER旧依赖、内容/位置/停止、预算、旧实体与不完整事实拒绝。旧零清洗路径继续回归。

运行从Accepted真实10份、两次真实后置液路及原等待完成后执行末次MZ；核对Z0、Done、正次数完成、零新增库存消费和全日志重放。故障覆盖旧请求/旧入口、预留同步前零发送、同步失败、UNKNOWN、关键候选私存和合法hash重放拒绝、恢复旧结算/完成拒绝。默认夹具保持，零位移只在未发布纯输入配置；大Buffer用equals。

方案先单独提交再编码。运行npm run typecheck、npm run generate和npm run lint，关键Vitest逐文件forks、单Worker及8GiB，最多3轮。保留用户文件与旧数据，M1-G2全部验收后暂停人工审查。
