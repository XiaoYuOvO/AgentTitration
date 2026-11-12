# 独立模拟服务的单加水装配

## 目标与前提

正式 service run 在[恢复宿主](<runtime-uv-service.md>)中开放单加水。准备成功后，supported_plans 按[振荡运行会话](<runtime-shake-service.md>)包含原 4 类及 single_shake。服务复用[单加水受理](<service-water.md>)和[完整加水驱动](<water-driver.md>)，添加装配见[单添加运行会话](<runtime-add-service.md>)。

每次启动创建新的模拟 Pico。旧业务实体和库存继续由恢复写入器管理。未结束任务、设备未决影响或任一库存的占用、未决影响会阻止设备准备。阻塞实例保留 all_wait、旧任务查询及实验名额门禁。

## 准备顺序与依据

RuntimeSimulatedDevice 负责设备资源的整个生命周期。液路准备使用独立协调类，复用 RuntimeDeviceCommands 保存原始事实及设备投影。顺序如下：

1. 沿用 UV 的 SYNC、SYSTEM、能力查询和零点参考。
2. 按[振荡准备要求](<runtime-shake-service.md#rack-准备与停止依据>)完成 RACK 能力、零点参考及明细查询。
3. 按[添加准备要求](<runtime-add-service.md#water-与双泵能力依据>)查询并提交液路所需能力页。
4. 分别查询 X、Y、Z、SYRINGE、WATER，按本次资源版本显式 REF 到 0。
5. 查询平台汇总，再查询三轴、针筒及 WATER 明细，发布本次参考及资源版本。
6. 沿用无活动 HALT、confirm_pump_stop、RECOVER 和 ARM，重新查询 SYSTEM。
7. 按振荡准备要求完成零步 RMOVE 并投影本次停止依据。
8. 查询 VALVE 原始状态，取得本次阀资源版本。
9. 按固定快照的 dispense_us 和 settle_ms 设置 VALVE，并提交成功输出投影。
10. 从写入器读取当前设备、全部库存和未结束任务，提交[空针筒声明](<simulation-liquid-reset.md>)。
11. 核对本次连接及已发布状态后，装配服务应用。

新虚拟坐标的 MANUAL 参考只属于本次模拟 Pico。三轴查询未报告的停止依据继续未知。动作执行时，[定位决策](<transfer-position.md>)只允许已确认停止的零位移直接推进；否则通过零步运动建立本次停止依据。针筒的停止依据来自参考之后的无活动 HALT。阀输出和 REF 都不证明针筒内容；内容只由独立声明建立，hardware_verified 保持 false。

阀查询只提供本次命令需要的资源版本，不直接替换液路内容。RuntimeDeviceCommands.execute 在成功终态及全部观测刷盘后返回原生结果，保留操作与载荷的判别关联。调用方核对 STATE 及资源状态载荷后读取版本。要求投影的命令仍须提交有效状态证据。

## 声明与运行

声明使用本次服务实例和已同步通信代次，生成独立提交、操作和事件 UUID。同步成功后才开放能力和受理入口。声明保留旧库存、任务和日志；同代次只允许一次，新进程的新代次可再次声明。

恢复宿主为 water_factory 提供应用串行提交端口。WaterDriver 使用同一个设备端口、事实策略、快照引用和本次时间。UV 工厂沿用原装配。默认 ServiceApplication 支持范围保持原值，正式宿主显式声明 single_water。

发现发布确认后才开放新提交。服务退出先关闭提交和软件等待，再排空已受理动作。保活持续到应用排空，随后关闭设备和文件资源。准备失败立即关闭本次 Worker，原已发布日志保留。

## 验证与交付

真实 CLI 使用新临时目录验证单加水 100 步，核对父完成、2500 nL 来源扣减、空针筒及最终安全高度。重复请求返回同一任务。重启后再次完成同量加水，库存累计扣减，通信代次和声明事件均更新。

完整发布链核对两次声明的实际事件身份及原始资源事实，初始化文件保持原字节。原全等待、单 UV、在途退出及中断任务门禁继续回归。MCP 通过正式独立服务提交单加水并核对权威结果，验收归属见[MCP 独立服务验收](<../../../dsh/docs/spec/mcp-runtime-acceptance.md>)。

静态检查使用 npm run typecheck、npm run generate 和 npm run lint。关键测试逐文件使用 forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮，方案与代码分别提交。
