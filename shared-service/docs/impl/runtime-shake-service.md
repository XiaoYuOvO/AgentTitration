# 独立模拟服务的单振荡装配

正式 service run 按[振荡运行规格](<../spec/runtime-shake-service.md>)装配[单振荡服务](<service-shake.md>)。设备准备成功后，恢复宿主显式发布 single_shake，CLI/MCP 复用同一后台驱动、权威日志和恢复门禁。

## RACK 参考与停止

[RuntimeRackPreparation](<../../src/infrastructure/runtime/runtime-rack-preparation.ts>)独立完成能力页 8、当前版本查询、REF0 和再次 STATE。固定 RACK 运动配置与当前能力均须可用。该阶段位于原液路参考之前、ARM 之前。

[设备会话](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)沿用原 HALT、三泵停止确认、RECOVER 和 ARM。随后协调类按当前版本、固定振荡速度与 RACK 超时执行零步 RMOVE。原[命令协调器](<../../src/infrastructure/runtime/runtime-device-commands.ts>)保存意图、登记及完整终态，用 Observe 提交已知停止；参考或空闲查询仍不建立停止依据。

阀输出及空针筒声明之后，协调类核对 RACK 能力、MANUAL 参考、已知零位置、停止及版本。完整准备和连接就绪后才返回设备会话。RACK 准备保持液路、库存和平台原值，hardware_verified=false。

## 宿主装配与恢复

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)提供 shake_factory，将应用串行提交端口和原设备、事实策略、快照引用、时间及 UUID 工厂交给 ShakeDriver。成功准备时按[滴加运行会话](<runtime-dropwise-service.md>)发布当前完整能力，包含单振荡。

旧未结束任务、设备未知影响或库存占用仍跳过设备准备，只保留 AllWait 和原名额。保活、退出排空及准备失败关闭沿用原设备生命周期。

## 验收入口

[真实 CLI 测试](<../../tests/service/service-run.windows.test.ts>)提交 2 次完整往返，核对起点 0、循环数、父完成日志及去重；重启后读取旧任务并再次振荡。完整发布链核对 ARM 后、声明前的零步停止事实及关联身份，任务运动保持液路和来源库存。

[MCP 测试](<../../../dsh/tests/mcp-runtime.windows.test.ts>)使用正式 stdio 与认证 HTTP 完成同类任务，读取权威日志，重启后查询旧记录并执行新振荡。测试使用原 5 秒模拟运动钩子，初始化文件和凭据保持原字节。

## 验证结果

[真实 CLI](<../../tests/service/service-run.windows.test.ts>)和[正式 MCP](<../../../dsh/tests/mcp-runtime.windows.test.ts>)继续覆盖振荡完成、原库存、准备顺序和重启。当前完整运行时与应用服务的共同验证见[滴加运行会话](<runtime-dropwise-service.md>)。

[单独立清洗](<runtime-clean-service.md>)和[单滴加](<runtime-dropwise-service.md>)复用该会话。启动、滴定、混合计划、视觉、停止恢复收尾及包验收继续按M1-G2推进。
