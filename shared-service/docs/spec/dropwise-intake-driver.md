# 滴加来源取液连续驱动

## 范围与入口

DropwiseIntakeDriver使用[共用阶段核心](<dispense-driver-core.md>)串联已准备来源批次的定位、查询、切阀、吸液和安全抬针。入口为Dropwise/Source且传输Lift，完成返回Aspirate/Done，父动作保持未完成，调用方再提交[目标准备](<dropwise-target-commit.md>)。

请求按ActionType.Dropwise绑定任务版本、动作身份、动作下标和来源传输节点。结果、闭合错误及构造依赖沿用共用驱动，不新增日志事件、业务提交或定位锚点。[完整滴加驱动](<dropwise-driver.md>)调用本驱动，并通过[目标连续驱动](<dropwise-dispense-driver.md>)承接排液与等待；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 受控上下文

DropwiseIntakeDriverContext保存固定定义、本次DropwiseSourceContext与now_ms。初始捕获核对请求版本和Source/Lift；后续读回继续核对原动作、下标和传输节点，复用固定定义及当前实体。固定分份、预算、来源、标定、批次和选量沿用原受控上下文。

完整TransferStage静态读取器表固定装配：

| 子阶段 | 捕获入口 |
|---|---|
| Lift、Move、Lower、Valve | DropwiseSourceContext.create |
| Pump | DropwiseSourceContext.createAspirate |
| LiftAfter、Done | DropwiseSourceContext.createIntakeLift |

来源位置决策使用DropwiseSourcePositionContext，吸液后抬针使用DropwiseIntakeLiftContext。查询资格使用DropwiseSourcePositionQueryContext。原TransferPositionError转为共用InvalidState，WaterPositionError及TransferPositionError表示查询资格不成立，其他异常继续阻塞。

Done通过DropwiseTargetContext.create复核已吸内容、安全高度、份内剩余量、预算和设备前提，返回当前已提交任务及末次抬针关联，不自行提交目标准备。[准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)贯穿来源定位、吸液单元和成功抬针，后续份原deadline保持。

## 固定装配与发布

DispenseAction显式增加ActionType.Dropwise，仍是共用阶段独立子集。DropwiseIntakeScope浅继承原Scope，Lift/Move/Lower绑定原DropwiseSourcePositionExecutor，LiftAfter绑定DropwiseIntakeLiftExecutor，查询、阀和泵分别绑定原滴加来源入口。

共用循环保持原静态阶段表、请求和快照引用隔离、忙碌门禁及逐步版本核对。取液沿原三实体预留与结算，库存占用、精确扣减、设备内容及来源依赖由原执行器和私存重算负责。份下标、份量、份内与累计已送量、目标预算和原deadline保持。

初始失配普通拒绝且实例可重试；运行期间首个失败阻塞驱动，保留原错误。同步失败及UNKNOWN保留已发布状态或原三实体预留，停止后续抬针。目标准备和实际排液继续经过原候选及执行器。

## 文件与验收

生产新增application/tasks/dropwise-intake-driver-context.ts和dropwise-intake-driver.ts，共用范围只修改dispense-driver-scope.ts。静态表、具体类及override沿用现有添加取液驱动写法。

独立模拟Pico验证首份空内容及同来源分数内容的一次连续取液，核对精确余液、库存扣减、来源依赖、安全高度、预算与两层计量保持、正确返回关联和完整重放。另从真实首份排空及Interval交接进入后续份来源准备，执行同一驱动并核对原期限传递和目标准备。

关键故障覆盖初始版本/身份/预算拒绝、同步前旧值及忙碌隔离、首次推进或吸液预留失败、吸液成功结算失败，以及UNKNOWN保留库存占用且不再抬针。回归原滴加来源定位、吸液与抬针、添加取液及加水连续驱动。

先单独提交方案后编码。执行npm run typecheck、npm run generate和npm run lint；Vitest按文件使用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。长流程夹具每500ms发送PING，关闭时清理定时器并等待在途心跳。关键验证最多3轮，保留用户文件和旧运行数据；M1-G2全部验收后暂停人工审查。
