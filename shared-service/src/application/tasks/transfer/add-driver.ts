import { AddStage } from "../../../../../contracts/src/action-progress.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { AddInspectionError } from "../../actions/add-inspection-context.js";
import { AddIntakeError } from "./add-intake-context.js";
import { AddDriverContext } from "./add-driver-context.js";
import { AddDriverRuntime } from "./add-driver-runtime.js";
import type { AddDriverSession } from "./add-driver-runtime.js";
import { addDriverStages } from "./add-driver-stages.js";
import type { AddDriverStep } from "./add-driver-stages.js";
import { AddExecutionStatus as Status, AddExecutionCode as Code, AddExecutionError, requireAddExecution as check } from "./add-execution.js";
import type { AddExecutionRequest, AddExecutionResult, AddExecutionFailure, AddExecutorOptions } from "./add-execution.js";

export class AddDriver {
  private readonly runtime: AddDriverRuntime;
  private active = false;
  private blocked: AddExecutionFailure | null = null;
  private stage: AddStage | null = null;
  private continuation: AddDriverSession | null = null;
  private deadline: string | null = null;
  constructor(options: AddExecutorOptions) { this.runtime = new AddDriverRuntime(options); }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage, deadline_at: this.deadline }; }
  async execute(input: AddExecutionRequest, wait_for_control?: (task: SimulationTaskEntity) => Promise<void>): Promise<AddExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.start(request, wait_for_control); }
    catch (error) { return this.block(error instanceof AddExecutionError || error instanceof AddIntakeError || error instanceof AddInspectionError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async start(request: AddExecutionRequest, wait_for_control?: (task: SimulationTaskEntity) => Promise<void>): Promise<AddExecutionResult> {
    if (this.continuation !== null && (request.task_id !== this.continuation.request.task_id || !sameValue(request.identity, this.continuation.request.identity))) return { status: Status.Rejected, code: Code.InvalidState };
    if (this.continuation !== null) this.runtime.ready(this.continuation);
    let context: AddDriverContext;
    try { context = AddDriverContext.initial(this.runtime.options, request, this.continuation?.definition); }
    catch (error) { if (error instanceof AddExecutionError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
    const gate = this.runtime.options.authorization(), generation = context.device.value.communication_generation;
    check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
    const session = this.continuation ?? { request, definition: context.definition, epoch: gate.storage_epoch, generation };
    this.deadline = null; return this.run(context, { ...session, request, ...(wait_for_control ? { wait_for_control } : {}) });
  }
  private async run(initial: AddDriverContext, session: AddDriverSession): Promise<AddExecutionResult> {
    let context = initial;
    for (;;) {
      this.runtime.ready(session); this.stage = context.stage;
      const step: AddDriverStep = await addDriverStages[this.stage].run(context, { runtime: this.runtime, session });
      if (step.continue) { context = step.context; continue; }
      const result = step.result;
      if (result.status === Status.Waiting) { this.continuation = session; this.deadline = result.deadline_at; }
      else if (result.status === Status.BoundaryPaused) this.continuation = session;
      else { this.continuation = null; if (result.status === Status.Succeeded) this.stage = AddStage.Done; }
      return structuredClone(result);
    }
  }
  private block(code: AddExecutionFailure): AddExecutionResult { this.blocked = code; this.deadline = null; return { status: Status.Blocked, code }; }
}
