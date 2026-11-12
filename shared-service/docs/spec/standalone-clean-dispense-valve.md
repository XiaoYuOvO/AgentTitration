# 独立清洗排液阀

## 范围与前提

本入口承接[原期限等待](<standalone-clean-wait.md>)到期后的 DispenseValve。各次合法独立清洗循环实际切换排液输出，完整成功后进入 ParallelDispense。[双泵](<standalone-clean-parallel-pump.md>)与[循环交接](<standalone-clean-cycle.md>)承接后续液路；抬针、父完成与服务受理按依赖装配。

StandaloneCleanDispenseValveContext 通过 StandaloneCleanContext 核对固定任务、独立父身份、运行及无暂停取消在途。进度限定当前合法循环的 DispenseValve，deadline_at 为空。

来源取固定快照的 syringe_clean，须有效且为固定容器。完整来源依赖须恰好一项，来源、批次、来源版本及库存身份须匹配固定快照。库存身份沿用 source_id，库存版本沿用取液结算值。切阀保持库存原值；后续双泵预留再复核实时库存。

共用 requireCleanContents 按独立 aspirate 的固定脉冲和针筒标定核对来源、批次及精确名义量。设备及阀须就绪，完整依赖等于当前设备及捕获的来源依赖。XYZ 有已知参考、位置和停止依据，位于固定废液位及下针深度。阀版本有效。

## 预留、事实与结算

命令使用 standalone_clean.dispense_us 和 valve_settle_ms，携带当前阀版本。StandaloneCleanDispenseValveReservation 创建单层 pending_unit_id 与 inflight_unit，预留阶段保持 DispenseValve，next_progress 为 ParallelDispense 且 node_index 加 1。

复用原阀单元、液路预留和成功投影。预留将阀及整体液路退为未知，针筒内容保持原值。完整成功后清除单层在途，从运动前基值投影阀输出，刷新完整设备依赖并保留原来源依赖。设备资源、库存、预算、清洗液内容及循环保持原值。

valve-reservation 在 ActionType.Clean 下增加完整 CleanStage 静态表，IntakeValve 保持原工厂，DispenseValve 选择专用排液工厂，其余未支持。原私存匹配、事实关联与重放通过同一工厂重建预留及结算，完整核对候选、输出、递增阀版本和稳定时长。同步成功后发布，失败保留已发布状态。同内容重放与正式恢复继续采用[阀提交](<clean-valve-commit.md>)规则。

## 执行入口

StandaloneCleanDispenseValveExecutor 浅继承 ValveExecutor，绑定 Clean 与专用 DispenseValve 范围，核对任务版本、动作身份和父节点。范围将独立上下文及共用内容检查的准备错误转为普通 InvalidState，阀错误保留具体代码。普通拒绝后实例仍可用。

沿用原预留刷盘后发送、意图与登记持久化、原事实保存、成功结算、存储代次和通信代次检查。UNKNOWN 保存事实后保留原预留；结算失败阻塞实例。恢复中断任务并保留未知液路和在途，旧结算拒绝。

## 验证

实际 AT1 与独立 Pico Worker 串联定位、取液阀、取液泵、原期限等待和排液阀。选取区别于前后置策略的独立排液输出及稳定时长，核对实际命令和成功设备投影，确认库存、预算、内容及循环不变，并完整重放。

主要回归覆盖等待未到期、来源依赖或内容失配、位置不符、错误请求；通过执行器验证准备拒绝后实例可继续。私存拒绝两阶段下一进度或来源依赖篡改，预留同步前零发送，结算同步前不发布。同步失败及 UNKNOWN 保留原阀预留，正式恢复拒绝旧结算。

执行类型检查、构建及 Schema 生成和 lint，回归前后置排液阀、独立取液阀及等待。关键测试按文件执行，本功能从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。方案先单独提交，再编写对应实现。
