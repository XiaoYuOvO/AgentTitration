# 平台与三轴状态的持久化

[状态构造](<../../src/application/device/prepare-device-state.ts>)把本次平台汇总、三轴明细及能力观测转为设备更新。行为遵守[平台投影规格](<../spec/state-projection-commits.md>)。

## 契约与分派

[闭合契约](<../../../contracts/src/device-state-commit.ts>)分开定义位置资源与运动能力资源。位置资源包含三泵和三轴，能力资源另包含 PLATFORM。平台汇总使用[平台专用结果 Schema](<../../../contracts/src/device-observation.ts>)，保留 STATE 及具体平台载荷的关联。

PositionResourceProjector 共用物理值规则，各资源由具体类提供标识。MotionCapabilityProjector 共用能力检查，固定完整表提供对应实例。PlatformStateProjector 独立处理平台终态，STATE 请求必须指定 PLATFORM。旧三泵计算规则保持原值。

## 汇总与明细

平台汇总更新版本及三轴参考、估计位置。平台版本变化或首次建立时，三轴旧资源版本清空，板计数与停止依据退为候选。随后单轴查询补齐明细。平台版本未变时，旧板计数、资源版本与停止依据保留。

未知参考或位置保留原候选。同一未知汇总再次提交时，候选继续保留。z_safe 留在原始事实中，主机不据此确认停止。

单轴查询保持最后平台版本，按本次资源报告更新明细。准备动作时先取得汇总与明细，再复核本次依赖。不同查询分别代表各自观测时点。

[私存事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)复用原队列、身份绑定及替换重算。同步成功后发布设备。库存、液路与未决影响保持原值，SYSTEM 继续提供控制模式及许可。

## 验证入口

[状态提交测试](<../../tests/persistence/device-state-commit.test.ts>)覆盖三轴定向更新、能力成立及失效。平台同版保留、变版撤销、首次建立撤销和未知候选均有断言。错误请求资源、页、实例、登记及回退版本被拒绝。同步前不可见，同步失败保持原设备，完整日志可重放。固定 UV/HALT 夹具继续核对原实体。

[真实文件测试](<../../tests/device/device-state-recovery.windows.test.ts>)通过 RuntimeDeviceCommands 显式提交平台和三轴查询。XY 成功后位置与板计数可见，Z 往返后版本与高度可见。XY UNKNOWN 后，三轴查询保留 X/Y 候选，Z 保持有效。完整发布链重读取得相同设备，库存与初始日志字节保持原值。

首轮关键验证共 7 个文件、77 项测试通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、56 条复杂度警告。
