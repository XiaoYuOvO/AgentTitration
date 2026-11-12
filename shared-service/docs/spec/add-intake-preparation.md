# 添加首次来源取液批次准备

## 范围

添加经过[检查跳过清洗](<add-inspection.md>)或[清洗完成交接](<clean-parent-advance.md>)进入 Source 后，准备首次网格来源取液批次。本功能提供单任务纯候选，[准备提交](<add-intake-commit.md>)负责私存重算及重放。[来源定位](<add-source-position.md>)承接准备后的 lift，实际取液另行接入。

prepareAddIntake 接收当前任务、设备、库存、本次时间及传输子节点 UUID。结果包含设备和来源库存的身份与存储版本，以及任务替换。候选不派发命令，预算、库存和设备保持原值。

## 受控上下文

AddIntakeContext 保存固定任务及当前输入的冻结副本。任务须为 running，暂停、取消和在途均为空。父动作及进度须为添加，身份与当前动作下标一致。父阶段须为 Source，清洗及传输子进度为空，批次量为 0。累计已送量和批次下标须满足[多批次约束](<add-multiple-batches.md#累计量与批次约束>)，且尚有剩余用量。

总脉冲须匹配固定 volume_ml 和 SYRINGE 标定。唯一预算须匹配动作、请求纳升及标定版本，已用脉冲等于累计已送量，预留脉冲为 0。输入损坏使用 AddIntakeError 的 invalid_state，节点身份损坏使用 invalid_identity，执行前提不足使用 precondition_failed。

当前针筒须已知为空，不复用不足 1 脉冲的余液。设备须同步、空闲、许可已知开启且无未决影响。针筒能力、参考、位置及停止依据须有效，资源版本及阀版本须已知，当前位置须在允许行程内。

父进度保存的设备、平台、针筒、阀和液路依赖须仍匹配。输入携带 WATER 版本时一并核对，已完成清洗的来源捕获依据保持原元数据匹配。新准备从固定网格来源重新捕获取液依赖。

来源按固定添加参数的 source.x、source.y 唯一解析，必须 active。固定 source.depth_z 通过原位置解析器核对允许深度；传输 location 只保存来源 UUID，后续定位从固定添加参数取得深度。

库存须唯一、结构有效、已知且无未决影响。来源、库存实体身份及批次须匹配。可用量按剩余库存减去已有预留计算。

## 共用精确选量

新 domain/intake-volume.ts 提供完整脉冲换算和取液选量。加水和添加共用容量、库存、单段、方向行程及 AT1 有符号范围上限。计算使用 BigInt 和有理数，库存及容量向下取完整脉冲；无可执行量返回空值，由各动作映射原错误。

加水的余液条件、批次门禁和错误保持原值。共用函数先经原加水准备及持久化验证并单独提交，再接添加上下文。

添加本批选量为动作剩余脉冲与上述可用上限的最小值。选量必须大于 0，清洗用量不计入添加预算。

## 下一进度与版本

父阶段保持 Source，node_index 增加 1，batch_index 保持当前值，batch_steps 保存选量。新传输从 lift 开始，direction 为 aspirate，来源及批次使用网格药品来源，标定使用固定 SYRINGE，confirmed_steps 为 0，在途为空。

新依赖包含位置、针筒、阀及液路版本和唯一药品来源库存。清洗捕获依据保留在原日志，不进入新取液批次。任务实体 version、task_version 和 progress_seq 各增加 1，updated_at 使用本次时间。结果经任务 Schema 校验并深复制冻结。

## 验证

关键测试覆盖检查跳过与清洗交接两条入口、网格来源和固定深度、首次选量及完整依赖。库存先减预留再向下取整，容量与行程限制沿用共用函数。非空针筒、未知库存、错误来源或批次、旧物理依赖及已有传输须拒绝。输入修改不得改变已捕获的上下文。

代码位于 application/tasks/add-intake-context.ts 和 add-intake-preparation.ts，测试位于 tests/application/add-intake-preparation.test.ts。按项目原生枚举、受控上下文及静态分派约定实现。

运行 npm run typecheck、npm run generate 和 npm run lint。关键测试按文件执行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。同一功能最多 3 轮验证，方案与代码分别提交。
