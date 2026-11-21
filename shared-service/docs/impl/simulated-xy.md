# 模拟 XY 定位与平台查询

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)通过 MoveXyHandler 接入 MXY。受理与版本规则遵守[XY 定位规格](<../spec/simulated-device.md>)。两轴先分别检查，再统一推进版本并创建执行单元。

PicoContext 持有平台版本及 X、Y 状态。固定位置表把两轴与原有 Z、三泵状态关联，参考处理器复用同一范围。advancePlatform 只处理平台资源；platformAvailable 检查版本余量。Z 的参考、开始和结束同样推进平台版本。

PlatformStateHandler 编码 STATE PLATFORM。zSafe 核对 Z 参考、位置和在途运动。XStateHandler、YStateHandler 复用单资源查询编码。[能力表](<../../src/infrastructure/simulation/simulated-capabilities.ts>)为平台及 X、Y 提供固定 STEP 范围。

[SimulatedXyUnit](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)沿用普通槽和原截止点。成功累计两轴位置与软件计数；UNKNOWN 清除两轴当前依据，保留 Z。终态分别保存双 X 与 Y 的计量字段。

[M1 观测](<../../../contracts/src/device-observation.ts>)接收完整 MXY 终态。平台查询沿用既有 STATE 终态，正式结果解析器负责平台载荷。原始事实经日志策略保存，[管理运动投影](<platform-motion-commit.md>)显式更新设备运动依据，库存保持原值。

[XY 字节测试](<../../tests/simulation/simulated-xy.test.ts>)覆盖往返、零步、安全抬针和整条拒绝。参数化用例分别验证重新 REF X、Y、Z 后旧平台版本被拒绝。Z 缺参考覆盖非零及全零请求。原期限用例分别核对 SYNC 后 UNKNOWN 和保活失效后完成。

[真实文件测试](<../../tests/device/device-state-recovery.windows.test.ts>)使用文件 Worker 与独立模拟 Pico。日志保留完整 MXY 结果及按请求关联的平台查询。整链重读后，初始化字节、业务设备和库存保持原值。

第 1 轮关键验证通过，共 7 个文件、70 项测试。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、56 条复杂度警告。
