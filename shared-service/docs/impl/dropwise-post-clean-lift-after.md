# 滴加后置清洗末次抬针与父完成实现

本实现遵守[末次抬针规格](<../spec/dropwise-post-clean-lift-after.md>)。全部固定液路完成后，最后一次LiftAfter抬至安全Z0并进入清洗Done；父完成沿原Complete提交，完整串联见[后置连续驱动](<dropwise-post-clean-driver.md>)，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。

## 末次捕获与原定位核心

[DropwisePostCleanContext](<../../src/application/actions/dropwise-post-clean-context.ts>)的createLiftAfter限定最后一次、空期限及完整清洗液/WATER来源捕获。共用1项或独立2项库存版本保持。

[DropwisePostCleanLiftAfterContext](<../../src/application/actions/dropwise-post-clean-lift-after.ts>)复核精确空内容、两泵位置/停止/版本、无未决影响及完整parallel依赖。固定废液XY由专用上下文显式valveAt复核；[定位核心](<../../src/application/actions/position-motion.ts>)负责Z参考、就绪、行程及版本。Z非零发送MZ至0，已停Z0使用单任务advance，停止未知Z0仍发送原MZ0。

[抬针转换](<../../src/application/tasks/dropwise-post-clean-lift-after-transition.ts>)复用position单元、两实体预留、原成功事实与投影。预留设置两级pending和inflight并降级Z；完整成功清除在途、刷新parallel依赖且仅将清洗推进Done。零位移advance不改设备及库存。

[定位工厂](<../../src/application/tasks/position-reservation.ts>)按完整后置CleanStage表装配初始4阶段和末次LiftAfter，其他阶段及抬针查询未支持。[执行器](<../../src/application/tasks/dropwise-post-clean-lift-after-executor.ts>)浅继承原PositionExecutor，限定具体Dropwise身份及末次清洗节点，原意图、登记、事实及刷盘生命周期保持。

## 正次数完成

[DropwiseCompletionContext](<../../src/application/tasks/dropwise-completion-context.ts>)按固定清洗次数选择当前位置与来源前提。零次保持目标管及同批可信余液，正次数要求固定Post/Done及末次、精确空内容、固定废液XY/安全Z0、两泵就绪与parallel依赖。原[已送量捕获](<../../src/application/tasks/dropwise-delivered-context.ts>)继续核对最终份、总量及药品预算。

[Complete提交](<../../src/application/tasks/dropwise-completion.ts>)及完成事件绑定保持原格式。成功保留清洗Done和最终份，更新任务、设备与液路完成记录；库存及物理资源保持，后续动作仍沿原ActionResult交接。私存及合法hash重放使用同一完成入口重建当前候选。

## 关键验证

[纯夹具](<../../tests/fixtures/dropwise-post-clean-lift-after.ts>)由真实两循环PAR到最后LiftAfter，纯测试覆盖共用/独立来源、MZ/advance/MZ0、Done及正次数完成、下一动作交接和主要物理/来源/计量拒绝。

[运行测试](<../../tests/application/dropwise-post-clean-lift-after-executor.test.ts>)从Accepted真实10份及两次完整液路执行末次MZ，核对Z0、Done、零发送Complete、精确库存/药品预算和全日志重放。主要故障覆盖旧请求/旧入口、刷盘门禁和失败、UNKNOWN、预留/结算/完成关键篡改及恢复后旧候选拒绝；Complete重放绑定原completion_event_id，大Buffer使用equals。

两轮内8个文件共75项关键测试通过：新增纯候选11项、执行10项；回归零清洗完成纯候选9项及持久化9项、循环交接5项、添加末次抬针纯候选5项及执行10项、滴加初始后置定位16项。首轮后只将纯MZ0事实的硬编码F改为原协议要求的N，第二轮仅重跑这一项，生产和原投影规则保持。

类型检查、构建及149份契约生成通过，lint为0错误、163条警告。生产和测试分别完成只读静态审查，未发现确定问题或关键缺失。
