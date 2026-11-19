# 单启动计划的正式受理

## 范围与装配

ServiceApplication显式支持恰好一条Start，SupportedPlan.SingleStart的公开值为single_start。默认支持集合仍为AllWait、SingleUv；装配方须同时提供start_factory和支持集合。混合计划、任务级使能/可靠HOME及实机范围保持未支持。

start_factory接收串行业务提交端口与固定快照，返回[StartupDriver](<startup-driver.md>)的execute。正式运行会话在[双板使能基线](<runtime-board-enable.md>)及原准备成功后装配该工厂，支持集合在原七类末尾追加SingleStart，共8类；恢复阻塞时仍只发布AllWait。hardware_verified=false。

## 受理前检查

StartServiceTaskDriver使用原prepareTask分配任务、父节点及固定受理草稿。prepareStartupInspectionCommit只计算候选，不提交、不派发、不调用工厂：Ready可受理；Paused时尝试原StartupArmReservation.create，只有本次Synced、Unarmed、armed可信false及原全部ARM前提成立才可受理。未知影响、HOLD/FAULT或不具备准备条件继续在登记前以PreconditionFailed拒绝。

缺工厂使用StartupArmError.PreconditionFailed；StartupArmErrorCode通过完整静态公开错误映射，InvalidState/InvalidIdentity/InvalidFact保持有限码，PreconditionFailed映射ApiErrorCode.PreconditionFailed。StartupInspectionError映射InvalidState，不使用异常文本扩展错误码。

预检失败不登记、不占名额。候选不发布；TaskAccepted刷盘后再创建工厂，后台读回当前任务版本、原动作身份及父节点并调用一次父驱动，实时状态变化继续由原驱动复核。

## 后台完成与故障

启动检查已就绪时，服务直接提交检查结果。启动需要 ARM 时，任务控制在 ARM 登记刷盘后接受暂停和取消。控制记录保存原在途单元。完整成功结算原子更新设备许可、启动检查进度和任务控制状态。暂停保留实验名额，恢复后从已结算的 Inspect 继续。取消结束原任务并保留 ARM 的实际结果。失败或未知结果保留原在途记录和名额，沿用故障恢复规则。

Succeeded 和 Cancelled 结束后台执行。手动边界暂停等待明确恢复、取消或服务退出。检查阶段的 Paused 返回 ServiceStartTaskCode.TaskPaused，保留名额。Rejected、Blocked 和异常沿原 execution_blocked 规则保留名额。协调器在后台成功返回后读回已发布的任务终态，再释放名额。

服务应用测试从真实模拟 Pico 的 Unarmed 状态启动，在 ARM 登记后控制任务，核对 ARM 完整成功、恢复后只执行检查、取消后保留许可状态和日志重放。

同请求返回固定Accepted结果，不重建工厂、不重复执行。跨用途权限、请求登记、实验名额、刷盘和读回核对沿原应用协调器。

## 文件及验收

先独立提交本方案、M1引用、运行能力说明、MCP验收及导航，再修改SupportedPlan、ServiceApplication、完整ServiceTaskDriver表和恢复宿主；新增service-start夹具/application测试，正式CLI与MCP各新增1项正常/去重/重启主路径。旧能力列表断言追加single_start。无新增依赖或新日志Schema。

关键测试覆盖已准备Start完成、Unarmed原ARM链后完成、受理sync前零工厂/零任务设备命令、同请求及跨用途名额、默认/缺工厂/不满足前提在登记前拒绝、受理后暂停/检查失败/ARM未知/错误成功回执保留故障与名额；只覆盖主流程和主要故障。

正式CLI与MCP经新临时目录init/service run及认证入口提交Start，核对固定Accepted、Start Done、空预算、同请求去重、权威日志中单次Inspect且不新增任务运动、库存和液路保持。重启读取相同旧成功任务和日志，再执行新Start；本次代次及使能基线更新，初始化文件和凭据保持原字节。MCP新用例delayed_motion=false，既有默认5000ms及在途UV断言保持。

主Agent统一运行npm run typecheck、npm run generate、npm run lint，再逐文件运行新ServiceStart、StartupDriver、ServiceApplication、单滴加应用及正式进程目标：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/service-start.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/service/service-run.windows.test.ts -t "真实CLI单Start" --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run dsh/tests/mcp-runtime.windows.test.ts -t "MCP真实单Start" --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

同功能从首轮计数，最多3轮关键验证，第三轮仍失败则暂停协商。保留用户文件和旧数据；M1-G2全部验收后暂停人工审查。当前未决用户决策：无。
