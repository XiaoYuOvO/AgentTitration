# 清洗定位两实体候选

[清洗定位预留](<../../src/application/tasks/clean-position-transition.ts>)提供 CleanPositionReservation，遵守[预留与成功结算规格](<../spec/clean-position-transition.md>)。构造器生成任务、设备的两实体候选，已由[定位提交](<position-effect-commit.md>)接入写入器。

## 预留与成功结果

create 复用 CleanPositionContext，重新检查添加父动作和前置清洗进度。Device 决策装入完整单元，采用清洗子节点作为 node_id。预留保留原阶段，同时设置父、子在途标记及 inflight_unit。

[共同函数](<../../src/application/tasks/position-transition-support.ts>)将参与轴的位置、板计数和停止依据退为未知候选。单元和候选深复制冻结。预留仅声明待执行影响，运动前基值由不透明对象保存。

settle 要求当前实体仍匹配预留，并核对原实例、代次、操作、Pico 编号及回执。完整成功后，共同函数从运动前基值投影设备。清洗构造器采用单元的下一进度，再按保存的原上下文刷新依赖。[默认单循环末次抬针](<clean-lift-after.md>)同时保留 WATER 版本及来源捕获依据。

预算、库存、液路和循环计数保持原值。错误终态或陈旧预留保持原候选，等待后续故障处置。写入器通过同一静态工厂重算清洗记录，重放复用原预留基值。[清洗纯进度](<clean-position-advance.md>)已接入检查和零位移提交。[清洗发送链](<clean-position-executor.md>)已串联定位派发及新鲜查询。

## 验证入口

[清洗预留测试](<../../tests/application/clean-position-transition.test.ts>)覆盖抬针、废液位平移及下针的两实体结果。测试核对两级在途、运动前基值、完整依赖及业务量保留。MZ0 使用无位移终态建立停止依据。

[共用清洗夹具](<../../tests/fixtures/clean-position.ts>)从添加检查生成初始清洗进度。定位决策和预留测试复用该夹具，原定位测试保持相同场景。

第 3 轮预留测试 8 项通过，定位决策的 10 项回归通过。拒绝测试覆盖 MXY 不完整计量、旧平台版本及真正零位移 advance。共同函数的 4 个文件、57 项兼容验证见[加水定位说明](<water-position-transition.md#验证入口>)。

类型检查与构建通过。lint 为 0 条错误、95 条复杂度警告。
