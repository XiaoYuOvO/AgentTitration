# 新鲜设备状态的持久化

[状态构造](<../../src/application/device/prepare-device-state.ts>)把已保存的 SYSTEM、UV 状态或 UV 能力观测转为设备更新。契约见[新鲜设备状态提交](<../spec/device-state-commit.md>)。

## 构造与事实绑定

[公共契约](<../../../contracts/src/device-state-commit.ts>)定义闭合输入、提交和记录。DeviceStateContext 验证并冻结输入，检查版本与通信代次。SYSTEM、UV 状态与 UV 能力的 3 个具体投影类使用静态表选择行为。

[事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)从私存实体和刷盘索引重算提交。匹配要求同一实例、同一代次及完整查询身份。发送意图、登记和观测按日志序号排序。STATE 核对资源，CAPS 核对请求页。已有在途任务单元时，状态提交被拒绝。

构造只更新有事实支持的字段。估计位置和 COMMAND 板计数保持 command_derived。缺失值使旧已知值退为候选。busy=false 且资源版本变化时，旧停止依据同样退为候选。STATE 保持能力原值。[CAPS 投影](<simulated-capabilities.md>)只更新 UV 能力。液路、库存和历史任务保持原值。

## 写入与重放

[业务校验器](<../../src/infrastructure/persistence/business-commit-validation.ts>)只在模拟业务模式开放新事件。[日志校验器](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)核对记录实例与提交实例。旧实例事实不能借当前写入器提交。

[写入器](<../../src/infrastructure/persistence/journal-writer.ts>)沿用原队列与版本检查。append 和 sync 成功后才发布设备替换。同步失败保留最后已发布状态。重复提交返回原回执。

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)使用静态处理器表，复用同一业务匹配。恢复时可从完整发布链重建新设备状态；后续恢复仍按原规则使物理依据失效。

## 验证入口与接入范围

[状态提交验证](<../../tests/persistence/device-state-commit.test.ts>)检查同步前不可见、事实绑定、未知候选、资源版本与停止依据、同步失败及重放。[真实恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)从新建运行目录恢复写入器，再通过真实文件 Worker 和模拟 Pico 查询 SYSTEM、UV 状态及 UV 能力。

能力接入的首轮关键验证共 4 个文件、14 项测试通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、49 条复杂度警告。独立静态审查未发现必改项。

[独立等待服务](<wait-service-run.md>)继续只开放 all_wait。模拟能力查询与状态投影已接入，新鲜停止依据与独立 UV 启动仍待装配。
