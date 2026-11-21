# RACK 查询与管理运动的设备投影

[公共契约](<../../../contracts/src/device-state-commit.ts>)把 RACK 加入位置、能力和 observe 资源子集，并接收固定 RackMove 操作的 OK/UNKNOWN 终态。行为遵守[RACK 投影规格](<../spec/state-projection-commits.md>)。

[状态构造](<../../src/application/device/prepare-device-state.ts>)通过 RackResourceProjector、RackCapabilityProjector 和 RackMotionProjector 接入既有静态完整表。查询复用资源物理值和 STEP 能力规则；管理运动复用单轴位移、候选和未知影响规则。平台版本保持原值，库存、任务及完整液路保持原值。

## 事实与发布

[私存匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)复用原设备状态链。RMOVE 意图必须引用当前 RACK 版本及相同请求量；终态版本严格增加。完整成功才能累计位置及板计数并建立 command_derived 的 stopped=true。未知位置保留候选，UNKNOWN 建立 FAULT、关闭许可并登记未决影响。

STATE 空闲且同版本时保留原停止依据，版本变化则使其退为候选。查询保留未决影响。构造与匹配先于发布，原写入器只在同步成功后替换设备；重放使用同一私存重算。

## 验证

第 1 轮通过 2 个文件、44 项：原[设备状态持久化](<../../tests/persistence/device-state-commit.test.ts>)43 项和[真实文件](<../../tests/device/device-state-recovery.windows.test.ts>)定向 1 项。真实文件其余 9 项本次未执行。类型检查、构建及 127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告，未增加。独立只读审查未发现确定缺陷或本增量主流程关键覆盖缺口。

持久化用例增加 RACK 查询/能力、往返/零步、旧意图拒绝、UNKNOWN 候选、同步失败与重放，并保留原资源及固定旧日志验证。真实 rack_state_projection 用例执行 SYSTEM、CAPS、REF、STATE、ARM；查询空闲仍未知停止，零步成功后建立停止，随后验证往返、同版查询保留、UNKNOWN 及再次查询不解除影响。完整链重读恢复相同设备，库存、液路、其他资源和初始化日志保持原值。

## 后续接入

RACK 业务依据已可由正式原语和已刷盘事实建立。[振荡持久化往返](<shake-transition.md>)已接通固定起点、半程预留、停留进度与成功结算，[循环驱动](<shake-driver.md>)已串联原期限续跑，[父完成提交](<shake-completion.md>)已接通动作结果与任务交接。完整驱动已自动调用父完成，[正式宿主](<runtime-shake-service.md>)使用本投影建立 RACK 参考和零步成功停止依据，并装配 CLI/MCP。M1-G2 其余验收继续进行。
