# 滴定首次来源准备实现

[受控上下文](<../../src/application/tasks/titration-intake-context.ts>)与[纯候选](<../../src/application/tasks/titration-intake-preparation.ts>)按[来源准备规格](<../spec/titration-intake-preparation.md>)承接原检查发布的首Source。初值与资源门禁复用原TitrationInspectionContext；临时Inspect投影只作纯校验，原Source、固定会话及预算保持原值。

## 选量与进度

选量使用原selectIntakeSteps，容量完整脉冲作为上界，再由真实剩余容量、可用库存和方向行程取最小正整数。目标预算不截断来源取液；已有分数余液保留。当前设备、泵参考/停止、空来源依赖、库存身份版本及时间在准备前复核。

成功保持父Source，增加节点位置并捕获来源库存依赖，建立Aspirate/Source/Lift传输。只更新任务版本、进度及时间；没有预算或库存预留，也没有设备命令。

## 提交与重放

[提交包装](<../../src/application/tasks/titration-intake-commit.ts>)生成PrepareIntake闭合变体。[生命周期匹配](<../../src/infrastructure/persistence/business-titration-lifecycle-matching.ts>)通过静态完整表保留原Inspect入口，来源准备则从当前任务、设备和库存重建完整候选。设备及库存存储版本先匹配，草稿替换值不作为重算依据。

[具体操作校验](<../../src/infrastructure/persistence/titration-lifecycle-validation.ts>)由提交和日志共用；原业务重放、CAS、同步发布、幂等及故障冻结继续使用原流程。Inspect线格式保持。

## 验证入口

[应用测试](<../../tests/application/titration-intake-preparation.test.ts>)与[持久化测试](<../../tests/persistence/titration-intake-commit.test.ts>)通过[真实检查交接夹具](<../../tests/fixtures/titration-intake.ts>)验证选量、当前前提及完整发布链。575nL目标预算下准备200000脉冲，半纳升余液时为199999；库存、行程和单段限制分别验证选量收缩。合法结构及哈希的选量、预算、会话、资源和库存版本篡改均被私存与重放拒绝；读取副本伪造库存也不能改变权威选量。

首轮4个文件共37项通过：新应用10项、持久化7项，原滴定检查持久化10项及滴加来源准备10项。类型检查、构建及163份契约生成通过；lint为0错误、171条警告，新增父状态门禁复杂度11，保持硬上限20。只读审查未发现确定Required或主路径漏项，主Agent核对测试并统一验证。

本入口保持首次Source门禁，设备/来源/库存检查也供[补取纯准备](<titration-refill-preparation.md>)使用。[来源定位](<titration-source-position.md>)、[取液阀](<titration-intake-valve.md>)、[取液泵](<titration-intake-pump.md>)及[取液后抬针](<titration-intake-lift.md>)已接通首次实际链；补取持久化及实际派发继续接入。正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
