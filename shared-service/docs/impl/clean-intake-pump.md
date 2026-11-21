# 前置清洗针筒取液候选

[CleanIntakePumpReservation](<../../src/application/tasks/clean-intake-pump-transition.ts>)按[清洗取液泵规格](<../spec/liquid-path-and-cleaning.md>)构造三实体候选。完整成功后确认清洗液及入口库存，并进入带截止时间的 settle 阶段。[三实体持久化](<clean-intake-pump-commit.md>)已接入私存重算、重放与恢复。[清洗取液发送链](<clean-intake-pump-executor.md>)已接入。[原期限等待](<clean-wait.md>)之后，清洗依次衔接排液阀、[双泵发送](<clean-parallel-pump-executor.md>)及[末次抬针](<clean-lift-after.md>)。

## 本次受控前提

[CleanIntakePumpContext](<../../src/application/tasks/clean-intake-pump-context.ts>)复用固定任务和前置清洗门禁，负责父身份、Aspirate、空期限及循环依赖。机械、已知空针筒、完整设备依赖、废液位、精确计量和库存统一调用[共用准备函数](<clean-intake-preparation.md>)。

命令采用 pre_clean.aspirate 的固定量及速度，并按 SYRINGE 方向转换位移。单段、速度、超时和当前位置、终点均受固定资源约束。阀输出采用前置清洗取液参数。

来源从 syringe_clean 绑定选取，库存须唯一、已知且无未决影响。该阶段首次捕获来源及库存版本，加入预留和单元依赖。名义体积按 SYRINGE 标定精确计算，默认 200000 脉冲为 5 ml。

## 三实体与来源依据

[共同针筒函数](<../../src/application/tasks/water-syringe-motion.ts>)保留具体 Add 父进度，装配任务、设备和来源库存。预留设置两级在途标记，物理针筒状态及内容降为未知候选。库存仅增加本次 reserved，目标管预算保持原值。

结算只接受原三实体和匹配命令的完整成功终态。原基值与设备投影共同恢复已知内容，库存扣减同一体积并释放本次占用，其他占用保持原值。

清洗液来源写入针筒内容和 last_source。旧 skip_basis 清空，SourceChanged 失效记录关联本次操作及原终态。last_completed_action 保持原值，完整清洗依据由后续循环完成建立。

成功清空两级在途，父 node_index 增加 1，按结算后的设备及库存刷新依赖。截止时间由结算 now_ms 加固定等待时长生成，单元预告进度的截止时间保持 null。

## 验证入口

[清洗取液测试](<../../tests/application/clean-intake-pump.test.ts>)通过[夹具](<../../tests/fixtures/clean-intake-pump.ts>)承接清洗阀的成功结算。验证固定清洗量独立于目标量，覆盖正负资源方向、三实体预留及等待截止时间。

精确分数库存验证原占用保留和本次占用释放。非空或未知内容、库存不足、错误阀输出、位置失配及行程不足均拒绝准备。错误终态、身份或当前实体拒绝成功候选，原预留保持原值。

夹具保留上一来源的有效跳过依据及完整动作记录。成功清洗取液后，旧跳过依据清空，上一完整动作保持原值。

第 2 轮通过 3 个文件、44 项测试，其中清洗取液新增 8 项。共同针筒函数另通过加水取排液及取液持久化的 3 个文件、52 项兼容回归。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。
