# 实机问题分批整改与模拟板验收

依据为[复审报告](following_problem.md)。起点为 `dsh@04173792`。第一批的三个问题各有独立的失败用例，成功滴定只验收正常业务链。每批先提交归属文档，再提交实现。每个功能首次关键验证计入轮次，第三轮仍失败时按项目约定与用户协商。经用户授权，追加的第四次独立模拟板验收已通过。各批交付与四轮记录见[验收报告](following-acceptance.md)。

## 第一批　用孔、机械归零和故障恢复

| 项目 | 需要修改的文档 | 代码入口 | 验收用例 |
|---|---|---|---|
| P0 异常孔距进入生效布局和实机任务 | [孔心登记](../docs/spec/workbench-calibration.md)、[工作台孔位](../docs/spec/lab-data.md)、[服务校准](../shared-service/docs/spec/workbench-calibration.md)、[DSH 布局](../dsh/docs/spec/workbench-calibration.md) | [几何求解](../shared-service/src/domain/hole-registration.ts)、[编辑及导入共用校验](../shared-service/src/application/service-lab-changes-preview.ts)、[任务准入](../shared-service/src/application/service-application.ts)、[孔心窗口](../dsh/src/client/hole-registration.tsx) | 用活动 v5、相邻孔差一脉冲、独立点超差分别检验原因、实测值和恢复入口。直接提交无效候选时布局版本保留。用旧坏布局直接请求实机实验，受理数和运动数均为零。正常旋转阵列可发布。单孔、单排、独立试管及纯等待按各自依赖验收 |
| P0 Z 从行程下端无法回零 | [Pico 协议](../docs/spec/pico-protocol.md)、[固件规格](../firmware/docs/spec/pico-firmware.md)、[固件运行说明](../firmware/docs/impl/README.md) | [板端配置](../firmware/devices/configuration.py)、[配置模板](../firmware/config/hardware.json)、[模拟板](../firmware/devices/simulator.py)、[能力查询](../firmware/at1/inspection.py)、维护工具和主机 CAPS 解码 | 用留存的 600200 工作跨度和 16000 停靠偏移，从最远点重现固定 316200 搜索耗尽。改变全行程后派生搜索量同步变化。分别验证归零方向、双 X 通道、未触限、释放、停靠、超时与同号查询。区分机械搜索距离、主机工作范围和实测余量 |
| P0 板端 FAULT 无法登记观察和受控恢复 | [设备终态](../docs/spec/pico-protocol.md)、[固件停止](../firmware/docs/spec/pico-firmware.md)、[现场处置](../shared-service/docs/spec/workbench-calibration.md)、[DSH 校准与问题页](../dsh/docs/spec/workbench-calibration.md) | [固件停止](../firmware/at1/stopping.py)、[恢复前复核](../firmware/at1/prepare.py)、[设备状态](../shared-service/src/infrastructure/runtime/field-device.ts)、[原操作处置](../shared-service/src/infrastructure/runtime/field-calibration-case.ts)、[DSH 问题摘要](../dsh/src/client/field-issue-summary.tsx) | 部分 HOME 计数与首发故障可由直接回执及 RESULT 一致解码。两板停稳且许可关闭时可登记故障观察。报警未消除、存在活动命令、恢复中断、重开页面各有明确状态。现场明确确认后执行 RECOVER，复核 UNARMED 再重建参考 |

## 后续批次

