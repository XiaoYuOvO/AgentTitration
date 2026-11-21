import { DropwiseStage } from "../../../../../contracts/src/action-progress.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { DropwiseInspectionError } from "../../actions/dropwise-inspection-context.js";
import { DropwiseIntakeError } from "./dropwise-intake-context.js";
import { DropwiseDriverContext, isDropwiseDriverStage } from "./dropwise-driver-context.js";
import { DropwiseDriverRuntime } from "./dropwise-driver-runtime.js";
import type { DropwiseDriverSession } from "./dropwise-driver-runtime.js";
import { dropwiseDriverStages } from "./dropwise-driver-stages.js";
import { DropwiseExecutionStatus as Status, DropwiseExecutionCode as Code, DropwiseExecutionError, requireDropwiseExecution as check } from "./dropwise-execution.js";
import type { DropwiseExecutionRequest, DropwiseExecutionResult, DropwiseExecutionFailure, DropwiseExecutorOptions } from "./dropwise-execution.js";

export class DropwiseDriver {
  private readonly runtime: DropwiseDriverRuntime;
  private active = false;
  private blocked: DropwiseExecutionFailure | null = null;
  private stage: DropwiseStage | null = null;
  private continuation: DropwiseDriverSession | null = null;
  private deadline: string | null = null;
  constructor(options: DropwiseExecutorOptions) { this.runtime = new DropwiseDriverRuntime(options); }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage, deadline_at: this.deadline }; }
  async execute(input: DropwiseExecutionRequest, wait_for_control?: (task: SimulationTaskEntity) => Promise<void>): Promise<DropwiseExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request, wait_for_control); }
    catch (error) { return this.block(error instanceof DropwiseExecutionError || error instanceof DropwiseIntakeError || error instanceof DropwiseInspectionError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: DropwiseExecutionRequest, wait_for_control?: (task: SimulationTaskEntity) => Promise<void>): Promise<DropwiseExecutionResult> {
    if (this.continuation !== null && (request.task_id !== this.continuation.request.task_id || !sameValue(request.identity, this.continuation.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (this.continuation !== null) this.runtime.ready(this.continuation);
    let context: DropwiseDriverContext;
    try { context = DropwiseDriverContext.initial(this.runtime.options, request, this.continuation?.definition); }
    catch (error) { if (error instanceof DropwiseExecutionError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
    const gate = this.runtime.options.authorization(), generation = context.device.value.communication_generation;
    check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
    const session = this.continuation ?? { request, definition: context.definition, epoch: gate.storage_epoch, generation };
    this.deadline = null; return this.run(context, { ...session, request, ...(wait_for_control ? { wait_for_control } : {}) });
  }
  private async run(initial: DropwiseDriverContext, session: DropwiseDriverSession): Promise<DropwiseExecutionResult> {
    let context = initial;
    for (;;) {
      this.runtime.ready(session); this.stage = context.stage;
      const step = await dropwiseDriverStages[this.stage].run(context, { runtime: this.runtime, session });
      if (step.continue) { context = step.context; continue; }
      const result = step.result;
      if (result.status === Status.Waiting) {
        const parent = result.task.value.progress; check(parent?.action === ActionType.Dropwise && !parent.completed);
        const stage = parent.stage; check(isDropwiseDriverStage(stage));
        this.continuation = session; this.deadline = result.deadline_at; this.stage = stage;
      }
      else if (result.status === Status.BoundaryPaused) this.continuation = session;
      else { this.continuation = null; if (result.status === Status.Succeeded) this.stage = DropwiseStage.Done; }
      return structuredClone(result);
    }
  }
  private block(code: DropwiseExecutionFailure): DropwiseExecutionResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
