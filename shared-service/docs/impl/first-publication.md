# 真实 Worker 首次发布

[RuntimeAppendSession](<../../src/infrastructure/platform/runtime-read-session.ts>)提供 publishCreateOnly，用于新目录首次发布入口。调用遵守[首次发布规格](<../spec/windows-platform.md#真实-worker-首次发布>)。后续代次的读取与发布进度见[连续发布链](<publication-chain.md>)。

## 路径与句柄

[路径组合](<../../src/infrastructure/platform/create-only-publication.ts>)规范化源和目标。两条路径使用相同父路径，并保留不同名称。调用方先同步并重读候选。追加句柄在发布前关闭。

[文件后端](<../../src/infrastructure/platform/read-session-backend.ts>)沿原根句柄打开源。publication_file 拒绝 WRITE 与 DELETE 共享，父链持续保留。发布目标使用原源父句柄和单段名称。临时源凭据计入文件额度，目标检查预留 1 个句柄。

后端先相对打开目标。已存在时返回 unchanged。明确缺失时调用原 renameNoReplace。检查后出现目标时，真实不覆盖改名保留目标与候选。调用方收到 published 后，再读取入口并验证全部引用。

## 协议与结果

[Worker 协议](<../../src/infrastructure/platform/read-session-protocol.ts>)增加 publish_create_only，成功回执为 published。[请求处理器](<../../src/infrastructure/platform/read-session-worker.ts>)与[回执处理器](<../../src/infrastructure/platform/read-session-receipts.ts>)各自保留完整静态表。

客户端把 not_started 映射为 unchanged，把 uncertain 映射为 uncertain。发布请求沿用会话队列与总截止时间。故障现场保留两个路径和调用身份。

成功和明确冲突都会先关闭本次临时句柄。原生改名结果不明时，后端保留源凭据与父链并冻结会话。成功后的关闭失败同样冻结。排空检查同时统计相对打开与发布原语的保留调用。

首次发布只移动已准备候选。[CLI 初始化](<runtime-initialization.md>)已接入配置、凭据和首次日志发布。发现发布及独立进程启动由启动装配接入。目录项与硬件断电保证仍遵守平台规格。

## 截止时间

客户端用 performance.now 保存调用的绝对截止点。计时从受理开始，定时器只等待剩余期限。派发前剔除已过期的排队请求，同时释放预算和定时器。

在途回执到达时再次检查期限。迟到成功使会话冻结，已派发变更返回 uncertain。启动和排空各自保存截止点。零句柄回执与进程退出都在期限内确认后，才解除目录登记。

## 验证

[真实 Worker 验证](<../../tests/platform/runtime-create-publication.windows.test.ts>)包含 2 项测试。初始化记录先保存设备与库存，再准备全部入口引用。首次发布后，PublishedJournalReader 重建实体与原值一致。

[目标竞争验证](<../../tests/platform/create-only-backend.windows.test.ts>)在目标检查后、原生改名前创建同名目标。真实改名返回名称冲突，目标和候选字节保持原值，后端仍可排空。

[客户端消息验证](<../../tests/platform/read-session-message.test.ts>)包含成功回执与冲突后继续队列。回执失配时，在途请求返回 uncertain，排队请求返回 unchanged。目录登记继续保留。

首次发布的首轮关键验证共 5 个文件、15 项测试通过。验证包含追加和只读会话主路径。

截止时间修复的首轮验证共 3 个文件、16 项测试通过。4 项新增回归保持真实定时器，只推进单调时钟：

- 过期排队发布。
- 迟到发布回执。
- 迟到启动回执。
- 排空后迟到退出。

真实首次发布和只读会话继续通过。类型检查与 lint 通过，构建通过。首次发布编排与截止时间修复均已独立审查。
