# 阀能力状态投影

[设备状态构造器](<../../src/application/device/prepare-device-state.ts>)已接入 CAPS 阀页，遵守[阀能力投影规格](<../spec/state-projection-commits.md>)。正式运行会话可通过事实提交取得 capabilities.VALVE，供加水切阀前复核。

## 契约与分派

[公共契约](<../../../contracts/src/device-state-commit.ts>)使用 DeviceStateCapabilityResource 包含运动资源与 VALVE。DeviceStateMotionResource 继续只描述原步数资源。能力与具体 CAPS 载荷保持关联。

CapabilityProjector 共用已知值发布和未知候选保留。MotionCapabilityProjector 核对 STEP 及步数速度。ValveCapabilityProjector 始终要求步数速度字段为空；verified=true 时另核对 US 和已知输出范围。完整静态处理器表按资源选择投影类。

## 状态与事实

verified=true 保存 can_move 的 board_reported 依据，证据绑定本次终态日志事件。verified=false 将旧能力退为候选。再次收到未验证结果时，投影保留原候选。

候选只改变目标能力及设备版本。液路内容、阀输出和阀版本保持原值。实际切阀仍由原执行器复核运动许可及安全高度。

[私存匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)沿用原事实身份和日志顺序检查。写入器出队重算整个设备替换，防止调用方夹带其他物理值。同步成功后发布；重放复用同一投影。

## 验证入口

[内存提交测试](<../../tests/persistence/device-state-commit.test.ts>)验证同步前不可见、能力发布与候选保留。拒绝路径包括错误查询页、缺少登记、旧实例及夹带其他能力。单位、输出范围和速度字段由纯候选检查。同步失败保留原能力并冻结后续写入。

[真实恢复测试](<../../tests/device/device-state-recovery.windows.test.ts>)通过独立模拟 Pico 查询 CAPS 第 9 页。能力随事实刷盘发布，完整发布链重读得到相同设备。库存和液路保持原值，初始日志保留原字节。

第 2 轮关键验证共 6 个文件、73 项测试通过。回归覆盖设备状态提交、真实恢复、液路重置、单加水受理、文件 UV 执行及真实 CLI 服务启动。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、91 条复杂度警告。

[正式运行会话](<runtime-water-service.md>)通过本投影准备当前阀能力，再建立阀输出和空针筒声明。
