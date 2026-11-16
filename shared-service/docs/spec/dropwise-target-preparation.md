# 滴加目标份内排液准备

## 范围与入口

本入口生成滴加 Target/lift 单任务候选，并按本次选量预留目标预算。承接[首次检查](<dropwise-inspection.md>)直接进入 Target 且无传输，以及[取液后抬针](<dropwise-intake-lift.md>)完成的 Aspirate/done。[目标准备提交](<dropwise-target-commit.md>)负责持久化，[目标连续驱动](<dropwise-dispense-driver.md>)执行定位、切阀和排液；完整串联见[完整滴加驱动](<dropwise-driver.md>)。

DropwiseTargetContext 接收 task、device、now_ms 和可选固定定义，捕获冻结当前状态。沿用 DropwiseIntakeError 的 InvalidState、InvalidIdentity、PreconditionFailed。

任务须为 Running，已有开始时间、无完成时间、暂停、取消或在途。动作身份和下标一致，父为未完成 Dropwise，pending和清洗子进度为空，deadline遵守[下一份准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)并保留至排液门控。固定量化总量、当前份下标和份量、份内及累计已送量满足 dropwisePortionMatches。唯一预算的请求、标定及版本正确，used_steps 等于 delivered_steps，所有预算无预留。

完整 DropwiseStage 静态入口表只支持 Target 和 Aspirate，其余保持未支持。Target 要求 transfer_progress 为空，可从当前非零 Z 位置开始，后续原定位核心负责抬针。Aspirate 使用 DropwiseIntakeLiftContext.createDone 核对已确认完整补取、来源、分数余液和依赖，并要求 Z 已确认停止在安全高度0。抬针上下文原 create 仍限定 LiftAfter，两个入口通过内部阶段捕获各自限定。

## 内容与设备前提

固定 source.x/y 唯一匹配 active 网格来源，允许停用历史来源保留格位。已知内容须同来源同批、至少含一个完整标定脉冲，且不超过固定容量。目标管位置使用固定布局和原解析器。

设备须同步、空闲、运动许可已知开启，无未决影响。针筒能力、参考、位置、停止及资源版本有效，位置在固定行程内。已知液路及阀版本有效。父完整 intake 依赖与当前设备同值，来源捕获为空或唯一匹配固定来源、批次、来源版本与库存身份；Aspirate/done 保留取液结算后的库存版本。

目标准备不读取或重新选择来源库存，原内容已在针筒。来源库存、针筒内容、设备和液路保持原值。

## 份内选量与预算

使用完整固定标定和精确有理数。selected_steps 为以下正整数上限的最小值：当前份剩余量、整动作剩余量、内容中的完整脉冲、目标预算剩余脉冲、单段最大值、排液方向剩余行程，以及 AT1 有符号位移边界。

排液方向为取液资源方向的反向。profile.direction 为正时，当前位置到 min_position 为剩余行程，有符号绝对值上限2147483648；为负时，到 max_position 为剩余行程，上限2147483647。选量必须大于0。分数余液不向上取整，也不改变固定分份。

本次选量可以小于当前份剩余量，供容量批次或单段边界限制；一份尚未送满时保持份下标和份内累计量，后续批次收尾再决定补取或继续目标排液。

## 任务候选

prepareDropwiseTarget 接收新传输节点UUID，区别于父节点和原取液子节点。成功后父阶段设为 Target，node_index 加1，完整依赖保持当前值；新传输为 Dispense/Target/lift，保存目标管、正选量、confirmed_steps=0、来源、批次、固定标定和新节点，在途为空。

唯一目标预算 reserved_steps 设为本次选量，used_steps 保持原值。份下标、份量、份内及累计已送量、批次下标保持原值。任务存储 version、task_version、progress_seq 各加1，updated_at 为当前有效时间，且不早于原更新时间，创建/开始/更新时间有序。

候选通过任务Schema后深复制冻结，携带设备身份、预期存储版本和本次时间。本入口仅生成纯候选，[目标准备提交](<dropwise-target-commit.md>)以相同入口重算并发布。

## 实现与验证

新增 tasks/dropwise-target-context.ts 与 dropwise-target-preparation.ts；扩展 actions/dropwise-intake-lift.ts 的受控 Done 入口。使用原枚举、dropwisePortionMatches、wholeStepsIn、remainingBudgetSteps、数值函数和完整静态入口表。

关键测试覆盖直接检查复用同来源内容、实际泵及抬针后首份选量2、余量不足一份时只取完整脉冲、分数表示和当前第四份未完成、正负排液方向行程及单段约束。候选仅任务替换，预算只预留选量，设备库存及固定份进度原值；测试捕获冻结与输入隔离。

主要拒绝覆盖无完整脉冲、异来源或批次、容量不足、旧依赖、未知/未停止/无参考针筒、Aspirate未Done或未到安全高度、份量与预算失配、错误节点、已有目标传输及倒退时间。

先单独提交方案再编码。类型检查、构建、契约生成及lint，Vitest按文件forks、单Worker、8GiB堆上限。回归原滴加取液准备与抬针、添加目标准备。本功能关键验证从第1轮计数最多3轮。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。
