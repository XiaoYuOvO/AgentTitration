# MCP 与独立模拟服务验收

## 目标

MCP通过正式CLI启动的共享服务完成等待、单UV、单加水、单添加、单振荡、单独立清洗、单滴加及[单启动](<../../../shared-service/docs/spec/action-start-and-wait.md>)。客户端和服务分别运行于独立进程。接口行为沿用[MCP工具契约](<mcp-tools.md>)，启动与恢复沿用[独立模拟UV服务](<../../../shared-service/docs/spec/runtime-and-discovery.md>)。

## 装配

验收在新临时目录调用构建后的 CLI init，再调用 service run。服务独立持有运行目录并装配文件 Worker、恢复写入器与模拟 Pico。测试等待新实例的发现信息和提交能力就绪。

MCP SDK 客户端启动构建后的 stdio 入口，仅提供 --runtime。工具读取 mcp 用途凭据并经过认证 HTTP。测试通过工具提交和查询任务。执行阶段不直接取得应用、写入器或设备对象。

既有测试加载钩子只把模拟传输的运动时长固定为5000ms。新增单滴加和单启动用例通过夹具delayed_motion=false跳过该钩子，使用正式默认100ms，其余装配均由正式入口完成。客户端退出前，工具必须读到 running 和非空在途单元，避免把退出前已完成的 UV 当成在途验收。

服务退出使用现有测试子进程入口转交 SIGINT 或 SIGTERM。客户端和服务退出均等待进程关闭。测试完成后核对临时目录绝对路径，再删除测试目录。

## 主流程

正常路径依次验证：

1. 服务诊断披露all_wait、single_uv、single_water、single_add、single_shake、single_clean、single_dropwise、single_start和hardware_verified=false。
2. 默认预览只返回预览结果。
3. 同步等待计划成功，再异步提交 500 步 UV。
4. 同一 request_id 再次提交返回同一 task_id。
5. stdio 退出后，新 MCP 会话仍可等待 UV 成功并查询原请求。
6. 服务退出后，从完整发布链核对任务、预算与 8750 nL 库存扣减。
7. 服务重启后，新会话可查询旧成功任务。旧 MCP 会话报告实例变化，写请求保持未重投。
8. 新实例可完成新等待任务。初始化数据和凭据保持原字节。

单加水路径使用[正式液路准备](<../../../shared-service/docs/spec/runtime-and-discovery.md>)，不直接修改设备或内容。工具提交 2500 nL 单加水，同请求返回同一任务。工具查询父完成和 100 步预算确认，退出后从完整发布链核对空针筒及来源库存扣减。原等待与 UV 验收继续保留。

单添加路径使用[正式添加准备](<../../../shared-service/docs/spec/runtime-and-discovery.md>)。工具异步提交 2500 nL 添加，包含前清洗及 1 次后清洗。同请求返回同一任务，完成查询核对 100 步预算及父 Done。退出后读取完整发布链，核对药品库存、清洗库存、空针筒及安全高度。初始化文件与凭据保持原字节。

单振荡路径使用[正式 RACK 准备](<../../../shared-service/docs/spec/runtime-and-discovery.md>)。工具提交 2 次完整往返，重复请求返回同一任务；完成后核对父 Done、固定起点、循环数和权威日志。退出后重读完整发布链，确认 RACK 可信停止在起点，液路与来源库存保持；重启后查询旧任务并执行新振荡，初始化文件及凭据保持原字节。

单独立清洗使用[正式清洗装配](<../../../shared-service/docs/spec/runtime-and-discovery.md>)。工具提交 2 次清洗循环，重复请求返回同一任务；核对空预算、Clean Done 和权威日志。退出后完整发布链核对针筒为空、安全高度、液路完成事件与共享清洗/WATER 库存精确扣减。重启后查询原任务与日志并再次清洗，库存累计扣减，初始化文件及凭据保持原字节。

单滴加使用[正式滴加装配](<../../../shared-service/docs/spec/runtime-and-discovery.md>)。工具提交575nl/23步、固定10份及2次后置清洗，核对同请求去重、原期限继续、父 Done 和预算。退出后完整发布链核对药品575nl及共享清洗/WATER合计13500000nl扣减、空针筒、安全高度及液路完成事件。重启查询原任务和相同权威日志，再执行新滴加，库存累计扣减，初始化文件及凭据保持原字节。

单启动复用正式双板使能及当前准备基线。工具提交单Start，核对固定Accepted、空预算、Start Done、同请求去重及单次Inspect权威日志；不新增任务运动或液路变化。重启读取相同旧任务与日志并再次启动，来源库存、初始化文件及凭据保持原值，使用正式默认运动时长。

恢复路径使用 3600 秒等待任务。工具确认任务已运行后退出服务，再启动新实例。新 MCP 会话必须读到 interrupted、RECOVERY_REQUIRED 和原进度。诊断显示 all_wait，新的等待提交仍由实验名额门禁拒绝。原请求登记只属于旧实例，任务恢复不重建旧请求登记。

## 验证与范围

代码位于 dsh/tests，进程夹具位于 dsh/tests/fixtures。使用公共响应 Schema 核对工具结果，发布链使用现有只读验证器。既有 MCP stdio、输入和等待回归保留。

先执行 npm run typecheck、npm run lint 和 npm run generate。关键验证命令为：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run dsh/tests/mcp-runtime.windows.test.ts --pool=forks --maxWorkers=1
```

关键验证最多 3 轮。方案与代码分别提交。验收证明源码构建产物的独立调用；干净目录安装包仍按[工程交付](<../../../docs/spec/engineering-delivery.md>)单独验收。
