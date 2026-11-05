import { ActionType } from "../../../../contracts/src/plan.js";
import type { Correlation } from "../../../../contracts/src/journal.js";
import { Uuid } from "../../../../contracts/src/common.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../contracts/src/journal.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../ports/device.js";
import type { DeviceEvidence } from "../../ports/device.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "./water-position-execution.js";
import type { WaterPositionBlockedCode, WaterPositionExecutionRequest, WaterPositionExecutionResult, WaterPositionExecutorOptions } from "./water-position-execution.js";
import { WaterPositionQueryContext } from "./water-position-query.js";
import { WaterPositionError } from "./water-position-transition.js";

export type WaterPositionQueryRequest = Pick<WaterPositionExecutionRequest, "task_id" | "expected_task_version" | "identity" | "correlation">
  & Readonly<{ unit_id: string; operation_id: string; commit_id: string; position_operation_id: string; position_commit_id: string }>;
type Failure = Exclude<WaterPositionExecutionResult, { status: Status.Succeeded }>;
type Saved = Extract<Awaited<ReturnType<WaterPositionExecutorOptions["recorder"]["recordObservation"]>>, { status: SavedObservationStatus.Saved }>;
type Stage = Readonly<{ request: WaterPositionQueryRequest; context: WaterPositionQueryContext; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
export class WaterPositionQueryExecutor {
  private readonly options: WaterPositionExecutorOptions;
  private active = false;
  private blocked: WaterPositionBlockedCode | null = null;
  constructor(options: WaterPositionExecutorOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: WaterPositionQueryRequest): Promise<WaterPositionExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { const stage = this.prepare(request); return "status" in stage ? stage : await this.run(stage); }
    catch (error) { return this.block(error instanceof WaterPositionError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private current(request: WaterPositionQueryRequest) {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now() } : null;
  }
  private prepare(request: WaterPositionQueryRequest): Stage | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const current = this.current(request), progress = current?.task.value.progress;
    if (!current || progress?.action !== ActionType.Water || current.task.value.task_version !== request.expected_task_version || progress?.action_id !== request.identity.action_id
      || progress.action_index !== request.identity.action_index || progress.transfer_progress?.node_id !== request.identity.node_id) return { status: Status.Rejected, code: Code.InvalidState };
    if (![request.unit_id, request.operation_id, request.commit_id, request.position_operation_id, request.position_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    const context = WaterPositionQueryContext.create(current), generation = current.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    return { request, context, generation, epoch: gate.storage_epoch };
  }
  private authorized(stage: Stage): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === stage.epoch;
  }
  private async run(stage: Stage): Promise<WaterPositionExecutionResult> {
    const observations: DeviceEvidence[] = [], { request, context } = stage;
    const correlation = { ...request.correlation, task_id: request.task_id, action_id: request.identity.action_id, unit_id: request.unit_id, operation_id: request.operation_id };
    const unsubscribe = this.options.device.observe(evidence => {
      if (evidence.operation_id === request.operation_id && (evidence.observation.kind === ObservationKind.Terminal || context.accepts(evidence.observation)) && observations.length < 2) observations.push(evidence);
    });
    try {
      const ticket = this.options.device.submit({ unit_id: request.unit_id, operation_id: request.operation_id, command: context.command, correlation,
        resources: [context.resource], member_effects: [], reservation_commit_ids: [request.position_commit_id], target_operation_id: null, snapshot_refs: this.options.snapshot_refs });
      const registered = await ticket.registered;
      let registrationDurable = false;
      if (registered.status === DeviceTicketStatus.Registered && registered.operation_id === request.operation_id && registered.communication_generation === stage.generation) {
        try { const saved = await this.options.recorder.recordRegistered(registered, correlation);
          registrationDurable = saved.status === WriteStatus.Durable && saved.receipt.storage_epoch === stage.epoch; } catch { registrationDurable = false; }
      }
      const terminal = await ticket.terminal, evidence = observations.find(item => item.observation.kind === ObservationKind.Terminal);
      const selected = observations.find(item => context.accepts(item.observation));
      const saved = await this.recordObservations(stage, observations, correlation);
      if (registered.status !== DeviceTicketStatus.Registered) return this.block(Code.DeviceNotRegistered);
      if (!registrationDurable) return this.block(Code.RegistrationNotDurable);
      if (terminal.status !== DeviceTicketStatus.Terminal || !evidence || terminal.operation_id !== request.operation_id
        || terminal.communication_generation !== stage.generation || terminal.pico_request_id !== registered.pico_request_id
        || evidence.observation.kind !== ObservationKind.Terminal || !sameValue(terminal.result, evidence.observation.result)) return this.block(Code.DeviceTerminalUnavailable);
      if (!saved || !selected || !context.matches(selected.observation, terminal.result)
        || saved.fact.operation_id !== request.operation_id || saved.fact.originating_service_instance_id !== this.options.service_instance_id) return this.block(Code.ObservationNotDurable);
      return await this.finish(stage, saved, correlation);
    } finally { unsubscribe(); }
  }
  private async recordObservations(stage: Stage, observations: readonly DeviceEvidence[], correlation: Correlation): Promise<Saved | null> {
    let saved: Saved | null = null, durable = true;
    for (const observation of observations) {
      const recorded = await this.options.recorder.recordObservation(observation, correlation);
      if (recorded.status !== SavedObservationStatus.Saved || recorded.receipt.storage_epoch !== stage.epoch) durable = false;
      else if (stage.context.accepts(observation.observation)) saved = recorded;
    }
    return durable ? saved : null;
  }
  private async finish(stage: Stage, saved: Saved, correlation: Correlation): Promise<WaterPositionExecutionResult> {
    if (!this.authorized(stage)) return this.block(Code.StorageEpochChanged);
    if (this.options.device.snapshot().communication_generation !== stage.generation) return this.block(Code.CommunicationGenerationChanged);
    const current = this.current(stage.request), before = stage.context.input;
    if (!current || !sameValue(current.task, before.task) || !sameValue(current.device, before.device)) return this.block(Code.ReservationInvalidated);
    const draft = WaterPositionQueryContext.create(current).prepare(saved, stage.request, correlation);
    const result = await this.options.store.commit(draft);
    if (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted) return this.block(Code.RefreshNotDurable);
    if (result.receipt.storage_epoch !== stage.epoch || !this.authorized(stage)) return this.block(Code.StorageEpochChanged);
    return { status: Status.Succeeded, receipt: structuredClone(result.receipt) };
  }
  private block(code: WaterPositionBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
