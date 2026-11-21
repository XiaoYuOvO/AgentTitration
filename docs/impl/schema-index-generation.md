# 公共 Schema 汇总生成

[生成入口](<../../scripts/generate.mjs>)编译校验每项公共 Schema，再依[工程规格](<../spec/engineering-delivery.md#schema-与类型生成>)写入构建产物。汇总对象包含 `schema_version: 1` 和 `schemas` 字典。

[汇总写入器](<../../scripts/write-schema-index.mjs>)依次写入对象头、各顶层 Schema 和对象尾。使用两空格缩进并保留名称顺序。按项等待 `FileHandle.writeFile` 完成，入口在 `finally` 关闭句柄。逐项写入控制字符串分配峰值。

[回归测试](<../../tooling/schema-index.test.mjs>)核对输出字节和写入顺序。[运行时共享编译](<schema-compilation.md>)负责校验器内部引用与作用域。
