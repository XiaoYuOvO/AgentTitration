# 针筒取液执行器

[WaterIntakePumpExecutor](<../../src/application/tasks/water-intake-pump-executor.ts>)遵守[取液执行器规格](<../spec/water-intake-pump-executor.md>)，串联三实体预留、原生派发和成功结算。成功后进入 aspirate/done，[完整加水驱动](<water-driver.md>)继续准备目标排液并结算父动作。

## 请求与派发门禁

[共同取液核心](<../../src/application/tasks/intake-pump-executor.ts>)复用[泵结果及选项](<../../src/application/tasks/water-pump-execution.ts>)。[请求身份](<../../src/application/tasks/intake-pump-execution.ts>)保持具体动作关联，并与原加水请求结构兼容。入口保存冻结请求，构造时复制快照引用。活动请求串行处理，忙碌返回 executor_busy，阻塞实例保留原代码。

WaterIntakePumpExecutor 浅继承共同核心，固定[加水范围](<../../src/application/tasks/intake-pump-executor-scope.ts>)。准备按当前任务快照的 valve_water 读取来源库存，再由[静态工厂](<../../src/application/tasks/intake-pump-reservation.ts>)构造 WaterIntakePumpReservation。任务版本、动作及子节点须匹配请求。普通授权、通信代次和两次提交 UUID 在派发前核对。

[三实体预留](<intake-pump-effect-commit.md>)刷盘后，currentReservation 比较当前任务、设备和库存与完整预留替换值。库存身份取原预留第三项。授权、存储代次和通信代次保持有效后才派发。

## 事实与结算

执行器在 submit 前订阅本操作首个终态。派发携带原 PMOVE、aspirate 成员和 SYRINGE 资源，引用原预留提交 UUID。事实策略在实际发送前保存意图。

登记保存后等待原终态，再保存观察。登记失败时仍尝试保留观察。ticket、观察和登记须核对同一操作、代次、Pico 编号和结果。

原终态刷盘后，执行器读取当前三实体。原不透明预留核对完整状态及事实，再通过[取液草稿](<../../src/application/tasks/intake-pump-effect-draft.ts>)提交结算。刷盘回执和授权有效时返回成功。

成功确认针筒内容和来源，扣减库存并释放本次占用。预算及累计已送量保持原值。原排液执行器继续处理目标管排液。

## 故障与诊断

预留同步失败时保留原实体并阻塞，设备派发次数为 0。预留发布后的失败保留在途单元、未知针筒候选和库存占用，后续调用返回 executor_blocked。

登记、观察、结算同步失败及 UNKNOWN 均保留原预留。未持久化证据由事实策略保留。实例 status 保存原阻塞代码，操作 UUID 关联完整日志。执行结束时解除本操作订阅。

## 验证入口

[取液执行器测试](<../../tests/application/water-intake-pump-executor.test.ts>)由已提交取液准备起步。独立模拟 Pico Worker 分别验证非零抬针和零位移后切阀、取液及完整日志重放。

测试覆盖刷盘前旧状态可见、请求复制、忙碌和旧请求拒绝。三实体逐项注入同版本内容变化，核对派发前拒绝。故障测试覆盖预留、登记、观测、结算及通信和存储代次变化。UNKNOWN 验证原预留保留及订阅释放。

共同核心第 1 轮通过 2 个文件、38 项测试。其中取液执行器 18 项，完整加水驱动 20 项。

类型检查及构建通过。lint 为 0 条错误、94 条复杂度警告。完整动作编排见[加水驱动说明](<water-driver.md>)。服务准入见[单加水受理](<service-water.md>)。
