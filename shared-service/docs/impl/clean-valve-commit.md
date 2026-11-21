# 清洗阀持久化

前后置清洗取排液阀，以及独立清洗首次[取液阀](<standalone-clean-intake-valve.md>)和[排液阀](<standalone-clean-dispense-valve.md>)已接入任务、设备两实体提交，遵守[清洗阀提交规格](<../spec/state-projection-commits.md>)。各添加入口见[前置排液阀](<clean-dispense-valve.md>)、[后置取液阀](<post-clean-intake-valve.md>)及[后置排液阀](<post-clean-dispense-valve.md>)。写入器从私存重算候选。取液阀成功后发布 aspirate，排液阀成功后发布 parallel_dispense。各发送器核对所属父进度，复用原事实保存与成功结算。

## 工厂与私存重算

[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)按当前任务的固定动作分派，完整表覆盖 9 个 ActionType 成员。

- Water 创建既有 WaterValveReservation。
- Add 的 PreClean 通过 create 构造 CleanValveReservation，支持首次前置取液阀和排液阀。
- Add 的 PostClean 通过完整 CleanStage 表选择首次后置取液阀或排液阀。对应入口为 createPost 和 createPostDispense。其余父阶段沿用[共用阀工厂](<valve-effect-commit.md#契约与私存重算>)。
- Clean 通过完整 CleanStage 表选择独立父进度的 StandaloneCleanIntakeValveReservation 或 StandaloneCleanDispenseValveReservation，分别限定首次 IntakeValve 和 DispenseValve。
- 其余动作使用未支持处理器。

[草稿装配](<../../src/application/tasks/valve-effect-draft.ts>)采用共同 ValveTransition，保持现有 valve 日志格式。[阀匹配器](<../../src/infrastructure/persistence/business-valve-matching.ts>)在预留时从当前私存任务和设备调用工厂，并比较完整候选。

结算从原 valve_before 重新创建专用预留对象。匹配器复用原事实关联及日志顺序检查，再用私存终态重算成功候选。调用方提供的替换值只用于逐项比较。

清洗阀按原父阶段、策略及子阶段选择固定参数和下一阶段。前置和后置排液阀保留清洗液来源，后置取液阀保留原药品来源。成功后刷新完整父依赖。同步成功后，任务、设备及阀基值索引一起发布。同步失败时，原已发布状态继续可读。

## 重放与恢复

重放沿用相同匹配器和工厂。完整重放重建清洗阶段、阀基值和去重身份，同内容重试返回原提交。

状态交接保留私存基值和原事实，副本能独立重算成功候选。副本发布保持源状态独立。

正式恢复将任务置为 interrupted，保留在途单元及设备未决影响。旧成功候选不能替换恢复后的实体。

## 验证入口

[清洗阀持久化测试](<../../tests/persistence/clean-valve-commit.test.ts>)从写入器提交下针预留、原终态及成功结算，再进入清洗阀预留与结算。该路径核对缺少平台版本时仍能使用完整当前依赖，并在阀成功后保留空针筒、预算和库存。

测试还覆盖候选篡改、缺少登记、同步前后可见性及同步失败。重放、基值交接和正式恢复分别核对结果、源状态独立性及旧结算拒绝。

[前置排液阀验证](<clean-dispense-valve.md#验证入口>)覆盖清洗取液后的阶段分派、完整成功及故障。[后置取液阀验证](<post-clean-intake-valve.md#验证入口>)覆盖已用预算和药品来源保留。[后置排液阀验证](<post-clean-dispense-valve.md#验证入口>)覆盖已填充内容、独立后置输出及原两实体故障流程。
