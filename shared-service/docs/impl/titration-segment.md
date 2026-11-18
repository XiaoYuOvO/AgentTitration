# 滴定有限加液段候选实现

按[有限段规格](<../spec/titration-segment.md>)将已开放窗口中的规范体积请求转换为单个PMOVE SYRINGE预留，完整成功后精确确认目标管交付。本模块提供纯候选，由[专用持久化与实际派发](<titration-segment-commit.md>)复核实时连接、刷盘原事实并执行有限泵。

## 入口与上下文

[规范请求与执行身份](<../../../contracts/src/titration-segment.ts>)严格关闭字段。模型保留服务、请求、步骤、修订、窗口和逻辑运行身份，体积在[受控上下文](<../../src/application/tasks/titration-segment-context.ts>)中按整数纳升和固定标定量化。

上下文复核原窗口任务替换、存储版本和binding的task_version/progress_seq递增锚点及原设备版本，再检查当前步骤、预算、机械Done、目标管和来源批次。固定项目与模型资源复用[原检查上下文的固定项目函数](<../../src/application/actions/titration-inspection-context.ts>)，XYZ、阀路和有限泵命令复用原设备门禁。未知/陈旧前提在构造本次候选时拒绝。

预算比较使用整数脉冲，超额整段拒绝。max_available_volume_ml及suggested_volume_ml由[可执行额度](<../../src/domain/dose-allowance.ts>)计算，同时受预算、容量、普通max_delta及排液行程约束。当前内容不足时返回refill_required，原输入保持。

## 预留与计量

[不透明预留](<../../src/application/tasks/titration-segment-transition.ts>)消费旧dose_epoch，保存原段身份和Reserved阶段。任务及父预留同步增加，单层inflight保存有限泵单元；原机械传输保持Done。针筒和液路使用原未知候选投影，来源库存保持。

成功结算逐值核对原预留两实体，并校验服务实例、单元、操作、代次、编号及完整成功事实；实际物理投影和精确余量复用[排液泵支持](<../../src/application/tasks/pump-transition-support.ts>)。预留转入已用后清空在途和段，节点推进、依赖刷新，窗口保持关闭。UNKNOWN、部分量或身份失配保留原预留；新窗口由后续实时入口发布。

原[通用泵工厂](<../../src/application/tasks/pump-reservation.ts>)继续对Titrate保持未支持，候选尚未作为通用pump记录写入。

## 验证

[有限段测试](<../../tests/application/titration-segment.test.ts>)使用[新增纯候选夹具](<../../tests/fixtures/titration-segment.ts>)覆盖可信余液和完整取液输入、窗口消费、精确预算与余量、建议量重提、待补取、机械前提及完整/未知事实。可信余液的新增夹具在生成窗口前设置合法针筒坐标；本轮不声明真实Worker有限段已打通。

第二轮4个文件共36项通过：有限段9项、原窗口持久化10项、原滴定检查11项、原添加排液泵6项。两条纯候选入口、建议量重提、待补取、完整计量及合法UNKNOWN/部分量保持预留均通过。类型检查、构建及174份契约生成通过；lint为0错误、186条警告，新增stateFor复杂度16、scopeMatches复杂度17，均低于硬上限20。首轮停在方向比较的枚举成员检查，修正为AxisDirection.Positive后第二轮通过；独立静态审查未发现确定Required/Critical。

下一步接入后续窗口、多段串联及补取/最终判断。正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
