# 清洗阀两实体提交

## 范围

[清洗取液阀候选](<clean-intake-valve.md>)接入[阀两实体提交](<valve-effect-commit.md>)。当前支持 Add 前置清洗的取液阀及[排液阀](<clean-dispense-valve.md>)、后置清洗的[取液阀](<post-clean-intake-valve.md>)与[排液阀](<post-clean-dispense-valve.md>)，以及独立清洗首次[取液阀](<standalone-clean-intake-valve.md>)与[排液阀](<standalone-clean-dispense-valve.md>)。取液阀成功进入 aspirate，排液阀成功进入 parallel_dispense。前置和后置使用各自发送入口，具体阶段由对应上下文复核。

## 静态候选工厂

应用任务层提供 createValveReservation，返回[阀两实体流程](<valve-effect-commit.md#预留与基值>)规定的专用预留对象。工厂按当前固定动作分派，使用完整 ActionType 表和具体类。

Add 的 PreClean 使用 CleanValveReservation.create，PostClean 通过完整 CleanStage 表选择 createPost 或 createPostDispense。Clean 同样通过完整 CleanStage 表选择独立取液或排液预留。其余动作和父阶段沿用共用工厂。具体上下文继续核对父子身份、当前阶段及实时依赖，工厂不从调用方替换值推断类型。

阀草稿装配使用共同 ValveTransition。加水原类及错误导出保持原入口，valve 操作和日志 Schema 保持原格式。

## 私存重算与发布

预留从当前私存任务和设备调用静态工厂，逐项比较两实体、事实输入和结算键。清洗门禁沿用取液阀候选，完整依赖包括针筒、阀和液路版本。

结算从原私存 valve_before 重建专用预留对象。[单成员事实关联](<valve-effect-commit.md#事实关联与成功结算>)核对原预留、意图、登记和观测，再由该对象构造成功候选。清洗按原基值的父阶段、策略及子阶段选择对应参数和成功阶段。来源依赖遵守对应清洗上下文，库存保持原值。

同步成功后一次发布任务、设备及索引。同步失败保持旧状态。预算、库存和针筒内容保持原值。

## 重放与恢复

重放复用同一工厂及匹配器，重建预留基值和结算去重身份。状态交接后可用原事实重算候选，副本发布保持源状态独立。

正式恢复沿用任务中断及设备未决影响规则。原在途单元保持，恢复后的实体拒绝旧成功候选。

## 验证

主路径串联实际下针的预留、完整事实和成功结算，再构造并提交清洗阀候选。阀成功后核对 aspirate、完整依赖及液路基值，完整重放保留结果和同内容重试身份。

关键故障验证覆盖篡改预留或结算、缺少登记和同步失败。同步前后核对两实体可见性，恢复后须拒绝旧结算。状态交接须保留清洗阀私存基值。

回归加水阀持久化及执行器、清洗阀纯候选和清洗定位提交。类型检查、构建、Schema 生成及 lint 按项目现有入口执行，同一功能最多 3 轮关键验证。
