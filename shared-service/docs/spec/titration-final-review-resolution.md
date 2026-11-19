# 结算滴定最终判断

[最终判断入口](<titration-final-review-start.md>)发布后，服务按当前判断 ID 和保存的期限处理视觉结论或内部超时。判断中只有一个结果可提交。

| 输入 | 时间条件 | 提交结果 |
|---|---|---|
| `NeedsMore` | 当前判断开始后且早于期限 | `BudgetExhausted` 暂停，保存 `NeedsMore` |
| `Completed` | 当前判断开始后且早于期限 | 保存 `Completed` 和终点依据，进入 `Residue` |
| `Timeout` | 到达或超过期限 | `BudgetExhausted` 暂停，保留空结论 |

预算耗尽暂停允许取消或修订预算，要求当前动作及计划修订的预算修订。提交负载以 `final_review_timeout` 保存超时原因。进入 `Residue` 后由余液检查复核针筒内容和停止状态。见[余液检查](<titration-residue.md>)。

## 写入和重放

`ResolveFinalReview` 是 `TitrationLifecycleCommitted` 的闭合变体。负载保存判断 ID、开始事件 ID、结果类型、`pause_id`、绑定和服务器接收时间。两类暂停使用新的 `pause_id`，完成使用空值。结算键以开始事件为范围，关联任务、动作、视觉会话、判断 ID 和原加载范围。确认的终点引用本次结算事件。

`resolveTitrationFinalReview` 是视觉结论的专用写入入口。结论须匹配最近一次持久就绪记录，绑定须在队列准备和追加前保持有效。客户端接入层以服务接收时间装配内部输入。内部超时通过同一候选和私存规则提交，使用服务时钟。一切结算要求当前任务等于判断开始时发布的实体、无在途及预留，并从私存开始事件重算。重放复用同一匹配。同步后才发布任务状态，累计预算和物理状态保持。真实 Worker 预算耗尽前缀用于验证期限边界、三种结算、失效绑定及完整重放。
