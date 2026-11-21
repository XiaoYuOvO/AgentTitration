# 三泵状态与能力投影

[状态构造](<../../src/application/device/prepare-device-state.ts>)接入 SYRINGE、WATER 和 UV 的 STATE 与 CAPS。行为遵守[三泵投影规格](<../spec/state-projection-commits.md>)。原有 UV 及 HALT 记录保持原替换规则。

## 分派与替换

[公共契约](<../../../contracts/src/device-state-commit.ts>)保留 3 类泵的具体标识。资源状态由固定表选择具体资源类，能力结果由另一张完整表选择具体能力类。共同规则分别由位置投影和运动能力投影基类提供。[平台与三轴](<platform-state-commit.md>)共用这两张表，原三泵替换规则保持原值。

状态只替换本次资源。人工参考与板计数分别保留规定依据，缺失值退为未知候选。busy=true 确认未停止，busy=false 保留或失效旧停止依据，不能直接建立停止成功。

能力只替换结果资源对应的一项。verified=true 保存 can_move，verified=false 保留旧能力候选。具体终态处理器提供提交资源标识，私存事实继续核对查询页或资源。

针筒位置为 0 只表示位置依据。液路内容、来源和库存保持原值。已有在途单元时，状态提交仍被拒绝。

## 验证入口

[状态提交测试](<../../tests/persistence/device-state-commit.test.ts>)分别验证 SYRINGE 与 WATER。测试覆盖刷盘前不可见、目标资源隔离，以及位置和计数依据。能力成立与失效、资源或页失配拒绝和完整重放均已接入。

[固定 UV/HALT 夹具](<../../tests/fixtures/uv-state-909b013.json>)由 909b013 的构建产物在本轮重建前生成。夹具保存原日志字节及原写入器发布的完整设备值。当前重放器验证原记录并比较完整实体，防止资源扩展改变旧提交结果。

[真实恢复测试](<../../tests/device/device-state-recovery.windows.test.ts>)在针筒往返后显式提交两类新泵的状态与能力。新鲜参考和位置可见后，液体内容仍未知。后续阀输出投影继续保留内容依据，完整链重读得到相同设备实体。[UV 执行器](<../../tests/device/uv-task-executor.windows.test.ts>)继续回归。

关键验证共 3 个文件、16 项测试通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、51 条复杂度警告。
