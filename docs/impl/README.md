# 当前集成状态

M1-G0 已通过：工程具备严格类型、依赖边界检查、契约测试和 Schema 生成。首批公共契约覆盖计划、设备参数、运行身份、模拟配置、日志校验与外部端口。各角色从该基线以独立 Git worktree 开发。各组件当前状态分别见：

- [DSH 插件实现状态](<../../dsh/docs/impl/README.md>)。
- [共享服务实现状态](<../../shared-service/docs/impl/README.md>)。
- [固件实现状态](<../../firmware/docs/impl/README.md>)。

[系统架构](<../spec/architecture.md>)、[AT1 协议](<../spec/pico-protocol.md>)与[执行时序](<../spec/pico-execution-sequences.md>)是当前集成契约。跨组件联调、兼容性和安装验收结果在完成后写入本层。

前期验证代码位于[只读参考项目](<H:/PythonProject/llw_mcp/>)。该证据不代表当前分支已完成集成或实机验收。
