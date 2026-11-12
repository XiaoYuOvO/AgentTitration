# 独立清洗初始定位

[专用上下文](<../../src/application/actions/standalone-clean-context.ts>)和[定位决策](<../../src/application/actions/standalone-clean-position.ts>)实现[独立清洗定位规格](<../spec/standalone-clean-position.md>)。当前入口生成检查、抬针、废液位定位和下针候选，成功衔接 intake_valve。

## 上下文与候选

StandaloneCleanContext 通过固定任务核对当前 clean 动作、UUID、下标及 standalone 策略，循环次数取动作 cycles，废液位取 standalone_clean 配置。父进度直接使用 CleanActionProgress，保留独立节点及循环身份。

StandaloneCleanPositionContext 只接收首次循环的 4 个定位阶段。决策先复核精确空针筒和保存依赖，再通过固定处理器表调用原 PositionMotionContext。设备、平台、三轴、针筒、阀和液路版本共同参与检查。成功候选刷新依赖并增加节点下标；暂停保持原进度。未知余量及设备未决影响保持锁定。

3 个运动处理器复用原参考、运动许可、行程和版本门禁，零步沿用停止确认规则。候选和上下文均深复制并冻结。决策入口保持纯计算，设备候选经[定位执行器](<standalone-clean-position-executor.md>)保存完整成功事实并提交后采用。

## 验证入口

[独立清洗测试](<../../tests/application/standalone-clean-position.test.ts>)使用[独立父进度夹具](<../../tests/fixtures/standalone-clean-position.ts>)。独立废液位和深度与前、后置配置分开，验证检查、Z 抬针、XY 定位及下针衔接。4 个初始阶段均验证非空或未知余量、设备未决影响，以及针筒、阀和液路依赖失配。合法结构的取消、暂停、非运行及两级在途变体均被拒绝。

关键验证在第 3 轮通过：独立清洗 16 项、原前置清洗 10 项、通用定位 22 项。类型检查、构建及 129 份 Schema 生成通过。第 3 轮只补强测试并运行对应检查，生产代码沿用第 2 轮通过的构建与回归。lint 为 0 条错误、129 条复杂度警告，比本增量基线增加 1 条。独立静态审查未发现确定实现缺陷，提出的两项主要覆盖缺口已补齐。

[定位预留与成功结算](<standalone-clean-position-transition.md>)已将设备候选接入任务、设备两实体提交及完整重放。[定位执行器](<standalone-clean-position-executor.md>)已接通检查、零位移推进、新鲜查询及单元派发。[连续驱动](<standalone-clean-driver.md>)已串联全部液路，[正式运行时](<runtime-clean-service.md>)通过应用服务完成独立清洗及父收尾。
