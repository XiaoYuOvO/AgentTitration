# 共享上位机服务实现状态

首批公共契约已达到 M1-G0。源码包含以下边界。

- [计划](<../../../contracts/src/plan.ts>)和[原生参数](<../../../contracts/src/device.ts>)采用严格 Schema。
- [运行身份](<../../../contracts/src/runtime.ts>)定义凭据、权限主体和发现信息。
- [模拟配置](<../../../contracts/src/simulation.ts>)与真实能力分开，保留未知输出和无参考变体。
- [日志校验](<../../../contracts/src/journal-schema.ts>)固定记录壳、关联对象和基础事实，并要求闭合 payload 校验器。
- [公共端口](<../../src/ports/index.ts>)定义设备、文件、存储、请求登记、时钟及独立进程接口。

[输入校验器](<../../../contracts/src/validation.ts>)保留原输入，关闭类型转换、字段删除与自动缺省值。全部外部计划仍需领域层校验容量、精确步长和配置上限。

运行命令为 `npm run typecheck`、`npm run lint`、`npm test` 和 `npm run generate`。生成命令先构建 Node ESM，再生成并校验公共 Schema。`npm run build` 生成 JavaScript、类型声明和源映射。精确依赖版本由根目录锁文件固定。

当前检查覆盖 32 项契约测试、严格类型、语法依赖边界和 12 项 Schema 生成。Windows 上已验证 Koffi 与 serialport 可加载。运行依赖审计未报告已知漏洞。Vitest 与 TypeScript 语法检查需要允许工具子进程的执行环境。

首批并行任务实现数值规则、日志写入、AT1 帧、认证登记及客户端基础。任务执行器、HTTP 路由、持久化恢复和设备调度按依赖接入。跨组件状态见[集成状态](<../../../docs/impl/README.md>)。
