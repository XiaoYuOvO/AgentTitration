# 滴定机械执行与计量

动作顺序和设备条件见[滴定规格](<../spec/action-titrate.md>)，项目交付、加液窗口和恢复见[滴定视觉协作](<titration-vision.md>)。[TitrationRunDriver](<../../src/application/tasks/titration/titration-run-driver.ts>)衔接启动、有限段与补取、最终判断及动作完成。

## 启动检查与机械准备

[TitrationStartDriver](<../../src/application/tasks/titration/titration-start-driver.ts>)核对任务版本和当前动作，提交[启动检查](<../../src/application/tasks/titration/titration-inspection-commit.ts>)。检查用固定任务定义与实时液路决定从来源准备或目标准备继续，并建立视觉会话身份。驱动先交付固定项目、等待相机与模型就绪并保存事实，再开始取液或目标准备。就绪超时或加载失败可以在机械操作前保存普通暂停。

[来源取液准备](<../../src/application/tasks/titration/titration-intake-preparation.ts>)根据固定来源批次、可信余量、库存、针筒容量与行程计算取液量。[传输驱动](<../../src/application/tasks/titration/titration-transfer-driver.ts>)执行定位、下针、切换取液阀、吸液和抬针，吸液以已确认脉冲结算库存与针筒内容。[目标准备](<../../src/application/tasks/titration/titration-target-preparation.ts>)固定本次目标位置，随后定位、下针并设置排液阀。目标准备完成后才建立初始加液窗口。

## 有限段派发与结算

[有限段上下文](<../../src/application/tasks/titration/titration-segment-context.ts>)核对当前窗口、目标机械位置和液路，以固定标定量化请求体积，校验预算与泵行程。超过预算的请求整段拒绝，附带可执行额度。预留由 [TitrationSegmentExecutor](<../../src/application/tasks/titration/titration-segment-executor.ts>)经[耐用设备事务](<../../src/application/tasks/primitives/durable-device-transaction.ts>)持久化，随后复核在途单元、视觉绑定、存储纪元和通信纪元。

设备发送器先刷盘发送意图，再提交 AT1 PMOVE。登记与终态证据分别保存，结算核对操作身份、编号、纪元和脉冲证据。确认排液的提交一起更新任务预算、针筒内容和设备投影。未知执行量通过[故障暂停](<../../src/application/tasks/titration/pause-unknown-titration-dose.ts>)保留未决影响，转入故障处理。相同请求按已保存的预留或结算返回历史结果。

## 补取

预算允许但可信余量不足时，[补取准备](<../../src/application/tasks/titration/titration-refill-preparation.ts>)生成补取路径，[补取提交](<../../src/application/tasks/titration/titration-refill-commit.ts>)关闭当前窗口并保存原请求未受理。[TitrationDoseDriver](<../../src/application/tasks/titration/titration-dose-driver.ts>)经同一传输驱动返回来源，在确认计量后返回原目标并重新切阀。补取后的新窗口关联补取记录与切阀事实，视觉端随后发出新的请求。

## 终点确认与余液处置

预算不足一个最小可执行段时，驱动在[最终判断开始提交](<../../src/application/tasks/titration/prepare-titration-final-review.ts>)保存判断标识和截止时间。[TitrationFinishDriver](<../../src/application/tasks/titration/titration-finish-driver.ts>)等待视觉端结果或超时，通过[判断结算](<../../src/application/tasks/core/resolve-titration-final-review.ts>)保存结论。仍需加液或超时进入普通预算暂停。提前自然终点在原段结算且设备状态可确认时由[运行控制提交](<../../src/application/tasks/titration/record-titration-vision-control.ts>)保存，沿用已确认计量。两类终点使用同一余液检查和收尾路径。

完成结论由[余液检查](<../../src/application/tasks/titration/prepare-titration-residue.ts>)绑定到原动作和终点事件。可信空针筒直接进入收尾，可信余液进入普通暂停。针筒内容、停止状态或运动影响未知时，服务发布锁定暂停并保留核对依据。

现场清空后，CLI 的 `task resume --residue-disposition` 接收 JSON 声明，MCP 的 `resume_execution` 接收同一结构。[管理入口](<../../src/application/service-titration-management.ts>)核对当前服务身份、任务版本、计划修订、暂停标识、终点事件和设备状态版本。普通余液暂停允许恢复。已锁定的任务交由[人工核对](<../../../docs/spec/reconciliation.md>)处理。

若现场清空改变了泵位，[模拟设备适配器](<../../src/infrastructure/runtime/runtime-residue-reference.ts>)读取系统与注射泵状态，撤销运动许可并按当前资源版本提交 `REF SYRINGE`。随后读取 `STATE SYRINGE` 确认停止与参考位置，再恢复运动许可。原始观测保留管理请求、任务、动作及通信纪元。若泵位已匹配且运动许可有效，服务复用当前可信依据。

[处置提交](<../../src/application/tasks/titration/dispose-titration-residue.ts>)原子保存现场声明、空针筒状态和任务恢复。重建泵位时，提交同时引用已保存的终点与本次位置观测。[持久化匹配器](<../../src/infrastructure/persistence/business-titration-lifecycle-matching.ts>)在写入与回放时核对两项依据。原终点、预算与实际交付量沿用暂停前的值。

## 后置清洗与动作交接

[终点抬针](<../../src/application/tasks/titration/titration-endpoint-lift.ts>)核对安全高度。需要移动时保存运动回执，已在安全高度时依据已发布状态推进。清洗次数为零时直接进入完成提交。正次数由抬针提交建立清洗子进度，使用计划次数与快照中的后置废液位。[共用清洗驱动](<cleaning-engine.md>)执行定位、取液、等待、按固定路线排放及末轮抬针。

[动作完成](<../../src/application/tasks/core/complete-titration.ts>)以原终点与末次抬针为依据。正次数还要求废液位、计划循环数和空针筒相符，清洗来源按已确认脉冲结算。结果保存原动作身份、已用脉冲和终点。计划含后续动作时，任务调度器从下一个动作继续。
