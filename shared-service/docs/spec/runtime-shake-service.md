# 独立模拟服务的单振荡装配

## 范围与能力发布

正式 service run 在恢复宿主显式装配[单振荡服务受理](<service-shake.md>)，本模块规定 RACK 准备与停止依据；当前能力发布及完整装配统一见[单滴加运行装配](<runtime-dropwise-service.md>)，hardware_verified 保持 false。原未结束任务、设备未知影响或库存占用仍阻止设备准备，阻塞实例只发布 AllWait。

## RACK 准备与停止依据

RuntimeRackPreparation 单独负责振荡资源，复用 RuntimeDeviceCommands、设备端口、事实策略及原设备状态投影。准备顺序如下：

1. 沿用原 SYNC、SYSTEM 及 UV 准备。
2. 查询并投影 RACK 能力页 8，要求当前能力及固定 RACK 运动配置可用；查询 RACK 当前资源版本，显式 REF 到 0，再查询并发布本次 MANUAL 参考与位置。
3. 沿用原液路准备、三轴/针筒/WATER 参考及明细查询，再执行无活动 HALT、三泵停止确认、RECOVER 和 ARM。
4. 查询 SYSTEM 后，按当前 RACK 版本、固定振荡速度及 RACK 原期限执行零步 RMOVE，保存原意图、登记和完整成功终态，使用 Observe 投影管理运动结果。
5. 沿用原阀输出和空针筒声明，再核对 RACK 能力、MANUAL 参考、已知零位置、停止及资源版本，完成原设备就绪检查。

原能力查询顺序为 6、8、0、1、2、3、4、5、9、11，参考顺序为 UV、RACK、X、Y、Z、SYRINGE、WATER。RACK 准备保持平台、库存和液路原值。参考与空闲查询不建立停止依据，零步运动的完整 SW/BOARD 成功才建立 command_derived 的 stopped=true。

新模拟 Worker 使用本次参考；旧设备候选遵守原恢复失效规则。RACK 准备失败关闭本次 Worker并保留已发布日志，能力与提交入口遵守原启动发布边界。

## 宿主与生命周期

恢复宿主使用原串行提交端口、设备端口、事实策略、快照引用、本次时间及 UUID 工厂构造 ShakeDriver。SingleShake 只在本次完整设备准备成功后装配。服务默认能力和阻塞恢复分支保持原规则。

原 500 ms PING 贯穿准备与后台执行。原期限停留由服务驱动在串行边界外等待。退出先关闭提交及软件等待，再排空应用，最后关闭保活与设备；旧任务和失败名额遵守原恢复规则。

## 验收

真实 CLI 在新临时目录提交 2 次完整往返，核对任务成功、固定起点为 0、循环数、父完成日志及请求去重。退出后完整重读发布链，验证零步准备在 ARM 后、空针筒声明前，且 RACK 停止证据来自该成功终态；任务运动保持液路和来源库存。重启后查询原成功任务，再完成新振荡；通信代次和本次准备证据更新，初始化文件与凭据保持原字节。

MCP 使用正式独立服务完成同类振荡，核对重复请求、父 Done、权威日志、停止后的发布链及重启查询。MCP 归属见[MCP 独立服务验收](<../../../dsh/docs/spec/mcp-runtime-acceptance.md>)。

原等待、UV、加水、添加及中断名额门禁保持。对应准备顺序断言更新为包含 RACK，准备明细仍按各资源原顺序核对。

执行 npm run typecheck、npm run generate、npm run lint。关键测试使用 Vitest forks、单 Worker 和 8 GiB 堆上限，逐文件执行正式 service-run.windows.test.ts、mcp-runtime.windows.test.ts 及单振荡服务测试。同一功能最多 3 轮，方案与代码分别提交。
