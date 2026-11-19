# 开始滴定最终判断

内部编排用候选工厂从末段完整结算准备 `BeginFinalReview` 提交。写入与重放从私存段历史和最新持久就绪绑定重算候选。预算低于最小可执行请求时，提交以单任务替换进入 `FinalReview`，保存最后确认的进度序号、判断 ID 和固定期限。设备、库存和累计量沿用结算结果。见[候选工厂](<../../src/application/tasks/prepare-titration-final-review.ts>)、[持久化匹配](<../../src/infrastructure/persistence/business-titration-lifecycle-matching.ts>)。

真实 Worker 完成 23 步加液并耗尽预算后，测试核对判断期限、原累计量、重复回执、错误结算拒绝和完整重放。余液不足且预算仍可执行时拒绝启动判断。第二轮 35 项定向测试通过。类型检查、构建和 190 份契约生成通过。静态检查为 0 错误、199 条警告。见[预算及余液边界测试](<../../tests/persistence/next-vision-window.test.ts>)。

视觉结论、超时暂停和收尾使用已保存的判断状态，分别接入后续编排。
