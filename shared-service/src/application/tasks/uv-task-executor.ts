import type { CommitResult, Correlation, DurableReceipt, SendIntentPayload } from "../../../../contracts/src/journal.js";
import type { DeviceEvidence, DeviceFactRecorder, DevicePort, DeviceSendPolicy } from "../../ports/device.js";
import type { SimulationBusinessPort } from "../../ports/storage.js";
import type { ActionContext, ActionIdentity, SavedActionFact } from "../actions/action-command.js";
import { reserveUvTask } from "./uv-task-reserve.js";
import { settleUvTask } from "./uv-task-settle.js";
import { UvTransitionError } from "./uv-task-types.js";
import type { UvEffectTransition } from "./uv-task-types.js";

type ExecutionIdentity = NonNullable<ActionContext["execution_identity"]>;
export type UvExecutionRequest = Readonly<{
  task_id: string; identity: ActionIdentity<"UV">; execution_identity: ExecutionIdentity;
  reserve_commit_id: string; settle_commit_id: string; correlation: Correlation;
}>;
export type UvExecutionResult = Readonly<{ status: "succeeded"; receipt: DurableReceipt }>
  | Readonly<{ status: "rejected" | "blocked"; code: string }>;
export type UvTaskExecutorOptions = Readonly<{
  store: SimulationBusinessPort; device: DevicePort; recorder: DeviceFactRecorder;
  authorization: DeviceSendPolicy["authorization"]; service_instance_id: string; device_id: string;
  snapshot_refs: SendIntentPayload["snapshot_refs"]; now: () => number;
}>;

export class UvTaskExecutor {
  private readonly options: UvTaskExecutorOptions;
  private active = false;
  private blocked = false;

  constructor(options: UvTaskExecutorOptions) { this.options = { ...options }; }
  status() { return { active: this.active, blocked: this.blocked }; }

  async execute(input: UvExecutionRequest): Promise<UvExecutionResult> {
    if (this.blocked) return { status: "blocked", code: "EXECUTOR_BLOCKED" };
    if (this.active) return { status: "rejected", code: "EXECUTOR_BUSY" };
    const request = structuredClone(input);
    this.active = true;
    try { return await this.run(request); }
    finally { this.active = false; }
  }

