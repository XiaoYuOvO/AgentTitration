# 滴定机械传输驱动

驱动按传输方向选择执行器，并在每步完成后读取已发布状态。来源方向经过定位、取液阀、取液泵和安全抬针。目标方向经过定位及排液阀。驱动携带当前位置锚点完成查询，检查各步骤的版本增量，并返回已经结算的阀操作 ID。见[机械驱动](<../../src/application/tasks/titration-transfer-driver.ts>)。

5 项定向测试通过。真实模拟 Worker 覆盖首次目标传输、补取、返回目标、重新开窗和完整重放。类型检查、构建和 196 份契约生成通过。lint 有 0 条错误和 208 条警告。见[机械驱动测试](<../../tests/application/titration-transfer-driver.test.ts>)和[补取回归](<../../tests/application/titration-refill-target.test.ts>)。
