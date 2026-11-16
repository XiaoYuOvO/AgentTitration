# 滴加后置清洗双泵

## 范围与当前捕获

[后置排液阀](<dropwise-post-clean-dispense-valve.md>)进入ParallelDispense后，本入口发送单条同板PAR，成员固定为PMOVE SYRINGE及PMOVE WATER。完整成功确认空针筒、结算WATER库存并进入LiftAfter。[后置清洗连续驱动](<dropwise-post-clean-driver.md>)串联固定正次数内的循环及末次抬针，[完整滴加驱动](<dropwise-driver.md>)在清洗Done后完成父动作；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

DropwisePostCleanContext新增createParallel，复用固定已送量、最终份、药品预算、正次数合法循环、固定后置废液位和唯一有效Fixed清洗液来源捕获，只接受ParallelDispense及空期限；原create、createFilled和createDispenseValve保持各自阶段及来源边界。

CleanParallelContext新增createDropwisePost，通过上述具体上下文选择固定post_clean策略，复用原清洗内容、库存、设备及行程核心。当前精确内容等于post_clean.aspirate名义量，针筒排液等量反向，WATER位移为正。当前依赖匹配真实清洗液库存版本。

## 设备、命令与计量

阀输出等于固定post_clean.dispense_us，XYZ参考、位置及确认停止依据对应固定后置废液位及深度。设备同步、空闲、许可、阀及PAR_SYRINGE_WATER能力有效，无未决影响；两泵参考、位置、停止、能力和资源版本已知。

两成员使用post_clean.syringe_dispense与water_dispense，分别乘资源方向。位移、行程、速度及超时沿原AT1边界。针筒和WATER分别使用SYRINGE及WATER标定和原成员影响，目标固定为本后置废液位，不计入目标管。

## 三实体预留与完整结算

DropwisePostCleanParallelReservation复用原并行观测、单元、三实体装配和设备投影。准备时重读清洗液及WATER的有效Fixed来源和已知库存，核对清洗液原捕获。两来源相同时合并依赖，不重复清洗液库存消费。

预留仅增加WATER本次名义量占用，清洗液在吸液阶段已扣除。两泵和针筒内容降级，父子pending及inflight设置，阶段保持ParallelDispense。最终份、累计量和药品预算保持原值。

完整成功须有两个独立成员及组终态共3个不同事件，并同属原操作、单元、实例、通信代次及Pico编号；组内成员与独立观测同值。原完整成功计数、效果和递增版本检查全部生效。

结算投影两泵位置与停止依据，确认已知精确空内容并清空内容来源。last_source、last_completed_action及原失效记录保持。WATER库存扣本次量并释放本次占用，独立清洗液库存保持；同源时按最新WATER库存版本合并来源依赖。成功清除在途并进入LiftAfter。

## 装配、故障与重放

CleanParallelProgress及CleanParallelPumpExecutor泛型增加具体原生ActionType.Dropwise变体，保留判别关联。新增DropwisePostCleanParallelPumpExecutor浅继承原执行器，独立匹配PostClean/ParallelDispense、任务版本、动作和清洗子节点，并选择具体预留和准备错误映射。原并行工厂增加完整DropwiseStage静态表，仅PostClean支持。

原三实体预留刷盘后复核当前实体、授权和通信代次再发送PAR，原登记及3个事实按原流程保存。私存和重放使用同一工厂从当前实体及原基值重算，不新增Schema、事件或日志格式。缺观测、UNKNOWN或未刷盘结算保持原预留及WATER占用；正式恢复中断任务、保留未知及未决影响，旧结算拒绝。

## 关键验证

纯候选从真实纯吸液、到期等待及排液阀成功构造，固定独立后置参数：针筒-10000/777、WATER7000/888；250000nl清洗液只排空，WATER新增122500nl。覆盖同源/独立来源、已有有理数占用、依赖合并、最终份预算及液路记录保持，以及内容、捕获、能力、行程、库存和不完整3事实拒绝。

运行夹具保持Accepted真实10份、后置定位、阀、吸液及等待链，在播种前通过既有waterPositionRuntime原生参考准备WATER和并行能力；独立WATER来源绑定也在播种前固定并重算hash，旧夹具默认行为保持。验证单条PAR、3个事实、精确空内容及共享/独立库存和全日志重放。主要故障覆盖旧请求/旧入口、刷盘前零发送、reserve/settle同步失败、成员缺失、UNKNOWN、关键候选篡改私存和合法哈希重放、恢复旧结算拒绝。大日志使用Buffer.equals。

回归原滴加后置排液阀与吸液等待、添加后置及独立清洗双泵。先单独提交方案再编码；typecheck、generate、lint及关键Vitest逐文件forks、单Worker、8GiB，最多3轮。保留用户文件和旧运行数据，M1-G2全验收后暂停人工审查。
