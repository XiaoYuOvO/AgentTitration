# 清洗循环交接的共用检查

[CleanCycleContext](<../../src/application/tasks/clean-cycle-context.ts>)按[提取规格](<../spec/liquid-path-and-cleaning.md>)保存循环交接现场。共用输入包含当前任务、设备、库存及时间，状态只包含固定定义、当前两实体和父子进度。

共用类的构造函数受保护。具体策略先捕获有效阶段，再调用基类。泛型保留具体 before 类型，库存副本和整个上下文继续冻结。

检查顺序沿用原后置入口。先核对阀许可、完整双泵依赖、已知空针筒和两泵位置与停止依据。随后核对废液位、清洗液来源和当前库存。库存版本须等于捕获版本。dependencies 只保留下一轮清洗液来源，并用原 intakeDependencyVersions 生成完整依赖。

[PostCleanCycleContext](<../../src/application/tasks/post-clean-cycle-context.ts>)浅继承共用类。create 继续先调用 PostCleanContext.createCycle，具体后置类型及原输入别名保留。[循环草稿](<../../src/application/tasks/post-clean-cycle.ts>)、生命周期契约、私存匹配和重放无需调整。

[前置多循环](<pre-clean-cycle.md>)通过 PreCleanCycleContext 复用同一现场检查。前后置分别捕获自己的阶段、预算和来源约束，共用基类保持原检查顺序。

## 验证结果

首轮 5 个文件、50 项原测试通过，测试文件均未修改。循环候选与持久化共 11 项，后置驱动 13 项，完整添加 17 项，服务添加 9 项。验证保留原候选、同步门禁、篡改拒绝、完整重放及故障结果。

类型检查、构建及 121 份 Schema 生成通过；lint 为 0 条错误、116 条复杂度警告。独立只读审查确认原检查顺序、具体 before 类型及冻结边界保留，未发现确定缺陷或关键覆盖缺口。
