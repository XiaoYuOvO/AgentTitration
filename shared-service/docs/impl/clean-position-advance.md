# 清洗定位纯进度提交

[清洗推进入口](<../../src/application/tasks/clean-position-advance.ts>)已将检查、零位移定位和[清洗完成后的父添加推进](<clean-parent-advance.md>)接入写入器。候选遵守[纯进度规格](<../spec/liquid-path-and-cleaning.md>)。完成后的父进度进入 Source，来源取液驱动另行接入。

## 决策与装配

prepareCleanPositionAdvance 通过 CleanPositionContext 重新检查父动作、首个清洗循环和当前设备。advance 决策提供完整下一进度，父 node_index 已增加 1。入口沿用该进度，避免重复计数。

[共同草稿装配](<../../src/application/tasks/position-effect-draft.ts>)保存一个任务替换。装配函数更新任务版本、task_version、progress_seq 和 ISO 时间，并深复制冻结候选。预算、业务量及两级空在途标记保持原值。定位保留循环字段，done 交接时清空清洗子进度。

correlation 绑定当前任务和动作，保留操作 UUID，并去除单元和原生通信编号。纯进度入口只接收任务、设备和身份数据，设备、库存及液路保持原值。

## 私存重算与发布

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)使用完整 ActionType 表选择各动作的专用 advance 构造器。前置清洗覆盖初始定位、末次抬针及父交接，添加其他阶段沿用自身构造器。[独立清洗](<standalone-clean-position-executor.md>)使用独立父进度，振荡使用停留到期入口。尚未实现的动作和阶段保持未支持。

[私存匹配器](<../../src/infrastructure/persistence/business-position-advance-matching.ts>)从私存当前两实体选择构造器并重算。设备存储版本和任一任务的在途检查沿用原规则，完整草稿必须同值。

写入器同步成功后才发布任务及定位锚点。重复提交返回原回执。同步失败保留旧实体，完整重放及状态交接采用原业务状态路径。正常恢复后，任务中断，未提交的旧候选拒绝。

## 验证入口

[清洗纯进度测试](<../../tests/persistence/clean-position-advance.test.ts>)的 10 项在第 2 轮通过，覆盖以下主路径：

- 检查及 3 个已到位阶段只发布任务，缺少运动版本仍可推进。
- 非零位移、停止未知和液路依赖失配拒绝推进。
- 普通添加阶段和未支持动作拒绝进入工厂。
- 子阶段与预算篡改不追加记录。
- 同步前旧实体可见，同步失败保留旧状态，重复提交使用原回执。
- 完整重放及状态交接保留结果，恢复后旧候选不能推进。

[加水零位移测试](<../../tests/application/water-position-advance.test.ts>)的 15 项和[定位提交测试](<../../tests/persistence/position-effect-commit.test.ts>)的 28 项兼容回归通过。共 3 个文件、53 项测试。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。
