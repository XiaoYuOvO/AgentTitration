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

## 最终判断与抬针

预算不足一个最小可执行段时，驱动在[最终判断开始提交](<../../src/application/tasks/titration/prepare-titration-final-review.ts>)保存判断标识和截止时间。[TitrationFinishDriver](<../../src/application/tasks/titration/titration-finish-driver.ts>)等待视觉端结果或超时，通过[判断结算](<../../src/application/tasks/core/resolve-titration-final-review.ts>)保存结论。仍需加液或超时进入普通预算暂停。

完成结论先经过[余液检查](<../../src/application/tasks/titration/prepare-titration-residue.ts>)。已知余液进入普通暂停，未知液路或未决影响进入锁定暂停，确认空针筒后执行[安全抬针](<../../src/application/tasks/titration/titration-endpoint-lift.ts>)。已经位于安全高度时，以状态依据推进。动作完成由[完成提交](<../../src/application/tasks/core/complete-titration.ts>)保存，任务调度器再交接后续动作。

当前完成路径要求后置清洗次数为零。余液检查在普通暂停中保存终点和暂停依据。
