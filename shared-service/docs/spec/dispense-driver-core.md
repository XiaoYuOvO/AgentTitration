# 取排液阶段驱动共用核心

## 范围

DispenseDriver 提供传输阶段的定位、查询、阀、泵和安全抬针循环。[加水目标排液](<water-dispense-driver.md>)与[添加目标排液](<add-dispense-driver.md>)通过专用上下文固定装配。[添加来源取液](<add-intake-driver.md>)与[滴加来源取液](<dropwise-intake-driver.md>)使用同一阶段循环，分别装配原来源定位和三实体取液入口。

## 受控接口

DispenseContext 保存固定任务定义、本次任务、设备和传输进度。具体上下文提供位置决策、查询资格检查和完成任务读回。动作身份、预算、来源及运行前提由具体上下文核对。

DispenseExecutionRequest 按独立 DispenseAction 子集保留动作身份类型。该子集显式包含ActionType.Water、ActionType.Add和ActionType.Dropwise，绑定共用阶段所需的定位、查询、阀和泵入口；其他定位动作不自动进入该子集。[滴加来源取液](<dropwise-intake-driver.md>)固定装配原滴加执行器。DispenseDriver、Scope、执行器集合与阶段服务使用同一约束。共用结果及错误沿用 WaterDispenseExecutionResult 和现有闭合错误联合。构造参数沿用已验证执行器依赖及 UUID 工厂。

DispenseDriverScope 使用浅继承的具体类，固定提供入口捕获、阶段读回及执行器装配。装配在驱动构造时完成。4 个定位阶段采用完整静态表，分别绑定定位执行器。查询、阀及泵只暴露原执行方法。共用核心使用类型化方法子集，保留动作与请求的关联。

## 阶段与失败

共用核心保留请求深复制、快照引用复制和忙碌门禁。每次调用从具体入口上下文开始，沿原 TransferStage 完整静态表执行。原设备、零位移、暂停及查询分派保持原值。

位置暂停只有在原因是 DeviceNotReady、本次已有定位关联且具体查询资格成立时，才执行原新鲜查询。查询资格由具体上下文检查。加水仍使用 WaterPositionQueryContext.create，并将原 WaterPositionError 转换为资格不成立。

每次成功后读回当前实体，并核对任务及设备版本增量。取液泵的库存实体由原执行器核对及结算，任务和设备仍各增加 2。阀或泵成功后清空定位关联；位置、零位移或查询成功后替换定位关联。Done 再次读回，调用具体完成核对并返回最近定位关联。

初始入口失配仍普通拒绝。请求受理后的首次失败阻塞驱动，保留原代码和子阶段。原预留、事实、库存、预算及日志格式保持原值。

## 加水装配

WaterDispenseDriver 作为 DispenseDriver 的浅继承包装，公开构造参数、execute 和 status 保持兼容。固定 WaterDispenseScope 使用原 WaterDispenseContext、WaterPositionExecutor、WaterPositionQueryExecutor、WaterValveExecutor 和 WaterPumpExecutor。4 个位置阶段绑定同一定位实例。

加水上下文新增查询资格方法，复用原上下文构造和错误分类。已有 WaterDriver、服务装配及调用方保持原调用方式。

## 验证

共用循环复用原关键测试。独立 Worker 须保持完整命令顺序、预算、余量、库存和日志重放。同步前发送门禁、忙碌、请求隔离、查询及阀泵失败须保持原结果。取液连续驱动另核对三实体库存占用和成功扣减。

回归加水和添加目标排液，并验证来源取液至目标准备的连续衔接。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。关键验证最多 3 轮，方案与代码分开提交。
