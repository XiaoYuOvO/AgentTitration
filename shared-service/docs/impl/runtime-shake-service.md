# 独立模拟服务的单振荡装配

正式 service run 按[振荡运行规格](<../spec/runtime-shake-service.md>)装配[单振荡服务](<service-shake.md>)。设备准备成功后，恢复宿主显式发布 single_shake，CLI/MCP 复用同一后台驱动、权威日志和恢复门禁。

## RACK 参考与停止

[RuntimeRackPreparation](<../../src/infrastructure/runtime/runtime-rack-preparation.ts>)独立完成能力页 8、当前版本查询、REF0 和再次 STATE。固定 RACK 运动配置与当前能力均须可用。该阶段位于原液路参考之前、ARM 之前。

[设备会话](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)沿用原 HALT、三泵停止确认、RECOVER 和 ARM。随后协调类按当前版本、固定振荡速度与 RACK 超时执行零步 RMOVE。原[命令协调器](<../../src/infrastructure/runtime/runtime-device-commands.ts>)保存意图、登记及完整终态，用 Observe 提交已知停止；参考或空闲查询仍不建立停止依据。

阀输出及空针筒声明之后，协调类核对 RACK 能力、MANUAL 参考、已知零位置、停止及版本。完整准备和连接就绪后才返回设备会话。RACK 准备保持液路、库存和平台原值，hardware_verified=false。

## 宿主装配与恢复

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)提供 shake_factory，将应用串行提交端口和原设备、事实策略、快照引用、时间及 UUID 工厂交给 ShakeDriver。成功准备时支持等待、单 UV、单加水、单添加和单振荡。

旧未结束任务、设备未知影响或库存占用仍跳过设备准备，只保留 AllWait 和原名额。保活、退出排空及准备失败关闭沿用原设备生命周期。

## 验收入口

[真实 CLI 测试](<../../tests/service/service-run.windows.test.ts>)提交 2 次完整往返，核对起点 0、循环数、父完成日志及去重；重启后读取旧任务并再次振荡。完整发布链核对 ARM 后、声明前的零步停止事实及关联身份，任务运动保持液路和来源库存。

[MCP 测试](<../../../dsh/tests/mcp-runtime.windows.test.ts>)使用正式 stdio 与认证 HTTP 完成同类任务，读取权威日志，重启后查询旧记录并执行新振荡。测试使用原 5 秒模拟运动钩子，初始化文件和凭据保持原字节。

## 验证结果

第 1 轮通过 3 个文件、22 项：真实 CLI 11 项、正式 MCP 5 项、[单振荡服务](<../../tests/application/service-shake.test.ts>)6 项。CLI 全文件约 166 秒，MCP 全文件约 264 秒；其中新增振荡 CLI 约 12 秒、MCP 约 61 秒。原等待、UV、加水、添加及中断名额门禁一并通过。

类型检查、构建及 129 份 Schema 生成通过；lint 为 0 条错误、128 条复杂度警告，比基线增加 1 条。独立只读审查未发现当前主流程确定缺陷或关键覆盖缺口。

M1-G2 的其余 4 类动作、混合计划、视觉、停止恢复收尾及包验收继续进行。
