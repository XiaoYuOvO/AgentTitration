# 管理 XY/Z 运动结果的持久化

[状态构造](<../../src/application/device/prepare-device-state.ts>)接入 XyMotionProjector 与 ZMotionProjector。两类终态遵守[运动投影规格](<../spec/state-projection-commits.md>)，继续使用 observe 提交及原队列。

## 构造与版本

[公共观测](<../../../contracts/src/device-observation.ts>)导出独立 MXY、MZ 结果 Schema。原线协议载荷保持原值。[状态证据](<../../../contracts/src/device-state-commit.ts>)限定 OK 与 UNKNOWN，终态表保留操作和具体载荷的关联。

motionUnknown 核对结果头及完整计量。MXY 同时核对双 X 和 Y 的确认量。movedAxis 从受控 DeviceStateContext 取得旧资源，分别维护参考、位置、板计数及停止依据。motionFault 关闭许可并保留原未决影响。

MXY 使用终态平台版本，并清空 X/Y 资源版本。MZ 使用终态 Z 资源版本，并清空平台版本。未参与轴保持完整原值。成功终态保留控制模式，UNKNOWN 进入 FAULT。两类运动均保留完整液路和库存。

[私存事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)在出队与重放时重新核对原请求位移和当前依赖版本。终态缺少的全局协议版本保持原值，查询按[平台投影](<platform-state-commit.md>)补齐明细。

## 验证入口

[持久化测试](<../../tests/persistence/device-state-commit.test.ts>)验证两类运动的往返及零步累计。成功建立停止依据，UNKNOWN 保留参与轴候选及未知影响。已知非空内容和清洗跳过依据保持原值。排队旧意图、错误位移、双 X 不一致及不完整单轴结果均被拒绝。同步前不可见，同步失败保留原值，日志可完整重放。

[真实文件测试](<../../tests/device/device-state-recovery.windows.test.ts>)通过正式命令入口显式发布管理结果。查询补齐缺失版本后继续执行。参数化用例分别验证 MXY 和 MZ UNKNOWN，再确认三泵停止保留未知影响。整链重读取得相同实体，初始化日志保持原字节。

关键验证共 7 个文件、86 项测试通过。其中 84 项覆盖主流程，2 项补充 BOARD 依据、未知候选与完整重放。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、56 条复杂度警告。
