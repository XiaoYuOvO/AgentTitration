# 前置清洗废液位定位

[前置清洗定位](<../../src/application/actions/clean-position.ts>)已提供废液位定位和最后一次循环的末次抬针，遵守[定位规格](<../spec/liquid-path-and-cleaning.md>)。下针成功后进入 intake_valve，双泵后的[末次抬针](<clean-lift-after.md>)成功后进入 done。[预留与成功结算](<clean-position-transition.md>)提供两实体候选，[清洗定位提交](<position-effect-commit.md>)负责私存重算及重放。[清洗发送链](<clean-position-executor.md>)派发定位单元，液路由专用阀和泵执行器衔接。

## 当前状态与阶段衔接

CleanPositionContext 复用[前置清洗上下文](<../../src/application/actions/pre-clean-context.ts>)，深复制当前任务与设备。共同上下文核对添加父动作、零添加预算及固定循环范围。初始定位只接受下标 0，末次抬针和父推进只接受最后一次循环。每次决策重新检查精确空针筒，并比较父进度保存的依赖。

inspect 解析固定废液位并生成 lift 候选。4 个定位阶段通过具体处理器复用[共用运动核心](<../../src/application/actions/position-motion.ts>)。核心生成 MZ/MXY、零位移推进或暂停；适配层将运动结果映射回清洗阶段。末次抬针保留 WATER 及来源依赖，并核对两泵停止依据。done 通过[父添加推进](<clean-parent-advance.md>)交接到 Source。

定位候选保留清洗节点及循环计数，done 交接候选清空清洗子进度。预算、库存和设备均保持原值。下一进度深复制并冻结，Device 候选等待原运动成功结算后才能采用。

[发送执行器](<clean-position-executor.md>)通过写入器私存重算候选，并使用结算设备刷新父依赖。运动失败或未知时保留原阶段及核对要求。

## 验证入口

[清洗定位测试](<../../tests/application/clean-position.test.ts>)从真实添加检查结果建立前置清洗进度。用例核对废液位实际坐标、配置深度及下一阶段。零步停止依据、缺版本和设备依赖变化分别验证。

精确非空余量返回普通暂停，未知余量及未决影响保持锁定。测试同时核对恢复候选、损坏清洗进度和冻结隔离。

第 3 轮清洗定位的 10 项测试通过，添加检查的 12 项回归通过。验证已覆盖针筒、阀和液路的独立依赖变化，以及父动作身份和首次循环门禁。

类型检查与构建通过。lint 为 0 条错误、95 条复杂度警告。共用运动核心的兼容验证见[定位说明](<transfer-position.md#验证入口>)。
