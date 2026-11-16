# 滴加后置清洗首次取液阀实现

[取液阀上下文](<../../src/application/actions/dropwise-post-clean-intake-valve-context.ts>)按[规格](<../spec/dropwise-post-clean-intake-valve.md>)承接后置IntakeValve，在固定废液位切换后置取液输出，成功停在清洗Aspirate。固定次数内的重复液路由[循环交接](<../spec/dropwise-post-clean-cycle.md>)组织，[后置连续驱动](<dropwise-post-clean-driver.md>)负责末次抬针和父装配，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。

## 首循环与实时捕获

[共用后置上下文](<../../src/application/actions/dropwise-post-clean-context.ts>)的createIntake复用已送量及固定正次数合法循环捕获，限定取液阶段、固定后置废液位、空父子在途和deadline。首循环采用0/1药品来源，后续采用固定清洗液来源。原[后置定位上下文](<../../src/application/actions/dropwise-post-clean-position.ts>)继续限定首循环及四阶段静态表。

阀准备再检查已知精确空内容、完整当前依赖、同步/许可/空闲/能力/无未决影响及已知阀版本。XYZ须有有效参考、已知位置与确认停止依据，位置等于固定后置废液位。命令直接使用actions.post_clean.intake_us和valve_settle_ms，当前来源捕获保持。

## 预留与成功结算

[取液阀转换](<../../src/application/tasks/dropwise-post-clean-intake-valve-transition.ts>)复用原单元与阀投影。预留保持父PostClean及子IntakeValve，设置父子pending和inflight，阀输出及液路降级，空针筒、最终份、已送量及预算保持。

完整成功沿原valve_before及事实核对OK/F/OUTPUT、输出、递增版本和稳定时长。结算清除在途，恢复可信液路并刷新完整依赖，仅将清洗子阶段推进Aspirate。UNKNOWN和未刷盘结算保留预留；恢复后的旧成功结算由原实体精确匹配拒绝。

## 装配与验证

[执行器](<../../src/application/tasks/dropwise-post-clean-intake-valve-executor.ts>)浅继承原ValveExecutor。独立作用域绑定任务版本、动作和清洗节点；原阀工厂在DropwiseStage.PostClean按完整CleanStage表分别装配取液阀与排液阀，其余阶段保持未支持。原私存与重放沿同一工厂重算预留及结算，旧来源、目标及添加后置入口继续隔离。

[纯候选测试](<../../tests/application/dropwise-post-clean-intake-valve.test.ts>)覆盖来源0/1、独立800us及650ms后置参数、两级预留、最终份和预算保持、业务错误及严格成功事实。[执行测试](<../../tests/application/dropwise-post-clean-intake-valve-executor.test.ts>)通过[夹具](<../../tests/fixtures/dropwise-post-clean-intake-valve.ts>)从Accepted真实10份及完整后置定位执行VALVE，再核对全日志重放。

主要故障覆盖旧阶段/版本/父节点及旧入口拒绝、刷盘前零发送、双阶段同步失败、UNKNOWN、6个预算/份量/阶段篡改的私存与合法哈希重放拒绝，以及恢复后旧结算拒绝。大日志精确比较使用Buffer.equals，真实Worker和保活规则保持。

首轮6个文件共61项关键测试通过：新增纯候选13项、执行器7项；回归后置定位纯候选16项、零清洗完成9项、添加后置取液阀7项及滴加来源阀9项。类型检查、构建和147份契约生成通过，lint为0错误、160条警告。生产代码与测试分别完成只读静态审查，未发现确定问题。
