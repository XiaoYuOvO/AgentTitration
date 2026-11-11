# 添加后置清洗首次双泵

## 范围

[后置排液阀](<post-clean-dispense-valve.md>)进入 ParallelDispense 后，本入口发送同板 PAR，成员固定为 PMOVE SYRINGE 和 PMOVE WATER。完整成功确认空针筒、结算 WATER 库存并进入 LiftAfter。[末次抬针](<post-clean-lift-after.md>)承接末次液路循环，中间循环由[循环交接](<post-clean-cycle.md>)继续取液。范围覆盖首次已送满添加批次的各次合法后置循环。

## 后置上下文及独立参数

PostCleanContext.createParallel 限定 ParallelDispense 和空期限。入口共用固定添加身份、全量、唯一已用预算及合法循环下标检查，捕获来源须匹配固定 syringe_clean。原 create、createFilled 和 createDispenseValve 保留各自阶段及来源范围。

CleanParallelContext.createPost 选取固定 post_clean 策略，原 create 继续选取 pre_clean。两入口共用清洗液内容、来源库存、设备和行程检查。针筒内容须等于后置固定取液名义量。针筒排液须与取液等量反向，WATER 固定位移须为正。

阀输出须等于本次策略的 dispense_us。XYZ 仍位于固定后置废液位及下针深度，参考和停止依据须有效。两泵参考、位置、停止、能力及资源版本已知，PAR_SYRINGE_WATER 能力有效。运动许可及设备同步沿用原门禁。

命令分别使用 post_clean.syringe_dispense 和 water_dispense，按各资源方向转换协议位移。位移、速度、行程和期限沿用原 AT1 边界。两个成员分别使用 SYRINGE 和 WATER 标定及原成员影响类型。

## 三实体与库存

CleanParallelReservation.createPost 共用原单元、三实体预留和成功结算。进入双泵时重新读取清洗液及 WATER 来源库存，核对清洗液原捕获版本。两种来源相同时合并依赖。

预留仅增加 WATER 本次名义量的库存占用。针筒取液已扣除的清洗液保持原值。两泵和针筒内容退为未知候选，设置两级在途及 inflight_unit，阶段保持 ParallelDispense。添加预算和已送量保持原值。

完整成功仍要求两个独立成员及组终态共 3 个不同事件。组和成员须同属原操作、实例、通信代次及 Pico 编号。原组成员与独立观测同值，计数及资源版本沿用原完整成功检查。

结算投影两泵位置及停止依据，确认已知空针筒并清空内容来源。last_source、last_completed_action 及原失效记录保持原值。WATER 库存精确扣减并释放本次占用，独立清洗液库存保持原值。成功进入 LiftAfter，刷新两泵及来源依赖。

## 发送、私存和重放

后置发送器浅继承 CleanParallelPumpExecutor，通过受控匹配和预留方法选择后置入口。独立匹配限定 PostClean/ParallelDispense 及当前任务版本、动作和清洗节点。原前置发送器保留前置范围。

原三实体预留同步成功后复核当前实体、授权及通信代次，再发送单条 PAR。原登记、两个成员和组终态按原流程保存。缺少观测、UNKNOWN 或结算失败时保留三实体预留和 WATER 占用。

双泵预留工厂使用完整 AddStage 静态表及具体类，分别选择前置、后置或未支持入口。私存预留和原基值结算均通过该工厂重建。完整重放使用相同原事实规则及 clean_parallel_pump 日志格式。

正式恢复中断任务，保留在途、WATER 占用及未知影响。独立清洗液库存保持原值，恢复后的实体拒绝旧成功结算。后置末次抬针及循环交接分别使用专用入口。末次抬针后交给[父动作收尾](<add-completion.md>)。

## 验证

纯候选从实际取液、原期限等待及后置排液阀构造。独立后置配置使用针筒 -10000 脉冲、速度原始值 777，以及 WATER 7000 脉冲、速度原始值 888。验证两个成员计量及共享、独立来源。针筒当前 250000 nl 仅排空，WATER 新增 122500 nl 用量。

独立 Worker 在初始化前固定后置配置和来源绑定，先准备 WATER 参考。主路径验证单条 PAR、3 个原观测、空针筒、精确库存及完整重放。另保留实际完整添加后进入后置双泵的路径。

预留和结算中的预算、来源、内容、库存或下一阶段篡改须在私存与合法哈希重放中拒绝。故障覆盖同步前零发送、两阶段同步失败、缺少成员、UNKNOWN 及恢复后旧成功结算拒绝。回归原前置双泵候选、提交和发送，以及后置排液阀与取液。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
