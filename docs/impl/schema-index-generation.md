# 公共Schema汇总生成

[生成入口](<../../scripts/generate.mjs>)按[工程规格](<../spec/engineering-delivery.md#schema-与类型生成>)先验证全部公共Schema，再写入构建产物。公开Schema内容及schema_version=1、schemas字典结构保持原值。

[逐根写入器](<../../scripts/write-schema-index.mjs>)分别写入汇总头、每个根Schema及汇总尾。单根仍使用JSON.stringify的两空格格式，缩进对齐原汇总层级；名称顺序、逗号及最后换行保持。每段等待FileHandle.writeFile完整写入，入口在finally关闭句柄。

生成过程不再构造整个汇总的单个字符串，避免总大小触发V8字符串长度上限。该处理不修改Schema引用、作用域或校验规则，也不改变[内部共享编译](<schema-compilation.md>)的职责。

[小型回归](<../../tooling/schema-index.test.mjs>)比较原整体序列化的逐字节格式，包括中文、转义、嵌套、名称顺序及空字典；另检查第一个根写入后才序列化下一个根。用例不建立超大字符串夹具。

2项生成回归通过；整体构建成功生成157份已验证契约，ARM相关5个文件38项同步通过，类型检查和lint为0错误。逐根写入及关闭语义的只读审查未发现确定Required问题，原格式另由主Agent核对差异。
