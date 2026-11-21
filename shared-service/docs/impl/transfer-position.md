# 取排液定位阶段候选

[定位决策](<../../src/application/actions/transfer-position.ts>)提供 nextTransferPosition。入口遵守[定位阶段规格](<../spec/transfer-and-position.md>)，为后续动作执行器生成命令、进度或暂停候选。

## 上下文与处理器

[共用运动核心](<../../src/application/actions/position-motion.ts>)的 PositionMotionContext 校验位置请求、设备实体及预期依赖。动态输入独立复制并冻结。目标通过[固定任务定义](<../../src/domain/validated-task.ts>)的 resolvePosition 解析。取排液适配层校验进度、位置身份及在途标记。

LiftHandler 与 LowerHandler 复用 ZPositionHandler，lift_after 复用抬针处理器。MoveHandler 单独检查安全高度和平台能力。4 类阶段通过固定完整表分派。Z 阶段使用当前资源版本，XY 使用当前平台版本。零位移只在参与轴停止已确认时生成 advance；否则生成零步命令。适配层单独映射正常定位和安全抬针的下一阶段。

运动参数从当前已知位置和固定目标计算。参数检查包含起点、终点、单段位移、速度和期限。XY 分别保留两轴速度，使用较短期限。所有候选保持确认脉冲、来源及批次原值。

定位依赖保存完整主机状态版本、已知三轴版本与平台版本。已有依赖时逐项完整比较。有未决影响时返回锁定暂停；依赖变化或设备未就绪时保留当前进度并暂停。

[加水定位候选](<water-position-transition.md>)已接入父动作验证和单元装配，并构造预留及成功结算。定位函数继续返回纯候选；[定位执行器](<water-position-executor.md>)负责两实体预留、派发和结算。

## 验证入口

[定位测试](<../../tests/application/transfer-position.test.ts>)覆盖 4 阶段的运动和零位移候选。测试核对命令参数、确认量保留、输入不变和输出冻结。已到位时仍验证许可、参考和能力撤销的拒绝路径。X/Y 的行程、位移、速度和期限限制独立验证，同时覆盖另一轴零位移。依赖变化、缺版本和未决影响分别核对。

组合用例调用[运动投影](<../../src/application/device/prepare-device-state.ts>)处理抬针结果，再补平台版本后平移。XY 完成后，缺 Z 版本时先暂停；补齐明细后才产生下针命令。测试确认返回下一进度时，设备位置尚未提前改变。

共用运动核心的关键验证共 4 个文件、61 项测试通过。定位测试的 22 项包含安全抬针的零步停止确认，回归覆盖取液抬针、预留结算和零位移推进。类型检查与构建通过，lint 为 0 条错误、94 条复杂度警告。
