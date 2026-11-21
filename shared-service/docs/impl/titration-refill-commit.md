# 滴定补取请求持久化实现

按[登记规格](<../spec/state-projection-commits.md>)将原[补取候选](<titration-refill-preparation.md>)接入专用真实会话入口。成功保存segment_accepted=false的处理记录并关闭窗口，保持原4步已用量与零预留。[补取来源机械链](<titration-refill-source.md>)承接来源定位、阀泵取液和安全抬针，返回目标派发继续接入。

## 模型与重算

TitrationRefillWriteSchema为严格五字段请求。PrepareRefill作为生命周期第四具体变体，保存完整请求、当前窗口绑定、设备/库存版本和来源节点，关联原窗口事件及单个请求结算键。静态校验表、模拟业务联合和生成登记支持新模型，codec核对服务实例同时匹配请求和绑定。

prepareTitrationRefillCommit复用纯候选，完整装配请求/视觉/逻辑运行关联及单任务替换。TitrationRefillLedger从private latest窗口和实际任务/设备/库存重建，拒绝已登记请求、已消费窗口及任何在途单元；LifecycleMatcher用具体Refill类调用该Ledger。原Inspect/Intake/Target沿用原实体重算。

有限段与补取相互检查已登记request_id，单个请求不能更换处理类别。索引、结算键与实体在sync成功后发布，fork复制完整历史，查询返回独立副本。完整replay复用同一业务状态及私存重算。

## 实时入口与历史

startTitrationRefill验证存储/恢复门、真实原型会话、服务和同加载范围；新请求读取当前窗口、实际实体和库存，队列在准备及追加前复核connectedBinding。通用commit拒绝Refill DTO，实例覆盖方法或原型伪造不产生授权。

入口与队列内均按规范请求和原绑定查历史，相同请求重新分配commit/operation/transfer身份也返回首次AlreadyCommitted回执。已登记有限段的请求不能进入补取，反向同样拒绝。历史查询不重新开放窗口或产生设备发送。恢复关闭窗口、保留补取记录和累计量，拒绝旧会话继续处理。

## 验证

新增真实前缀fixture只创建一个模拟Worker，500.5nl入口完成100nl后发布后续窗口，以450nl请求触发400.5nl余液不足的来源准备。选量199904步符合当前位置96至普通上限200000，预算575nl保留used4/reserved0。其余案例通过原Ready/窗口/Reserve专用入口恢复真实原事件及时间，不造设备事实，验证历史并发、队列失联、任务陈旧、sync故障、篡改及恢复。

新增10项第二轮全部通过；原补取纯准备8项、有限段持久化14项和连续窗口11项首轮通过，合计43项。类型检查、构建及186份契约生成通过；lint为0错误、195条警告，新增startTitrationRefill复杂度11、Ledger.matches复杂度13，均低于20。

首轮唯一失败为fork测试使用epoch1的重放源却以2领取；修正测试为相同epoch后通过，生产代码未再修改。独立只读审查未发现确定Required/Critical或实际关键漏项。库存版本的合法Schema/hash语义篡改有覆盖；合法实际库存调整后的排队陈旧场景尚无独立用例，本轮未引入额外库存调整入口或伪造私存。
