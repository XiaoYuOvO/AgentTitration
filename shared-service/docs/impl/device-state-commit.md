# 新鲜设备状态的持久化

[状态构造](<../../src/application/device/prepare-device-state.ts>)把本次查询及管理终态转为设备更新。查询覆盖 SYSTEM、三泵、三轴、RACK 和平台。管理终态接入[ARM成功许可](<arm-state-commit.md>)、成功 VALVE、针筒、XY/Z 及 RACK 运动结果。契约见[新鲜设备状态提交](<../spec/state-projection-commits.md>)。

## 构造与事实绑定

[公共契约](<../../../contracts/src/device-state-commit.ts>)定义闭合输入、提交和记录。DeviceStateContext 验证并冻结输入，检查版本与通信代次。观测先按种类静态分派。终态再按具体操作选择许可、查询、停止、阀输出或运动投影类。资源标识随具体投影确定。[双泵能力投影](<runtime-add-service.md#准备与能力投影>)接入原能力子集及完整静态表。[操作构造表](<pump-stop-commit.md>)保留 observe，并单独分派三泵停止确认。

[事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)从私存实体和刷盘索引重算提交。匹配要求同一实例、同一代次及完整查询身份。发送意图、登记和观测按日志序号排序。STATE 核对资源，CAPS 核对请求页。HALT 核对无活动目标和版本关系。VALVE 核对输出、稳定时长和阀版本。管理运动核对本次私存泵、阀、平台、Z 或 RACK 资源版本及请求位移。已有在途任务单元时，状态提交被拒绝。

构造只更新有事实支持的字段。估计位置和 COMMAND 板计数保持 command_derived。缺失值使旧已知值退为候选。busy=false 且资源版本变化时，旧停止依据同样退为候选。STATE 保持能力原值。[三泵投影](<pump-state-commit.md>)分别更新目标资源及能力。[平台与三轴投影](<platform-state-commit.md>)保存汇总和明细，按平台版本变化撤销旧明细依据。[无活动 HALT](<idle-halt.md>)按提交操作建立 UV 或三泵停止依据，并更新许可和控制模式。[管理阀投影](<valve-state-commit.md>)更新液路输出及版本，并清除旧跳过依据。[管理针筒投影](<syringe-state-commit.md>)保存运动状态与内容失效，UNKNOWN 保留候选及未知影响。[XY/Z 运动投影](<platform-motion-commit.md>)只更新参与轴，保留整个液路。[RACK 投影](<rack-state-commit.md>)接入资源查询、能力与管理运动，平台版本及其他资源保持原值。库存和历史任务保持原值。

## 写入与重放

[业务校验器](<../../src/infrastructure/persistence/business-commit-validation.ts>)只在模拟业务模式开放新事件。[日志校验器](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)核对记录实例与提交实例。旧实例事实不能借当前写入器提交。

[写入器](<../../src/infrastructure/persistence/journal-writer.ts>)沿用原队列与版本检查。append 和 sync 成功后才发布设备替换。同步失败保留最后已发布状态。重复提交返回原回执。

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)使用静态处理器表，复用同一业务匹配。恢复时可从完整发布链重建新设备状态；后续恢复仍按原规则使物理依据失效。

## 验证入口与接入范围

[状态提交验证](<../../tests/persistence/device-state-commit.test.ts>)检查同步前不可见、事实绑定、未知候选、资源版本与停止依据、同步失败及重放。[真实恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)从新建运行目录恢复写入器。真实文件 Worker 与模拟 Pico 保存查询及 HALT 停止依据，再核对显式 RECOVER 后的完整发布链。验证结果见[无活动停止](<idle-halt.md>)。

[独立模拟 UV 服务](<runtime-uv-service.md>)使用模拟能力、状态及停止投影准备本次连接。恢复阻塞时保留[等待分支](<wait-service-run.md>)。
