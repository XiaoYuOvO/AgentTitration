# 当前集成状态

M1-G0 已通过，M1-G1 正在接入应用编排与调用入口。公共契约已包含 9 类动作进度、设备执行单元及模拟任务、库存、设备与液路模型。确定模拟快照、独立库存初始值、固定计划构造、动作上下文、等待动作分派及本地任务串行提交已接入。等待任务已接通真实日志写入器，文件端口仍使用内存注入验证。设备解析已接入管理、能力与状态查询结果。文件平台继续补齐 Worker 所需原语。各组件当前状态分别见：

- [DSH 插件实现状态](<../../dsh/docs/impl/README.md>)。
- [共享服务实现状态](<../../shared-service/docs/impl/README.md>)。
- [固件实现状态](<../../firmware/docs/impl/README.md>)。

[系统架构](<../spec/architecture.md>)、[AT1 协议](<../spec/pico-protocol.md>)与[执行时序](<../spec/pico-execution-sequences.md>)是当前集成契约。跨组件联调、兼容性和安装验收结果在完成后写入本层。

前期验证代码位于[只读参考项目](<H:/PythonProject/llw_mcp/>)。该证据不代表当前分支已完成集成或实机验收。
