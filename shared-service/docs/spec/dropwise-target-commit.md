# 滴加目标准备提交与重放

## 范围与入口

prepareDropwiseTargetCommit 将[目标份内排液准备](<dropwise-target-preparation.md>)的单任务候选接入原串行写入器。支持首次检查的 Target/无传输，以及取液抬针后的 Aspirate/done。当前份剩余量、内容完整脉冲、行程及预算选量规则沿用纯准备入口，不再次选取来源库存。

输入为当前任务、设备和 now_ms。提交身份沿用 DropwiseIntakeCommitIdentity，包含 commit_id、operation_id、parent_node_id、transfer_node_id 和 correlation。父节点须匹配当前进度，新传输节点由原纯候选校验。关联绑定当前任务、动作及操作，移除原生单元、通信代次、Pico编号与成员字段。

## 闭合契约

DropwiseLifecycleOperation 增加 PrepareTarget，值 prepare_target。DropwiseTargetCommitSchema 和 DropwiseTargetRecordSchema 沿用 dropwise_lifecycle_committed，payload 保存设备身份及预期存储版本、父节点、新传输节点、now_ms、具体操作和 null 的 action_result，不含库存字段。

changes 恰好替换一个已有任务，input_event_ids 和 settlement_keys 为空。生命周期草稿与记录联合按各具体操作保留独立字段集合，完整操作集合见[父动作完成契约](<dropwise-completion.md#两实体完成与液路记录>)。公共业务联合沿用生命周期联合，各具体契约同步加入生成脚本。

业务草稿与日志记录校验通过完整静态操作表分别编译各具体校验类，未知操作保持未支持语义。保留操作与payload的类型关联，不扩大为无判别字段集合。

## 私存重算和发布

business-dropwise-lifecycle-matching 增加具体 PrepareTargetMatcher。读取当前私存任务和设备，检查设备预期版本，调用 prepareDropwiseTargetCommit 重建完整草稿并逐值比较。任务CAS沿用原规则。

同版本外部读取副本不能通过改写内容或预算生成不同选量。预算、阶段、目标、份状态、来源依赖、节点身份及全部替换均须与私存重算一致。当前库存不参与本次候选或替换，已捕获的库存版本继续保留。

同步前仍读取原任务和零目标预算占用，同步成功后一次发布 Target/lift 及本次预算预留。设备、来源库存、针筒内容和液路保持原值，不产生设备发送。相同内容重试返回原回执，排队旧候选在前序发布后拒绝。同步失败保持此前已发布状态，并冻结后续普通提交。

## 重放与恢复

日志重放复用同一匹配器和当前私存重算。合法哈希不能替代目标选量、预算和依赖校验。准备提交不新增日志事件，已发布的PrepareTarget提交为[目标定位查询](<dropwise-target-position.md#决策预留与查询>)提供初始锚点；完整串联见[完整滴加驱动](<dropwise-driver.md>)。

正式恢复中断任务，保留已发布的固定份状态、Target/lift和目标预算占用；未发布的旧准备及换新提交UUID的旧候选均不能推进。用恢复后实体重新构造候选也须因任务状态拒绝。

## 代码和验证

扩展 contracts/src/dropwise-lifecycle-commit.ts、application/tasks/dropwise-lifecycle-draft.ts、infrastructure/persistence/dropwise-lifecycle-validation.ts 和 business-dropwise-lifecycle-matching.ts，接入原业务校验和日志Codec，更新 scripts/generate.mjs。所有校验表在装配时构造，无新增依赖。

关键测试位于 tests/persistence/dropwise-target-commit.test.ts。直接入口从真实Accepted与首次检查开始；取液入口使用独立模拟Pico完成来源定位、阀、泵及抬针再提交。两条路径核对只预留当前份的2脉冲、固定份状态、设备库存原值、零新增发送、完整重放和原回执。

持久化测试覆盖同步前旧值可见、排队旧候选、同步失败冻结、私存及合法哈希重放拒绝份量/选量/预算/目标/来源依赖/版本篡改，同版本读取副本伪造内容，闭合Schema和本地模式拒绝，以及已发布/未发布准备的正式恢复与旧候选拒绝。

先单独提交方案再编码。本功能关键验证从第1轮计数最多3轮。运行 npm run typecheck、npm run generate、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限运行，回归滴加检查及来源准备持久化、目标纯准备和原添加目标准备提交。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)；M1-G2全部验收后暂停供第二轮人工审查。
