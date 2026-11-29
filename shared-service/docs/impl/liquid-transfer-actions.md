# 加水、添加与滴加

## 任务包入口

移液任务由 `tasks/transfer/water`、`add` 和 `dropwise` 分别装配。各包从自己的 `index.ts` 提供受理、驱动、控制、重放和测试所需的接口。加水保留取水库存复读，添加保留批量与清洗交接，滴加保留份额、绝对截止时间、余液处置及暂停后续跑。加水阀与任务共同使用的纯状态上下文由动作层提供。

`shared` 保存共用排液阶段、执行契约及添加和滴加的生命周期发布。定位、查询、阀、取液泵和排液泵共用设备执行器，具体策略由所属动作静态装配。阶段交接、库存复核、暂停原因和结算数据由对应动作决定。同一转换仅有参数转交的实现可以直接复用。

移液各包以及共用设备原语和清洗包只从各自的 `index.ts` 对外导出值与类型。包内直接引用实现文件。类型检查、深层导入检查、经过任务模块的静态运行时依赖环检查及现有测试共同验证这些边界。

## 来源与批量

任务定义保存来源、批次、库存绑定和泵标定。准备上下文根据针筒已有内容、目标剩余量、库存、容量、行程和单段上限选择整数脉冲。小于一步的分数余量仍占容量。吸入确认量从来源库存扣除。向目标排出的确认量才增加动作预算的已用脉冲。批次进度保存本批选定量、已交付量与来源依赖，下一批继续使用固定标定。[加水生命周期](../../src/application/actions/water/water-lifecycle-context.ts) · [取液换算](../../src/domain/intake-volume.ts) · [移液规格](../spec/transfer-and-position.md)

添加定位共用设备未知状态和注射泵能力的检查。来源定位先核对空针筒及来源依赖，目标定位先核对设备就绪，各自决定暂停原因。添加和滴加共用移液命令与在途单元的匹配，以及手动暂停后对已确认步数的检查。各动作先处理自己的清洗状态，滴加另识别余液暂停。

清洗取液、滴加下一份和加水生命周期在决策时共用设备同步、运动许可和未决影响检查。各入口按用途核对泵版本、位置范围及液路。构造泵命令时共用单位相同的有向脉冲、行程及速度范围判定。泵种类、吸排方向、阀版本及错误由命令入口确定。

## 加水

服务对新任务固定加水水路，再根据已发布液路状态和计划顺序展开需要的前置清洗。固定计划进入预检、库存汇总及任务受理，受理事件同时记录原始计划。加水开始前核对最近完成的同目标移液，或当前任务中已完成的相邻液路清洗步骤。依据变化时在加水发令前阻断。旧任务快照按已固定的水源及阀位解释。

`WaterDriver` 读取当前针筒内容并使用清洗水源的同批余液。余量不足时，抬针至安全高度，切到清洗吸入阀位，再由注射泵取液。取液结算保存库存与针筒状态。随后定位目标管、切到放出阀位、排液、抬针。交付量不足时继续分批。收尾提交保存加水及目标管的液路依据。[加水驱动](../../src/application/tasks/transfer/water/water-driver.ts) · [取液准备](../../src/application/tasks/transfer/water/water-intake-preparation.ts) · [加水规格](../spec/action-water.md)

加水的泵、阀和定位上下文共用当前加水动作与任务身份检查。涉及同一来源时，取液阀与抬针定位按当前配置核对来源编号、批次及版本。各上下文再校验本阶段的方向、脉冲数和依赖。

## 添加

检查阶段验证针筒已知为空，按[液路依据](../spec/liquid-path-and-cleaning.md#液路状态)选择来源准备或前置清洗。已知非空进入普通暂停，液路未知或存在未决影响时进入锁定。药品取液先定位固定来源格位，使用动作给出的深度下针。取液阀和泵成功结算后抬针，再定位目标管。来源库存按确认吸入量扣减，目标预算按确认排出量结算。[添加检查](../../src/application/actions/add/add-inspection-context.ts) · [取液驱动](../../src/application/tasks/transfer/add/add-intake-driver.ts) · [添加规格](../spec/action-add.md)

`prepareAddBatchFinish` 在本批排液、抬针后比较总交付量。未达目标时返回来源准备下一批。达到目标时按计划建立后置清洗进度或直接收尾。提交添加结果时一并更新液路依据。下一个动作由任务注册表接手。[批次收尾](../../src/application/tasks/transfer/add/add-batch-finish.ts) · [添加完成](../../src/application/tasks/transfer/add/add-completion.ts)

## 滴加

滴加和滴定分别校验本动作的初始进度与预算，再由 `inspectTransferResidue` 按[余液检查规格](../spec/transfer-and-position.md#滴加与滴定的余液检查)核对液路、容量、来源格位、位置和批次。它返回失败原因或可排出的整脉冲数。各动作据此处理来源不可用、生成暂停或推进自己的阶段。[共用余液检查](../../src/application/actions/transfer/inspect-transfer-residue.ts) · [滴加检查](../../src/application/actions/dropwise/dropwise-inspection.ts) · [滴定检查](../../src/application/actions/titration/titration-inspection.ts)

滴加分别记录批次和份额。同来源同批次的可信药品余量可以用于首份。总量一次量化为总脉冲，按固定份数分配。每份可能用多批取液完成。每次排液只采用该份剩余量与针筒可供整脉冲中的可用量。当前份尚未送完时，若余量足够，继续目标阶段。否则返回来源补取。非末份的最后一次排液结算保存下一份的最早排液时间。此次抬针和批次收尾结束后，驱动推进份下标。准备和定位可在等待期间进行。[份额计算](../../src/domain/dropwise-portion.ts) · [下一份准备](../../src/application/tasks/transfer/dropwise/dropwise-next-portion.ts) · [滴加规格](../spec/action-dropwise.md)

总量交付完毕后，零次后置清洗允许保留可信余量。要求清洗且余液已知非空时，批次提交写入普通暂停及余液原因。服务收到本次授权的恢复请求后核对暂停、动作和设备；需要重建注射泵参考时取得 REF 与 STATE 依据。余液处置提交将现场声明、空针筒状态及恢复进度一起刷盘。驱动继续原后置清洗，确认末次抬针和空针筒后提交滴加结果并交接下一动作。[批次收尾与暂停](../../src/application/tasks/transfer/dropwise/dropwise-batch-finish.ts) · [现场确认](../../src/application/service-residue-confirmation.ts) · [余液处置](../../src/application/tasks/transfer/dropwise/dispose-dropwise-residue.ts) · [完成条件](../../src/application/tasks/transfer/dropwise/dropwise-completion-context.ts)

## 共用排液驱动

`DispenseDriver` 通过动作专用上下文、阶段表和执行器推进目标侧操作。各动作负责目标、进度、预算及完成条件。定位、阀和泵执行器负责设备事实。每次推进都检查提交后的任务和设备。设备结算边界已发布暂停或取消时，驱动先处理控制结果，再决定是否进入下一阶段。[共用驱动](../../src/application/tasks/transfer/shared/dispense-driver.ts) · [动作接口](../../src/application/tasks/transfer/shared/dispense-driver-scope.ts) · [定位与阀泵](position-valve-pump.md)
