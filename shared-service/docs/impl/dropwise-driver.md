# 完整滴加驱动

[DropwiseDriver](<../../src/application/tasks/dropwise-driver.ts>)按[完整驱动规格](<../spec/dropwise-driver.md>)串联首次检查、来源补取、固定分份排液、等待续接、可选[后置清洗](<dropwise-post-clean-driver.md>)及父完成。调用方只绑定当前滴加父身份，Waiting时按原期限和当前任务版本继续；驱动不执行后续计划动作。

## 当前捕获与会话

[父上下文](<../../src/application/tasks/dropwise-driver-context.ts>)保存固定任务定义、本次任务及冻结设备。初始接收Accepted空进度、Running空进度/Inspect，或已发布Dispense/Pump、PostClean/Settle等待点。父UUID、动作和下标、当前任务版本须匹配，正次数沿原清洗领域入口推进。

取排液和清洗子请求分别使用当前传输节点、清洗节点及任务版本。初始失配普通拒绝，不破坏已保存等待会话。父子各自保留固定定义、请求身份、存储代次和通信代次，跨等待换代阻塞；新实例可从当前Pump或Settle接管。

## 固定父阶段

[完整静态阶段表](<../../src/application/tasks/dropwise-driver-stages.ts>)装配全部DropwiseStage具体类。Inspect沿原检查提交开始或暂停；Source沿原准备提交及连续取液；Aspirate准备目标传输；Target为空传输时先准备，再连续定位、切阀和排液。

Dispense在Pump续接原排液驱动，Done后提交原批次收尾。部分份按原余液回Source/Target，满份进入Interval；Interval立即提交下一份选择，准备过程携带前份期限。最终批次且正次数生成清洗节点。PostClean先运行后置子驱动至Done，Waiting保持原清洗期限，再提交原父完成；零次直接父完成，Done拒绝重复执行。

原取液和排液驱动处理每个设备步骤、预留、事实、预算及库存。容量批次可切开同一逻辑份，原份下标及累计已送量不重置，整份完成才建立下一次期限。

## 发布、等待与故障

[运行装配](<../../src/application/tasks/dropwise-driver-runtime.ts>)在每阶段及读回前检查普通授权、存储代次和通信代次。生命周期刷盘后核对回执代次及任务、设备替换逐值相等；单任务提交保持设备原值，最终完成保存两实体及完整结果。

子驱动成功或Waiting后，读回任务须等于子结果，成功须推进任务存储版本。Waiting直接返回原deadline和remaining_ms，重复早到只读；状态阶段取返回任务的当前父阶段。到期继续时重新检查当前前提，补取和排队不重计期限。

[执行契约](<../../src/application/tasks/dropwise-execution.ts>)区分Succeeded、Waiting、Paused、Rejected和Blocked。检查暂停沿原普通或锁定权限；忙碌调用拒绝，请求和快照引用保持隔离。运行期间首个失败保留原代码，UNKNOWN及未刷盘结算保留原预留，停止后续派发。

## 验证入口

[完整驱动测试](<../../tests/application/dropwise-driver.test.ts>)使用[独立模拟Pico夹具](<../../tests/fixtures/dropwise-driver.ts>)从Accepted开始，覆盖足量余液、空内容补取、75nl容量分批和同份中途补取、末动作及后续Wait。按返回Waiting推进同一逻辑时钟，核对总23步、固定10份、预算、库存、可信余液、液路记录和全日志重放。

主要故障覆盖首次检查两种暂停、初始身份版本拒绝、同步前旧值和忙碌/输入隔离、生命周期失败、UNKNOWN取液阻止排液、重复等待零副作用、新实例接管及跨两类代次阻塞。

第二轮关键验证5个文件、55项通过：新增完整父驱动14项、来源连续9项、目标连续14项、父完成纯候选9项和下一份持久化9项。真实75nl容量路径完成8批取液及同份中途补取，排液总量仍23步，固定10份保持。类型检查、构建及147份契约生成通过，lint为0错误、157条警告，警告数保持原值。生产代码及测试分别完成只读静态审查，未发现确定问题。

正次数后置清洗已通过具体子驱动装配，新增闭环验证见[后置驱动说明](<dropwise-post-clean-driver.md>)。正式装配见[滴加运行会话](<runtime-dropwise-service.md>)，M1-G2全部验收后暂停人工审查。
