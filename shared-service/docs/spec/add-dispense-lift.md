# 添加首次排液后的安全抬针

## 范围

[目标排液泵](<add-dispense-pump.md>)完整成功后，添加处于 Dispense/lift_after。本功能复用原定位核心，将 Z 抬至安全高度 0。成功后保持 Dispense，传输进入 Done。[批次收尾](<add-batch-finish.md>)承接该进度，[父动作收尾](<add-completion.md>)承接全部后置清洗后的完成。[连续排液驱动](<add-dispense-driver.md>)串联目标定位至抬针。

## 固定与当前前提

AddTargetContext 新增 createDispenseLift，限定父阶段 Dispense。内部捕获复用当前批次、固定目标、药品来源、标定及唯一预算核对。该入口要求 confirmed_steps 等于本批选量，delivered_steps 包含此前各批及本批确认量。预算 used_steps 等于已送量，reserved_steps 为 0。原 create 与 createDispense 保持排液前的确认量和预算规则。

AddDispenseLiftContext 浅继承共用目标上下文。create 只接受 LiftAfter，createDone 只接受 Done。任务须运行中，暂停、取消、清洗子进度及两级在途为空。

液路、针筒位置和停止依据须已知，设备无未决影响。针筒须已停止且资源版本有效。内容精确余量须为 0，来源及批次须匹配本批传输。完整依赖须匹配，并保留已结算药品库存版本。

未知依据返回锁定的 device_unknown。针筒版本缺失先返回 device_not_ready。已知内容、停止状态或依赖不符返回 precondition_failed。结构及阶段不符抛 TransferPositionError。

## 运动与发布

决策使用 nextTransferPosition 的 LiftAfter。通信、模式、许可、Z 参考及能力、行程和参数沿用原定位核心。

非零位移生成 MZ；已在 0 但停止未知时生成 MZ0。已在 0 且停止已确认时，使用原 position_advance 单任务提交，允许缺少 Z 版本。需要运动而 Z 版本缺失时返回未就绪。本阶段沿用取液后抬针的无查询入口。

成功候选增加父 node_index，传输进入 Done。父阶段、选量、确认量及已送量保持原值。AddDispenseLiftReservation 保存原上下文和完整下一进度。预留设置父子在途和 inflight_unit，Z 退为未知候选。

成功结算核对原预留、派发身份、完整终态及[管理意图](<service-add.md#后台执行与等待>)。结算清空两级在途，刷新依赖并保存任务状态。库存、已用预算、针筒资源、空针筒内容及液路元数据保持原值。

## 工厂与发送

完整 AddStage 定位工厂为 Dispense 装配专用运动和零位移类。其余已接入阶段保持原类，查询方法保持未支持。

AddDispenseLiftExecutor 浅继承 PositionExecutor。专用范围限定 Dispense/lift_after、当前任务版本、动作身份和原传输节点。目标定位和取液后抬针入口保持原范围。

私存匹配及重放通过相同工厂重算候选。运动顺序沿用预留刷盘、意图、登记、观测及结算。UNKNOWN 或结算同步失败保留原抬针预留及空针筒。正式恢复保留已用预算和未决影响，并拒绝原成功结算。

## 验证

候选承接实际排液成功结果，核对安全高度、Done、完整来源依赖及预算原值。关键前提覆盖已送量、确认量、预算、内容和旧依赖。验证已停止零位移、停止未知 MZ0 及运动版本缺失。

独立模拟 Worker 串联原清洗、取液和目标排液后抬针。完整重放核对库存、已用预算、针筒及液路原值。故障覆盖同步前零发送、结算同步失败及 UNKNOWN。运动预留与结算的阶段、预算或来源篡改须在私存及合法哈希重放中拒绝。

恢复用例保存真实抬针预留及成功事实，截留结算。恢复后核对已用预算、两级在途及未决影响，并拒绝旧结算。回归目标排液、目标定位及取液后抬针。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。同一功能最多 3 轮关键验证，方案与代码分别提交。
