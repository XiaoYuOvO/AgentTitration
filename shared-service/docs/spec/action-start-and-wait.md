# 启动与等待

## 启动

start 可省略，出现时须为计划第一条且只出现一次。启动根据后续动作计算资源并去重。输出顺序为 X、Y、Z、SYRINGE、WATER、UV、CAMERA、RACK。

| 业务动作 | 所需资源 |
|---|---|
| wait、start | 无 |
| uv、shake | 分别为 UV、RACK |
| water | X、Y、Z、SYRINGE |
| add、clean | X、Y、Z、SYRINGE、WATER |
| dropwise | X、Y、Z、SYRINGE，后置清洗增加 WATER |
| titrate | X、Y、Z、SYRINGE、CAMERA，后置清洗增加 WATER |

准备按[AT1 操作约束](<../../../docs/spec/at1-control.md>)执行。复用可信参考及位置，按需使能所属控制板、对具有可靠回零能力的资源建立参考，再取得运动许可。需要人工参考时暂停等待声明。省略启动时在开始前复核必需就绪条件。任务级 ENABLE、HOME 属于后续设备准备增量；已有可信参考与 ARM 路径可直接使用。

## 等待

wait.seconds 为正秒数，最多三位小数。首次推进保存绝对截止时间。截止时间前返回等待，重复调度保持原期限。到期提交完成进度、完成时间与动作结果。暂停期间自然时间继续流逝；只有任务恢复到可运行状态后才推进下一动作。
