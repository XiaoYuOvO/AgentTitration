import type { DurableReceipt } from "../../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { TransferExecutionStatus } from "./transfer-execution-status.js";
import { immutableCopy } from "../../../../domain/collections.js";
import {
  WaterDispenseError, DispenseExecutionCode as Code, DispenseExecutionStatus as Status,
  type DispenseExecutionResult, type DispenseExecutorOptions, type DispenseFailureCode,
  type DispensePositionAnchor,
} from "./dispense-execution.js";
import type { DispenseContext, DispenseDriverScope, DispenseExecutionRequest, DispenseExecutors } from "./dispense-driver-scope.js";
import { dispenseStages, type DispenseStep } from "./dispense-stages.js";
import type { DispenseAction } from "./dispense-driver-scope.js";
import type { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";

export type PumpControlOutcome = Readonly<{ status: TransferExecutionStatus.Paused | TransferExecutionStatus.Cancelled; task: SimulationTaskEntity; receipt: DurableReceipt }>;
export type SettledPumpControl = (before: SimulationTaskEntity, receipt: DurableReceipt) => Promise<2 | 4 | PumpControlOutcome>;

export function settledPumpControl(read: (task_id: string) => SimulationTaskEntity | null, ready: () => void,
  wait: (task: SimulationTaskEntity) => Promise<void>): SettledPumpControl {
  return async (before, receipt) => {
    ready();
    let task = read(before.entity_id);
    if (task?.value.status === TaskStatus.Paused) {
      await wait(task);
      task = read(before.entity_id);
      if (task?.value.status === TaskStatus.Paused) return { status: TransferExecutionStatus.Paused, task, receipt };
    }
    if (task?.value.status === TaskStatus.Cancelled) return { status: TransferExecutionStatus.Cancelled, task, receipt };
    ready();
    return task?.version === before.version + 4 ? 4 : 2;
  };
}

export abstract class DispenseDriver<A extends DispenseAction> {
  private readonly options: DispenseExecutorOptions;
  private readonly executors: DispenseExecutors<A>;
  private active = false;
  private blocked: DispenseFailureCode | null = null;
  private stage: TransferStage | null = null;
  protected constructor(options: DispenseExecutorOptions, private readonly scope: DispenseDriverScope<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
    this.executors = scope.executors(this.options);
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage }; }
  execute(input: DispenseExecutionRequest<A>): Promise<DispenseExecutionResult>;
  execute(input: DispenseExecutionRequest<A>, afterSettlement: SettledPumpControl): Promise<DispenseExecutionResult | PumpControlOutcome>;
  async execute(input: DispenseExecutionRequest<A>, afterSettlement?: SettledPumpControl): Promise<DispenseExecutionResult | PumpControlOutcome> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try {
      let context: DispenseContext;
      try { context = this.scope.initial(this.options, request); }
      catch (error) { if (error instanceof WaterDispenseError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
      return await this.run(request, context, afterSettlement);
    } catch (error) { return this.block(error instanceof WaterDispenseError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async run(request: DispenseExecutionRequest<A>, initial: DispenseContext, afterSettlement?: SettledPumpControl): Promise<DispenseExecutionResult | PumpControlOutcome> {
    let context = initial, anchor: DispensePositionAnchor | null = null;
    for (;;) {
      this.stage = context.transfer.stage;
      const step: DispenseStep = await dispenseStages[this.stage].run(context, { options: this.options, request, anchor, ...this.executors });
      if (!step.done && !step.ok) return this.block(step.code);
      const control = !step.done && step.settlement_receipt && afterSettlement
        ? await afterSettlement(context.task, step.settlement_receipt) : null;
      if (control !== null && typeof control !== "number") return control;
      const next = this.scope.read(this.options, request, context.definition);
      const task_delta = control ?? (step.done ? 0 : step.task_delta), device_delta = step.done ? 0 : step.device_delta;
      if (next.task.version !== context.task.version + task_delta || next.task.value.task_version !== context.task.value.task_version + task_delta
        || next.device.version !== context.device.version + device_delta) return this.block(Code.StateChanged);
      if (step.done) return anchor === null ? this.block(Code.StateChanged)
        : { status: Status.Succeeded, task: structuredClone(next.completedTask()), position_anchor: structuredClone(anchor) };
      context = next; anchor = step.anchor;
    }
  }
  private block(code: DispenseFailureCode): DispenseExecutionResult { this.blocked = code; return { status: Status.Blocked, code }; }
}
