# 模拟 RACK 运动与事实保存

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)按[RACK 规格](<../spec/simulated-device.md>)接入 RackMoveHandler 与 RackStateHandler。RACK 保持独立位置状态，REF 与 STATE 通过固定资源表使用同一对象。它的参考和运动不推进平台版本。

[能力定义](<../../src/infrastructure/simulation/simulated-capabilities.ts>)第 8 页报告 RACK 的 STEP 能力；REF、RMOVE 和 CAPS 共用有限轴范围。RACK 与 XY 使用同一位置检查函数，各自持有原生参数及资源版本。

[SimulatedRackUnit](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)保存原请求、完成点和截止点。成功累计带符号位置与计数；UNKNOWN 将 RACK 参考、位置及计数退为未知，并撤销许可。SYNC 沿用原单元与期限，重复编号沿用原结果。

[M1 观测](<../../../contracts/src/device-observation.ts>)增加固定 RackMove 操作的闭合终态，复用单轴载荷。reason 在[检查表](<../../../scripts/open-error-boundaries.mjs>)登记为原 AT1 结果头的开放协议字段；模拟器产生点仍使用已有内部枚举。

[字节用例](<../../tests/simulation/simulated-rack.test.ts>)验证往返、零步、重放、资源与平台独立、槽互斥和运动门禁。SYNC 用例分别确认原期限成功/HOLD 和原截止点 UNKNOWN。

[真实文件用例](<../../tests/device/device-state-recovery.windows.test.ts>)参数化原 Z 路径，复用正式设备端口、文件 Worker 和模拟字节 Worker。成功、零步及 UNKNOWN 均保存发送意图、登记与终态，按实例、代次、操作和编号关联，并重读完整发布链。原设备、库存和初始化日志字节保持原值。

## 验证结果

4 个模拟测试文件、37 项通过：RACK 4 项、Z 6 项、XY 12 项及原模拟 Pico 15 项。第 3 轮的真实文件筛选未命中，全部用例被跳过；经用户批准一次补验后，改用 native_position_facts 固定标记，Z/RACK 两项实际通过，文件中其余 7 项本次未执行。合计 5 个文件、39 项关键测试通过。

类型检查、构建及 127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告，比基线未增加。独立只读审查未发现确定缺陷或本增量主流程的关键覆盖缺口。

## 后续接入

[RACK 业务投影](<rack-state-commit.md>)已将已刷盘查询、能力和管理运动发布到设备实体。[振荡持久化往返](<shake-transition.md>)已接入固定起点、预留和成功结算，[循环驱动](<shake-driver.md>)已串联往返及停留，[父完成提交](<shake-completion.md>)已接通动作结果与任务交接。完整驱动已自动调用父完成，[正式运行会话](<runtime-shake-service.md>)已接通 RACK 准备及 CLI/MCP。M1-G2 其余验收继续进行。
