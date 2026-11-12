# 独立模拟服务的单加水装配

正式 service run 已装配单加水，行为遵守[运行会话规格](<../spec/runtime-water-service.md>)。CLI、HTTP 和 MCP 使用同一服务应用，hardware_verified 保持 false。

## 本次参考与液路依据

[液路准备类](<../../src/infrastructure/runtime/runtime-liquid-preparation.ts>)复用[命令协调器](<../../src/infrastructure/runtime/runtime-device-commands.ts>)，保存查询及显式参考事实。准备资源与能力见[添加运行准备](<runtime-add-service.md#准备与能力投影>)。平台汇总之后重新查询明细，保留实际报告的资源版本。

[设备会话](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)在针筒参考后执行无活动 HALT，发布三泵停止依据。RECOVER 和 ARM 后，液路准备读取本次阀版本，按固定快照设置排液输出，并提交[独立空针筒声明](<simulation-liquid-reset.md>)。

命令协调器在成功终态及观测刷盘后返回原生结果。VALVE 查询返回的资源版本用于本次设置命令。阀输出通过原状态投影发布，针筒内容由声明建立。声明时三轴的未知停止依据保持未知。动作定位只有在参与轴停止已确认时才跳过零位移；否则发送 MZ0 或 MXY0，成功结算后再切阀。

## 宿主与驱动

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)检查未结束任务、设备未决影响及全部库存占用。存在阻塞时保留软件等待分支和旧任务名额。

准备成功后，宿主按[振荡装配](<runtime-shake-service.md>)显式声明原 4 类及 single_shake。water_factory 接收应用串行提交端口，使用同一设备和事实策略创建 WaterDriver。受理、首次启动、分批取排液及父完成继续复用原[单加水服务驱动](<service-water.md>)。

发现发布确认后才开放提交。退出期间，保活持续到应用排空，再关闭模拟 Worker。恢复、初始化文件及库存继续使用原权威记录。

## 验证入口

[真实 CLI 验证](<../../tests/service/service-run.windows.test.ts>)完成 100 步加水及同请求去重。退出后读取完整发布链，核对 2500 nL 来源扣减、空针筒和最终安全高度。

重启验证在新通信代次重新声明空针筒，再完成同量加水。库存累计扣减为 5000 nL，两次声明分别绑定本次实例和实际事件。旧任务及初始化文件保持原值。

[MCP 验证](<../../../dsh/tests/mcp-runtime.windows.test.ts>)通过正式独立服务提交单加水。任务执行只经过工具和认证 HTTP，退出后再读取权威库存及设备状态。

CLI 同时核对声明前的 CAPS、REF、STATE、HALT、RECOVER、ARM 和 VALVE 原始事实。取液泵在途退出用例以 5 秒运动验证持续保活及后续排液结算。仅库存占用的初始化夹具验证跳过设备准备，保留库存占用并继续软件等待。

测试请求均为目标管声明初始 0 mL。

加水及 UV 路径随[振荡运行会话](<runtime-shake-service.md#验证结果>)完成共同准备回归。真实 CLI 全部 11 项、MCP 独立服务全部 5 项通过；验证包含 RACK 准备、新代次声明、原库存累计扣减、在途退出和恢复门禁。
