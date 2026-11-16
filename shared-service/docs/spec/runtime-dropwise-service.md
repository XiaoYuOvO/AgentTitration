# 独立模拟服务的单滴加装配

## 范围与能力

正式 service run 的恢复宿主装配[单滴加受理](<service-dropwise.md>)和[完整父驱动](<dropwise-driver.md>)。完整设备准备后按固定顺序发布 AllWait、SingleUv、SingleWater、SingleAdd、SingleShake、SingleClean、SingleDropwise，共7类能力。single_dropwise 表示仅一条 Dropwise，固定分份、份间期限及可选后置清洗沿原驱动，hardware_verified 保持 false。

旧未结束任务、设备未决影响或库存占用继续阻止设备准备，阻塞实例只发布 AllWait。恢复保持原中断状态和名额，不重新执行旧任务。

## 原会话装配

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)增加具体 dropwise_factory，传入应用串行提交端口、本次设备端口与事实策略、固定快照引用、服务和设备身份、Date.now 及 UUID 工厂。单任务由原受理驱动复用同一父实例，按当前版本和原期限继续；完成与故障名额规则沿原协调器。

滴加复用[原液路及双泵准备](<runtime-add-service.md>)和[RACK 会话](<runtime-shake-service.md>)，本次参考、HALT 三泵停止确认、ARM、阀输出及显式空针筒声明保持原顺序。500 ms PING 贯穿准备与执行。退出先关闭提交和软件等待，再排空应用，最后关闭保活和设备。针筒余液、预算、库存与通信代次继续由原驱动及发布链核对。

## 真实 CLI 与 MCP 验收

在新临时目录通过正式 init、service run 和认证客户端执行，不直接修改任务、设备或库存。使用575nl，即23步药品，固定10份及2次后置清洗。核对：

- 能力列表7项、固定 Accepted 结果、同请求返回同任务、父 Done 与23步预算、份序及原清洗循环。
- 权威日志沿 next_cursor 读完，包含单次完成及对应液路完成事件。退出后 PublishedJournalReader 验证完整发布链，核对任务、设备和来源库存。
- 药品每次扣575nl，清洗液扣10000000nl，WATER扣3500000nl。默认二者共享来源，库存每次合计扣13500000nl；针筒为空、SYRINGE0、WATER200000、安全 Z0。
- 重启查询原成功任务与相同权威日志，再执行新滴加。通信代次、空针筒声明事件更新，药品及清洗库存累计扣减，初始化数据和凭据保持原字节。

CLI 复用[原进程测试](<../../tests/service/service-run.windows.test.ts>)的准备事实及只读会话。MCP 使用[原正式 stdio 测试](<../../../dsh/tests/mcp-runtime.windows.test.ts>)，执行阶段只经过工具和认证 HTTP。新滴加用例通过[进程夹具](<../../../dsh/tests/fixtures/mcp-runtime.ts>)的 delayed_motion=false 选项跳过运动时长加载钩子，使用正式默认100ms；既有用例默认保留5000ms钩子及UV在途断言。不开新生产配置项。

新增 CLI 和 MCP 各1项主路径，合并正常完成、去重、旧查询、再次执行及数据保持。原六类及中断门禁回归，能力完整列表断言统一增加 SingleDropwise。应用受理回归沿[单滴加规格](<service-dropwise.md>)。

## 实施与验证

先单独提交本方案及引用，再修改恢复宿主和三个测试文件。MCP夹具只增加是否使用原时长钩子的可选控制，既有默认保持。代码验证后更新 impl 及当前状态导航，保留用户改动和旧运行数据。

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/service/service-run.windows.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run dsh/tests/mcp-runtime.windows.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

定向回归单滴加服务应用。关键验证从首轮计入，最多3轮；失败后只重跑失败目标，第三轮仍失败则暂停协商。M1-G2 全部验收后立即暂停人工审查，滴定、启动、混合计划及模拟视觉等继续按总依赖推进。
