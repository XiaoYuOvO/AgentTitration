# 滴加来源针筒取液

## 范围与当前前提

[来源取液阀](<dropwise-intake-valve.md>)成功后，滴加处于 Aspirate/pump。本模块负责来源针筒取液、三实体私存重算、发送和重放。成功后父阶段保持 Aspirate，传输进入 LiftAfter，确认所选脉冲，由[取液后安全抬针](<dropwise-intake-lift.md>)承接；完整串联见[完整滴加驱动](<dropwise-driver.md>)。

DropwiseSourceContext 增加 createAspirate，原 create 继续限定 Source。两个入口由内部捕获函数限定固定父阶段，共用当前任务、来源和分份预算核对，传输确认量保持 0。

DropwiseIntakePumpContext 消费 createAspirate 捕获，要求 TransferStage.Pump，结构错误映射为 WaterPumpError.InvalidState，实时前提不足使用 PreconditionFailed。已知内容为空或同来源同批、不足一个完整标定脉冲的分数余液；完整分份、预算、补取量和完整来源依赖沿用来源上下文。

设备须同步、空闲、许可已知开启且无未决影响。XYZ 参考、位置和停止有效，实际位于固定网格来源及 source.depth_z。针筒能力、参考、位置、停止和版本有效。阀版本有效，输出等于 transfer_valve.intake_us。

## 命令与精确计量

原添加取液的网格来源库存捕获、取液命令与有理数增减先独立提取到 source-intake-pump-support.ts，再由添加和滴加复用。共用入口接收 AddSourceContext 或 DropwiseSourceContext 受控类，使用原字段和数值规则。添加候选、体积及结算保持原行为；不增加运行注册或新类别。

当前库存须唯一、结构有效、已知且无未决影响，实体、来源、批次及版本匹配父捕获。可用量为 remaining 减 reserved，本次不重新选量。

amount 仅为 selected_steps 的固定标定名义体积。contents_after 为原分数余液加 amount，须不超过容量。预留、库存扣减和释放只使用 amount，原分数余液不再次计入来源库存。这两个体积必须分开保存并精确运算。

命令复用原资源 speed_raw、operation_timeout_ms 和 direction，逻辑正向选量乘资源方向形成带符号位移。当前位置、终点、单段、速度、期限和 AT1 边界沿用原网格来源检查。

## 三实体预留与结算

DropwiseIntakePumpReservation 复用原 SyringePumpUnit、设备预留、任务更新和 intakePumpTransition。成员为 task/aspirate，去向 syringe，绑定传输子节点、来源、批次、固定标定及带符号位移。

预留保持 Aspirate/pump，设置父、子在途及 inflight_unit。针筒位置、板计数、停止和内容变为未知候选，保留原分数内容。库存仅增加 amount 的占用，remaining、份状态、累计已送量及预算保持原值。

成功结算要求当前任务、设备和库存仍等于预留；完整 PMOVE SYRINGE 的请求、发送及板增量等于带符号位移，资源版本递增，身份和持久化回执匹配。

结算扣减 remaining 并只释放本次 amount，保留原占用。内容为 contents_after，来源和批次保持，last_source 使用固定布局；同来源依据使用 ActionType.Dropwise，清除旧液路失效，last_completed_action 保持原值。

结算清空在途，刷新设备和结算后来源库存依赖。父 node_index 增加 1，Transfer.confirmed_steps 等于 selected_steps，进入 LiftAfter。份下标、份量、份内和累计已送量、批次下标及预算保持原值。

## 工厂、发送与恢复

createIntakePumpReservation 增加完整 DropwiseStage 静态表，仅 Aspirate 使用新取液类。IntakePumpAction 增加单个 Dropwise 成员，DropwiseIntakePumpExecutor 浅继承原执行器，独立范围核对当前版本、Aspirate、动作身份和传输子节点，库存身份来自捕获依赖。

预留、意图、登记、观测及结算沿用[三实体提交](<intake-pump-effect-commit.md>)。写入和重放经同一工厂从私存及原 intake_before 重算全部候选，不新增日志事件。完整成功前不扣减剩余库存；UNKNOWN 和同步失败保留原预留与占用并阻塞。正式恢复中断任务，保留待核对库存和未决操作并拒绝旧结算。

## 实现与验证

新增 tasks/dropwise-intake-pump-context.ts、dropwise-intake-pump-transition.ts 和 dropwise-intake-pump-executor.ts，扩展原来源上下文、工厂及范围，使用现有枚举、精确数值、深冻结和发送核心。

纯候选验证空内容和同来源分数余液、跨份选量、正负资源方向、非整数标定体积、有理数库存及原占用，断言库存只扣新取体积而内容包含余液。旧库存、量不足、容量不足、错来源内容/位置/阀/阶段须拒绝；非完整执行、UNKNOWN、身份和任一三实体改变须拒绝结算。

独立模拟 Worker 从真实 Accepted、检查、准备、来源定位和取液阀开始执行 PMOVE，核对精确内容、库存和固定份原值，完整重放及原回执。关键持久化覆盖预留同步前三实体旧值与零发送、旧版本/父节点/添加范围、预留及结算的份进度和库存篡改在私存及合法哈希重放拒绝、结算同步失败、UNKNOWN 保留分数候选及库存占用、正式恢复和旧结算拒绝。

先单独提交方案。共用逻辑提取单独验证并提交，再编码滴加行为。类型检查、构建、139份契约生成及 lint，测试按文件、Vitest forks、单 Worker、8GiB 堆上限运行。滴加关键验证从第1轮计数最多3轮，回归原添加、加水取液与滴加阀。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。
