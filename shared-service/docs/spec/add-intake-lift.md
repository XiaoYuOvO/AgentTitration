# 添加首次取液后的安全抬针

## 范围

[来源取液泵](<add-intake-pump.md>)完整成功后，添加进入 Aspirate/lift_after。本功能复用原定位运动、两实体提交及发送流程，将 Z 抬至安全高度 0。成功后父阶段保持 Aspirate，传输进入 done。[首次目标批次准备](<add-target-preparation.md>)及[目标排液驱动](<add-dispense-driver.md>)承接 Done。[来源取液驱动](<add-intake-driver.md>)连续串联取液至安全抬针。

## 当前前提

AddSourceContext 增加专用 createIntakeLift 入口。该入口限定父阶段 Aspirate，并要求 confirmed_steps 等于 selected_steps。原 create 和 createAspirate 保持确认量为 0。内部捕获继续复用固定来源、当前批次、标定和唯一预算校验。

AddIntakeLiftContext 浅继承共用来源上下文，只接受 LiftAfter。当前任务须运行中，暂停、取消、清洗子进度及两级在途为空。选量保持原准备结果，已用预算等于累计已送量，预算占用为 0。

液路、针筒内容、位置和停止依据须已知。设备须无未决影响，针筒须已停止且资源版本有效。内容来源及批次须匹配原传输，精确体积须等于本批确认量的名义体积。等价分数按精确有理数比较。完整设备依赖须匹配，并保留结算后的药品库存版本。

物理依据未知时返回锁定的 device_unknown。已知内容、停止状态或依赖不符时返回 precondition_failed。针筒资源版本缺失时返回 device_not_ready。结构及阶段不符时抛 TransferPositionError。

## 运动和发布

决策复用 nextTransferPosition 的 LiftAfter。Z 参考、能力、通信、许可、模式、行程和命令参数沿用原定位核心。

非零位移生成 MZ；已在 0 但停止未知时生成 MZ0。已在 0 且停止已确认时生成 position_advance，允许缺少 Z 运动版本。非零运动的 Z 版本缺失时返回原未就绪语义。本功能不增加新鲜位置查询入口。

成功候选增加父 node_index，传输进入 Done。选量、确认量及父阶段保持原值。AddIntakeLiftReservation 保存原上下文和完整下一进度。预留设置父、子在途及 inflight_unit，Z 退为未知候选。原完整成功终态刷盘后，结算清空在途，刷新依赖并一并保存[管理状态](<service-add.md#后台执行与等待>)。

抬针只替换任务和设备。库存、针筒内容、针筒资源和液路元数据保持原值。零位移使用原单任务进度提交。

## 工厂和发送

定位工厂保留完整 ActionType 和 AddStage 表。Aspirate 使用专用抬针工厂，提供运动预留和零位移推进。其他已接入阶段沿用原类。专用工厂的查询方法保留未支持语义。

AddIntakeLiftExecutor 浅继承 PositionExecutor。范围限定 Aspirate/lift_after、当前任务版本和原传输子节点。来源定位和前置清洗入口保留原范围。

私存匹配器从当前实体和原定位基值重算全部替换。重放沿用同一工厂。预留刷盘后才发送，登记及终态分别保存。UNKNOWN 和结算同步失败保留原预留及针筒内容。正式恢复中断任务，旧抬针结算不能推进。

## 验证

候选测试承接真实取液成功候选，核对抬至 0、Done 和完整药品依赖。覆盖安全高度零位移、停止未知的 MZ0 及等价分数。错误来源、内容量、确认量及旧依赖阻止成功候选。

独立模拟 Worker 串联清洗、来源准备、定位、切阀、取液及抬针。核对库存、预算、针筒内容和液路保持原值，并完整重放。关键故障验证覆盖同步前零发送、结算同步失败及 UNKNOWN。

持久化验证拒绝伪造下一阶段或来源依赖。合法哈希重放仍须拒绝。未结算预留的正式恢复保留原药品内容候选，并拒绝旧结算。回归来源定位、来源取液及清洗抬针。

运行类型检查、构建、Schema 生成和 lint。Vitest 按文件使用单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
