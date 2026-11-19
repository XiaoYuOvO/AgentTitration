# 恢复后的独立模拟 UV 服务

## 目标与范围

service run 在已恢复的权威状态上装配模拟设备，开放全等待、单 UV、[单加水](<runtime-water-service.md>)和[单添加](<runtime-add-service.md>)。CLI、HTTP 与 MCP 沿用同一服务入口。模拟设备只提供软件依据，hardware_verified 保持 false。

恢复后的旧任务、库存、预留和未决影响继续遵守[恢复规则](<recovery-state.md>)。启动不重新初始化业务实体。存在未结束任务、设备未决影响，或库存占用、未决影响时，跳过设备准备。实例保留[等待服务](<runtime-wait-service.md>)的查询与名额门禁，支持范围为 all_wait。

## 设备准备

无恢复阻塞时，每个服务进程建立一个新的模拟 Pico Worker。任务控制与进度的具体提交、记录校验器先按[Schema 初始化规则](<../../../docs/spec/typescript-domain-model.md#schema-与类型约束>)预热，再启动设备通信。AT1 登记等待继续为 250 ms。UV 模拟坐标从零点开始，不使用旧位置候选。准备按以下顺序执行：

1. SYNC 建立本次通信代次。
2. 查询并提交 SYSTEM、UV 能力页和 UV 状态。
3. 使用当前 UV 资源版本显式发送 REF UV,0,resource_version。
4. 重新查询并提交 UV 状态，核对本次 MANUAL 参考与零点。
5. 按[振荡准备](<runtime-shake-service.md>)建立RACK参考，再按[液路准备顺序](<runtime-water-service.md#准备顺序与依据>)查询能力，建立针筒及三轴零点参考，刷新平台与资源明细。
6. 使用新鲜状态版本发送无活动HALT，通过confirm_pump_stop提交[三泵停止依据](<pump-stop-commit.md>)，核对两板停止均已确认。
7. 显式RECOVER并提交SYSTEM，按[双板使能准备](<runtime-board-enable.md>)依次ENABLE B1、B2；确认状态及递增版本后，再查询并提交SYSTEM。
8. 按该新鲜状态版本与profile_version=1发送ARM，再查询并提交SYSTEM。
9. 按液路准备顺序建立本次RACK停止、阀输出及独立空针筒声明。

准备使用[能力查询](<simulated-capabilities.md>)、[无活动停止](<idle-halt.md>)和[设备状态提交](<device-state-commit.md>)。REF、RECOVER、ENABLE与ARM的原始结果保存为事实，设备当前状态由后续查询发布。参考及使能仅属于新模拟Pico，不声明实机验证。

固定命令与实际结果仍通过原生注册表和正式解析器核对。发送意图先刷盘，随后依次保存登记与该操作的观测。要求投影的命令必须形成有效设备状态证据并成功提交。非成功终态、通信失败或未确认写入均使准备失败。

准备失败时关闭本次模拟设备，停止本次启动。原日志与已发布记录保留。恢复的配置或日志无效仍按既有诊断分流。监听和发现发布失败时，设备由已装配宿主统一关闭。

## 运行与门禁

RuntimeDeviceCommands 负责命令、事实保存和状态投影。RuntimeSimulatedDevice 负责新 Worker、准备顺序、保活与关闭。恢复宿主使用同一个设备端口和事实策略装配 UvTaskExecutor、WaterDriver、AddDriver 和[ShakeDriver](<runtime-shake-service.md>)。处理器表保持静态，动作预留、事实保存和结算继续复用原代码。

PING 每 500 ms 发送一次，最多一个保活操作在途。保活也保存意图、登记与观测。通信失步、保活失败或事实策略受限后，实例关闭新提交，设备就绪为 false，不自动重新发送业务请求。存储状态仍按写入器报告。

准备成功后，device_ready 表示本次模拟连接与事实策略有效。supported_plans 按[完整运行装配](<runtime-shake-service.md>)包含原 4 类及 single_shake。运动期间的任务查询保持可用。动作准入继续检查当前设备、参考、能力、库存和预算；泵运动另须停止依据，能力声明不替代动作门禁。恢复后的已确认库存继续累计扣减。

发现发布确认后才开放提交。新请求登记仍属于本次实例。旧终态可查询，旧未结束任务继续占用名额。设备准备不清除任何未决影响或任务锁定。

## 权威存储故障

写入器在锁定首个故障和新存储代次后通知已就绪的模拟设备。共享服务关闭新提交与任务推进，保留已刷盘边界和原占用。设备按 [AT1 受限停止规则](<../../../docs/spec/at1-control.md#权威存储故障停止>)，通过原端口发起一次停止流程。

停止流程读取新鲜 SYSTEM 状态。有活动单元时使用当前请求编号，无活动目标时使用状态版本。当前通信失步时先进行有界同步。目标或版本冲突时重新查询一次，再按新状态提交新的 HALT。独立模拟验收覆盖活动单泵与无活动目标。

受限停止收取登记和终态，使用端口原有的有界未持久化证据缓冲保存描述、写入状态和观测。同一缓冲中的通信代次和请求编号用于关联证据。停止失败或证据超限时，保留失败证据和缺口。停止结果不发布为设备当前业务状态，原任务按恢复规则继续锁定。

## 退出与资源

退出先关闭新提交并中止软件等待。权威存储可写时，已受理设备动作按原执行期限收取终态并完成可确认结算，保活保持到应用排空。权威存储故障时，等待已触发的受限停止流程结束。

HTTP 关闭和应用排空后，停止保活，等待当前保活操作结束，再关闭模拟端口与 Worker。随后撤销发现入口，排空文件会话并释放目录独占权。准备失败和发布失败复用同一资源归属。

## 验证与交付

代码位于 shared-service/src/infrastructure/runtime，复用既有应用和设备适配。真实 CLI 验证使用新临时目录，覆盖：

- 等待期间保活和单 UV 的 500 步完成。
- 请求去重与完整发布链。
- 重启后库存累计扣减，原文件字节保持相同。
- 旧中断任务跳过设备准备，并保留名额与查询。

关键测试使用 Vitest forks、单 Worker、8 GiB 堆上限。命令为 node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/service/service-run.windows.test.ts --pool=forks --maxWorkers=1。原 UV 执行器和设备恢复测试继续回归。npm run typecheck、npm run lint 与 npm run generate 检查类型、边界、构建与公共 Schema。

方案先单独提交，再编码。关键验证最多 3 轮，按项目约定计数。
