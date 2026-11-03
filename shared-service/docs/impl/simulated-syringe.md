# 模拟针筒运动与阀依赖

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)接入有限 PMOVE SYRINGE，遵守[针筒运动规格](<../spec/simulated-syringe.md>)。针筒复用[泵执行单元](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)，保留原超时与计数行为。

## 门禁与范围

PMOVE 处理器先复核普通槽、运动许可与人工参考，再调用固定泵门禁表。SyringePumpGuard 比较当前阀版本，检查输出已知。WaterPumpGuard 与 UvPumpGuard 保留独立泵规则，要求 valve_version=0。

阀稳定等待占用普通槽，针筒在等待结束前返回 BUSY。换阀后，旧阀版本返回 VERSION_MISMATCH。匹配版本但输出未知时返回 INVALID_STATE，拒绝保持泵位置和版本。

[能力定义](<../../src/infrastructure/simulation/simulated-capabilities.ts>)同时提供 CAPS 与只读泵范围。REF 和 PMOVE 从同一定义读取数值边界。针筒位置与单段绝对位移上限均为 200000 步，最低位置为 0 步。WATER 与 UV 保留原范围。

## 结果与事实

具体泵单元按带符号位移更新软件位置和计数。完整成功保留请求量与执行量，重复请求重放原结果。查询与 PING 继续，原生返回依据为 SW。

[运行命令](<../../src/infrastructure/runtime/runtime-device-commands.ts>)使用唯一发送器和日志策略保存参考、阀切换及泵运动。已有 M1 PMOVE 观测接收针筒终态，STATE SYRINGE 接收资源状态。发送意图保留阀版本，原始事实沿用完整发布链。

液量、来源和库存依赖后续业务提交。独立服务仍开放等待与单 UV，液路实体继续保存已提交值。

## 验证入口

[字节测试](<../../tests/simulation/simulated-pico.test.ts>)验证 0→200000→0 步完整行程。上界再加 1 步、单段 200001 步和下界越界均拒绝，原位置与版本保持原值。测试覆盖合法上界 REF 与缺少参考拒绝。运动期间查询保活继续，重复请求不重复累计。换阀后旧版本拒绝，新版本继续。WATER 与 UV 分别验证零阀版本规则。

[恢复集成测试](<../../tests/device/device-state-recovery.windows.test.ts>)使用真实文件 Worker 与模拟 Pico。测试按 operation_id 关联针筒意图、登记与两个方向的终态。关联同时核对实例、通信代次、请求编号和三项位移字段。最终资源查询关联原请求，并核对回到原位置。完整发布链与初始日志字节继续核对，主机液路实体保持原值。[UV 执行器](<../../tests/device/uv-task-executor.windows.test.ts>)继续回归。

关键验证共 3 个文件、18 项测试通过。类型检查、构建和 83 份公共 Schema 生成通过。lint 为 0 条错误、51 条复杂度警告。
