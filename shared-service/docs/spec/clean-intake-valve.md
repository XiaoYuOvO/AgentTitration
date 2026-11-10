# 前置清洗的取液阀候选

## 范围与入口

[清洗定位发送链](<clean-position-executor.md>)完成下针后进入 intake_valve。本功能生成取液阀命令、完整单元和任务、设备两实体候选。持久化工厂采用[清洗阀两实体提交](<clean-valve-commit.md>)，[清洗阀执行器](<clean-valve-executor.md>)负责发送及事实保存。正式服务准入继续采用[单加水受理](<service-water.md>)。

当前只支持 Add 的首次前置清洗。共用 PreCleanContext 保存固定任务、父进度及清洗子进度，核对父子身份、策略、废液位和循环配置。[清洗定位](<clean-position.md>)保留原阶段子集。取液阶段类接受 intake_valve，[排液阶段类](<clean-dispense-valve.md>)接受 dispense_valve，其他阶段保持未支持。

## 本次决策

任务须运行，无暂停、取消意图或在途单元。针筒内容须已知且精确为空。父进度完整依赖须匹配当前设备，设备同步、空闲、运动许可及阀能力须有效，阀版本须已知。

XYZ 须具有有效参考、已知位置及已确认的停止依据。当前位置须等于固定前置清洗废液位及下针深度。阀输出采用 pre_clean.intake_us，稳定时长采用 valve_settle_ms。父动作和清洗循环保持原值，下一清洗阶段为 aspirate。

## 共同校验与候选

[前置清洗上下文](<../../src/application/actions/pre-clean-context.ts>)复用既有父子门禁。CleanPositionContext 继续限制原定位阶段，旧错误类和入口保持原值。

[阀共用校验](<../../src/application/actions/valve-context-support.ts>)保存既有阀错误、就绪条件及位置停止检查。WaterValveContext 保留原导出及方向规则。清洗使用相同物理就绪条件和完整取液依赖。

[共同阀候选函数](<../../src/application/tasks/valve-transition-support.ts>)复用现有预留降级、单成员影响、原终态校验和设备投影。阀单元以泛型保留具体父进度。WaterValveReservation 保留原接口和数据格式。

CleanValveReservation 保存切阀前的只读任务及设备。预留保留 intake_valve，设置父、子在途身份及 inflight_unit。阀输出和整体液路退为未知候选，针筒内容保持原值。

结算核对原实体、操作、实例、通信代次及 Pico 编号。只有匹配命令的完整成功终态才能构造成功候选，输出、递增阀版本及稳定时长沿用[阀投影规则](<water-valve-transition.md>)。

成功采用 aspirate 下一进度，清除两级在途标记并刷新完整依赖。父 node_index、任务版本及进度序号按原规则更新。预算、库存和针筒内容保持原值，内部切阀沿用原来源依据规则。候选深复制冻结，等待写入器重算及刷盘发布。

## 验证

先回归清洗定位、查询和发送，以及加水取排液阀的原候选、私存和发送路径。清洗关键测试覆盖固定废液位、独立阀参数、两级在途、原基值恢复和完整依赖刷新。

主路径拒绝验证包括非空或未知针筒、旧依赖、未到废液位及停止未知。错误输出、旧阀版本、稳定时间不足及非 OK 结果均拒绝成功候选。候选保持预算、库存、循环及原输入不变。

运行类型检查、构建、Schema 生成和 lint。关键测试按文件、单 Worker 及 8 GiB 堆上限执行，每项功能最多 3 轮。方案和代码分别提交。
