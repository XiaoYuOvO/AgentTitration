# 启动ARM预留、结算与私存重放

## 范围

[ARM双实体候选](<startup-arm-transition.md>)接入闭合业务草稿、刷盘发布及重放。原Inspect记录及检查结果保持原值；[ARM执行器](<startup-arm-executor.md>)接入实际端口派发，正式Start服务按后续增量接入。本模块测试使用纯内存日志，端口链由执行器验证。

## 闭合契约

StartupLifecycleOperation增加ReserveArm=reserve_arm、SettleArm=settle_arm，复用StartupLifecycleCommitted事件。contracts/src/startup-lifecycle-commit.ts新增独立StartupArmReserveCommit/Record、StartupArmSettleCommit/Record及StartupLifecycleCommit/Record联合Schema，保留原StartupInspection类型。

两种ARM草稿changes固定为Task、Device各一项，expected_version均为正整数；payload仅operation、action_result=null、parent_node_id、arm_node_id及now_ms。结算键严格一项，由原单成员操作/阶段键函数计算。Reserve输入事实为空；Settle严格单UUID事实。关联必须包含task/action/unit/operation及communication_generation，移除member_index；Reserve移除且不接受Pico编号，Settle必须包含正pico_request_id。原Inspect关联及字段不扩宽。

application/tasks/startup-arm-commit.ts提供startupArmCommit(transition,identity)，identity包含commit_id、correlation、parent_node_id、arm_node_id、now_ms。按EffectCommitPhase完整静态表和具体类选择Reserve/Settle构造，输出经具体Schema校验并冻结，非法草稿使用原StartupArmError.InvalidState。

模拟业务联合替换为完整StartupLifecycle联合；具体提交与日志验证器以三项operation静态完整表分派，原重放事件处理器继续复用。生成新增6份独立Schema，预计总数157；local任务模式保持未支持。

## 私存及原预留索引

新增business-startup-lifecycle-ledger.ts，以三个具体处理器分别核对Inspect、ReserveArm和SettleArm。Inspect复用原匹配函数，ARM预留重新读取当前任务及设备，要求无任何任务在途单元、关联通信代次等于当前设备，并从payload节点与关联unit/operation重建StartupArmReservation和完整草稿逐值比较。

只有刷盘发布时，拥有该领域的StartupLifecycleLedger才保存ARM原预留草稿、原任务/设备及回执，并保存已用预留/结算键。该索引仅保存冻结数据，fork复制独立数据，日志不保存类实例。BusinessCommitState在原Startup门禁调用ledger，在原publish赋值前登记，并在fork复制；原settlementConflict同时检查普通键和启动键，两个领域均不能重复使用任一已用键。原domainConflict及publish复杂度不新增类型分支。

Settle必须找到同task/action/unit/operation的原ReserveArm及对应节点，从其原实体重建候选。reservedEffectEvidence继续核对预留→发送意图→登记→终态顺序及原实例、同代次、编号、精确command/member/resources、快照哈希、reservation_commit_ids关联。由私存终态和回执构造settle输入，与当前任务/设备及完整草稿比较；不能信任调用方给出的物理替换。

同步成功后才发布任务和设备，失败保留最后已发布值并冻结；同内容同commit幂等返回原回执。结构及哈希合法不能绕过领域校验。正式恢复后的Interrupted与未知许可继续阻塞旧结算，不因补齐版本、节点或新身份续跑。

## 文件及验证

先单独提交本规格、候选范围说明及导航，再修改公共联合、生成器、具体提交/日志验证器及BusinessCommitState，新增草稿构造、operation验证器和私存ledger。新增startup-arm-commit内存夹具及persistence测试，复用既有初始化/受理、ARM候选和恢复方式；旧Inspect记录及旧运行数据保持原值。

关键测试覆盖：预留与结算的sync前原值→原子发布、幂等、完整链重放及fork；最终Inspect正常完成/交接；同步失败保留原值及冻结；错误原预留、节点/进度/预算/替换及精确意图/登记顺序/快照绑定在私存和合法哈希重放拒绝；恢复Interrupted即使调整当前版本也拒绝；已用键及local未支持。只补主要调用路径和实际安全规则。

执行npm run typecheck、npm run generate、npm run lint；Schema汇总采用[工程交付的逐根写入](<../../../docs/spec/engineering-delivery.md#schema-与类型生成>)，补充node --test tooling/schema-index.test.mjs验证格式与写入顺序。定向运行新增persistence、原ARM候选、原Inspect持久化、ARM投影及模拟日志重放。逐文件使用：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/startup-arm-commit.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

同功能最多3轮关键验证，第三轮仍失败则暂停协商；方案与代码分开提交，保留用户文件和旧运行数据，M1-G2全部验收通过后暂停人工审查。
