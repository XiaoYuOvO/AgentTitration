# 管理针筒运动结果投影

[状态构造](<../../src/application/device/prepare-device-state.ts>)通过 SyringeMotionProjector 接入管理针筒结果。行为遵守[针筒结果规格](<../spec/state-projection-commits.md>)。原生命令继续使用[模拟针筒控制](<simulated-syringe.md>)。

## 构造与发布

[公共观测](<../../../contracts/src/device-observation.ts>)导出 PMOVE 结果 Schema。设备状态证据接受 OK 和 UNKNOWN。具体投影类检查结果头和成功计量，静态终态表将 PMOVE 对应到 SYRINGE 资源。

投影类的 matches 方法接收当前私存设备值。[事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)用该值核对意图依赖，再重算完整设备替换。相对位移只在当前泵和阀版本匹配时发布。

moved 方法复用物理值构造器计算位置和板计数。unknown 方法从当前已知值构造候选，也保留已有候选。liquid 方法处理内容失效与零步保留。库存和任务继续使用原提交边界。

[管理命令入口](<../../src/infrastructure/runtime/runtime-device-commands.ts>)使用显式 project=true 发布结果。UNKNOWN 先保存事实和设备替换，再返回 command_failed。调用方可读取已发布的未知影响。

## 验证入口

[内存日志验证](<../../tests/persistence/device-state-commit.test.ts>)用初始化声明建立非空内容与跳过依据。测试覆盖两方向位移、内容候选及同步失败。零步从 known 非空内容开始验证，排队旧替换被拒绝。旧依赖和错误结果计量也被拒绝。UNKNOWN 提交后继续建立三泵停止依据，核对未知影响及历史量仍保留。

[真实恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)通过模拟 Pico 与真实文件 Worker 执行往返、零步和超时。测试从完整发布链重读设备和库存，并比较初始化日志原字节。固定旧 UV/HALT 日志继续比较完整设备值。

第 1 轮 4 个文件、30 项关键测试通过。第 2 轮定向验证新增零步与队列用例，1 项通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、53 条复杂度警告。
