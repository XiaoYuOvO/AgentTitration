# 独立模拟服务的单清洗装配

## 范围与能力

正式 service run 的恢复宿主在完整设备准备成功后装配[单 Clean 服务](<service-clean.md>)，显式发布 AllWait、SingleUv、SingleWater、SingleAdd、SingleShake 和 SingleClean。single_clean 只表示一条独立 Clean，复用固定 standalone_clean 配置。hardware_verified 保持 false。

已有未结束任务、设备未决影响或库存占用继续阻止设备准备，阻塞实例只发布 AllWait。恢复不自动驱动旧任务；原中断和名额门禁保持。

## 装配与生命周期

RecoveredWaitApplicationHost 提供 clean_factory，把应用串行提交端口、本次设备端口、事实策略、快照引用、设备身份、Date.now 和 UUID 工厂交给 StandaloneCleanDriver。应用服务负责原期限等待和父收尾，实例能力复制与启动发布保持原边界。

RuntimeSimulatedDevice 继续使用[原液路及 RACK 准备](<runtime-shake-service.md#rack-准备与停止依据>)：本次 SYNC、能力查询、参考、HALT 三泵停止确认、RECOVER、ARM、RACK 零步停止、阀输出和空针筒声明。独立清洗复用已有资源，准备顺序及物理事实保持原规则。

500 ms PING 贯穿准备和后台执行。退出先关闭提交和软件等待，再排空应用，最后关闭保活及设备。完成校验失败按[协调器规则](<m1-contracts.md#等待与单-uv-的服务应用>)保留故障及名额；旧持久结果与库存通过原发布链恢复。

## CLI 与 MCP 验收

真实 CLI 在新临时目录 init 后执行 service run，不直接修改任务或设备。提交两次独立清洗，核对 single_clean、固定 Accepted 受理结果、请求去重、完整 Clean Done、空预算、空针筒、安全高度及清洗完成日志。退出后使用 PublishedJournalReader 验证完整发布链，核对精确库存扣减、原液路完成事件及准备事实。

重启后查询旧成功任务及相同权威日志，再执行新清洗。通信代次与空针筒声明更新，库存累计扣减；初始化数据和凭据保持原字节。

MCP 使用正式 stdio、认证 HTTP 和同一运行时完成相同路径，包括去重、完成日志、重启查询及再次执行。沿用既有模拟运动时长钩子及临时目录清理，归属见[MCP 验收](<../../../dsh/docs/spec/mcp-runtime-acceptance.md>)。

原等待、UV、加水、添加、振荡及中断门禁继续回归，能力列表断言更新为 6 类。源码位置为 infrastructure/runtime/recovered-wait-application.ts；关键测试为 tests/service/service-run.windows.test.ts 和 dsh/tests/mcp-runtime.windows.test.ts；单 Clean 应用服务作为回归。

运行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/service/service-run.windows.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run dsh/tests/mcp-runtime.windows.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

遵守[项目约定](<../../../AGENTS.md>)，方案与代码分开提交。关键验证从第 1 轮计数，最多 3 轮；通过后继续其余动作、视觉、故障恢复收尾及包验收。保留用户改动与旧运行数据。
