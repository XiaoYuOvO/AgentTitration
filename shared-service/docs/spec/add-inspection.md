# 添加检查与前置清洗选择

## 范围与依赖

添加在取液前先确认空针筒，再按[液路来源策略](<liquid-path-state.md>)选择来源定位或前置清洗。动作行为遵守[添加契约](<action-behavior.md#添加>)，进度复用 AddProgress 与 CleanProgress。

纯决策及固定任务上下文通过[启动与检查提交](<add-inspection-commit.md>)接入持久化。完整添加驱动复用该入口，正式服务继续声明已装配的计划子集。

## 输入与上下文

initialAddProgress 接收 ValidatedTaskDefinition、动作下标和节点 UUID。函数从固定计划取得添加参数，按 SYRINGE 标定量化总脉冲。量化结果须大于 0。初始进度为 inspect，已送量和批次量均为 0。子进度及设备依赖均为空。

AddInspectionContext 通过私有构造保存本次任务和设备的冻结副本。工厂复用固定任务保证，并检查以下前提：

- 当前任务为 running，暂停及在途单元为空，取消意图为 false。
- 当前动作与进度均为添加，身份及下标一致。
- 进度处于初始 inspect，传输及清洗子进度均为空。
- 总脉冲与固定参数一致，已送量、批次量及批次下标均为 0。
- 前置清洗节点为有效 UUID，且区别于父节点。

输入结构或进度损坏时抛 AddInspectionError。运行条件不足时返回暂停决策。检查只选择阶段，各设备节点仍按本次状态复核运动前提。

## 空针筒与来源策略

针筒余量按精确有理数判断。分子大于 0 时返回 precondition_failed，locked=false。余量未知或设备存在未决影响时返回 device_unknown，locked=true。暂停保持原进度，前置清洗不能替代核对。

来源按固定计划的 source.x、source.y 唯一匹配网格容器。来源须 active。无匹配或重复匹配时返回 source_unavailable，locked=false。

跳过前置清洗要求液路为 known，invalidated_by 为空。skip_basis 须对应当前液路版本，其证据须包含在液路证据中。跳过类别使用静态完整处理器表：

| 类别 | 额外匹配条件 |
|---|---|
| same_source | 当前来源、批次与 last_source 和依据一致；布局身份及版本一致 |
| water_completed | last_completed_action 为加水，完成事件包含在依据证据中 |

跳过成立时生成 source 阶段，clean_progress 保持空值。其他情况生成 pre_clean 阶段。前置清洗使用固定 pre_clean 配置，子阶段从 inspect 开始。子进度记录配置次数、废液位和新节点；截止点及在途单元为空。废液位通过既有位置解析校验，失败时返回 precondition_failed。

成功决策将父 node_index 增加 1，并捕获当前位置、针筒、阀和液路依赖。post_clean_count 保持原计划值，前置跳过不改变后置次数。

## 输出与发布

inspectAdd 返回 advance 或 pause 判别结果，next_progress 使用原 AddProgress。结果深复制并冻结。检查不派发设备命令，也不发布任务或设备替换。库存和预算保持原值。

[检查提交](<add-inspection-commit.md>)从当前私存重建检查上下文，原子保存启动和阶段或暂停。进入 source 后使用[首次来源准备](<add-intake-preparation.md>)捕获药品来源及库存。发送边界继续复核各阶段依赖。

## 验证与代码位置

上下文与决策分别位于 application/actions/add-inspection-context.ts 和 add-inspection.ts。主要测试覆盖精确空值、2 种跳过依据、失效后清洗及未知余量锁定。保留来源缺失、输入冻结和原计划后置次数的关键检查。

运行 `npm run typecheck`、`npm run build` 和 `npm run lint`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/add-inspection.test.ts shared-service/tests/application/water-lifecycle-transition.test.ts shared-service/tests/domain/transfer-location.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每轮计数遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
