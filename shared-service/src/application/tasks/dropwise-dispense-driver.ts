import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { SendAuthorizationMode } from "../../ports/device.js";
import { WaterPumpError } from "../actions/pump-context-support.js";
import type { DispenseExecutors } from "./dispense-driver-scope.js";
import type { PumpControlOutcome, SettledPumpControl } from "./dispense-driver.js";
import { DropwiseDispenseContext } from "./dropwise-dispense-context.js";
import { DropwiseDispenseExecutionStatus as Status, DropwiseDispenseExecutionCode as Code, DropwiseDispenseError, requireDropwiseDispense as check } from "./dropwise-dispense-execution.js";
import type { DropwiseDispenseExecutionRequest, DropwiseDispenseExecutionResult, DropwiseDispenseFailure } from "./dropwise-dispense-execution.js";
import { dropwiseDispenseStages } from "./dropwise-dispense-driver-stages.js";
import { DropwiseTargetPositionExecutor, DropwiseTargetPositionQueryExecutor } from "./dropwise-target-position-executor.js";
import { DropwiseDispenseLiftExecutor } from "./dropwise-dispense-lift-executor.js";
import { DropwiseDispenseValveExecutor } from "./dropwise-dispense-valve-executor.js";
import { DropwiseDispensePumpExecutor } from "./dropwise-dispense-pump-executor.js";
import { WaterDispenseError } from "./water-dispense-execution.js";
import type { WaterDispenseExecutorOptions, WaterDispensePositionAnchor } from "./water-dispense-execution.js";

type Session = Readonly<{ request: DropwiseDispenseExecutionRequest; definition: ValidatedTaskDefinition; epoch: number; generation: string }>;
export class DropwiseDispenseDriver {
  private readonly options: WaterDispenseExecutorOptions;
  private readonly executors: DispenseExecutors<ActionType.Dropwise>;
  private active = false;
  private blocked: DropwiseDispenseFailure | null = null;
  private stage: TransferStage | null = null;
  private continuation: Session | null = null;
  private deadline: string | null = null;
  constructor(options: WaterDispenseExecutorOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
    const position = new DropwiseTargetPositionExecutor(this.options);
    this.executors = { position: Object.freeze({ [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position,
      [TransferStage.LiftAfter]: new DropwiseDispenseLiftExecutor(this.options) }), query: new DropwiseTargetPositionQueryExecutor(this.options),
      valve: new DropwiseDispenseValveExecutor(this.options), pump: new DropwiseDispensePumpExecutor(this.options) };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage, deadline_at: this.deadline }; }
  execute(input: DropwiseDispenseExecutionRequest): Promise<DropwiseDispenseExecutionResult>;
  execute(input: DropwiseDispenseExecutionRequest, afterPump: SettledPumpControl): Promise<DropwiseDispenseExecutionResult | PumpControlOutcome>;
  async execute(input: DropwiseDispenseExecutionRequest, afterPump?: SettledPumpControl): Promise<DropwiseDispenseExecutionResult | PumpControlOutcome> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request, afterPump); }
    catch (error) { return this.block(error instanceof DropwiseDispenseError || error instanceof WaterDispenseError || error instanceof WaterPumpError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: DropwiseDispenseExecutionRequest, afterPump?: SettledPumpControl): Promise<DropwiseDispenseExecutionResult | PumpControlOutcome> {
    if (this.continuation !== null && (request.task_id !== this.continuation.request.task_id || !sameValue(request.identity, this.continuation.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (this.continuation !== null) this.ready(this.continuation);
    let context: DropwiseDispenseContext;
    try { context = DropwiseDispenseContext.initial(this.options, request, this.continuation?.definition); }
    catch (error) { if (error instanceof DropwiseDispenseError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
    const gate = this.options.authorization(), generation = context.device.value.communication_generation;
    check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
    const session = this.continuation ?? { request, definition: context.definition, epoch: gate.storage_epoch, generation };
    this.deadline = null;
    return this.run(context, { ...session, request }, afterPump);
  }
  private ready(session: Session): void {
    const gate = this.options.authorization(); check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private read(context: DropwiseDispenseContext, session: Session, task_delta: number, device_delta: number): DropwiseDispenseContext {
    this.ready(session); const next = DropwiseDispenseContext.read(this.options, session.request, session.definition);
    check(next.device.value.communication_generation === session.generation, Code.CommunicationGenerationChanged);
    check(next.task.version === context.task.version + task_delta && next.task.value.task_version === context.task.value.task_version + task_delta
      && next.device.version === context.device.version + device_delta, Code.StateChanged); return next;
  }
  private async run(initial: DropwiseDispenseContext, session: Session, afterPump?: SettledPumpControl): Promise<DropwiseDispenseExecutionResult | PumpControlOutcome> {
    let context = initial, anchor: WaterDispensePositionAnchor | null = null;
    for (;;) {
      this.ready(session); this.stage = context.transfer.stage;
      const step = await dropwiseDispenseStages[this.stage].run(context, { options: this.options, request: session.request, anchor, ...this.executors });
      if ("waiting" in step) {
        const next = this.read(context, session, 0, 0); this.continuation = session; this.deadline = step.deadline_at;
        return structuredClone({ status: Status.Waiting, task: next.task, deadline_at: step.deadline_at, remaining_ms: step.remaining_ms });
      }
      if (!step.done && !step.ok) return this.block(step.code);
      const controlledStage = this.stage === TransferStage.Valve || this.stage === TransferStage.Pump;
      const control = controlledStage && !step.done && step.settlement_receipt && afterPump
        ? await afterPump(context.task, step.settlement_receipt) : null;
      if (control !== null && typeof control !== "number") return control;
      const next = this.read(context, session, control ?? (step.done ? 0 : step.task_delta), step.done ? 0 : step.device_delta);
      if (step.done) {
        check(anchor !== null, Code.StateChanged); this.continuation = null;
        return structuredClone({ status: Status.Succeeded, task: next.completedTask(), position_anchor: anchor });
      }
      context = next; anchor = step.anchor;
    }
  }
  private block(code: DropwiseDispenseFailure): DropwiseDispenseExecutionResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
