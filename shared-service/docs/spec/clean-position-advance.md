# 前置清洗定位的纯进度提交

## 范围与依赖

[前置清洗定位](<clean-position.md>)的检查、零位移及[完成后交接](<clean-parent-advance.md>)使用单任务 advance 提交。inspect 进入 lift。已到位且停止已确认时，定位进入下一清洗阶段。默认单循环的 done 交接至父 Source，并清空清洗子进度。

停止依据不足时仍生成零步运动，不能用纯进度提交替代。[清洗执行器](<clean-position-executor.md>)负责派发和新鲜查询，正式服务继续保持当前计划子集。

## 草稿与工厂

提交复用[零位移契约](<water-position-advance.md>)的 position_advance 分支及现有 Schema。变化恰好包含已有任务，事实输入和结算键为空。payload 保存设备存储版本及当前时间。

positionAdvanceDraft 共用草稿装配、任务版本更新和输出校验。prepareWaterPositionAdvance 继续重算加水决策，保留原接口与载荷。prepareCleanPositionAdvance 通过 CleanPositionContext 重算清洗决策，只接受 advance。

静态定位工厂通过 preparePositionAdvance 选择各动作的专用构造器。前置清洗入口覆盖初始定位、末次抬针及 done 父交接。添加来源、目标及取排液后的抬针由各自构造器负责；[独立清洗](<standalone-clean-position-executor.md#纯进度推进>)使用独立父进度构造器，振荡使用原停留到期入口。尚未实现的动作和阶段保持未支持。

## 进度与发布

采用清洗决策的 next_progress，父 node_index 增加 1。任务实体版本、task_version 和 progress_seq 各增加 1，updated_at 使用 now_ms。两级在途标记及 inflight_unit 均为空。done 交接时清空清洗子进度，其余阶段保留循环字段。预算及业务量保持原值。

correlation 保存任务、动作及操作 UUID，去除 unit_id、communication_generation 和 pico_request_id。生成纯进度候选不发送设备命令，设备、库存及液路保持原值。

私存匹配通过同一工厂重算完整候选。写入器出队时核对 expected_device_version，任何任务已有在途单元时拒绝。停止、位置或完整依赖失效时拒绝推进。候选篡改不追加记录，也不发布实体。

同步成功后才发布任务，失败时保留旧状态。重复提交使用原回执。最近定位提交索引沿用现有规则，检查与零位移提交均在发布后建立新锚点。

重放复用相同匹配并恢复任务状态。状态交接继续使用原定位索引复制规则。正常恢复后任务中断，旧候选不能推进。

## 代码与验证

[清洗入口](<../../src/application/tasks/clean-position-advance.ts>)使用[共同草稿装配](<../../src/application/tasks/position-effect-draft.ts>)。[静态工厂](<../../src/application/tasks/position-reservation.ts>)供[私存推进匹配](<../../src/infrastructure/persistence/business-position-advance-matching.ts>)重算完整候选。

关键测试覆盖检查及 3 个已到位阶段，验证无需运动版本仍可推进。保留非零位移、停止未知、依赖变化及候选篡改的拒绝回归。同步门控、同步失败、重复提交、完整重放及恢复中断须验证。纯进度提交保留设备、库存及液路原值。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每轮计数遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
