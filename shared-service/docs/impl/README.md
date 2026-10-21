# 共享上位机服务实现状态

当前已完成 M1-G0 和首批基础模块集成。M1-G1 继续接入应用编排与调用入口。

## 公共契约

- [公共模型](<../../../contracts/src/index.ts>)覆盖计划、原生参数、布局、来源、运行身份和日志记录。
- [模拟配置](<../../../contracts/src/simulation.ts>)保留未知输出和无参考变体。
- [完整模拟快照](<../../../contracts/src/simulation-snapshot.ts>)固定布局、来源、标定、动作、绑定与全部资源配置。
- [公共端口](<../../src/ports/index.ts>)定义设备、文件、存储、请求登记、时钟及独立进程接口。

[输入校验器](<../../../contracts/src/validation.ts>)保留原输入，关闭类型转换、字段删除与自动缺省值。外部计划仍需领域层校验容量、精确步长和配置上限。

## 已接入模块

- [数值规则](<../../src/domain/numeric.ts>)处理精确纳升、毫秒、比例量化和分份。[轴量化](<../../src/domain/axis-quantization.ts>)处理正负半脉冲与精确误差。[加液额度](<../../src/domain/dose-allowance.ts>)区分名义量与可提交请求。
- [日志写入器](<../../src/infrastructure/persistence/journal-writer.ts>)串行追加规范记录，校验哈希链并在同步失败时冻结写入。
- [候选文件协调](<../../src/infrastructure/persistence/candidate-file.ts>)完成同步、分块重读、哈希和发布后核对。不确定结果保留证据并冻结引用；真实 AtomicFilePort 适配尚待接入。
- [设备参数装配](<../../src/infrastructure/device/parallel-command.ts>)覆盖普通操作和获准 PAR 组合。[结果解析](<../../src/infrastructure/device/native-result.ts>)覆盖通用 REJECTED、PING 和 PMOVE，保留未知计数。
- [运行目录持有](<../../src/infrastructure/platform/runtime-ownership.ts>)使用本机 NTFS 身份与独占句柄。内部 locks 和锁文件拒绝重解析点，运行目录本身支持别名。
- [用途凭据](<../../src/service/credentials.ts>)和[请求登记](<../../src/service/request-admission.ts>)处理轮换、撤销、同键查重与冲突。
- [发现读取](<../../src/infrastructure/client/discovery.ts>)和[认证客户端](<../../src/infrastructure/client/http-client.ts>)核对目录与实例身份，并为响应体保留总截止时间。写请求失败后不自动重投。

## 验证与后续接入

当前主分支通过 23 个测试文件、522 项测试及 16 项 Schema 生成。类型检查、依赖边界检查和构建通过。目录持有包含 6 项真实 Windows/NTFS 测试，大小写敏感目录与 junction 回归均实际运行。

检查命令为 `npm run typecheck`、`npm run lint`、`npm test` 和 `npm run generate`。生成命令先构建 Node ESM，再生成并校验公共 Schema。`npm run build` 生成 JavaScript、类型声明和源映射。

任务执行器、预览、HTTP 路由、CLI/MCP 入口、完整设备调度和持久化恢复按依赖接入。跨组件状态见[集成状态](<../../../docs/impl/README.md>)。
