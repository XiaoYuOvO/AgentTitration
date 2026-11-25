# 定位、切阀与泵送

## 坐标解析

任务定义按固定布局解析来源格位、目标管或废液位。来源格位使用原点和两个格位向量合成 XY，来源深度取自动作。目标管和废液位使用布局坐标与深度。轴对象先把坐标转为定点整数，再按轴方向和标定换算目标脉冲，检查精度、行程和正深度最小步数。固定管路取水直接使用管路绑定。[位置解析](../../src/domain/transfer-location.ts) · [轴换算](../../src/domain/axis.ts) · [定位规格](../spec/transfer-and-position.md)

## 位置运动

添加和滴加先核对当前计划动作与父进度，再按取液或排液方向校验移液子进度的位置。各上下文随后按批次或份额校验预算、确认量及截止时间。添加两侧在整个格位内核对来源唯一性，滴加和滴定来源侧只在启用记录中查找。取得来源后，这些入口用同一检查匹配批次、来源版本和库存标识。滴加目标侧保留对空来源依赖的处理。[进度检查](../../src/application/actions/transfer/transfer-context-progress.ts) · [来源依赖检查](../../src/application/actions/transfer/transfer-source-dependency.ts) · [上下文规格](../spec/transfer-and-position.md#来源与目标上下文)

`nextTransferPosition` 依据当前进度与设备状态决定抬针、平移或下针。Z 已到安全高度才允许平移。MZ 命令使用当前 Z 资源版本，MXY 使用平台版本。定位上下文的 `fromParent` 从已验证的来源、目标或清洗上下文取得动作、坐标与依赖。各定位策略把动作进度映射为设备单元或直接推进，执行器以本次动作和节点身份构造预留及结算。[定位决策](../../src/application/actions/transfer/transfer-position.ts) · [定位上下文](../../src/application/actions/transfer/transfer-position-context-base.ts) · [执行策略](../../src/application/tasks/primitives/position-execution-policy.ts)

添加和滴加在取液、排液后，滴定在取液后，都由 `checkPostLiftDevice` 按[末次抬针的设备复核顺序](../spec/transfer-and-position.md#设备阶段)取得可信的针筒内容。各抬针上下文据此检查本阶段余量。添加取液要求针筒液量等于本批确认量，排液要求为空。滴加取液允许带入不足一步的余量，排液允许保留容量以内的同批余液。滴定首次取液沿用不足一步的限制，补取时允许带入同批整步余液。设备或余液检查失败时，动作保留当前进度。通过后，`decidePosition` 生成定位决策，并用所属动作的进度 Schema 校验下一节点。

滴加和滴定的来源上下文调用 `checkSourceDevice` 复核设备状态和依赖版本。该方法确认液路和泵状态已知后，调用所属动作的 `contentsMatch` 判断余液。滴定在构造上下文时核对补取子阶段，定位决策继续使用已核对的阶段。[定位上下文](../../src/application/actions/transfer/transfer-position-context-base.ts) · [滴定补取阶段](../../src/application/actions/titration/titration-refill-source-state.ts)

## 查询与直接推进

位移为零且已有可信的停止依据时，驱动提交进度推进。需要执行设备操作的分支等待匹配的终态。定位版本缺失时，查询上下文选择平台或 Z：平台检查成功终态与原观测。Z 同时检查 STATE 终态、Z 资源观测及其原始载荷相等。查询保存事实后重读任务和设备，匹配原版本才发布刷新。后续动作可引用本次位置操作及提交作为定位依据。[位置查询执行器](../../src/application/tasks/primitives/position-query-executor.ts) · [观测选择与匹配](../../src/application/tasks/primitives/position-query-support.ts)

## 阀输出

阀上下文区分取液与排液方向，绑定动作阶段、所在位置、液路及阀版本。执行器先预留，再提交 PWM 设置。成功结算保存实际输出脉宽、阀版本和证据，然后推进到相应的泵阶段。阀位依据来自驱动输出。清洗、药品取液和目标侧排液复用事务，各动作保留自己的进度和依赖。[阀执行器](../../src/application/tasks/primitives/valve-executor.ts) · [清洗阀上下文](../../src/application/actions/cleaning/clean-valve-context.ts)

## 吸入与排出

添加、滴加和滴定预留来源库存及任务在途单元。结算先核对预留与提交身份，再由所属动作按泵终态计算针筒内容。共用结算扣除本次取液量、释放本次预留，并以新的设备和库存版本更新任务进度。[来源取液](../../src/application/tasks/core/source-intake-pump-support.ts) · [库存与任务结算](../../src/application/tasks/primitives/pump-inventory-settlement.ts)

排出执行器按本次目标、阀输出、可用整脉冲、预算和行程确定命令。成功后减少针筒余量并增加目标已交付量。执行量未知时进入设备影响核对。单泵清洗按确认排液更新针筒和子节点，双泵清洗按成员确认量结算。[排出执行器](../../src/application/tasks/primitives/pump-executor.ts) · [废液排放](cleaning-engine.md#废液排放)
