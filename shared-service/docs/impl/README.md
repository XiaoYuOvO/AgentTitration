# 共享上位机服务实现状态

工程已提供严格 TypeScript 类型检查、Vitest 和 Node ESM 构建。公共值 Schema 位于[公共类型](<../../../contracts/src/common.ts>)，Ajv 输入校验位于[校验器](<../../../contracts/src/validation.ts>)。校验器保留原输入，关闭类型转换、字段删除与自动缺省值。

运行命令为 `npm run typecheck`、`npm test`、`npm run build`。构建生成 dist 中的 JavaScript、类型声明和源映射。依赖精确版本由根目录锁文件固定。契约测试覆盖严格字段和类型、精确比例、时间格式、9 类动作结构及 AT1 参数组合。

Windows 上已验证 Koffi 与 serialport 可加载。Vitest 的 Vite 路径查询需要当前沙箱允许子进程；受限运行触发 spawn EPERM 时，需使用获准的测试执行环境。

[服务架构](<../spec/architecture.md>)中的任务、HTTP、持久化和设备执行尚待接入。[计划 Schema](<../../../contracts/src/plan.ts>)与[设备参数](<../../../contracts/src/device.ts>)已定义，公共端口是下一工程增量。跨组件联调状态见[集成状态](<../../../docs/impl/README.md>)。
