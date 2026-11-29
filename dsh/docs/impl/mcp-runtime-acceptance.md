# MCP 与独立模拟服务验收

[MCP 独立服务测试](<../../tests/mcp-runtime.windows.test.ts>)通过正式 CLI 初始化和启动共享服务，再由 SDK 启动 MCP stdio 子进程。装配遵守[验收规格](<../spec/mcp-runtime-acceptance.md>)。

[进程测试工具](<../../tests/fixtures/mcp-runtime.ts>)跟踪 CLI 与客户端进程。服务发现按新实例核对，MCP 诊断确认提交入口就绪。退出信号通过[既有测试入口](<../../../shared-service/tests/fixtures/service-run-child.mjs>)转交正式 runCli。客户端清理在 SDK close 返回后继续等待传输的真实 onclose。

[加载钩子](<../../tests/fixtures/mcp-runtime-delay.mjs>)默认将模拟运动时长设为 5000 ms。UV 测试在客户端退出前确认任务状态为 `running` 且有在途执行单元。滴加和启动测试使用 `delayed_motion=false` 跳过钩子，采用服务默认时长 100 ms。添加测试执行完整的前后清洗，轮询上限为 180 秒，测试上限为 240 秒。任务均通过工具和认证 HTTP 执行。

正常路径完成等待与 500 步 UV。相同请求返回相同任务，新的 stdio 会话可查询原终态及请求。等待任务通过 logs 详情读取 TaskAccepted，并续页核对递增序号。服务重启后，新客户端重新读取相同旧记录，旧游标返回 INVALID_REQUEST；旧客户端的写请求报告 DISCOVERY_CHANGED 和 not_sent。新客户端读取旧任务并完成新等待。

加水测试通过正式液路准备后，对同一目标管连续提交两份 100 步的加水任务，第二份按首份交付量声明初始体积。相同请求返回同一任务。退出后读取完整发布链，核对两份计划各有一个加水动作。首份动作保留已完成的清洗子进度，第二份同管免洗。清洗水源共扣减 6755000 nL，针筒为空，Z 轴停在安全高度。

添加测试复用[添加运行会话](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)，完成 100 步药品添加、一次前清洗和一次后清洗。核对请求去重后，工具查询添加动作的 `Done` 阶段，通过 `logs` 取得 `TaskAccepted`、`AddLifecycleCommitted` 和 `EffectCommitted`，核对任务关联和序号递增。重启后重新读取相同记录页。另从完整发布链核对药品扣减 2500 nL、清洗扣减 13500000 nL、针筒为空且 Z 回到安全高度。

振荡测试复用[正式 RACK 准备](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)，提交两次完整往返。相同请求返回同一任务。振荡动作在 `Done` 阶段保存固定起点 0 和循环数 2，权威日志包含 `ShakeLifecycleCommitted`。退出后重读完整发布链，再启动新实例查询同一份日志并执行新的振荡，核对 RACK 停止依据、三类来源库存及初始化文件。

独立清洗测试复用[正式清洗装配](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)，提交两次清洗循环，核对请求去重、空预算和清洗动作的 `Done` 阶段。工具沿 `next_cursor` 翻页，遇到扫描上限产生的空页仍继续读取，并按持久化液路中的完成事件 UUID 在权威日志中找到同一事件。停服后读取完整发布链，核对空针筒、安全高度、清洗完成事件及共享清洗和 WATER 来源扣减量。该夹具满足[独立清洗依据的保存条件](../../../shared-service/docs/spec/liquid-path-and-cleaning.md)，验收同时核对依据类型、实际循环数和完成事件。重启后查询原任务和日志并再次清洗，核对库存从 100000000 nL 先后降至 86500000 nL 和 73000000 nL，UV 和药品来源库存与初始值相同。

滴加测试复用[正式滴加装配](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)。工具提交 575 nL（23 步）滴加，分为 10 份，完成后清洗两次。测试核对请求去重、滴加动作的 `Done` 阶段和 23 步预算，沿游标读完权威日志并核对液路完成事件。退出后从完整发布链核对药品、共享清洗和 WATER 来源的扣减量。重启后查询原结果和日志，再次滴加并核对累计扣减量，逐字节核对初始化文件与凭据。

恢复路径先确认 3600 秒等待已经运行。客户端退出后，新会话仍读到相同进度。服务重启将任务标为 interrupted，并保留 RECOVERY_REQUIRED。新等待提交返回 EXPERIMENT_BUSY。原请求登记保持进程内语义。

服务退出后，测试取得目录只读会话，用 PublishedJournalReader 验证完整发布链。任务预算、UV 位置及 8750 nL 扣减均由权威记录核对。两次服务运行后，初始化文件和凭据仍保持原字节。

启动测试复用[正式启动装配](<../../../shared-service/docs/impl/action-sequencing.md#受理与能力>)。两次服务会话分别通过工具提交只含启动动作的任务，重复请求返回同一份 `Accepted` 回执，查询结果显示 `Done` 阶段和空预算。重启后可读取原任务及完整权威日志，也可提交新的启动任务。服务退出后，`PublishedJournalReader` 核对每个任务恰有一条 `Inspect` 记录，设备发送意图为 0 条，并核对全部来源库存、设备资源和液路与初始状态一致，逐字节核对初始化文件与凭据。

滴定测试通过 MCP 提交固定项目和预算，由独立模拟视觉客户端完成就绪、加液及最终判断。任务成功后核对预算、库存、权威完成事件和请求去重。后置清洗次数设为 0。见[独立模拟滴定](<../../../shared-service/docs/spec/runtime-and-discovery.md>)和[MCP 独立服务测试](<../../tests/mcp-runtime.windows.test.ts>)。

源码构建产物的该项验收不替代安装包验收。正式工具入口和使用方式见[MCP 入口](<README.md>)。
