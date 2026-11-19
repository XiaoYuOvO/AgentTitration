# 独立清洗定位预留与成功结算

## 范围

独立清洗的[初始定位候选](<standalone-clean-position.md>)通过[定位两实体提交](<position-effect-commit.md>)接入写入器和重放。支持首次循环的 lift、waste 和 lower 设备候选。[定位执行器](<standalone-clean-position-executor.md>)装配 inspect、已确认停止的零位移推进、新鲜查询和派发。液路循环与服务受理由后续增量装配。

## 预留候选

StandaloneCleanPositionReservation.create 接收 PositionTransitionInput 和可选固定任务定义，通过 StandaloneCleanPositionContext 重核本次任务、独立配置、空针筒和完整依赖。决策必须为 Device，单元与操作 UUID 通过共用身份校验。

单元使用当前独立清洗 node_id、计划修订和完整成功后进度。命令为 MZ 或 MXY，唯一成员为 task 来源的 none 影响，液路为 preserve。下一进度保留独立父身份及循环次数，增加节点下标并推进到对应阶段。

预留保持原阶段和节点下标，将独立父 pending_unit_id 设为单元 UUID，保存 inflight_unit。任务实体版本、task_version 和 progress_seq 各增加 1。参与资源的位置、板计数与停止依据通过原 reservePositionDevice 退为 operation_unknown 候选；设备两个版本各增加 1。预算、库存、液路及其他资源保持原值。

## 成功结算与私存

不透明预留对象保存运动前上下文。[定位两实体提交](<position-effect-commit.md#事实与成功结算>)核对原预留和已持久化的管理意图。成功投影核对派发身份、刷盘回执及完整 OK 终态，从运动前位置投影成功值，沿用零步结果和版本规则。

结算采用单元保存的下一进度，清空在途标记，并以投影后的设备重新计算 intakeDependencyVersions(device, [])。任务与设备版本再次增加。循环次数、循环下标、预算、库存和液路保持原值。

定位静态工厂为 ActionType.Clean 装配具体 StandaloneCleanPositionFactory。工厂 create 使用独立预留对象，query 和 advance 使用[专用查询及纯进度入口](<standalone-clean-position-executor.md>)。定位私存匹配从当前实体重建 reserve，再从已保存运动前基值重建 settle，沿用原意图、登记、观测顺序及身份核对。公共日志格式保持原值。

UNKNOWN、不完整反馈、事实身份失配、缺少登记及已变化预留均不能发布成功。同步前保留旧实体，同步失败保留原预留。重放与恢复遵守原定位规则：完整成功重建两实体；未结算运动在恢复时中断原任务并保留未知影响，旧结算不能继续推进。

## 实现与验证

独立预留放在 application/tasks/standalone-clean-position-transition.ts，通过 position-reservation.ts 的静态工厂接入。运动单元、资源选择、两实体候选与成功投影复用 position-transition-support.ts，私存匹配保持原入口。

定位提交测试沿用既有写入器与事实夹具，补充以下关键路径：

- 3 个定位阶段的单层在途、独立配置、成功值及完整重放。
- 独立进度和单元下一进度篡改拒绝。
- 缺少登记、UNKNOWN、同步前不可见与同步失败保留。
- 未结算恢复中断、未知影响保留及旧结算拒绝。

独立清洗夹具重算修改后快照的规范内容哈希，为完整事实链提供有效固定引用。回归独立清洗决策、原清洗定位预留及共用定位提交。

运行类型检查、构建和 Schema 生成、lint，并逐文件执行关键测试。关键验证从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
