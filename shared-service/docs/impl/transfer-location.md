# 固定任务的取排液位置解析

[固定任务定义](<../../src/domain/validated-task.ts>)通过 resolvePosition 解析来源、目标管及废液位。规则见[位置解析规格](<../spec/transfer-and-position.md>)。位置解析只计算轴目标，[定位阶段决策](<transfer-position.md>)生成 MXY/MZ 候选。任务提交继续由后续执行路径接入。

## 请求与解析

[公共取排液契约](<../../../contracts/src/action-subprogress.ts>)提供只读类型 TransferPositionRequest。来源请求单独携带动作下针深度，目标及废液深度取自布局。原 TransferProgress 的位置结构保持原值。

[位置解析器](<../../src/domain/transfer-location.ts>)在入口校验请求并复制为只读值。LocationContext 持有本次固定快照和 Axis。SourceLocationResolver、TargetLocationResolver、WasteLocationResolver 通过完整静态表选择，各自返回整数微逻辑坐标。

来源网格先在整数域合成完整 XY 坐标，再量化为步数。Z 通过 validateDepth 检查正深度至少产生 1 步。Axis 的方向和行程规则继续生效，具体错误保留在 TransferLocationError.issues 中。

固定任务定义在创建时复制快照。返回值及嵌套请求冻结，原始任务或输入请求后续修改均不影响已固定位置。解析期间不读取时钟或设备，不分配身份，也不写入存储。

## 验证入口

[位置测试](<../../tests/domain/transfer-location.test.ts>)共 12 项，覆盖三类位置、来源深度与布局深度。网格测试分别验证先合成再舍入，以及不同格位索引和两组斜向向量的贡献。正负方向、半脉冲、零深度、不足 1 步及行程拒绝均有断言。失效来源、固定管路、未知身份和三类重复身份被拒绝。固定快照及只读结果有独立验证。

关键验证共 5 个文件、53 项测试通过，包含 Axis、快照布局、执行上下文和 UV 动作回归。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、56 条复杂度警告。
