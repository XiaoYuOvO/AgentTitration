# 滴定预算管理入口

MCP 和管理用途可暂停、恢复或取消当前实验名额内的滴定任务，并可修订滴定预算。请求使用[通用任务管理规则](<../../../docs/spec/request-consistency.md>)。

- `POST /v1/tasks/:task_id/pause` 对已持久登记的有限加液段先保存 `pausing` 和暂停 ID。原段继续等待终态。
- `POST /v1/tasks/:task_id/cancel` 对已持久登记的有限加液段先保存 `cancelling` 和取消意图。对已关闭窗口、无在途单元、预留为零且允许取消的普通暂停，直接保存取消终态。
- `POST /v1/tasks/:task_id/resume` 使用 `expected_task_version`、`expected_plan_revision` 和 `pause_id` 恢复本实例内的普通暂停。前一次驱动释放绑定后，服务重新检查机械与预算条件，按[恢复规格](<titration-budget-resume.md>)保存新窗口，再启动加液驱动。
- `POST /v1/tasks/:task_id/budget-revisions` 保存现场声明和追加量。省略 `resume_after_revision` 或传 `false` 时保持暂停。传 `true` 时按[原子恢复规格](<titration-budget-atomic-resume.md>)一并修订和恢复。前一次驱动须已释放绑定。

有限加液段的控制与结算使用同一串行边界。完整成功或满足受控急刹规则时，结算保存确认量和针筒余量，释放段预留并清除在途单元。原管理意图决定任务进入 `paused` 还是 `cancelled`，剂量纪元保持关闭，驱动释放视觉绑定。普通暂停披露视觉就绪要求。恢复仍须具备最小可执行额度。取消终态发布后释放实验名额。

原段取得未知量终态时走设备锁定流程，保留段预留和取消意图。结果缺失时保留在途记录供恢复流程核对。重放使用相同的管理规则和段结算规则，并复核原段登记与终态证据。

管理入口使用任务管理权限、用途与请求 ID 去重、实例检查和串行提交。此次有限加液段控制以前置 `protocol_registered` 为边界。视觉等待、取液、定位、补取和收尾分别按对应阶段接入。

验证使用 `npm run typecheck`、`npm run generate` 和 `npm run lint`，并运行有限段、恢复及 Windows 服务定向测试。重点核对暂停和取消后只结算一次、已用量和余量可重放、暂停后的新窗口及既有预算修订路径。CLI 和 MCP 参数映射分别由客户端规格维护。
