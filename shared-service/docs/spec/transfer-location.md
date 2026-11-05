# 取排液位置解析

## 目标与边界

取排液与清洗按照[动作行为](<action-behavior.md>)依次定位。固定任务先把来源、目标管和废液位解析成轴目标，后续决策再基于当前设备生成 MXY/MZ。解析不发送命令，也不更新实体。

[固定任务定义](<../../src/domain/validated-task.ts>)提供 resolvePosition 入口，使用其已复制并冻结的快照。当前状态版本、抬针、安全高度和相对位移继续由后续动作决策复核。

## 输入与结果

[公共取排液契约](<../../../contracts/src/action-subprogress.ts>)定义 TransferPositionRequestSchema。定位请求是闭合联合，kind 使用 TransferLocationKind。source 请求包含 source_id 和非负 depth_z，深度来自固定动作输入。target 请求包含 tube_id。waste 请求包含 waste_id。领域解析器导入公共 Schema，遵守领域层的依赖边界。

source 必须解析到唯一、活跃的格位来源。位置为网格原点加格位 x/y 与对应向量的乘积。固定管路入口没有平台位置，不能作为格位来源。来源身份、批次及格位沿用固定快照。

target 与 waste 各自解析到唯一布局实体。其坐标和深度直接使用布局值。普通定位不依赖相机位置。

结果保存独立只读的原定位请求及 x_steps、y_steps、z_steps。请求中的来源深度属于动作固定参数，调用方仍须保证请求对应本动作；解析入口不改变动作语义。

## 数值与错误

坐标先通过[Axis](<../../src/domain/axis.ts>)解析为整数微逻辑单位。网格在整数域合成后只量化一次，避免向量先舍入造成偏差。三轴分别应用比例、方向及行程。Z 使用 validateDepth，正深度不足 1 步时拒绝。0 深度保持 0。

结构或引用错误抛出 TransferLocationError。错误码为 invalid_request、unavailable_location 或 invalid_position。位置错误保留 Axis 的具体问题。固定输入在入口验证，返回对象及嵌套请求冻结；失败不返回部分位置。

## 代码与验证

[位置解析](<../../src/domain/transfer-location.ts>)按定位种类使用具体类与固定完整处理器表。source 的格位要求属于数据前提检查。原固定任务验证、动作和提交规则保持原值。

关键验证覆盖 3 类位置、整数网格合成、双向半脉冲、来源深度与布局深度、正深度不足 1 步和行程拒绝。输入字段、失效来源和未知位置拒绝。原始任务或请求修改不能改变已固定解析及返回值。

验证使用 `npm run typecheck`、`npm run lint`、`npm run generate`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1`，回归 Axis、快照与动作。方案和代码分别提交，每项功能最多 3 轮关键验证。
