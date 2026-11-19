# 滴定终点后的安全抬针

`TitrationEndpointLiftExecutor` 复用定位执行器。已确认终点和空针筒的任务先提交定位预留，再执行抬针。结算核对 Z0 和停止证据，清除已完成的目标传输。已停止于 Z0 时提交零位移推进。见[抬针候选和结算](<../../src/application/tasks/titration-endpoint-lift.ts>)。

23 项定向测试通过，覆盖真实模拟 Worker 抬针、完整日志重放、零位移候选和原目标定位回归。类型检查、构建及 194 份契约生成通过，lint 有 0 条错误和 204 条警告。见[真实抬针测试](<../../tests/persistence/next-vision-window.test.ts>)和[目标定位回归](<../../tests/application/titration-target-position-executor.test.ts>)。
