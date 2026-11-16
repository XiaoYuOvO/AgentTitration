# 滴加份内实际排液泵

## 范围与受控入口

[目标排液阀](<dropwise-dispense-valve.md>)成功后处于Dispense/pump。本入口只排出已预留的selected_steps，确认后进入Dispense/lift_after。份内及累计用量同时增加，剩余内容继续保留；[安全抬针](<dropwise-dispense-lift.md>)承接已确认排液，再由[批次收尾](<dropwise-batch-commit.md>)交接。完整串联见[完整滴加驱动](<dropwise-driver.md>)。

DropwiseTargetContext增加createDispense受控入口，原create仍只支持Target。两个入口内部捕获各自父阶段，共用固定分份、份内选量、零确认量、唯一预算、来源批次和标定检查。

DropwiseDispensePumpContext消费createDispense，传输限定Pump，输入包含必需now_ms。inspectInterval只读返回Waiting或Ready，create经[实际排液门控](<dropwise-next-portion.md#只读等待与强制门控>)强制Ready；到期前不预留、不发送。结构错误映射为WaterPumpError.InvalidState，实时前提不足使用PreconditionFailed。定义与当前任务、设备深复制冻结，保持原受控上下文模式。

## 命令及实时前提

父任务为Running且无暂停、取消及在途，份下标、份量、份内及累计已送量符合固定量化总量和分份。选量大于0且不超当前份剩余量；本动作唯一预算used_steps等于累计已送量，reserved_steps等于选量，其余动作无预留。完整intake依赖与当前状态同值，来源捕获为空或唯一固定来源。

设备同步、空闲、运动许可开启且无未决影响。XYZ有参考、已知位置和停止依据，位于固定目标管布局深度。针筒能力、参考、位置、停止和资源版本有效；排液阀输出及版本正确。可信内容同来源同批、覆盖本次名义排液量且不超容量，允许保留后续份量和分数余液。

沿用syringeDispenseCommand，排液位移为-selected_steps乘固定profile.direction，使用固定速度、超时和当前针筒及阀版本；单段、有符号位移及行程约束沿用共用实现。用固定SYRINGE完整标定和adjustVolumeNl精确减量，剩余量深冻结。

## 两实体预留与结算

DropwiseDispensePumpReservation复用SyringePumpUnit、reservedSyringeDevice及原PumpTransition。预留保存父子pending和inflight_unit，当前份内及累计量、预算保持；针筒和内容按原泵规则退为未知候选。

unit.next_progress保存完整成功进度：父保持Dispense，node_index加1，份内及累计delivered_steps各加本次选量；传输进入LiftAfter，confirmed_steps等于selected_steps，两级pending为空。份下标、份量、批次下标保持。本次仍使用原传输节点。

成员效果为Dispense，源身份、批次和标定来自本次传输，目的地为固定目标管，requested_steps保存实际有符号位移，liquid_path_effect为Update。

成功结算要求当前实体仍等于原预留，派发绑定、持久化终态及完整PUMP OK事实匹配；原projectSyringeSuccess核对全部执行脉冲、方向、位置、递增资源版本和停止依据。

使用settledDispenseDevice保存精确剩余内容和CommandDerived依据，保留来源批次、阀和其他液路字段，刷新完整intake依赖；唯一目标预算reserved_steps减本次量，used_steps加本次量。来源库存保持。回执幂等沿用原结算键，不重复计量。

当前份送满且尚有下一份时，按[批次收尾计时边界](<dropwise-batch-finish.md#范围与计时边界>)，在成功结算中保存now_ms加固定间隔的deadline_at；部分份和最终份保存null。原unit.next_progress期限保持null，成功事实结算才确定截止点。

## 工厂、发送及恢复

PumpAction纳入Dropwise。完整ActionType工厂为Dropwise装配完整DropwiseStage工厂，仅Dispense支持新类，其余保持未支持。薄DropwiseDispensePumpExecutor浅继承PumpExecutor，独立范围限定未完成Dispense、当前版本、动作身份和传输节点。

私存预留、结算及日志重放经原business-pump-matching、pump_before和同一工厂完整重算。原执行器负责预留刷盘后发送、登记及终态持久化、结算再发布，无新增日志类型或业务效果。

同步失败及UNKNOWN保留此前发布状态、内容候选和预留预算，执行器阻塞继续发送；正式恢复中断任务并保留未决影响及预算。旧泵候选不能推进恢复后实体。

## 实现与验证

扩展actions/dropwise-target-context.ts的受控入口；新增tasks/dropwise-dispense-pump-context.ts、transition.ts及executor.ts，扩原pump工厂、范围及请求联合。实现和测试分别位于原application/tasks与tests/application，复用原泵事实、私存及恢复夹具。

纯候选覆盖直接复用和完整补取后的真实切阀入口、完整预留及结算、精确分数余液与跨份保留、第四份非零进度、相反资源方向和等价有理数。关键拒绝包括错误父子阶段、预算或份量、目标位置/停止依据、阀输出、内容不足/异批/容量及旧依赖、未执行全部脉冲/旧版本/UNKNOWN，以及捕获隔离和实体变化。

独立模拟Pico从两条完整入口切阀后实际排液，核对命令、针筒位置、精确内容、两层用量及预算、库存原值、完整重放及幂等。主要故障覆盖同步前零发送和范围拒绝、两阶段份内量/预算/内容/依赖篡改在私存和合法哈希重放拒绝、两阶段同步失败、UNKNOWN及恢复后拒绝旧泵候选。篡改检查之间沿用原测试PING保活。

先单独提交方案再编码。运行npm run typecheck、npm run generate、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限，回归本轮候选及执行、滴加排液阀、目标准备、原添加及加水泵。同一功能关键验证从第1轮计数最多3轮。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)；M1-G2全部验收后暂停人工审查。
