# 任务权威记录分页查询

## 目标与分步交付

补齐[实施计划 A04](<../../../docs/spec/implementation-plan.md>)要求的 CLI/MCP 日志查询。任务状态与记录留存已有实现；M1-G1 在客户端完成日志查询验收后通过。接口沿用[本机 API](<../../../docs/spec/client-api.md>)的 GET /tasks/{task_id}/logs，以及[MCP](<../../../dsh/docs/spec/mcp-tools.md#get_execution_status>)的 logs 详情。

按依赖交付三个可独立验证的增量：有界文件读取核心、应用及 HTTP 查询、CLI/MCP 与正式服务验收。每个增量只运行所需关键验证；同一功能最多 3 轮。

## 有界读取核心

读取器依赖原 JournalReadPort 和 JournalCodec。调用方从已验证发布目录建立按序文件范围：闭段采用原 byte_length，活动段采用写入器最后刷盘成功的字节偏移。每个范围保存 path、segment_id、起始和末次序号及哈希。写入器只读状态增加 durable_offset，追加或同步失败后保持原偏移。

首次查询固定末次已刷盘序号和哈希。后续页面读取同一边界，服务继续追加的记录留待新查询。查询从范围和偏移继续，按全局 record_seq 升序扫描，每条完整 LF 行经原 verifyLine 校验序号、前驱、Schema 和哈希，并复核段身份及范围边界。

单次读取块为 64 KiB，单行上限为 1 MiB。页条数采用受控查询配置，首版默认 50 条、默认最大 200 条。单次最多扫描 1000 条完整记录或 4 MiB；达到扫描上限时可以返回空页和继续位置。超过预算的未消费完整行留给下一页，单行上限保证一次能推进至少一条。扫描只到捕获的范围长度，活动文件中尚未刷盘的内容保持不可见。

记录通过 correlation.task_id 或业务 changes 中的任务实体标识关联任务。后者覆盖恢复时一次替换多个任务的记录。返回每个匹配事件一次。

输出为闭合任务记录元数据：schema_version、task_id、record_seq、event_id、event_type、recorded_at、service_instance_id、segment_id、correlation、prev_record_hash、record_hash。payload 由原任务、计划和单元详情职责维护，本入口只公开可关联的权威事件元数据。分页返回 items、through_record_seq、through_record_hash 和 next_cursor；完整与否由 next_cursor 是否为空表达。

内部扫描位置包含范围下标、字节偏移及前一条已验证序号和哈希。每页关闭打开的文件句柄；读、校验或关闭失败时返回原错误，保留业务状态。读取器不改变发布目录、任务、库存或设备。

## 应用与 HTTP

增加 ServiceOperation.TaskLogsGet，输入为 task_id、可选 limit 和 cursor；输出使用公共闭合 Schema。管理及 MCP 用途具有 TaskRead 权限，视觉用途沿用原拒绝规则。先验证身份、输入和任务存在，再读取日志。

运行宿主把已验证发布目录、当前 JournalWriter 状态和原文件端口注入任务日志服务。读取在原业务串行队列外执行，捕获边界后可与追加并行。缺少日志读取装配时返回能力未就绪错误。

公开游标由服务随机密钥签名，绑定当前 service_instance_id、用途与凭据版本、任务、顺序、固定边界及内部扫描位置。游标长度有界；变更任务、用途、凭据、实例或位置时拒绝。重启后客户端重新开始查询。

HTTP 对应原任务日志路由，只读成功返回 200。limit 沿用配置的 page_default/page_max，响应上限沿用 1 MiB。错误使用既有 API 分类。只读查询不登记写请求，也不改变任务执行。

## CLI 与跨组件映射

CLI 增加 task logs，接收 --task-id、--limit 和 --cursor，继续通过 management 凭据与公共响应 Schema 调用 HTTP。只返回当前页，由调用方显式继续分页。输入与实例变化处理复用原认证客户端。

MCP 通过同一 HTTP 接口读取日志；详情模式、静态分派和输出格式由[MCP 工具契约](<../../../dsh/docs/spec/mcp-tools.md#m1-首批装配>)维护。

## 验证

- 文件核心覆盖有界分页、跨段接续、任务过滤和恢复关联、捕获边界之后的字节不可见、坏哈希拒绝及句柄释放。
- 应用与 HTTP 覆盖已结束任务、分页、旧游标和用途权限，以及查询期间不产生业务写入。
- 正式 CLI/MCP 在完成等待及添加后读取对应日志页，核对 task_accepted、添加生命周期及 effect_committed 等实际记录的关联和序号，并在重启后重新读取旧任务日志。
- 客户端验收继续保留原发布链独立核对，日志入口有实际调用证据后更新 M1-G1 状态。

## 实施位置与命令

公共任务日志 Schema 放在 `contracts/src/task-log.ts`，读取核心放在 `shared-service/src/infrastructure/persistence/task-log-reader.ts`，只读应用入口放在 application 层。HTTP 复用[原服务](<../../src/service/m1-http-service.ts>)，运行装配复用[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)。CLI 扩展[既有命令表](<../../src/cli.ts>)，MCP 扩展 dsh 组件中的原服务器及 Schema。

业务闭合类别、专用上下文和完整静态分派遵守[领域类型规则](<../../../docs/spec/typescript-domain-model.md>)。文件操作沿用受控运行目录端口；生产实现保持原依赖，不引入额外库。

首个增量在 `shared-service/tests/persistence/task-log-query.test.ts` 验证文件核心，后续增量分别使用应用/HTTP 测试及正式 CLI/MCP 测试。类型及质量检查命令为：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/persistence/task-log-query.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

方案与实现分开提交。类型检查、构建、Schema 生成及 lint 按对应增量的实际影响执行，已通过且未变化的检查保持原结果。
