import { TaskCommitOperation } from "../../../../contracts/src/task-commit.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { prepareUvFaultPause } from "./uv-fault-pause.js";
import { sameValue } from "../../domain/collections.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { SendAuthorizationMode, DeviceTicketStatus } from "../../ports/device.js";
import { WriteStatus, ObservationKind, SavedObservationStatus } from "../../../../contracts/src/journal.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { DeviceUnit } from "../../../../contracts/src/execution-unit.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
export enum UvExecutionStatus {
  Succeeded = "succeeded",
  Rejected = "rejected",
  Blocked = "blocked",
}
import type { CommitResult, Correlation, DurableReceipt, SendIntentPayload } from "../../../../contracts/src/journal.js";
import type { DeviceEvidence, DeviceFactRecorder, DevicePort, DeviceSendPolicy, DeviceTicket, Registered } from "../../ports/device.js";
import type { SimulationBusinessPort } from "../../ports/storage.js";
import type { SerialCoordinator } from "../../ports/admission.js";
import type { ActionContext, ActionIdentity, SavedActionFact } from "../actions/action-command.js";
import { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { reserveUvTask } from "./uv-task-reserve.js";
import { settleUvTask } from "./uv-task-settle.js";
import { UvTransitionError, UvTransitionErrorCode } from "./uv-task-types.js";
import type { UvEffectTransition } from "./uv-task-types.js";

type ExecutionIdentity = NonNullable<ActionContext["execution_identity"]>;
export type UvExecutionRequest = Readonly<{
  task_id: string; identity: ActionIdentity<ActionType.Uv>; execution_identity: ExecutionIdentity;
  reserve_commit_id: string; settle_commit_id: string; correlation: Correlation;
}>;
export enum UvExecutionCode {
  ExecutorBlocked = "EXECUTOR_BLOCKED",
  ExecutorBusy = "EXECUTOR_BUSY",
  InvalidState = "INVALID_STATE",
  CommunicationGenerationChanged = "COMMUNICATION_GENERATION_CHANGED",
  StorageUnavailable = "STORAGE_UNAVAILABLE",
  ReserveNotDurable = "RESERVE_NOT_DURABLE",
  StorageEpochChanged = "STORAGE_EPOCH_CHANGED",
  ReservationInvalidated = "RESERVATION_INVALIDATED",
  DeviceNotRegistered = "DEVICE_NOT_REGISTERED",
  RegistrationNotDurable = "REGISTRATION_NOT_DURABLE",
  DeviceTerminalUnavailable = "DEVICE_TERMINAL_UNAVAILABLE",
  ObservationNotDurable = "OBSERVATION_NOT_DURABLE",
  SettleNotDurable = "SETTLE_NOT_DURABLE",
  DeviceTerminalFailed = "DEVICE_TERMINAL_FAILED",
}
export type UvRejectionCode = UvExecutionCode.ExecutorBusy | UvExecutionCode.InvalidState
  | UvExecutionCode.CommunicationGenerationChanged | UvTransitionErrorCode;
export type UvBlockedCode = Exclude<UvExecutionCode, UvExecutionCode.ExecutorBusy | UvExecutionCode.InvalidState> | UvTransitionErrorCode;
export type UvExecutionFailureCode = UvRejectionCode | UvBlockedCode;
export type UvExecutionResult = Readonly<{ status: UvExecutionStatus.Succeeded; receipt: DurableReceipt }>
  | Readonly<{ status: UvExecutionStatus.Rejected; code: UvRejectionCode }>
  | Readonly<{ status: UvExecutionStatus.Blocked; code: UvBlockedCode }>;
export type UvTaskExecutorOptions = Readonly<{
  store: SimulationBusinessPort; serial?: SerialCoordinator; device: DevicePort; recorder: DeviceFactRecorder;
  authorization: DeviceSendPolicy["authorization"]; service_instance_id: string; device_id: string;
  snapshot_refs: SendIntentPayload["snapshot_refs"]; now: () => number;
}>;
type BlockedExecution = Extract<UvExecutionResult, { status: UvExecutionStatus.Blocked }>;
type FailedExecution = Exclude<UvExecutionResult, { status: UvExecutionStatus.Succeeded }>;
type PreparedExecution = Readonly<{
  request: UvExecutionRequest; epoch: number; generation: string; definition: ValidatedTaskDefinition;
  reserve: UvEffectTransition; correlation: Correlation;
}>;
type ReservedExecution = PreparedExecution & Readonly<{ unit: DeviceUnit }>;
type SavedObservation = Extract<Awaited<ReturnType<DeviceFactRecorder["recordObservation"]>>, { status: SavedObservationStatus.Saved }>;

function reservationVersionsMatch(context: ActionContext, reserve: UvEffectTransition): boolean {
  return context.task.version === reserve.changes[0].replacement.version
    && context.device.version === reserve.changes[1].replacement.version
    && context.inventories[0]?.version === reserve.changes[2].replacement.version;
}
export class UvTaskExecutor {
  private readonly options: UvTaskExecutorOptions;
  private active = false;
  private blocked = false;

  constructor(options: UvTaskExecutorOptions) { this.options = { ...options }; }
  status() { return { active: this.active, blocked: this.blocked }; }

  async execute(input: UvExecutionRequest): Promise<UvExecutionResult> {
    if (this.blocked) return { status: UvExecutionStatus.Blocked, code: UvExecutionCode.ExecutorBlocked };
    if (this.active) return { status: UvExecutionStatus.Rejected, code: UvExecutionCode.ExecutorBusy };
    const request = structuredClone(input);
    this.active = true;
    try { return await this.run(request); }
    finally { this.active = false; }
  }
  private prepareExecution(request: UvExecutionRequest): PreparedExecution | FailedExecution {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(UvExecutionCode.StorageUnavailable);
    const initial = this.context(request);
    if (!initial) return { status: UvExecutionStatus.Rejected, code: UvExecutionCode.InvalidState };
    const generation = initial.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) {
      return { status: UvExecutionStatus.Rejected, code: UvExecutionCode.CommunicationGenerationChanged };
    }
    const definition = ValidatedTaskDefinition.create(initial.task);
    if (definition === undefined) return { status: UvExecutionStatus.Rejected, code: UvExecutionCode.InvalidState };
    let reserve: UvEffectTransition;
    try { reserve = reserveUvTask(initial, request.identity, definition); }
    catch (error) {
      if (error instanceof UvTransitionError) return { status: UvExecutionStatus.Rejected, code: error.code };
      throw error;
    }
    const correlation: Correlation = { ...request.correlation, task_id: request.task_id,
      action_id: request.identity.action_id, unit_id: request.execution_identity.unit_id, operation_id: request.execution_identity.operation_id };
    return { request, epoch: gate.storage_epoch, generation, definition, reserve, correlation };
  }
  private currentReservation(stage: PreparedExecution): DeviceUnit | null {
    const { request, reserve, generation } = stage, context = this.context(request), unit = context?.task.value.inflight_unit;
    if (!context || !unit || unit.kind !== ExecutionUnitKind.Device || unit.operation_id !== request.execution_identity.operation_id
      || unit.unit_id !== request.execution_identity.unit_id || unit.node_id !== request.identity.node_id) return null;
    if (!reservationVersionsMatch(context, reserve) || this.options.device.snapshot().communication_generation !== generation) return null;
    return unit;
  }
  private durableCommit(stage: PreparedExecution, result: CommitResult | null,
    failure: UvExecutionCode.ReserveNotDurable | UvExecutionCode.SettleNotDurable): DurableReceipt | BlockedExecution {
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(failure);
    if (!this.current(stage.epoch) || result.receipt.storage_epoch !== stage.epoch) return this.block(UvExecutionCode.StorageEpochChanged);
    return result.receipt;
  }
  private acceptReservation(stage: PreparedExecution, result: CommitResult | null): ReservedExecution | BlockedExecution {
    const receipt = this.durableCommit(stage, result, UvExecutionCode.ReserveNotDurable);
    if ("status" in receipt) return receipt;
    const unit = this.currentReservation(stage);
    return unit ? { ...stage, unit } : this.block(UvExecutionCode.ReservationInvalidated);
  }
  private async registerTicket(stage: ReservedExecution, ticket: DeviceTicket): Promise<Registered | BlockedExecution> {
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered || registered.operation_id !== stage.unit.operation_id
      || registered.communication_generation !== stage.generation) return this.block(UvExecutionCode.DeviceNotRegistered);
    const registration = await this.options.recorder.recordRegistered(registered, stage.correlation);
    if (registration.status !== WriteStatus.Durable || registration.receipt.storage_epoch !== stage.epoch
      || !this.current(stage.epoch)) return this.block(UvExecutionCode.RegistrationNotDurable);
    return registered;
  }
  private async saveTerminal(stage: ReservedExecution, ticket: DeviceTicket, registered: Registered,
    observations: readonly DeviceEvidence[]): Promise<SavedObservation | BlockedExecution | null> {
    const terminal = await ticket.terminal, evidence = observations[0];
    if (terminal.status !== DeviceTicketStatus.Terminal || !evidence || terminal.operation_id !== stage.unit.operation_id
      || terminal.pico_request_id !== registered.pico_request_id || terminal.communication_generation !== stage.generation) return this.block(UvExecutionCode.DeviceTerminalUnavailable);
    const saved = await this.options.recorder.recordObservation(evidence, stage.correlation);
    return saved.status === SavedObservationStatus.Saved ? saved : null;
  }
  private settlement(stage: ReservedExecution, registered: Registered, saved: SavedObservation): UvEffectTransition | BlockedExecution {
    const current = this.context(stage.request, [saved.fact]);
    if (!current || this.options.device.snapshot().communication_generation !== stage.generation) return this.block(UvExecutionCode.CommunicationGenerationChanged);
    try {
      return settleUvTask(current, { unit_id: stage.unit.unit_id, operation_id: stage.unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: registered.communication_generation,
        pico_request_id: registered.pico_request_id }, saved, stage.definition);
    } catch (error) {
      if (error instanceof UvTransitionError) return this.block(error.code);
      throw error;
    }
  }
  private async dispatchAndSettle(stage: ReservedExecution, observations: readonly DeviceEvidence[]): Promise<UvExecutionResult> {
    const { unit, request, correlation } = stage;
    const ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command,
      correlation, resources: [DeviceResource.Uv], member_effects: unit.member_effects, snapshot_refs: this.options.snapshot_refs,
      reservation_commit_ids: [request.reserve_commit_id], target_operation_id: null });
    const registered = await this.registerTicket(stage, ticket);
    if (registered.status !== DeviceTicketStatus.Registered) return registered;
    const saved = await this.saveTerminal(stage, ticket, registered, observations);
    if (saved === null) return this.block(UvExecutionCode.ObservationNotDurable);
    if (saved.status === UvExecutionStatus.Blocked) return saved;
    if (saved.receipt.storage_epoch !== stage.epoch
      || !this.current(stage.epoch)) return this.block(UvExecutionCode.ObservationNotDurable);
    return this.serialized(async () => {
      const observation = saved.fact.observation;
      if (observation.kind === ObservationKind.Terminal && observation.result.result_code !== TerminalCode.Ok)
        return this.lockFault(stage, registered, saved);
      const settle = this.settlement(stage, registered, saved);
      if ("status" in settle) return settle;
      const committed = await this.commit(settle, correlation, request.settle_commit_id);
      const receipt = this.durableCommit(stage, committed, UvExecutionCode.SettleNotDurable);
      return "status" in receipt ? receipt : { status: UvExecutionStatus.Succeeded, receipt: structuredClone(receipt) };
    });
  }
  private async lockFault(stage: ReservedExecution, registered: Registered, saved: SavedObservation): Promise<BlockedExecution> {
    const { fact, receipt } = saved, { request } = stage;
    const task = this.options.store.readTask(request.task_id);
    if (!task || fact.event_id !== receipt.event_id || fact.originating_service_instance_id !== this.options.service_instance_id
      || fact.originating_communication_generation !== registered.communication_generation
      || fact.pico_request_id !== registered.pico_request_id) return this.block(UvExecutionCode.DeviceTerminalUnavailable);
    const draft = prepareUvFaultPause(task, fact, { commit_id: request.settle_commit_id,
      pause_id: task.value.pause?.pause_id ?? request.execution_identity.pause_id, now_ms: this.options.now() });
    if (!draft) return this.block(UvExecutionCode.DeviceTerminalUnavailable);
    try {
      const committed = await this.options.store.commit(draft);
      const durable = this.durableCommit(stage, committed, UvExecutionCode.SettleNotDurable);
      if ("status" in durable) return durable;
      const published = this.options.store.readTask(request.task_id);
      return this.block(sameValue(published, draft.changes[0].replacement) ? UvExecutionCode.DeviceTerminalFailed : UvExecutionCode.SettleNotDurable);
    } catch { return this.block(UvExecutionCode.SettleNotDurable); }
  }
  private async run(request: UvExecutionRequest): Promise<UvExecutionResult> {
    const prepared = this.prepareExecution(request);
    if ("status" in prepared) return prepared;
    const committed = await this.serialized(() => this.commit(prepared.reserve, prepared.correlation, request.reserve_commit_id));
    const stage = this.acceptReservation(prepared, committed);
    if ("status" in stage) return stage;
    const observations: DeviceEvidence[] = [];
    const unsubscribe = this.options.device.observe(evidence => {
      if (evidence.operation_id === stage.unit.operation_id && evidence.observation.kind === ObservationKind.Terminal && observations.length === 0) observations.push(evidence);
    });
    try { return await this.dispatchAndSettle(stage, observations); }
    finally { unsubscribe(); }
  }
  private context(request: UvExecutionRequest, facts: readonly SavedActionFact[] = []): ActionContext | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device) return null;
    const inventory = this.options.store.readInventory(task.value.snapshot.bindings.uv_pump);
    return inventory ? { task, device, inventories: [inventory], execution_identity: request.execution_identity,
      facts, now_ms: this.options.now() } : null;
  }
  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    return this.options.serial?.run(operation) ?? operation();
  }
  private async commit(transition: UvEffectTransition, correlation: Correlation, commit_id: string): Promise<CommitResult | null> {
    try {
      return await this.options.store.commit({ event_type: JournalEventType.EffectCommitted, correlation, commit_id,
        changes: transition.changes, input_event_ids: transition.input_event_ids, settlement_keys: transition.settlement_keys,
        payload: { operation: TaskCommitOperation.Advance, phase: transition.phase, action_result: transition.action_result } });
    } catch { return null; }
  }
  private current(epoch: number): boolean {
    const gate = this.options.authorization();
    return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private block(code: UvBlockedCode): BlockedExecution { this.blocked = true; return { status: UvExecutionStatus.Blocked, code }; }
}
