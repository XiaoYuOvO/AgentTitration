# 滴定最终判断结算

`resolveTitrationFinalReview` 通过真实视觉会话接收结论。写入前复核会话连接和最近一次持久就绪记录。任务进入 `Residue` 后，终点引用结算日志事件。仍需加液和超时均触发预算耗尽暂停，超时保留空结论和 `final_review_timeout` 原因码。服务编排以服务接收时间或超时计时结果调用结算入口。

开始事件同步后纳入私存索引。结算及重放使用同一候选重算任务和事件关联，保留累计预算、设备和库存。见[判断结算](<../../src/application/tasks/resolve-titration-final-review.ts>)及[日志写入](<../../src/infrastructure/persistence/journal-writer.ts>)。

真实模拟 Worker 验证三种结果、期限边界、断连、错误绑定和重放篡改拒绝。第二轮的有限段、补取和窗口回归共 38 项通过。原因码和断连补测后，第三轮 14 项窗口与最终判断测试通过。类型检查、构建及 192 份契约生成通过，lint 有 0 条错误和 201 条警告。见[持久化测试](<../../tests/persistence/next-vision-window.test.ts>)。
