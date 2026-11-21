# 添加后置清洗首次废液位定位

[后置定位上下文](<../../src/application/actions/post-clean-position.ts>)按[首次后置定位规格](<../spec/liquid-path-and-cleaning.md>)承接已送满批次的 PostClean/inspect。检查、抬针、废液位平移和下针成功后，进度进入 PostClean/intake_valve。

## 已送量和独立配置

PostCleanContext 复核运行任务、固定添加身份和末批下标。已送量须等于正的量化总量。唯一预算须匹配标定和请求量，used_steps 等于已送量，reserved_steps 为 0。批次选量为 0，传输进度为空。

药品来源从固定网格唯一解析。原来源、批次、版本及库存身份须与父捕获依据匹配。清洗策略限定 Post，首循环下标为 0，次数等于固定动作的正 post_clean_count。废液位取独立后置配置。截止时间和两级在途均为空。

PostCleanPositionContext 浅继承原 CleanPositionContext。初始后置上下文只允许 Inspect、Lift、Waste 和 Lower，并覆盖依赖计算以保留原药品来源。原前置工厂和阶段表继续使用前置上下文及前置依赖规则。

## 原定位和查询流程

[清洗预留装配](<../../src/application/tasks/clean-position-transition.ts>)通过 createPost 捕获后置上下文，共用原预留与结算代码。预留保存两级在途及设备未知候选。成功结算通过本次专用上下文刷新完整依赖，预算及库存保持原值。

[后置纯推进](<../../src/application/tasks/post-clean-position-advance.ts>)只接受 Advance 决策。检查和已确认停止的零位移通过原 position_advance 提交，仅替换任务。

[清洗查询装配](<../../src/application/tasks/clean-position-query.ts>)通过 createPost 复核后置空针筒及完整依赖。阶段与 STATE PLATFORM、STATE Z 的关联沿用原静态表。查询刷新位置依据，并保留已用预算、清洗阶段和药品来源。

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)为 PostClean 装配独立具体类。预留、查询和纯推进均回到该工厂，私存及完整重放重新计算全部候选。

## 发送和恢复

[后置发送器](<../../src/application/tasks/post-clean-position-executor.ts>)分别浅继承原定位和查询发送器。[独立作用域](<../../src/application/tasks/position-executor-scope.ts>)核对 PostClean、任务版本、动作身份及清洗节点。运动范围限定 4 个定位阶段，查询范围限定 Lift、Waste 和 Lower。Inspect 查询或已到 IntakeValve 的定位请求普通拒绝，实例继续可用。原前置入口拒绝后置请求。

设备预留同步成功后，原发送边界复核许可及通信代次，再发送 MXY 或 MZ。原登记和观测刷盘后提交结算。UNKNOWN 或结算同步失败保留定位预留、两级在途和已用预算。正式恢复中断任务，保留未决影响，旧成功结算拒绝。

## 验证入口

[候选测试](<../../tests/application/post-clean-position.test.ts>)使用区别于前置清洗的废液位，核对抬针、平移和下针。检查已用预算、完整来源依赖及原值隔离。错误阶段、循环、预算和来源拒绝。非空、未知内容及旧依赖阻止推进。

[发送及持久化测试](<../../tests/application/post-clean-position-executor.test.ts>)通过[独立 Worker 夹具](<../../tests/fixtures/post-clean-position.ts>)完成原药品取液、目标排液、安全抬针和批次收尾。随后串联后置检查、零位移抬针、平台查询、平移、Z 查询和下针。

预留及结算分别篡改预算、来源或下一清洗阶段。测试先确认修改成功且草稿符合 Schema，再核对私存和合法哈希重放拒绝。同步前发送门禁、预留和结算同步失败、UNKNOWN 及恢复后旧成功结算另有覆盖。

第 2 轮关键验证通过 8 个文件、65 项测试，其中新增 13 项。类型检查、构建及 117 份 Schema 生成通过。lint 为 0 条错误、109 条复杂度警告。

[后置取液阀](<post-clean-intake-valve.md>)已承接下针结果。[后置双泵](<post-clean-parallel-pump.md>)已串联取液、等待和排液。[后置末次抬针](<post-clean-lift-after.md>)已接入安全高度和清洗 Done。[循环交接](<post-clean-cycle.md>)承接中间循环，[父动作收尾](<add-completion.md>)承接清洗 Done。
