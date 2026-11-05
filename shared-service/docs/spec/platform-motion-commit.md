# 管理 XY/Z 运动结果投影

## 范围与契约

[设备状态提交](<device-state-commit.md>)接入管理 MXY 与 MZ 的成功和 UNKNOWN 终态。投影为后续定位建立位置与停止依据，动作内运动继续由任务结算接入。已有在途任务单元时，管理状态提交仍被拒绝。

[闭合观测](<../../../contracts/src/device-observation.ts>)导出具体 MXY、MZ 结果 Schema。设备状态证据只接受 OK 或 UNKNOWN。observe 的资源分别为 PLATFORM、Z，复用单事实引用及单设备替换。

意图、登记、观测须属于同一实例、通信代次、操作和请求，且按日志顺序递增。MXY 意图的两项位移须等于结果请求量，platform_version 须等于本次私存平台版本。结果平台版本严格大于请求版本。

MZ 意图的位移须等于结果请求量，z_version 须等于本次私存 Z 资源版本。结果资源版本严格大于请求版本。出队和重放均从当前私存值重算替换，旧意图不能套用到新位置。

## 成功与版本

成功结果要求 SW 或 BOARD 依据。MZ 的 sent_steps、board_delta 均须等于请求量。MXY 的两项 sent 及 3 项 board_delta 均须等于各自请求量。全零使用 N，其余使用 F。双 X 反馈必须分别完整，不能把不一致计量合并为单个 X 状态。

已知位置按带符号位移累计，采用 command_derived。已知板计数按确认增量累计。BOARD 结果且当前来源为 ENCODER 时，板计数采用 board_reported；其他情况采用 command_derived。未知位置或计数保留候选。成功运动建立 command_derived 的 stopped=true，参考保留原依据。

MXY 只更新 X/Y。平台版本采用终态值；X/Y 资源版本清为空，因为终态未报告这些版本。Z 全部明细保持原值，包括其停止依据和资源版本。

MZ 只更新 Z，资源版本采用终态值。平台版本清为空，因为终态未报告平台版本。X/Y 明细保持原值。后续[平台及三轴查询](<platform-state-commit.md>)补齐未报告版本；查询仍按自身规则维护停止候选。

两类终态均无全局协议版本，protocol_state_version 保持原值。后续 SYSTEM 查询核对控制状态。每次提交使存储版本和 device_state_version 各增加 1。

## UNKNOWN

UNKNOWN 要求 U。参与资源的参考、位置、板计数及停止依据转为 unknown，原因使用 operation_unknown。原已知值或已有候选保留，计数来源转为 UNKNOWN。已报告和缺失版本按同一规则处理。

模式设为 FAULT，许可关闭，本次操作加入 unresolved_effects。成功终态保留现有模式、许可及未决影响。两类运动的零步、非零及 UNKNOWN 均保留整个液路、能力、泵、库存和任务。后续查询或停止确认不清除未决影响。

## 代码与验证

[状态构造](<../../src/application/device/prepare-device-state.ts>)使用具体 MXY、MZ 投影类及静态完整表。公共物理值规则复用受控 DeviceStateContext，固定输入由闭合 Schema 验证。原三泵与管理针筒投影保持原规则。

[持久化测试](<../../tests/persistence/device-state-commit.test.ts>)覆盖双向及零步累计、版本失效、双 X 不完整拒绝、UNKNOWN 候选和液路保留。排队期间旧依赖变化必须拒绝，刷盘前不可见，同步失败保留原值，完整重放恢复相同实体。

[真实文件测试](<../../tests/device/device-state-recovery.windows.test.ts>)显式提交 MXY/MZ 结果，查询补齐版本后继续运动。成功及 UNKNOWN 均核对完整发布链、库存与初始化日志原字节。旧 UV/HALT、针筒、平台查询和模拟运动继续回归。

验证命令为 `npm run typecheck`、`npm run lint`、`npm run generate`。关键测试按文件执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`。每项功能最多 3 轮关键验证，方案和代码分别提交。
