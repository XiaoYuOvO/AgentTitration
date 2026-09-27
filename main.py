#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
主程序：顺序执行混合任务列表
任务类型：move_list – 由电机控制器执行完整流程
"""

import os
import sys
import time

# 导入设备模块
from devices.LLM_2 import MotorController


class ExperimentScheduler:
    """实验调度器：按顺序执行任务"""

    def __init__(self, pico_port: str = None, mock: bool = False):
        """
        参数:
            pico_port: 电机控制板（Pico）串口，例如 'COM5' 或 '/dev/ttyACM0'。
                       若不指定（None），则由 MotorController 内部自行处理（自动查找）。
            mock:      模拟模式（不连接真实设备）
        """
        self.mock = mock
        self.motor = MotorController(mock=mock, pico_port=pico_port)

    def run(self, task_list):
        """
        执行任务列表
        task_list: 列表，每个元素应为 move_list（电机控制流程）

        自动控制逻辑
        move_list = [ ['行动', X, Y, Z, 运动类型指令(若为数字则为抽拉体积), 目标试管编号, 清洗次数 ], .... ]
        可选行动包括：
            启动，添加，滴加，滴定，清洗，加水，UV，振荡(目标试管编号变为振荡次数），等待(目标试管编号变为等待秒数）
        可选运动类型指令包括：
            'up', 'down', 'push', 'pull', 'water', 数字(抽拉体积), 'wait'
        特殊的X指令包括：
            'CU', 'WA'
        """
        for idx, task in enumerate(task_list):
            print(f"\n========== 执行任务 {idx + 1}/{len(task_list)} ==========")

            if isinstance(task, list):
                # 电机控制流程
                print("执行电机控制流程...")
                # 连接信号打印进度
                step_conn = self.motor.on_step_signal.connect(
                    lambda step: print(f"  步骤 {step + 1}")
                )
                finish_conn = self.motor.on_AllTask_Finish_signal.connect(
                    lambda: print("  流程完成")
                )
                self.motor.main_Control_auto(task)
                # 断开信号
                self.motor.on_step_signal.disconnect(step_conn)
                self.motor.on_AllTask_Finish_signal.disconnect(finish_conn)

            else:
                print(f"⚠️ 忽略无效任务项: {task}")

        print("\n========== 所有任务执行完毕 ==========")

    def cleanup(self):
        """清理资源"""
        # MotorController 的析构会调用 Stop_Control
        del self.motor


# ========== 使用示例 ==========
if __name__ == "__main__":
    # 定义多个实验流程（move_list）
    move_list_1 = [
        ['滴加', 1, 2, 5, 0.8, 4, 0], # 盐酸羟胺

    ]
    move_list_2 = [
        ['等待', 1, 5, 0, 0, 120, 0], # 等2分钟
    ]

    # 混合任务列表：按顺序执行各流程
    tasks = [
        move_list_1,
        # move_list_2,
    ]

    # 创建调度器（根据实际端口修改）
    # Linux 下通常为 /dev/ttyACM0 或 /dev/ttyUSB0
    # Windows 下如 COM5
    scheduler = ExperimentScheduler(
        mock=False,           # 实际运行设为 False
        pico_port="COM8",     # ← 手动指定 LLM 的 Pico 串口
    )

    try:
        scheduler.run(tasks)
    finally:
        scheduler.cleanup()