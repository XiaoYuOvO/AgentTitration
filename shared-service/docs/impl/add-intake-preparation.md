# 添加首次网格来源批次准备

[prepareAddIntake](<../../src/application/tasks/add-intake-preparation.ts>)按[来源准备规格](<../spec/add-intake-preparation.md>)生成首次 Source/lift 任务候选。入口承接检查跳过清洗或清洗完成交接。[准备提交](<add-intake-commit.md>)已接入私存重算与重放。[来源定位](<add-source-position.md>)承接准备后的 lift，实际取液另行接入。

## 当前任务与来源

[AddIntakeContext](<../../src/application/tasks/add-intake-context.ts>)保存固定任务及当前任务、设备和来源库存的冻结副本。当前添加须处于未建立传输的 Source，已用预算等于累计已送量，预算占用为 0。批次下标遵守[多批次关系](<add-multiple-batches.md>)。

上下文复核已知空针筒和设备就绪，并比较父进度的原物理依赖。清洗交接输入携带的 WATER 版本和旧来源元数据也须匹配。旧库存捕获版本保留为已完成清洗的依据，新批次从当前网格药品库存重新选量。

来源按固定 x、y 唯一匹配活跃 Grid 容器。原位置解析器按添加参数 depth_z 核对深度和坐标范围。传输 location 保存来源 UUID，后续定位从固定动作重新取得深度。

## 共用精确选量

[共用取液选量](<../../src/domain/intake-volume.ts>)提供 wholeStepsIn 和 selectIntakeSteps。[加水上下文](<../../src/application/tasks/water-intake-context.ts>)保留原余液及批次门禁，复用相同有理数计算和方向行程限制。

添加先确认针筒精确为空，再按动作剩余量、容量、可用库存和行程选量。可用库存先减去已有预留，再向下取完整脉冲。没有可执行量时返回 precondition_failed，不构造零脉冲候选。

## 任务候选

任务实体 version、task_version 和 progress_seq 各增加 1，父 node_index 增加 1。父阶段保持 Source，传输从 lift 开始，方向为 aspirate。selected_steps 与 batch_steps 保存相同选量，confirmed_steps 为 0。

新依赖只捕获药品来源及库存版本，并保存当前定位、针筒、阀及液路版本。结果另保存设备与库存的实体版本，供后续私存重算。预算、库存、液路和设备保持原值。任务候选经 Schema 校验后深复制冻结。

## 验证入口

[来源准备测试](<../../tests/application/add-intake-preparation.test.ts>)复用[来源入口夹具](<../../tests/fixtures/add-source.ts>)，分别通过实际检查和清洗完成候选生成 Source。关键测试覆盖药品来源、固定深度和旧物理依赖，核对原后置清洗次数与输入保持。

库存测试使用有理数余额和预留，验证向下取整及行程限制。非空针筒、未知库存和错误批次均拒绝准备。已有传输、预算占用及错误节点身份同样拒绝，上下文隔离调用方后续修改。

第 3 轮通过 4 个文件、40 项测试，其中添加来源准备新增 9 项。回归覆盖原加水准备、添加检查及清洗父进度交接。共用取液选量另通过 19 项兼容测试。类型检查、构建及 109 份 Schema 生成通过，lint 为 0 条错误、97 条复杂度警告。