  private async run(request: UvExecutionRequest): Promise<UvExecutionResult> {
    const gate = this.options.authorization();
    if (gate.mode !== "normal") return this.block("STORAGE_UNAVAILABLE");
    const initial = this.context(request);
    if (!initial) return { status: "rejected", code: "INVALID_STATE" };
    const generation = initial.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) {
      return { status: "rejected", code: "COMMUNICATION_GENERATION_CHANGED" };
    }
    let reserve: UvEffectTransition;
    try { reserve = reserveUvTask(initial, request.identity); }
    catch (error) {
      if (error instanceof UvTransitionError) return { status: "rejected", code: error.code };
      throw error;
    }
    const correlation: Correlation = { ...request.correlation, task_id: request.task_id,
      action_id: request.identity.action_id, unit_id: request.execution_identity.unit_id, operation_id: request.execution_identity.operation_id };
    const reserved = await this.commit(reserve, correlation, request.reserve_commit_id);
    if (!reserved || (reserved.status !== "durable" && reserved.status !== "already_committed")) return this.block("RESERVE_NOT_DURABLE");
    if (!this.current(gate.storage_epoch) || reserved.receipt.storage_epoch !== gate.storage_epoch) return this.block("STORAGE_EPOCH_CHANGED");
    const context = this.context(request), unit = context?.task.value.inflight_unit;
    if (!context || !unit || unit.kind !== "device" || unit.operation_id !== request.execution_identity.operation_id
      || unit.unit_id !== request.execution_identity.unit_id || unit.node_id !== request.identity.node_id
      || context.task.version !== reserve.changes[0].replacement.version
      || context.device.version !== reserve.changes[1].replacement.version
      || context.inventories[0]?.version !== reserve.changes[2].replacement.version
      || this.options.device.snapshot().communication_generation !== generation) return this.block("RESERVATION_INVALIDATED");
    const observations: DeviceEvidence[] = [];
    const unsubscribe = this.options.device.observe((evidence) => {
      if (evidence.operation_id === unit.operation_id && evidence.observation.kind === "terminal" && observations.length === 0) observations.push(evidence);
    });
    try {
      const ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command,
        correlation, resources: ["UV"], member_effects: unit.member_effects, snapshot_refs: this.options.snapshot_refs,
        reservation_commit_ids: [request.reserve_commit_id], target_operation_id: null });
      const registered = await ticket.registered;
      if (registered.status !== "registered" || registered.operation_id !== unit.operation_id
        || registered.communication_generation !== generation) return this.block("DEVICE_NOT_REGISTERED");
      const registration = await this.options.recorder.recordRegistered(registered, correlation);
      if (registration.status !== "durable" || registration.receipt.storage_epoch !== gate.storage_epoch
        || !this.current(gate.storage_epoch)) return this.block("REGISTRATION_NOT_DURABLE");
      const terminal = await ticket.terminal, evidence = observations[0];
      if (terminal.status !== "terminal" || !evidence || terminal.operation_id !== unit.operation_id
        || terminal.pico_request_id !== registered.pico_request_id || terminal.communication_generation !== generation) return this.block("DEVICE_TERMINAL_UNAVAILABLE");
      const saved = await this.options.recorder.recordObservation(evidence, correlation);
      if (saved.status !== "saved" || saved.receipt.storage_epoch !== gate.storage_epoch
        || !this.current(gate.storage_epoch)) return this.block("OBSERVATION_NOT_DURABLE");
      const current = this.context(request, [saved.fact]);
      if (!current || this.options.device.snapshot().communication_generation !== generation) return this.block("COMMUNICATION_GENERATION_CHANGED");
      let settle: UvEffectTransition;
      try {
        settle = settleUvTask(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
          service_instance_id: this.options.service_instance_id, communication_generation: registered.communication_generation,
          pico_request_id: registered.pico_request_id }, saved);
      } catch (error) {
        if (error instanceof UvTransitionError) return this.block(error.code);
        throw error;
      }
      const settled = await this.commit(settle, correlation, request.settle_commit_id);
      if (!settled || (settled.status !== "durable" && settled.status !== "already_committed")) return this.block("SETTLE_NOT_DURABLE");
      if (!this.current(gate.storage_epoch) || settled.receipt.storage_epoch !== gate.storage_epoch) return this.block("STORAGE_EPOCH_CHANGED");
      return { status: "succeeded", receipt: structuredClone(settled.receipt) };
    } finally { unsubscribe(); }
  }

  private context(request: UvExecutionRequest, facts: readonly SavedActionFact[] = []): ActionContext | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device) return null;
    const inventory = this.options.store.readInventory(task.value.snapshot.bindings.uv_pump);
    return inventory ? { task, device, inventories: [inventory], execution_identity: request.execution_identity,
      facts, now_ms: this.options.now() } : null;
  }
  private async commit(transition: UvEffectTransition, correlation: Correlation, commit_id: string): Promise<CommitResult | null> {
    try {
      return await this.options.store.commit({ event_type: "effect_committed", correlation, commit_id,
        changes: transition.changes, input_event_ids: transition.input_event_ids, settlement_keys: transition.settlement_keys,
        payload: { operation: "advance", phase: transition.phase, action_result: transition.action_result } });
    } catch { return null; }
  }
  private current(epoch: number): boolean {
    const gate = this.options.authorization();
    return gate.mode === "normal" && gate.storage_epoch === epoch;
  }
  private block(code: string): UvExecutionResult { this.blocked = true; return { status: "blocked", code }; }
}
