import { immutableCopy } from "../../domain/collections.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code, WaterDispenseExecutionStatus as Status } from "./water-dispense-execution.js";
import type { WaterDispenseExecutionResult, WaterDispenseExecutorOptions, WaterDispenseFailureCode, WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import type { DispenseContext, DispenseDriverScope, DispenseExecutionRequest, DispenseExecutors } from "./dispense-driver-scope.js";
import { waterDispenseStages } from "./water-dispense-stages.js";
import type { WaterDispenseStep } from "./water-dispense-stages.js";
import type { DispenseAction } from "./dispense-driver-scope.js";
import type { TransferStage } from "../../../../contracts/src/action-subprogress.js";

export abstract class DispenseDriver<A extends DispenseAction> {
  private readonly options: WaterDispenseExecutorOptions;
  private readonly executors: DispenseExecutors<A>;
  private active = false;
  private blocked: WaterDispenseFailureCode | null = null;
  private stage: TransferStage | null = null;
  protected constructor(options: WaterDispenseExecutorOptions, private readonly scope: DispenseDriverScope<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
    this.executors = scope.executors(this.options);
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage }; }
  async execute(input: DispenseExecutionRequest<A>): Promise<WaterDispenseExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try {
      let context: DispenseContext;
      try { context = this.scope.initial(this.options, request); }
      catch (error) { if (error instanceof WaterDispenseError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
      return await this.run(request, context);
    } catch (error) { return this.block(error instanceof WaterDispenseError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async run(request: DispenseExecutionRequest<A>, initial: DispenseContext): Promise<WaterDispenseExecutionResult> {
    let context = initial, anchor: WaterDispensePositionAnchor | null = null;
    for (;;) {
      this.stage = context.transfer.stage;
      const step: WaterDispenseStep = await waterDispenseStages[this.stage].run(context, { options: this.options, request, anchor, ...this.executors });
      if (!step.done && !step.ok) return this.block(step.code);
      const next = this.scope.read(this.options, request, context.definition);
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
