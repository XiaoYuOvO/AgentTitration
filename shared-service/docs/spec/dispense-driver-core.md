# 目标排液驱动共用核心

## 范围

DispenseDriver 抽取[加水目标排液驱动](<water-dispense-driver.md>)的阶段循环。加水通过固定装配类复用核心，当前行为保持原值。[添加目标排液](<add-dispense-driver.md>)使用同一循环和专用上下文，分别装配目标定位与排液后抬针入口。

## 受控接口

DispenseContext 保存固定任务定义、本次任务、设备和传输进度。具体上下文提供位置决策、查询资格检查和完成任务读回。动作身份、预算、来源及运行前提由具体上下文核对。

DispenseExecutionRequest 按 PositionAction 保留动作身份类型。共用结果及错误沿用 WaterDispenseExecutionResult 和现有闭合错误联合。构造参数沿用已验证执行器依赖及 UUID 工厂。

DispenseDriverScope 使用浅继承的具体类，固定提供入口捕获、阶段读回及执行器装配。装配在驱动构造时完成。4 个定位阶段采用完整静态表，分别绑定定位执行器。查询、阀及泵只暴露原执行方法。共用核心使用类型化方法子集，保留动作与请求的关联。

## 阶段与失败

共用核心保留请求深复制、快照引用复制和忙碌门禁。每次调用从具体入口上下文开始，沿原 TransferStage 完整静态表执行。原设备、零位移、暂停及查询分派保持原值。

位置暂停只有在原因是 DeviceNotReady、本次已有定位关联且具体查询资格成立时，才执行原新鲜查询。查询资格由具体上下文检查。加水仍使用 WaterPositionQueryContext.create，并将原 WaterPositionError 转换为资格不成立。

每次成功后读回当前实体，并核对任务及设备版本增量。阀或泵成功后清空定位关联；位置、零位移或查询成功后替换定位关联。Done 再次读回，调用具体完成核对并返回最近定位关联。

初始入口失配仍普通拒绝。请求受理后的首次失败阻塞驱动，保留原代码和子阶段。原预留、事实、库存、预算及日志格式保持原值。

## 加水装配

WaterDispenseDriver 作为 DispenseDriver 的浅继承包装，公开构造参数、execute 和 status 保持兼容。固定 WaterDispenseScope 使用原 WaterDispenseContext、WaterPositionExecutor、WaterPositionQueryExecutor、WaterValveExecutor 和 WaterPumpExecutor。4 个位置阶段绑定同一定位实例。

加水上下文新增查询资格方法，复用原上下文构造和错误分类。已有 WaterDriver、服务装配及调用方保持原调用方式。

## 验证

本次只抽取既有流程，复用原关键测试。独立 Worker 须保持非零及零位移的完整命令顺序、预算、余量、库存和日志重放。原同步前发送门禁、忙碌、请求隔离、阶段间额外状态、查询及阀泵失败须保持原结果。

回归完整加水驱动及生命周期提交，另回归添加目标定位、排液和末次抬针入口。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。最多 3 轮关键验证，方案及重构分别提交，添加功能另行提交。
