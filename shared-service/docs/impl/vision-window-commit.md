# 首次机械就绪窗口实现

按[窗口提交规格](<../spec/state-projection-commits.md>)消费最新可信视觉就绪事实并发布首次dose_epoch。任务节点和版本原子递增，预算、针筒内容、轴泵资源和来源库存保持；窗口提交不发送设备命令。

## 候选与私存

[严格契约](<../../../contracts/src/vision-window-commit.ts>)定义预分配身份、单任务替换和vision_context_committed记录。[纯候选](<../../src/application/tasks/prepare-vision-window.ts>)从原受控Vision/Done重建绑定，核对相机/模型及原事实身份，保存新窗口、节点及任务版本，结果深冻结。

[视觉私有索引](<../../src/infrastructure/persistence/vision-ready-ledger.ts>)仅接受任务最后发布的原绑定和ready event_id，复核本绑定首次窗口结算键及未使用的dose_epoch，再从实际实体重算整条候选。已发布窗口、最后窗口、结算键和nonce均在fork时复制。[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在同步后发布任务与窗口历史。

## 实时写入与恢复

[专用入口](<../../src/infrastructure/persistence/journal-writer.ts>)以真实会话的原型status/ready读取ECMAScript私有状态，关联服务实例和同存储代次的最新原事实。私有#commitSnapshot复用原提交队列，仅专用入口能提供live guard；通用commit窗口DTO拒绝。guard在队列准备及追加前重新检查当前会话，失效拒绝追加。相同identity只返回原AlreadyCommitted结果，预算及窗口不重复发布。

[具体验证器](<../../src/infrastructure/persistence/vision-window-journal-validator.ts>)核对记录头及绑定关联，[完整重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)从已验证前缀的原事实和实体重算。窗口和最新窗口读取返回独立历史副本。

[正式恢复](<../../src/application/recovery/entity-recovery.ts>)中断未结束任务，同时把滴定非空dose_epoch置null；预算、在途和原段身份保持，原窗口历史保留。新服务实例及恢复实体使旧会话和候选无法重开窗口。

## 验证

[纯候选测试](<../../tests/application/vision-window.test.ts>)与[持久化测试](<../../tests/persistence/vision-window.test.ts>)使用[窗口夹具](<../../tests/fixtures/vision-window.ts>)，覆盖两入口、原子发布与重放、原结果幂等、实时失效、合法结构/哈希篡改、同步故障及恢复关闭窗口。

首轮4个文件共35项通过：纯候选5项、窗口持久化10项、原可信就绪记录12项、原恢复候选8项。两条真实Worker入口、通用DTO与原型伪造隔离、队列释放/断开/实体失效、同步前零发布及同步故障、9种合法结构和哈希篡改、nonce/fork隔离及正式恢复均通过。类型检查、构建及172份契约生成通过；lint为0错误、184条警告，新增openVisionWindow复杂度18、队列闭包12和matchesWindow复杂度11，均低于硬上限20。独立静态审查未发现确定Required/Critical。

[有限段候选](<titration-segment.md>)已接入窗口消费、单泵预留和完整成功计量。下一步接入专用持久化与实际派发；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
