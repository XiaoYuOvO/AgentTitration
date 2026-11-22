# Schema 共享编译

[编译器](<../../contracts/src/schema-compilation.ts>)将重复的复合子结构注册为共享定义。[校验入口](<../../contracts/src/validation.ts>)继续从原 Schema 推导类型，遵守[Schema 与类型约束](<../spec/typescript-domain-model.md#schema-与类型约束>)。

## 编译与缓存

`createValidator` 按 Schema 对象身份缓存 Ajv 编译结果。请求预热时，使用一次 `null` 调用准备生成代码，每个对象最多预热一次。校验结果取自当前输入。

编译器先查节点缓存，再依次转换属性映射、组合分支、items 和单个子 Schema。具有显式类型、符合共享条件的复合节点按转换后的内容登记定义。相同内容复用已分配的引用，当前节点的最终结果进入对象缓存。生成的绝对引用只在当前 Ajv 实例内使用，公开 Schema 保持原值。

未声明类型的分支保留在原位置，以继承父级校验上下文。required 引用本分支未声明的属性时，整个 Schema 沿用原编译路径。含标识、局部引用或局部定义的 Schema 保留原作用域。JsonValue 的绝对引用仍使用原注册定义。

Ajv 关闭引用内联，避免在各业务记录中复制完整任务模型。严格校验及完整错误收集保持启用。校验失败仍返回原字段路径、错误码和消息。成功结果引用原输入对象。

## 验证与测量

[兼容测试](<../../tests/contracts/schema-compilation.test.ts>)对比原 Ajv 与共享编译结果，覆盖嵌套对象、数组、联合和元组。测试另核对父级类型上下文、局部引用和递归作用域。公开 Schema 和输入对象均须保持原值。
