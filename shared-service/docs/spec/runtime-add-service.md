# 独立模拟服务的单添加装配

## 目标与范围

正式 service run 在原恢复宿主开放 SingleAdd，沿用[单添加受理](<service-add.md>)和[首次完整添加驱动](<add-driver.md>)。设备准备成功后，supported_plans 按[滴加运行会话](<runtime-dropwise-service.md>)发布当前完整能力，包含 SingleAdd。

添加按[多批次规则](<add-multiple-batches.md>)累计完成，前置清洗执行固定配置的[全部循环](<pre-clean-cycle.md>)。正次数后置清洗使用原全部循环。旧任务、库存、预留及未决影响遵守原恢复门禁，阻塞启动仍只发布 AllWait。

## WATER 与双泵能力依据

RuntimeLiquidPreparation 在原三轴及针筒准备中增加 WATER。能力页顺序为 0、1、2、3、4、5、9、11，分别覆盖平台、三轴、针筒、WATER、阀及 PAR_SYRINGE_WATER。UV 页 6 继续先行。

WATER 与三轴、针筒同样先查询当前版本，再显式 REF 到 0，随后重新查询明细。无活动 HALT 继续通过原 ConfirmPumpStop 建立三泵停止依据。新模拟 Worker 仅使用本次 MANUAL 参考。

原 DeviceStateCapabilityResource 和观察提交的 resource 子集增加 ParSyringeWater。能力投影完整静态表增加具体双泵能力类。该类要求 next_page 为 -1 或大于当前页，unit 为 None，数值范围与速度字段均为空。verified 时按 can_move 保存已知能力，否则保留未知及原候选。

双泵能力提交只更新设备能力和设备状态版本，保持物理资源及液路原值。原事实、私存重算和完整重放继续使用原 Observe 分支。原终态及能力载荷不放宽到任意资源。

## 宿主装配及生命周期

恢复宿主使用原设备端口、事实策略、快照引用和本次时间构造 AddDriver，并传入应用串行提交端口及 UUID 工厂。服务能力在完整准备和空针筒声明成功后发布。

RuntimeSimulatedDevice 的 500 ms PING 贯穿准备及后台执行。原期限等待继续由服务动作驱动在串行边界外执行。退出先关闭新提交及软件等待，再排空应用，最后停止保活和设备。等待被中止的任务保持原发布状态，重启后按原恢复规则中断并保留名额。

单加水和 UV 复用补齐后的同一准备会话。独立空针筒声明继续保留旧库存和原文件，内容依据与参考及阀输出分别保存。hardware_verified 保持 false。

## 验收

真实 CLI 在新临时目录执行添加 100 步，包含前清洗及 2 次后清洗。核对请求去重、已用预算、药品及清洗库存扣减、空针筒和安全高度。读取完整发布链，核对 WATER/PAR 原事实与本次声明之前的准备顺序。

重启后查询旧成功任务并再次添加。通信代次及声明事件更新，药品和清洗库存累计扣减。初始化数据和凭据保持原字节。原加水、UV、在途退出和中断任务门禁回归。

MCP 通过正式服务提交添加及查询权威结果。验收归属见[MCP 独立服务验收](<../../../dsh/docs/spec/mcp-runtime-acceptance.md>)。生产装配代码放在 infrastructure/runtime，投影扩展放在原 device-state-commit 契约及 prepare-device-state 静态类表。

运行 `npm run typecheck`、`npm run generate`、`npm run lint`。关键测试按文件运行 service-run.windows.test.ts、mcp-runtime.windows.test.ts 和设备状态提交测试。Vitest 使用 forks、单 Worker 和 8 GiB 堆上限。关键验证最多 3 轮，方案与代码分别提交。