| 批次及项目 | 归属文档 | 代码入口 | 验收用例 |
|---|---|---|---|
| 二　任务中断核对与预检提示 | [人工核对](../docs/spec/reconciliation.md)、[服务任务](../shared-service/docs/spec/command-and-task-lifecycle.md)、[计划工作区](../dsh/docs/spec/plan-workspace.md) | [结案账本](../shared-service/src/infrastructure/persistence/reconciliation-case-ledger.ts)、[任务核对页](../dsh/src/client/reconciliation-panel.tsx)、[预检汇总](../dsh/src/client/plan-preflight.tsx) | 添加中断留下未知阀位与轴参考时，原任务可进入合法处置或明确终止。两份草稿一份读取失败时汇总显示待核对，可定向重试 |
| 二　设备依赖、清洗预算与 Agent 准入 | [计划契约](../docs/spec/plan-contract.md)、[服务校准](../shared-service/docs/spec/workbench-calibration.md)、[MCP 工具](../dsh/docs/spec/mcp-tools.md)、[单 Agent 闭环](../dsh/docs/spec/single-agent-experiment-cycle.md) | [服务预检](../shared-service/src/application/plan-preflight.ts)、[设备就绪](../shared-service/src/infrastructure/runtime/field-device.ts)、[工具注册](../dsh/src/mcp/planning-server.ts)、[运行身份](../dsh/src/plans/experiment-run.ts)、[资源查询](../dsh/src/plans/planning-resources.ts)、[随包指南](../dsh/skills/at-lab/SKILL.md) | 只读预检通过时创建零任务。纯等待、单泵清洗和视觉滴定分别列出所需资源和逐来源预算。按用户步骤提交，支持准备入口。工具披露与提交权限可区分，明确未送达可重试，未知回执按原号查回，示例原样通过输入契约 |
| 三　CLI 帮助、故障时间线和退出语义 | [客户端 API](../docs/spec/client-api.md)、[服务运行](../shared-service/docs/impl/runtime-service.md)、[持久化与恢复](../shared-service/docs/spec/persistence-and-recovery.md) | [CLI 命令分派](../shared-service/src/cli.ts)、[任务日志契约](../contracts/src/task-log.ts)、共享服务权威日志与诊断投影 | 离线可用全局、分组、子命令帮助。按时间和原号追踪无任务 HOME 的首因、补查与终态，支持人读及机器输出。202 内嵌业务失败与异步任务已受理分别得到正确退出结果 |
| 三　目录名称与有界选择 | [实验数据](../docs/spec/lab-data.md)、[数据面板](../dsh/docs/spec/lab-data-panel.md) | [药品与批次](../dsh/src/client/batch-fields.tsx)、[来源目录](../dsh/src/client/source-directory.tsx)、[布局选择](../dsh/src/client/layout-forms.ts)、[库存](../dsh/src/client/inventory-editor.tsx) | 从新建、换批、绑定到确认均可按药名、浓度、批号、瓶签或格位选择。验证同名药、同药两批、同批两瓶、跨页结果及停用历史，服务仍按原 UUID 和版本提交 |
| 三　Z 横移净空及液面依据 | [工作台校准](../docs/spec/workbench-calibration.md)、[移液定位](../shared-service/docs/spec/transfer-and-position.md) | [移动前抬针](../shared-service/src/application/actions/transfer/position-motion.ts)、[工作位解析](../shared-service/src/domain/transfer-location.ts)、校准发布和 DSH 预览 | 修改 Z 下端或机械参考后，旧液面依据进入待复核。以实测净空预览抬针、横移和下针，保持标定版本可追溯 |

## Pico 模拟板端到端验收

验收运行揭示的三个补充问题分别按下表处理，原故障目录保留用于核对。

