# 三泵停止确认实现

[操作构造](<../../src/application/device/prepare-device-state-operation.ts>)按 DeviceStateOperation 的固定表选择具体类。observe 调用原状态构造，confirm_pump_stop 校验专用输入后扩展三泵停止。行为遵守[停止确认规格](<../spec/state-projection-commits.md>)。

## 构造与持久化

[公共契约](<../../../contracts/src/device-state-commit.ts>)保持 payload 的操作判别。confirm_pump_stop 只允许 SYSTEM。专用准备 Schema 限定成功、完整效果、板依据及两板确认的无活动 HALT。

PumpStopPreparer 复用原 HALT 构造，取得本次控制字段和 UV 停止依据。SYRINGE 与 WATER 采用相同事件、依据和主机版本。设备只增加一次版本。原资源版本、参考、位置、能力与液路保持原值。

[私存匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)按草稿操作重算完整提交。发送意图、登记和观测沿用原身份及顺序校验。旧 observe 记录仍构造原 UV 范围的替换值。append 与 sync 成功后才发布，重放使用同一规则。

## 运行接入

[命令执行](<../../src/infrastructure/runtime/runtime-device-commands.ts>)保留原默认操作。显式投影参数选择三泵确认。[模拟设备准备](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)在 HALT 完成后提交新操作，再执行 RECOVER 和 ARM。

三泵停止依据供后续液体动作使用。当前服务仍开放等待与单 UV。停止成功保持原内容依据，未知内容继续等待核对。

## 验证入口

[提交测试](<../../tests/persistence/device-state-commit.test.ts>)覆盖三泵单次原子发布、非空内容和位置保留，以及夹带变更拒绝。事实身份、登记、请求版本和失败同步均有回归。专用输入拒绝错误终态头与任一板未确认。固定旧日志继续比较完整设备实体。

[真实恢复测试](<../../tests/device/device-state-recovery.windows.test.ts>)在针筒往返和阀输出投影后发送新 HALT，保存三泵停止及 RECOVER。新记录逐条关联发送意图、登记和终态，完整发布链重读后比较设备实体。原初始化日志保留原字节。

[真实 CLI 服务](<../../tests/service/service-run.windows.test.ts>)和[UV 执行器](<../../tests/device/uv-task-executor.windows.test.ts>)继续验证准备、执行与恢复。CLI 验证启动和重启后的针筒、水泵停止依据，并核对新证据。

第 1 轮关键验证共 4 个文件、25 项测试通过。补充启动断言后，第 2 轮定向 CLI 复验的 1 项测试通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、51 条复杂度警告。
