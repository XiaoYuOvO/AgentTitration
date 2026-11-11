# 添加检查与阶段选择

[添加检查](<../../src/application/actions/add-inspection.ts>)通过空针筒门禁选择前置清洗或来源定位。接口遵守[添加检查规格](<../spec/add-inspection.md>)。完整添加驱动仍待接入，正式服务保持当前计划子集。

## 上下文与决策

[专用上下文](<../../src/application/actions/add-inspection-context.ts>)通过 ValidatedTaskDefinition.current 复核固定任务，深复制当前任务和设备。initialAddProgress 使用针筒标定量化总脉冲，生成冻结的 inspect 进度。

检查使用精确有理数分子判断空针筒。未知余量和未决影响返回锁定暂停；已知非空返回普通暂停。恢复候选中的空值保留候选身份。

同来源与已完成加水分别使用具体规则类。静态表覆盖全部 CleanSkipBasisKind。两类规则共用液路版本、失效记录及证据门禁，再核对来源批次或完成事件。

跳过成立时进入 source。需要清洗时，前置清洗子进度从固定策略取得循环次数与废液位。废液位复用[位置解析](<transfer-location.md>)。阀输出未知但针筒已知为空时，检查选择清洗。

决策返回冻结进度，后置清洗次数保留在原计划中。[检查持久化入口](<add-inspection-commit.md>)已接入任务启动、阶段或暂停，并从当前私存重算。各设备节点继续复核依赖。进入 source 后，[首次来源准备](<add-intake-preparation.md>)建立药品取液子进度和库存依赖。

## 验证

[关键测试](<../../tests/application/add-inspection.test.ts>)覆盖两种跳过依据、依据失效后的清洗及未知余量锁定。测试同时核对精确余液、固定任务隔离和后置次数。

关键验证共 3 个文件、40 项测试通过。添加检查和位置解析各 12 项，加水生命周期回归 16 项。审查指出的加水完成事件失配、阀输出未知两条路径已补齐，并在第 2 轮通过。

类型检查与构建通过。lint 为 0 条错误、94 条复杂度警告。
