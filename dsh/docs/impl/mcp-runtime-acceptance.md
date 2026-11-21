# MCP 与独立模拟服务验收

[MCP 独立服务测试](<../../tests/mcp-runtime.windows.test.ts>)通过正式 CLI 初始化和启动共享服务，再由 SDK 启动 MCP stdio 子进程。装配遵守[验收规格](<../spec/mcp-runtime-acceptance.md>)。

[进程测试工具](<../../tests/fixtures/mcp-runtime.ts>)跟踪 CLI 与客户端进程。服务发现按新实例核对，MCP 诊断确认提交入口就绪。退出信号通过[既有测试入口](<../../../shared-service/tests/fixtures/service-run-child.mjs>)转交正式 runCli。客户端清理在 SDK close 返回后继续等待传输的真实 onclose。

[加载钩子](<../../tests/fixtures/mcp-runtime-delay.mjs>)默认把模拟运动时长固定为5000ms。UV 退出前必须读到 running 和在途单元；滴加及单Start用例通过测试数据 delayed_motion=false 跳过钩子，使用正式默认100ms。添加包含完整前后清洗，轮询上限为 180 秒，测试上限为 240 秒。任务执行只经过工具与认证 HTTP。

正常路径完成等待与 500 步 UV。相同请求返回相同任务，新的 stdio 会话可查询原终态及请求。等待任务通过 logs 详情读取 TaskAccepted，并续页核对递增序号。服务重启后，新客户端重新读取相同旧记录，旧游标返回 INVALID_REQUEST；旧客户端的写请求报告 DISCOVERY_CHANGED 和 not_sent。新客户端读取旧任务并完成新等待。

单加水路径为目标管声明初始 0 mL，再通过正式液路准备完成 100 步加水。同请求返回同一任务，工具查询父完成及预算确认。退出后，完整发布链核对 2500 nL 来源扣减、空针筒及最终安全高度。

单添加复用[添加运行会话](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)，完成 100 步药品添加、1 次前清洗和 1 次后清洗。原请求去重后，工具查询父 Done，并通过 logs 详情取得 TaskAccepted、AddLifecycleCommitted 和 EffectCommitted，核对任务关联及升序序号。重启后重新读取相同记录页。独立发布链继续核对药品 2500 nL 和清洗 13500000 nL 扣减，针筒为空且 Z 回到安全高度。

单振荡复用[正式 RACK 准备](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)，提交 2 次完整往返。同请求返回同一任务，父 Done 保存固定起点 0 和循环数 2；权威日志包含 ShakeLifecycleCommitted。退出后完整重读发布链，再启动新实例查询同一旧日志并执行新振荡，核对 RACK 可信停止、三类来源库存和初始化文件保持。

单独立清洗复用[正式清洗装配](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)，提交 2 次清洗循环，核对请求去重、空预算、Clean Done，沿 next_cursor 读完日志，再用持久液路的完成事件 UUID 检查工具返回的权威日志包含同一事件；扫描上限导致的空页继续翻页。停止服务后完整读取发布链，核对空针筒、安全高度、清洗完成事件及共享清洗/WATER 来源精确扣减；重启查询原任务和日志，再执行新清洗，库存累计从 100000000 nL 降至 86500000、73000000 nL。UV 和药品来源库存保持原值。

单滴加复用[正式滴加装配](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)。工具提交575nl/23步、10份及2次后置清洗，核对去重、父 Done 和23步预算；权威日志沿游标读完并核对液路完成事件。退出后完整发布链确认药品和共享清洗/WATER精确扣减；重启查询旧结果和日志，再次滴加保持累计库存，初始化文件与凭据保持原字节。

恢复路径先确认 3600 秒等待已经运行。客户端退出后，新会话仍读到相同进度。服务重启将任务标为 interrupted，并保留 RECOVERY_REQUIRED。新等待提交返回 EXPERIMENT_BUSY。原请求登记保持进程内语义。

服务退出后，测试取得目录只读会话，用 PublishedJournalReader 验证完整发布链。任务预算、UV 位置及 8750 nL 扣减均由权威记录核对。两次服务运行后，初始化文件和凭据仍保持原字节。

单Start复用[正式启动装配](<../../../shared-service/docs/impl/action-sequencing.md#受理与能力>)。两次新服务会话均通过工具受理一条Start，固定Accepted结果保持去重，查询得到Done和空预算。重启后旧任务及完整权威日志保持，新请求可再次执行。退出后的PublishedJournalReader确认每任务恰好一条Inspect、零任务设备意图，全部来源库存及本次资源、液路基线保持，初始化文件与凭据仍为原字节。

单滴定用例通过 MCP 提交固定项目和预算，由独立模拟视觉客户端完成就绪、加液及最终判断。任务成功后核对预算、库存、权威完成事件和请求去重。测试使用零次后置清洗。参见[独立模拟滴定](<../../../shared-service/docs/spec/runtime-and-discovery.md>)和[MCP 独立服务测试](<../../tests/mcp-runtime.windows.test.ts>)。

源码构建产物的该项验收不替代安装包验收。正式工具入口和使用方式见[MCP 入口](<README.md>)。