| 问题 | 归属文档 | 代码入口 | 验收用例 |
|---|---|---|---|
| 准备发往 Pico 的滴定段在代次丢失后滞留预留 | [预算与恢复](../shared-service/docs/spec/titration-budget-and-resume.md)、[工作区](../dsh/docs/spec/plan-workspace.md) | [滴定段驱动](../shared-service/src/application/tasks/titration/titration-segment-executor.ts)、[按证据结算](../shared-service/src/infrastructure/persistence/titration-segment-ledger.ts) | 切换或清空代次，仅在可证明未投递时释放本段预留；先前已交付的计数不变；原任务可取消。存在发送意图的同形数据须拒绝伪造零步 |
| 慢刷盘拖延下一次保活 | [持久化与恢复](../shared-service/docs/spec/persistence-and-recovery.md) | [心跳发送和有界汇总](../shared-service/src/infrastructure/runtime/runtime-heartbeat.ts) | 上一心跳窗口刷盘延迟 3100 ms，仍可及时发送下一次 PING；验证队列满、写失败、关闭服务和受限停止 |
| Pico 已登记泵命令、输出前收到 ABORT 时无法结算 | [预算与恢复](../shared-service/docs/spec/titration-budget-and-resume.md)、[存储诊断](../shared-service/docs/spec/persistence-and-recovery.md)、[DSH 工作区](../dsh/docs/spec/plan-workspace.md) | [双回执计量](../shared-service/src/application/tasks/titration/titration-abort-settlement.ts)、[权威结算](../shared-service/src/infrastructure/persistence/journal-writer.ts)、[设备证据](../shared-service/src/infrastructure/device/journal-device-policy.ts)、[存储诊断入口](../dsh/src/client/preflight-resolution.tsx) | 重放第三次运行的两条原号终态，核对发往电机和执行均零的证据、预留释放及原计数。错误对象、不一致的停止状态或缺少原回执均不得被当作零步；新诊断保留可公开的原因和未落盘计数 |

使用独立运行目录、USB Pico 的模拟板模式、DSH 的 `agent-titration` 预设和 DeepSeek-V41-Flash 官方模型路由。复用[录像及视觉程序](../shared-service/docs/impl/managed-vision-acceptance.md)和[DSH 验收入口](../scripts/dsh-vision-replay.mjs)。测试夹具使用已知毫米几何、公差和独立工作位，测试数据只进入验收目录。模拟参数不作为现场测量值。

1. 读回 Pico 身份、模式、服务实例和模型选择。在该目录登记高锰酸钾、亚硫酸钠以及 **1 mol/L 硫酸**的药品、批次与独立在用来源。按用户指定，三种溶液与清洗水初始余量各 **40 mL**，分别登记并读回。核对格位、空管、容量及视觉项目。
2. 同一模型会话从登记后的资源制定并保存草稿。初始管量为 0 mL。用两个加样动作先加高锰酸钾，再加硫酸，最后用亚硫酸钠进行视觉滴定。核对来源、工作容积、清洗预算，视觉项目中的样品体积与实际计划加入的高锰酸钾体积一致。使用选定草稿修订进行模拟预检和运行。
3. 保留模式、Agent 工具调用、草稿、任务编号和各步骤终态。按同一任务处理余液，复核三瓶试剂和清洗源的结算、终点证据、任务与视觉体积单位、分析所用样品量。录像属于回放输入，模拟泵反馈用于计算本次名义交付量。报告区分执行结果与真实化学测量。

## 需操作者在 DSH 或现场完成

| 时机 | 操作 | 完成依据 |
|---|---|---|
| 实机启用前 | 现场核对机械行程、归零方向、停靠偏移、搜索余量和安全横移净空。按实际装置复核搜寻、释放及最远端回零。存在报警时先读出通道和原因并排查硬件 | 测量值、板端配置与 CAPS 读回一致，记录最远端到开关及停靠结果 |
| XY 实机归零且已取得安全横移条件后 | 在 DSH 登记实际夹具尺寸、公差与生效 XY 标定。采集三个不共线孔和可用独立校验孔，核对本次来源和废液位置后发布。按实物单独核对 14 号试管，必要时登记试管架 | 载物台行列距与实物一致，独立点偏差在现场确认的限值内。后续任务使用新公布布局 |
| 准备真实用液或真实故障恢复时 | 根据瓶签和实测余量盘点，复核液面和 Z 净空；故障须由现场人员登记真实观察、处理原因并确认可恢复 | 真实库存有来源，原故障保留证据，恢复前后状态可查。模拟板验收的药品量和人工观察仅用于验收目录 |
