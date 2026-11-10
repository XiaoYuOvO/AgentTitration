import { immutableCopy } from "../../domain/collections.js";
import { WaterDispenseContext } from "./water-dispense-context.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code, WaterDispenseExecutionStatus as Status } from "./water-dispense-execution.js";
import type { WaterDispenseExecutionRequest, WaterDispenseExecutionResult, WaterDispenseExecutorOptions, WaterDispenseFailureCode, WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import { waterDispenseStages } from "./water-dispense-stages.js";
import { WaterPositionExecutor } from "./water-position-executor.js";
import { WaterPositionQueryExecutor } from "./water-position-query-executor.js";
import { WaterValveExecutor } from "./water-valve-executor.js";
import { WaterPumpExecutor } from "./water-pump-executor.js";
import type { TransferStage } from "../../../../contracts/src/action-subprogress.js";

export class WaterDispenseDriver {
  private readonly options: WaterDispenseExecutorOptions;
  private readonly position: WaterPositionExecutor;
  private readonly query: WaterPositionQueryExecutor;
  private readonly valve: WaterValveExecutor;
  private readonly pump: WaterPumpExecutor;
  private active = false;
  private blocked: WaterDispenseFailureCode | null = null;
  private stage: TransferStage | null = null;
  constructor(options: WaterDispenseExecutorOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
    this.position = new WaterPositionExecutor(this.options); this.query = new WaterPositionQueryExecutor(this.options);
    this.valve = new WaterValveExecutor(this.options); this.pump = new WaterPumpExecutor(this.options);
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage }; }
  async execute(input: WaterDispenseExecutionRequest): Promise<WaterDispenseExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try {
      let context: WaterDispenseContext;
      try { context = WaterDispenseContext.initial(this.options, request); }
      catch (error) { if (error instanceof WaterDispenseError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
      return await this.run(request, context);
    } catch (error) { return this.block(error instanceof WaterDispenseError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async run(request: WaterDispenseExecutionRequest, initial: WaterDispenseContext): Promise<WaterDispenseExecutionResult> {
    let context = initial, anchor: WaterDispensePositionAnchor | null = null;
    for (;;) {
      this.stage = context.transfer.stage;
      const step = await waterDispenseStages[this.stage].run(context, { options: this.options, request, anchor,
        position: this.position, query: this.query, valve: this.valve, pump: this.pump });
      if (!step.done && !step.ok) return this.block(step.code);
      const next = WaterDispenseContext.read(this.options, request, context.definition);
      const task_delta = step.done ? 0 : step.task_delta, device_delta = step.done ? 0 : step.device_delta;
      if (next.task.version !== context.task.version + task_delta || next.task.value.task_version !== context.task.value.task_version + task_delta
        || next.device.version !== context.device.version + device_delta) return this.block(Code.StateChanged);
      if (step.done) return anchor === null ? this.block(Code.StateChanged)
        : { status: Status.Succeeded, task: structuredClone(next.completedTask()), position_anchor: structuredClone(anchor) };
      context = next; anchor = step.anchor;
    }
  }
  private block(code: WaterDispenseFailureCode): WaterDispenseExecutionResult { this.blocked = code; return { status: Status.Blocked, code }; }
}
