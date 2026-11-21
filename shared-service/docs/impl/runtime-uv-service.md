# 恢复后的独立模拟 UV 服务

CLI 的 service run 在恢复成功后准备新模拟 Pico，并装配单 UV、[单加水驱动](<runtime-water-service.md>)、[单添加驱动](<runtime-add-service.md>)和[单振荡驱动](<runtime-shake-service.md>)。行为见[独立模拟服务规格](<../spec/runtime-and-discovery.md>)。

## 本次连接与设备依据

[设备会话](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)创建新模拟Worker、唯一发送端口与JournalDevicePolicy。会话依次查询当前状态和能力，建立UV、RACK、WATER、针筒及三轴零点，再由[双板准备器](<runtime-board-enable.md>)提交原[三泵确认](<pump-stop-commit.md>)，执行RECOVER和两板ENABLE。新鲜SYSTEM核对Unarmed及末次使能版本后才ARM，再由SYSTEM发布本次许可和模式；[RACK准备](<runtime-shake-service.md>)用零步运动完整成功建立停止依据。阀输出与空针筒依据由[液路准备](<runtime-water-service.md>)提交。

[命令协调](<../../src/infrastructure/runtime/runtime-device-commands.ts>)只订阅当前操作的观测。发送意图由事实策略刷盘，协调器随后保存登记和观测。要求状态投影的命令通过正式 Schema 取得证据，再交[状态提交](<device-state-commit.md>)核对并发布。原始管理终态不能代替当前状态查询。

任务控制与进度的具体提交、记录校验器使用 createValidator 的 warmup 参数。预热在模块装载或日志编解码器构造时完成，早于设备通信。公共聚合 Schema 保持默认编译。AT1 登记等待仍为 250 ms。

每个新模拟 Pico 的 UV 位置从 0 开始。零点通过本次 REF 和 STATE 建立，旧位置候选继续保留在原日志中。业务设备与库存均使用恢复写入器，启动不再提交初始化。

## 应用与保活

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)检查未结束任务、设备未决影响及全部库存占用。存在阻塞时跳过模拟设备准备，保留 all_wait 与旧任务名额。无阻塞时，宿主使用同一端口和事实策略装配 UvTaskExecutor、WaterDriver、AddDriver 和 ShakeDriver，支持 all_wait、single_uv、single_water、single_add、single_shake。

会话每 500 ms 发送一次 PING，最多一个保活操作在途。保活保存完整事实，不更新设备业务版本。保活失败、连接失步或事实策略受限后，宿主关闭新提交。设备就绪表示本次模拟连接有效，hardware_verified 始终为 false。

发现发布确认后，activate 开放提交。UV 动作继续从已发布状态检查参考、停止、库存和预算。成功终态通过原三实体结算扣减库存，重启后继续累计。

## 退出与失败

宿主 stop 关闭提交并中止软件等待。drain 等待已受理设备动作的原期限与结算，期间保活继续。应用排空后，宿主停止保活并等待当前 PING，再关闭设备端口与 Worker。发现撤销、文件排空和目录释放仍由[公共服务生命周期](<../../src/infrastructure/runtime/run-read-only-service.ts>)处理。

准备失败时，会话自行关闭新建资源。设备已准备而应用构造失败时，启动类关闭会话。HTTP 或发现发布失败时，公共清理调用宿主关闭设备。故障不回滚已刷盘日志。

## 验证入口

[真实 CLI 验证](<../../tests/service/service-run.windows.test.ts>)覆盖等待期间保活、单 UV 的 500 步完成、请求去重、完整链重读和重启后库存累计扣减。新模拟 Pico 重新建立零点，旧文件字节保持相同。5 秒运动用例在 PMOVE 发出时触发退出，验证排空期间持续保活并完成结算。长等待中断后，重启实例跳过设备准备，保留旧任务与实验名额。

设备事实与原 UV 路径分别由[真实状态恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)和[UV 执行器验证](<../../tests/device/uv-task-executor.windows.test.ts>)覆盖。[公共校验验证](<../../../tests/contracts/common.test.ts>)核对预热后仍保留严格校验、原输入和本次错误归属。

启动与重启验证同时检查针筒、水泵的停止依据。每次新连接都保存新的停止证据。准备与兼容验证结果见[三泵停止确认](<pump-stop-commit.md>)。[单加水运行验收](<runtime-water-service.md>)继续核对声明、原始事实及在途排空。[单添加](<runtime-add-service.md>)、[单振荡](<runtime-shake-service.md>)、[单独立清洗](<runtime-clean-service.md>)及[单滴加](<runtime-dropwise-service.md>)复用同一会话。启动、滴定、模拟视觉与包验收继续按 M1 目标接入。
