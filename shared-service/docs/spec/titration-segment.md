# 滴定有限加液段候选

## 目标与范围

承接[已发布机械就绪窗口](<vision-window-commit.md>)，将[视觉有限体积请求](<../../../docs/spec/vision-collaboration.md#体积请求>)转为单个PMOVE SYRINGE及精确预算预留，完整成功后确认目标管交付量。本模块提供严格请求、受控上下文、不透明预留及成功结算纯候选；持久化私存、真实会话复核、请求登记和设备派发遵守[有限段提交与派发](<titration-segment-commit.md>)。现有通用泵工厂继续对Titrate保持未支持。

分段不增加视觉专用用量或期限上限。普通泵行程、容量、速度、期限及[数值规则](<../../../docs/spec/numeric-contract.md#视觉段的最大可用量>)继续有效。补取、受控急刹、最终判断和新窗口发布分别由对应主流程接入，待用户决策事项：无。

## 请求和固定上下文

新增contracts/titration-segment.ts。TitrationSegmentRequestSchema为服务内部规范请求，包含service_instance_id、request_id、task_id、action_id、vision_session_id、plan_revision、dose_epoch、logical_operation_id、volume_ml。WS适配层后续将公共封装及连接上下文转换为该请求；该Schema不直接启用WS路由。身份Schema固定unit_id和operation_id。字段严格关闭；UUID、正修订和正JSON体积先校验，再按1nl步长精确转换和量化。

TitrationSegmentInput保存task、device、私存窗口的SavedVisionWindow视图、request、execution_identity和now_ms。TitrationSegmentContext复核严格窗口草稿、有效原回执身份、当前任务与窗口replacement逐值一致及全部请求范围。保存的窗口在应用层只作为重建输入，真实性、最新性和一次消费由专用持久化私存入口证明。

任务须Running、已开始、无暂停/取消、无在途/待发送单元，处于未完成Vision/Done，dose_epoch开放且匹配请求。动作、下标、修订、固定视觉会话、项目版本/哈希、模型资源和目标管匹配。原固定项目检查从滴定检查上下文提取为共用函数，复用原资源语义检查。source/batch、传输标定和固定配置一致。

当前预算与父进度的budget_nl、used_steps、reserved_steps一致，reserved_steps为0，其他预算无占用；active_segment、refill_request、refill_stage、final_review、endpoint和clean_progress为空。完整依赖版本与当前设备一致。实际XYZ均在目标位置并确认停止，液路及同来源/批次针筒余量已知，通信、许可、能力、参考和阀路通过原有限泵门禁。

## 量化和拒绝

volume_ml转换为整数纳升并按固定SYRINGE标定向下量化，至少1脉冲，原请求不得超过单次针筒容量。以整数/比例比较预算，超额整段拒绝，不裁剪原脉冲。

可执行上限同时受剩余预算、容量量化、普通max_delta和当前位置到排液行程边界限制。预算拒绝保留同单位max_available_volume_ml与suggested_volume_ml，沿用executableAllowance算法。请求符合预算及容量但当前可信内容不足时返回refill_required纯拒绝，预算与物理状态保持；[补取准备](<titration-refill-preparation.md>)复用共用请求上下文，后续专用入口登记处理并驱动，不排队旧速度。

TitrationSegmentErrorCode为闭合枚举，区分invalid_input、invalid_state、precondition_failed、budget_exceeded和refill_required。原成功终态不符使用现有WaterPumpError的invalid_fact等有限错误，保持原计量校验。

## 预留与完整成功

TitrationSegmentReservation.create(input)返回冻结的不透明预留、单设备unit及任务/设备两实体候选，resources固定SYRINGE。unit关联当前父node_id、修订、unit/operation，成员影响为固定来源/批次/标定的目标管Dispense。原机械transfer_progress保持Done，仅描述已完成准备。

预留消费dose_epoch为null，active_segment保存request_id、logical_operation_id、operation_id、unit_id、原dose_epoch、reserved_steps及Reserved阶段。父pending_unit_id和task.inflight_unit保存本单元，任务预算与父reserved_steps增加相同选定脉冲。已用保持；原针筒资源及液路退为待确认候选。预留input_event_ids引用原窗口回执event_id，阶段键沿用单成员Reserve键。该候选不经现有通用pump草稿格式写入。

settle(current,binding,saved,commit_id)要求当前两实体逐值等于原预留，绑定的服务实例等于原窗口实例，并复用settledDispenseDevice及完整单泵事实验证。仅OK、Full及完整有符号脉冲、正确原生身份和版本推进可成功。来源库存不变，已知针筒名义余量按精确比例扣减；两处预留转入已用，清空active_segment、pending及inflight，节点增加1并刷新依赖。窗口保持null，新窗口须后续重新复核连接后发布。候选深冻结，输入及原预留保持。

完整成功结算要求原请求量与执行量一致。UNKNOWN、错误实例或代次、陈旧实体及事实失配保留原预留和未知物理候选。

## 受控急刹计量

模拟针筒段的部分执行量由原 PMOVE 的 ABORTED 终态和直接取得的 ABORT 成功终态共同确认。原段与控制请求须在当前通信代次内。以固定快照的针筒板归属选择停止状态，该板须为 CONFIRMED，且快照须支持急刹、停止反馈及计数。两条终态的目标编号、泵、请求量、资源版本和原 PMOVE 结果须一致。控制终态的模式须为 IDLE 或 HOLD。

按原段方向和请求范围验证有符号执行量。资源位置按有符号执行量更新，针筒名义余量按绝对执行量和原固定标定精确扣减。以确认停止的控制终态更新模式、协议状态版本和停止依据。资源参考与阀路继续引用原预留前的有效依据。已用量增加确认步数，释放本段全部预留，清空活动段及在途身份，窗口保持关闭。来源库存已在取液时扣减。

两项终态须来自完整日志因果链，见 [有限段提交与派发](<titration-segment-commit.md#私存与完整事实>)。验收使用已发布窗口及真实模拟 Pico，核对部分结算的精确预算和余量、日志重放、重复结算和失配证据。

## 任务、验证与交接

按依赖完成3项任务：严格模型及受控上下文；复用泵核心构造预留与完整成功；两入口关键测试、独立静态审查和主Agent统一验证。验证前后均检查本轮暂存范围，方案与实现分开提交，保留用户变更和旧运行数据。

关键测试覆盖可信余液/完整取液两入口、冻结及原输入隔离、窗口消费、预算预留/确认及精确余量；旧窗口/范围/绑定、超预算及建议量、低于脉冲与非法体积、待补取及实际机械前提；完整事实成功、UNKNOWN/部分/错误身份和陈旧两实体拒绝，来源库存与原预留保持。

统一执行npm run typecheck、npm run generate（含构建）、npm run lint；Vitest新候选、窗口与原排液泵回归按文件forks、单Worker、8GiB。同功能最多3轮关键验证；通过后接入专用私存/实时写入口和真实Worker有限段，不宣称M1-G2完成。
