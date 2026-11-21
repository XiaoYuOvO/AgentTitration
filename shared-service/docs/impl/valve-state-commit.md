# 管理阀输出状态提交

[状态构造](<../../src/application/device/prepare-device-state.ts>)把成功 VALVE 终态转为液路输出依据。行为遵守[阀输出提交规格](<../spec/state-projection-commits.md>)，原始命令仍使用[模拟阀控制](<simulated-valve.md>)。

## 构造与匹配

[公共契约](<../../../contracts/src/device-state-commit.ts>)只接受 OK、F、OUTPUT 和非空输出。阀结果的开放原因字段沿用 ResultHead，已登记在[开放边界清单](<../../../scripts/open-error-boundaries.mjs>)。

ValveOutputProjector 检查结果阀版本严格递增，并保留原针筒内容。输出采用 command_derived，证据引用本次终态日志事件。管理切换增加液路版本，清除 skip_basis，记录 external_operation。已知内容与已知输出组成 known 液路；内容未知时保留 unknown。

[私存事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)核对实例和通信代次。意图、登记及观测按日志顺序关联。具体投影类检查请求输出、阀版本与稳定时长。写入时从当前私存设备重算完整替换，调用方不能夹带其他物理值。

终态投影类同时提供资源标识，VALVE 对应 DeviceResource.Valve。全局协议版本保持原值，因为该终态没有该字段。任务、库存和资源位置保持原值。

## 验证入口

[内存日志验证](<../../tests/persistence/device-state-commit.test.ts>)覆盖刷盘前不可见、未知内容保留及同步失败冻结。已知非空内容和旧跳过依据通过初始化声明建立，再验证输出提交和完整重放。

拒绝路径覆盖意图输出、稳定时长及版本失配。缺少登记、登记晚于观测，以及旧实例或通信代次失配均拒绝。非成功、非完整、非 OUTPUT 或空输出不能进入投影。

[真实恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)在针筒往返后显式提交新阀输出。完整发布链重读恢复同一液路输出，针筒内容仍未知，初始日志保留原字节。

状态提交、真实恢复、UV 执行器与 CLI 服务共 4 个文件、19 项关键测试通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、51 条复杂度警告。
