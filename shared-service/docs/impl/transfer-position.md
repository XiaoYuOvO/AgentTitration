# 取排液定位阶段候选

[定位决策](<../../src/application/actions/transfer-position.ts>)提供 nextTransferPosition。入口遵守[定位阶段规格](<../spec/transfer-position.md>)，为后续动作执行器生成命令、进度或暂停候选。

## 上下文与处理器

TransferPositionContext 校验进度、位置请求和设备实体，检查位置身份及在途标记。动态输入独立复制并冻结。目标通过[固定任务定义](<../../src/domain/validated-task.ts>)的 resolvePosition 解析。

LiftHandler、LowerHandler、LiftAfterHandler 复用 ZPositionHandler。MoveHandler 单独检查安全高度和平台能力。4 类阶段通过固定完整表分派。Z 阶段使用当前资源版本，XY 使用当前平台版本；零位移只在参与轴停止已确认时生成 advance；否则生成零步命令，由真实结果建立停止依据。

运动参数从当前已知位置和固定目标计算。参数检查包含起点、终点、单段位移、速度和期限。XY 分别保留两轴速度，使用较短期限。所有候选保持确认脉冲、来源及批次原值。

定位依赖保存完整主机状态版本、已知三轴版本与平台版本。已有依赖时逐项完整比较。有未决影响时返回锁定暂停；依赖变化或设备未就绪时保留当前进度并暂停。

[加水定位候选](<water-position-transition.md>)已接入父动作验证和单元装配，并构造预留及成功结算。定位函数继续返回纯候选；[定位执行器](<water-position-executor.md>)负责两实体预留、派发和结算。

## 验证入口

[定位测试](<../../tests/application/transfer-position.test.ts>)覆盖 4 阶段的运动和零位移候选。测试核对命令参数、确认量保留、输入不变和输出冻结。已到位时仍验证许可、参考和能力撤销的拒绝路径。X/Y 的行程、位移、速度和期限限制独立验证，同时覆盖另一轴零位移。依赖变化、缺版本和未决影响分别核对。

组合用例调用[运动投影](<../../src/application/device/prepare-device-state.ts>)处理抬针结果，再补平台版本后平移。XY 完成后，缺 Z 版本时先暂停；补齐明细后才产生下针命令。测试确认返回下一进度时，设备位置尚未提前改变。

零位移停止依据修正与正式加水会话一并验证。定位测试共 21 项通过，完整验证结果见[运行会话验收](<runtime-water-service.md#验证入口>)。
