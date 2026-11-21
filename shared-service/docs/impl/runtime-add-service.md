# 独立模拟服务的单添加装配

正式 service run 在恢复宿主装配 AddDriver。行为遵守[单添加运行规格](<../spec/runtime-and-discovery.md>)，受理及后台继续使用原[服务添加驱动](<service-add.md>)。

## 准备与能力投影

[液路准备](<../../src/infrastructure/runtime/runtime-liquid-preparation.ts>)查询平台、三轴、针筒、WATER、阀和双泵能力。三轴、针筒及 WATER 按本次资源版本 REF 到 0，再查询平台和资源明细。原设备会话继续执行无活动 HALT、RECOVER、ARM、阀输出和独立空针筒声明。

[设备状态契约](<../../../contracts/src/device-state-commit.ts>)将 PAR_SYRINGE_WATER 加入能力及观察资源子集。[状态投影](<../../src/application/device/prepare-device-state.ts>)的完整静态表装配具体双泵能力类。该类要求 None 单位及空数值范围，verified 时保存 can_move；未验证时保留未知和原候选。

双泵能力提交只替换本项能力及设备版本。事实匹配、私存重算与完整重放继续复用原 Observe 提交。模拟能力沿用 board_reported 依据，设备的 hardware_verified 保持 false。

## 宿主与生命周期

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)在完整准备成功后发布 single_add。add_factory 使用应用提交端口、原设备端口、事实策略、快照引用、当前时间和 UUID 工厂创建驱动。同一工厂按[多批次规则](<add-multiple-batches.md>)累计取排液。

原 PING 保活覆盖准备、后台动作和排空。清洗期限等待在应用串行边界外执行，继续时复用同一驱动。宿主先关闭提交并中止软件等待，再排空应用，最后关闭保活及设备。旧任务或库存占用阻塞时继续原 all_wait 恢复分支。

## 验证入口

[状态提交测试](<../../tests/persistence/device-state-commit.test.ts>)核对双泵能力的单项替换、错误页、夹带能力拒绝、未知候选及完整重放。

[真实 CLI 测试](<../../tests/service/service-run.windows.test.ts>)执行 100 步添加，包含 1 次前清洗和 2 次后清洗。退出后读取完整发布链。重启后再添加，核对药品累计扣减及每次新通信代次、参考和声明。

[MCP 测试](<../../../dsh/tests/mcp-runtime.windows.test.ts>)通过正式服务完成 100 步添加，包含 1 次前清洗和 1 次后清洗。工具查询核对父 Done 和已用预算，权威日志核对药品、清洗库存、空针筒及安全高度。

两轮验证合计 54 项测试通过：状态提交 40 项、真实 CLI 10 项、MCP 4 项。首轮 MCP 添加在 90 秒时仍处于后清洗。夹具每次运动固定 5 秒，等待上限调整至 180 秒后，定向复验约 106 秒完成。

CLI 两次添加后，药品库存为 9995000 nL，清洗库存为 59500000 nL。MCP 单次添加后，药品库存为 9997500 nL，清洗库存为 86500000 nL。初始化文件和凭据均保持原字节。

类型检查、构建及 121 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告。独立只读审查未发现确定缺陷或阻断主流程的关键覆盖缺口。
