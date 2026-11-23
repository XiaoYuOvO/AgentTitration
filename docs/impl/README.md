# 跨组件实现

npm 包包含共享服务、管理命令和 MCP 入口。两种入口通过同一 HTTP 接口读写任务。管理命令负责运行目录初始化和服务生命周期，MCP 使用对应访问凭据连接同一服务。装配与依赖见[服务实现](<../../shared-service/docs/impl/README.md>)和[MCP 实现](<../../dsh/docs/impl/README.md>)。

- [入口集成验证](<m1-g1-acceptance.md>)覆盖任务受理、查询、客户端退出及服务重启。
- [软件分发验收](software-distribution-acceptance.md)列出数据、视觉、运行管理和独立安装的验证依据。
- [Schema 共享编译](<schema-compilation.md>)说明运行时校验器的复用。
- [公共 Schema 汇总生成](<schema-index-generation.md>)说明公开契约构建产物的写入。
- [代码质量工具](<code-quality.md>)说明类型、依赖与圈复杂度检查。
