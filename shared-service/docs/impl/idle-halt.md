# 模拟无活动 HALT 与停止依据

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)接入无活动 HALT 和显式 RECOVER。行为见[无活动 HALT 规格](<../spec/simulated-device.md>)。

## 停止事务与结果

IdleHaltHandler 在同一调度步骤检查目标、空槽与状态版本。检查成功后关闭运动许可并进入 HALTING。stop 保存独立停止事务，nextWake 驱动 5 ms 和 10 ms 两次确认。两板确认后才生成成功结果。原故障保留，普通 last_terminal_id 保持原值。

control 单独保留最近受理的停止请求。查询、PING 和 SYNC 沿用连续编号规则，保留该请求的登记与终态。重复编号重放原结果。停止期间，空槽管理入口返回 BUSY。RecoverHandler 只在已确认停止、HOLD 且无故障时返回 UNARMED，运动许可保持关闭。

[正式结果解析](<../../src/infrastructure/device/idle-halt-result.ts>)保留两板状态和空目标字段。成功结果要求 F、BOARD、两板 CONFIRMED 以及 HOLD 或 FAULT。FAILED、UNKNOWN 保留原证据。正目标结果保持未支持。

## 状态提交

[观测契约](<../../../contracts/src/device-observation.ts>)保存无活动 HALT 和 RECOVER 原始终态。[状态提交契约](<../../../contracts/src/device-state-commit.ts>)只允许已确认的成功 HALT 作为停止依据。

[状态构造](<../../src/application/device/prepare-device-state.ts>)按具体终态分派。UvIdleHaltProjector 要求同步连接，并核对意图与结果的版本关系。observe 更新控制字段与 UV 停止依据。[三泵确认](<pump-stop-commit.md>)使用独立操作扩展停止范围，参考、位置和资源版本保持原值。

[事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)继续核对实例、代次和日志顺序，再从私存状态重算提交。写入与重放沿用[设备状态提交](<device-state-commit.md>)。RECOVER 仅保存事实，随后由 SYSTEM 查询发布当前模式。

## 验证入口

- [模拟字节验证](<../../tests/simulation/simulated-pico.test.ts>)检查先登记后确认、期间查询、版本和空槽拒绝、缓存重放及显式恢复。运动超时后，停止确认仍保留故障。
- [结果验证](<../../tests/device/idle-halt-result.test.ts>)检查成功、失败与未知结果。未确认或错误来源不能解析成成功。
- [持久化验证](<../../tests/persistence/device-state-commit.test.ts>)检查刷盘前不可见、事实匹配、未确认拒绝和重放。
- [真实恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)使用文件 Worker 与模拟 Pico 保存停止依据，并核对显式恢复后的完整发布链。初始日志保留原字节。

关键验证的 5 个文件、19 项测试通过。SYNC 通信路径的 3 个文件、11 项定向复验通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、51 条复杂度警告。独立静态审查未发现必改项。

[独立模拟 UV 服务](<runtime-uv-service.md>)使用本次无活动停止建立三泵停止依据。恢复阻塞时保留[等待分支](<wait-service-run.md>)。
