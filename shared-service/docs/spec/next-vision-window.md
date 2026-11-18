# 后续机械就绪窗口与连续加液段

## 范围与依据

在[有限段提交与派发](<titration-segment-commit.md>)完整成功之后，复核原真实视觉连接和当前实体，发布新的dose_epoch，允许按当前请求执行下一段。遵守[视觉协作](<../../../docs/spec/vision-collaboration.md#上下文与就绪>)，保持同一步、同加载连接、固定项目、修订和累计预算。本轮接通可连续执行的窗口与段链；自动补取、预算修订、受控急刹、最终判断及正式滴定驱动分别接入。待用户决策事项：无。

## 严格契约

VisionContextOperation增加NextWindow=next_window，继续使用VisionContextCommitted。原首次窗口草稿/记录保持单OpenWindow变体；新增NextVisionWindowCommitSchema、NextVisionWindowRecordSchema及类型，VisionWindowCommitSchema/RecordSchema改为两种严格变体联合。初始变体导出InitialVisionWindowCommitSchema/RecordSchema及类型，原首次工厂返回初始具体类型。

后续窗口payload为operation、action_result=null、binding、segment_request_id、settlement_event_id、dose_epoch、now_ms；关联与单任务changes沿用初始窗口。input_event_ids仅原完整成功Settle事件，settlement_keys仅vision/settlement/{event_id}/open_window。身份复用VisionWindowIdentity。binding保留原加载范围，task_version、device_version、progress_seq更新为本次窗口发布前的当前值。新Schema加入生成与原业务联合/codec，初始记录格式保持。

## 连接身份与实体依据

sameVisionScope只比较VisionBinding除task_version、device_version、progress_seq之外的全部字段；空绑定返回false。它用于已经加载的真实连接与已推进实体的运行期绑定比较，始终保留服务、连接/绑定、任务、动作/索引、视觉运行、修订、目标、固定项目及哈希。原ready、首次就绪事实与初始窗口仍采用完整绑定和原实体逐值比较。

有限段Reserve从最新私存窗口取完整binding生成草稿，而非把加载时的三个版本写入新段。历史请求鉴权、实时guard及执行器最终连接检查使用sameVisionScope；私存窗口/段草稿和当前实体仍逐值重算。既有windowMatches继续要求当前任务是原窗口replacement、版本/进度恰推进1且设备版本相同。旧dose_epoch新请求拒绝；已登记原请求始终返回原记录。

## 纯候选与私存

prepareNextVisionWindowCommit({task,device},savedSegment,identity)要求原段已完整结算，当前两实体逐值等于该Settle的两个replacement；当前任务Running、Vision阶段、原动作/修订/会话、无在途/活动段、无开放窗口、无预留。固定定义和当前预算保持一致，原来源/批次和可信余液保持。

候选从当前实体、固定定义复核目标定位、停止、阀路、针筒普通行程/能力/期限及至少一个满足整数纳升输入的可执行脉冲；复用原额度算法，不引入视觉专用上限。预算不足返回BudgetExceeded，余液不足返回RefillRequired，由后续驱动转最终判断或补取。本轮不因上述拒绝修改任务或自动派发。

候选仅推进任务entity.version、task_version、progress_seq和父node_index各1，updated_at有效且不回退，发布新dose_epoch；预算、累计已用、零预留、设备及来源库存保持。结果深冻结。

VisionReadyLedger通过闭合静态具体处理器区分初始和后续窗口。后续匹配读取实际私有TitrationSegmentLedger的已结算记录及最新原就绪绑定，要求原加载范围仍相同、Settle回执事件匹配、该结算键未消费、nonce全局未用；由实际实体调用同一工厂重算整个提交。记忆窗口使用已验证阶段键并更新latest与nonce，fork深复制。外部DTO、公开历史副本和合法hash均不能替代原私存因果链。

## 专用写入、幂等与恢复

JournalWriter.openNextVisionWindow(session,binding_id,segment_request_id,identity)为后续窗口唯一运行时写入口，通用commit继续拒绝全部VisionContextCommitted DTO。入口核对真实私有会话、当前服务、正常存储/恢复门和严格身份；读取原私存已结算段及实际当前两实体，并从原型connectedBinding复核原加载范围。原私有串行提交队列在准备与追加前再复核连接，业务重算检查当前实体和私存。

相同段与相同identity、同原真实绑定重复返回原AlreadyCommitted回执；内容或操作类型冲突拒绝。缓存仅代表原窗口提交，不能重新开放消费后的窗口。新窗口sync成功后发布任务及私存，失败保持原关闭窗口、用量、预算和旧持久边界。重放依赖前缀原完整段重算；正式恢复关闭新旧窗口，保留用量/段历史及未决占用，旧服务和旧会话不能续开。

## 实现顺序与验收

先扩展严格契约/工厂，再接入私存、专用入口与运行期范围比较，最后以真实Worker连续执行两段。代码沿用当前原生枚举、浅具体类和静态完整表，不新增依赖；契约位于contracts/src，业务位于shared-service/src，测试位于shared-service/tests/persistence/next-vision-window.test.ts。

关键测试覆盖两条真实准备入口经同一加载连接连续两段，累计预算/余量/库存、唯一nonce、旧窗口新请求拒绝、原请求去重、完整重放；未完成段/旧结算/DTO/失效连接拒绝；同步失败零发布及合法Schema/hash篡改与恢复关闭窗口。既有有限段和初始窗口作为回归，主Agent统一验证，含主Agent最多3个活跃Agent。

执行npm run typecheck、npm run generate（含build）、npm run lint。Vitest按文件执行node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。同功能最多3轮关键验证；方案先独立提交，关键验证通过后继续下一主流程，保留用户文件和旧运行数据。M1-G2完整验收后立即暂停人工审查。
