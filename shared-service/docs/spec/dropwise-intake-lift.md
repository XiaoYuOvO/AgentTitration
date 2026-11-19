# 滴加取液后的安全抬针

## 范围与当前前提

[来源取液泵](<dropwise-intake-pump.md>)完整成功后，滴加处于 Aspirate/lift_after。本入口复用原定位运动、两实体提交及发送流程，将 Z 抬至安全高度 0。成功后保持 Aspirate，传输进入 Done，由[目标准备](<dropwise-target-commit.md>)承接；完整串联见[完整滴加驱动](<dropwise-driver.md>)。

DropwiseSourceContext 增加 createIntakeLift，限定 Aspirate 且 confirmed_steps 等于 selected_steps。原 create 和 createAspirate 继续要求确认量为 0。内部捕获共用当前 Running、动作身份、固定分份、预算、来源、批次及标定核对。

DropwiseIntakeLiftContext 浅继承来源上下文，限定 LiftAfter。暂停、取消、清洗子进度和两级在途为空，deadline遵守[下一份准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)并原值保留。份下标、份内及累计已送量、批次、原选量和预算保持。

## 内容与运行前提

液路、针筒内容、位置和停止依据须已知，设备无未决影响，针筒停止且资源版本有效。完整 intake 依赖须匹配当前设备并保留结算后库存版本。

内容来源和批次须等于传输；内容不得超过固定容量。使用固定完整标定计算确认脉冲的名义体积，从实际内容精确减去该体积，差额必须非负且不足一个完整标定脉冲。差额为 0 表示原内容为空，正分数表示原分数余液。该核对沿用取液前“无完整可排脉冲”前提，允许等价有理数表示。

物理依据未知时返回锁定 DeviceUnknown。已知内容、停止或依赖失配返回普通 PreconditionFailed。针筒资源版本缺失返回 DeviceNotReady。结构或阶段失配抛 TransferPositionError。

## 运动与提交

复用 nextTransferPosition 的 LiftAfter，Z 的参考、能力、通信、许可、模式、行程和命令参数使用原定位核心。非零位移生成 MZ；已在 0 且停止未知生成 MZ0；已在 0 且停止确认生成单任务 position_advance，可缺少 Z 运动版本。非零运动缺版本时按原规则暂停。本入口不新增位置查询。

成功候选增加父 node_index，传输进入 Done，保留父阶段及选量、确认量和份进度。DropwiseIntakeLiftReservation 复用原 PositionUnit：预留保存完整下一进度与两级在途，Z 退为未知候选；完整成功事实刷盘后清空在途，刷新取液依赖并保存[管理状态](<service-dropwise.md#后台执行与原期限>)。

抬针只更新任务和设备，库存、针筒内容及资源、液路保持原值。prepareDropwiseIntakeLiftAdvance 复用原单任务进度候选。私存预留、结算、零位移推进及重放都经同一工厂重算，不新增日志事件。

## 工厂与执行范围

原完整 DropwiseStage 定位工厂表的 Aspirate 装配新抬针工厂，Source 沿用来源定位，其余阶段保持原语义。新工厂支持运动和零位移推进，query 保持未支持。DropwiseIntakeLiftExecutor 浅继承 PositionExecutor，独立范围限定 Aspirate/lift_after、当前任务版本、动作身份和传输子节点。

预留刷盘后才发送，原登记和终态分别保存。UNKNOWN 与同步失败保留原两级预留、已确认内容和库存并阻塞。正式恢复中断任务，保留针筒内容候选，旧抬针结算不能推进。

## 实现与验证

新增 actions/dropwise-intake-lift.ts、tasks/dropwise-intake-lift-transition.ts、dropwise-intake-lift-advance.ts 和 dropwise-intake-lift-executor.ts。沿用原生枚举、受控上下文、浅继承、具体类完整静态分派和精确数值函数。

纯候选从真实取液成功构造，覆盖空或分数余液、非零份进度、等价分数、抬至 0、单任务零位移推进及停止未知的 MZ0，核对来源依赖、内容和预算原值。错误来源、少于名义体积、差额达到完整脉冲、容量不足、确认量失配、旧依赖或未知状态须拒绝或暂停。错误身份、UNKNOWN 和实体变化阻止成功结算。

独立模拟 Worker 串联真实 Accepted、检查、准备、来源定位、取液阀和泵，再执行抬针。覆盖空内容和分数余液的成功交接与完整重放；预留同步前零发送、旧版本/父节点/来源与添加范围拒绝；预留和结算的份状态或来源依赖篡改在私存及合法哈希重放中拒绝；两阶段同步失败、UNKNOWN、正式恢复与旧结算拒绝。

先单独提交方案再编码。类型检查、构建、契约生成及 lint；Vitest 按文件 forks、单 Worker、8GiB 堆上限运行，回归滴加取液泵及原添加和清洗抬针。本功能关键验证从第1轮计数最多3轮。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。
