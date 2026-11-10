# 加水定位单元候选

[加水定位构造器](<../../src/application/tasks/water-position-transition.ts>)提供 WaterPositionReservation。入口遵守[预留与成功结算规格](<../spec/water-position-transition.md>)，生成任务与设备的两实体候选。候选通过[定位日志提交](<position-effect-commit.md>)写入与重放，完整编排见[加水驱动](<water-driver.md>)。

## 父进度与单元

create 从[固定任务定义](<../../src/domain/validated-task.ts>)核对当前任务。[定位状态](<../../src/application/tasks/water-position-state.ts>)按取排液方向分派父子进度校验。排液支持目标定位及排液后抬针，子进度指向计划目标。取液只支持绑定固定水源的安全抬针，成功后直接进入 valve。两种方向均保持加水来源和针筒标定身份。

[定位决策](<../../src/application/actions/transfer-position.ts>)负责实时许可、轴参考和运动限制。设备运动候选装入完整 DeviceUnit。unit.next_progress 保存加水父进度，保留阶段和已确认脉冲。成员影响为 none，液路为 preserve。

预留候选在两级进度保存 pending_unit_id，并保存 inflight_unit。参与轴的位置、板计数和停止依据保留为未知候选。任务及设备版本随候选递增，写入器同步成功后发布查询状态。

[共同函数](<../../src/application/tasks/position-transition-support.ts>)负责单元构造、轴预留及运动投影。MXY、MZ 分别由具体类选择参与轴，分派采用静态完整表。固定输入、预留及输出均独立只读。

## 成功结算

settle 要求当前任务和设备仍等于预留替换值。派发身份和已保存终态须属于同一实例、通信代次、操作和 Pico 编号。事实 event_id 须与回执一致。

结算从预留对象保存的运动前基值调用[运动投影](<../../src/application/device/prepare-device-state.ts>)。主机版本以当前预留版本为基准递增。运动计量、停止依据和未报告版本继续采用公共投影规则。旧候选本身不会成为成功依据。

成功候选清空在途标记，并采用单元的下一父进度。waterPositionDependencies 按取排液方向采集依赖。排液使用当前位置依赖；取液另保存针筒、阀及液路版本，并保留原来源库存依赖。预算、库存和整个液路保持原值。父动作仍处于 running，后续阶段由加水编排推进。

错误身份、陈旧预留及非完整 OK 结果均拒绝结算。预留保持原值，仍需后续未知影响或控制路径处置。

## 接入边界

构造器消费任务、设备、时间和单元与操作身份，resources 返回同一轴选择器的结果。[定位日志提交](<position-effect-commit.md>)提供两实体提交、私存事实匹配及重放。[定位执行器](<water-position-executor.md>)负责单元派发和事实结算。[正式加水会话](<runtime-water-service.md>)已接入完整编排，服务准入遵守[显式装配](<service-water.md>)。

## 验证入口

[加水定位测试](<../../tests/application/water-position-transition.test.ts>)共 17 项。4 个阶段均验证两级在途标记、完整父进度及成功累计。BOARD/ENCODER 和未知板计数分别验证依据及候选保留。带液针筒和清洗跳过依据保持原值。

拒绝路径覆盖零位移、许可关闭和旧依赖。来源、目标、父动作及派发身份分别核对。UNKNOWN、不完整结果或预留变化均保留在途状态。修改原输入不会改变命令、位置基值或成功进度。

共同函数的第 1 轮验证共 4 个文件、57 项测试通过。回归覆盖加水预留、持久化、取液抬针及零位移提交。类型检查与构建通过，lint 为 0 条错误、95 条复杂度警告。
