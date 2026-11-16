# 滴加后置清洗吸液与等待实现

[吸液上下文](<../../src/application/tasks/dropwise-post-clean-intake-pump-context.ts>)按[规格](<../spec/dropwise-post-clean-intake-pump.md>)承接当前后置Aspirate，复用prepareCleanIntake核对当前设备、固定后置量、空内容、阀输出、废液位及清洗液库存。成功后按原期限等待，再推进DispenseValve；固定次数内的重复液路由[循环交接](<../spec/dropwise-post-clean-cycle.md>)组织，[后置连续驱动](<dropwise-post-clean-driver.md>)完成末次抬针，交给父驱动收尾。

## 三实体及来源切换

[专用转换](<../../src/application/tasks/dropwise-post-clean-intake-pump-transition.ts>)沿原针筒单元、预留和成功投影装配滴加父进度。预留设置父子pending和inflight，库存增加本次名义量占用，针筒运动及内容降级；依赖改为固定清洗液来源及捕获库存版本。药品预算、最终份和已送量保持。

完整成功核对原实体与PMOVE SYRINGE事实。结算扣清洗液库存并仅释放本次占用，确认精确内容和清洗液来源，更新last_source、清空skip_basis并保存SourceChanged；last_completed_action保持。Settle期限由业务结算now_ms加固定后置等待时长生成，单元预告不提前生成期限。

[共用后置上下文](<../../src/application/actions/dropwise-post-clean-context.ts>)的createIntake按首循环药品来源或后续清洗液来源捕获取液阶段。createFilled专门核对Settle非空期限和唯一固定清洗液来源。两入口复用相同的已送量、最终份、预算及固定正次数合法循环约束；create继续保留初始定位边界。

## 原期限等待与装配

[共用等待](<../../src/application/tasks/clean-wait.ts>)新增专用prepareDropwisePostCleanWait，复用精确内容、当前库存、完整依赖和期限检查；内部显式捕获task/device/progress/clean，以支持专用上下文getter。早到返回原期限和剩余时间，到期只提交任务，清空期限并进入DispenseValve。

[吸液执行器](<../../src/application/tasks/dropwise-post-clean-intake-pump-executor.ts>)浅继承原IntakePumpExecutor，绑定PostClean/Aspirate及清洗子节点，库存选择syringe_clean。[等待执行器](<../../src/application/tasks/dropwise-post-clean-wait-executor.ts>)浅继承原CleanWaitExecutor，限定PostClean/Settle及当前身份和版本。原工厂在完整DropwiseStage表装配专用类，私存及重放调用相同工厂重算候选。

## 关键测试

[纯候选](<../../tests/application/dropwise-post-clean-intake-pump.test.ts>)覆盖0/1药品来源、独立10000步/900速度/750ms等待、已有7/3库存占用的精确保留、三实体结算及原期限、最终份预算保持、错误前提和不完整结果拒绝。

[运行测试](<../../tests/application/dropwise-post-clean-intake-pump-executor.test.ts>)通过[夹具](<../../tests/fixtures/dropwise-post-clean-intake-pump.ts>)从Accepted真实10份、后置定位和真实后置取液阀进入吸液与等待，保留真实Worker及逻辑时钟。覆盖deadline-1零日志/提交/发送、恰好到期与迟到、旧请求/旧入口、同步失败、UNKNOWN、吸液及等待篡改的私存与合法哈希重放拒绝、恢复后旧候选拒绝。大日志比较采用Buffer.equals。运行夹具以针筒位置23开始，真实滴加23步后回到0，为固定200000步后置吸液保留完整行程；原夹具默认位置100保持。纯测试同时核对已到行程上限时拒绝继续吸液。

两轮内7个文件共69项关键测试通过：新增纯候选8项、运行10项，回归后置阀纯候选13项、后置定位纯候选16项、添加后置吸液纯候选5项及执行10项、独立清洗等待7项。第二轮仅重跑新增两文件。类型检查、构建及147份契约生成通过，lint为0错误、160条警告；生产、测试和运行夹具修正均完成独立只读审查。
