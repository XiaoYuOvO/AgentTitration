# 滴加后置清洗定位实现

[后置清洗定位上下文](<../../src/application/actions/dropwise-post-clean-position.ts>)按[规格](<../spec/dropwise-post-clean-position.md>)承接最终份及批次收尾，从PostClean/Inspect定位到固定后置废液位并下针，停在IntakeValve。[后置连续驱动](<dropwise-post-clean-driver.md>)串联液路、循环及末次抬针，父驱动再提交完成；正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。

## 已送量与实时门禁

[已送量捕获](<../../src/application/tasks/dropwise-delivered-context.ts>)集中核对滴加PostClean的固定总量、最终份、累计送达和唯一动作预算，固定定义及当前任务深复制冻结。[零清洗完成上下文](<../../src/application/tasks/dropwise-completion-context.ts>)复用同一捕获，继续原零次数及设备、来源、目标、时间和依赖检查。

定位上下文要求Post策略首循环、固定正次数、固定post_clean废液位及空父/子在途。药品来源捕获可为空或唯一原药品来源；当前设备复制冻结，当前完整依赖与针筒空内容在每次决策前复核。非空及旧依赖返回普通暂停，未知内容或未决影响返回锁定暂停。

四阶段静态完整类表使用原PositionMotionContext：Inspect解析位置后纯推进；已到零位的Lift只推进任务；Waste和Lower按需生成原MXY/MZ。成功只改变节点序号、清洗阶段与完整依赖，保留最终份、已送量和预算。

## 发布与隔离

[定位转换](<../../src/application/tasks/dropwise-post-clean-position-transition.ts>)复用原定位单元、预留和投影。预留设置父及清洗子节点的pending，成功结算使用原观测投影设备并刷新依赖。UNKNOWN、同步失败及恢复保持原预留语义。

[查询上下文](<../../src/application/tasks/dropwise-post-clean-position-query.ts>)限定Lift/Waste/Lower，按Z/平台/Z静态表选择STATE。缺版本且当前空内容、完整依赖及原查询前提通过时才允许查询，刷新保留清洗阶段与计量。

[执行器](<../../src/application/tasks/dropwise-post-clean-position-executor.ts>)浅继承原发送器，使用绑定任务版本、动作和清洗子节点的独立作用域，查询入口排除Inspect。原[位置工厂](<../../src/application/tasks/position-reservation.ts>)在DropwiseStage.PostClean装配专用具体类；原私存与重放调用同一工厂重算预留、结算、推进及查询。旧来源、目标及添加后置入口保持隔离。

## 验证路径

[纯候选测试](<../../tests/application/dropwise-post-clean-position.test.ts>)以真实纯泵最终份及原收尾生成Inspect，覆盖0/1来源捕获、独立后置废液位、两类运动、最终份与预算保持、错误计量/次数/来源及空针筒门禁，并在未发布输入覆盖三阶段缺版本查询。

[执行与重放测试](<../../tests/application/dropwise-post-clean-position-executor.test.ts>)通过[独立夹具](<../../tests/fixtures/dropwise-post-clean-position.ts>)从Accepted真实完成10份滴加和最终收尾，再完成后置MXY与MZ。实际序列为STATE PLATFORM、MXY、STATE Z、MZ，核对IntakeValve、全值预算、可信液路、库存和全日志重放。故障测试覆盖身份及旧入口拒绝、预留刷盘前零发送、预算/份量/阶段篡改的私存与合法哈希重放拒绝、双阶段同步失败、UNKNOWN以及恢复后旧结算拒绝。大日志字节保持使用原生Buffer.equals精确比较。

三轮内完成6个文件共62项关键验证：新增纯候选16项和执行器7项，回归零清洗完成9项、完整滴加父驱动14项、添加后置定位7项及滴加目标定位9项。后两轮仅定向复查未通过项。类型检查、构建和147份契约生成通过；lint为0错误、159条警告。生产与测试均完成独立只读静态审查。
