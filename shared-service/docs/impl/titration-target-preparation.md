# 滴定首次目标准备实现

按[目标准备规格](<../spec/titration-target-preparation.md>)把可信余液直接复用、完整取液抬针后的两条入口统一为Target/Lift。该传输仅准备机械位置，selected_steps=confirmed_steps=0；预算保持零预留，后续视觉段受理才决定加液量。

## 代码入口

- [目标上下文](<../../src/application/tasks/titration-target-context.ts>)复用原固定初值、预算与项目资源校验。首次入口为Target/无传输和Aspirate/Done；后者消费已确认取液及Z=0停止依据。Refill第三入口按[补取返回目标](<titration-refill-target.md>)核对累计预算和来源完成，复用同一准备与提交。实时核对针筒能力、参考、位置、停止、可信同来源内容及完整取液依赖。
- [单任务纯候选](<../../src/application/tasks/titration-target-preparation.ts>)保存目标管、来源批次、针筒标定及新传输子节点，仅增加任务版本及进度，设备、库存、液路、预算和固定会话资源保持。
- [提交入口](<../../src/application/tasks/titration-target-commit.ts>)使用原身份结构，绑定当前任务/动作/父节点并去除原生通信关联。[公共契约](<../../../contracts/src/titration-lifecycle-commit.ts>)在原生命周期事件增加PrepareTarget闭合草稿与记录，无库存字段。

## 发布、重放与定位锚点

[生命周期匹配器](<../../src/infrastructure/persistence/business-titration-lifecycle-matching.ts>)从私存任务和设备重建完整提交，任务CAS及设备预期版本同时有效。外部同版本副本修改内容和依赖不能改变权威候选；替换后的预算、会话、项目、目标及零选量均逐值核对。

原串行写入器在同步成功后发布单任务替换，重复回执不新增记录。同步失败保持旧状态并冻结后续提交，准备全程不发送设备命令。完整重放复用同一匹配器；[定位锚点](<../../src/infrastructure/persistence/business-position-anchor.ts>)同时接收PrepareIntake和PrepareTarget，为后续目标位置查询关联初始提交。正式恢复中断任务并保留机械进度、零预算占用及固定资源，旧候选拒绝。

## 验证入口

[纯准备测试](<../../tests/application/titration-target-preparation.test.ts>)及[持久化测试](<../../tests/persistence/titration-target-commit.test.ts>)使用[双入口夹具](<../../tests/fixtures/titration-target.ts>)。可信500.5nL余液由真实检查选择Target；完整取液入口由独立Worker完成来源定位、切阀、取液和安全抬针。两条入口均核对零选量/零预留、会话资源、设备库存原值、完整重放和零新增发送；另外覆盖同步门、幂等锚点、旧候选、合法结构/哈希篡改、同版本副本伪造、同步失败和恢复拒绝。

首轮4个文件共33项通过：新纯准备8项、持久化10项，滴定取液后抬针Worker8项及来源准备持久化7项。类型检查、构建和165份契约生成通过；lint为0错误、178条警告，新目标父状态门禁和扩展锚点判别的复杂度分别12/11，均低于硬上限20。独立只读审查核对零预算机械语义、双入口、固定会话资源、闭合契约和私存重放，未发现确定Required或关键漏项。

当前准备入口完成至Target/Lift，由[目标定位及新鲜查询](<titration-target-position.md>)承接至Target/Valve。排液阀及视觉窗口继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
