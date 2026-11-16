# 独立模拟服务的单清洗装配

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)按[运行时规格](<../spec/runtime-clean-service.md>)增加 clean_factory，将应用串行提交端口及本次设备、事实策略、快照引用、时间和 UUID 工厂交给 StandaloneCleanDriver。完整准备成功后按[滴加运行会话](<runtime-dropwise-service.md>)发布当前完整能力，包含 single_clean。

## 准备、执行和恢复

独立清洗复用原[液路准备](<runtime-add-service.md>)和[RACK 准备](<runtime-shake-service.md>)。准备顺序、HALT 停止依据、ARM、阀输出及显式空针筒声明保持原规则。hardware_verified=false。

[单 Clean 应用服务](<service-clean.md>)负责 Accepted 预检、原期限等待、连续循环及父收尾。命令和提交复用同一串行端口及事实链；后台故障按原规则保留名额。设备准备、500 ms 保活及退出排空沿用原会话。

旧未结束任务、设备未决影响或库存占用阻止新设备准备，只发布 AllWait。重启后可读取原成功任务和权威日志，再执行新任务；新声明更新本次物理依据，保留累计库存。

## 验收入口

[真实 CLI](<../../tests/service/service-run.windows.test.ts>)使用新临时目录初始化并启动正式 service run，提交 2 次独立清洗。完成后核对父 Done、循环下标及次数、空预算和请求去重。停止服务后读取完整发布链，核对清洗完成记录中的结果进度与液路完成事件，沿 next_cursor 读到末页，再用该事件 UUID 检查 CLI 返回的日志包含同一记录；重启查询保持相同的完整条目。

重启后读取相同任务与日志，再执行 2 次新循环。默认共享来源库存从 100000000 nL 依次扣减至 86500000、73000000 nL；每个新设备会话重新参考两泵，清洗结束时针筒位置 0、WATER 位置 200000、Z 高度 0，针筒为空。通信代次和声明事件更新，初始化文件和凭据保持原字节。

[MCP 验收](<../../../dsh/docs/impl/mcp-runtime-acceptance.md>)通过正式 stdio 与认证 HTTP 完成相同流程，工具执行阶段不直接取得应用、设备或写入器。原模拟运动时长钩子保留。停止服务后的只读会话核对全部发布链和库存。

## 验证结果

完整回归通过 3 个文件、27 项：真实 CLI 12 项、正式 MCP 6 项、单 Clean 应用服务 9 项。CLI 全文件约 198 秒，MCP 全文件约 377 秒；新增清洗 CLI 约 22 秒、MCP 约 109 秒。

静态审查未发现生产装配缺陷，提出的完成事件日志覆盖缺口已补齐。第 2 轮定向验证中，MCP 首屏因扫描上限为空；测试改为沿游标读取完整日志后，第 3 轮 CLI 和 MCP 两项均通过。类型检查通过，生产代码沿用第 1 轮通过的构建及 133 份契约生成；lint 为 0 错误、136 条警告。

滴加复用同一设备会话并按[正式滴加规格](<../spec/runtime-dropwise-service.md>)验收。启动、滴定、混合计划、模拟视觉、停止与恢复收尾及包验收继续按总目标推进。
