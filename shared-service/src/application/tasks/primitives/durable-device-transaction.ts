import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, Correlation, DurableReceipt, SavedDeviceObservationResult } from "../../../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { DeviceTicketStatus } from "../../../ports/device.js";
import type { DeviceEvidence, DeviceFactRecorder, DevicePort, DeviceTicket, Registered } from "../../../ports/device.js";

import type { UvExecutionCode } from "../actions/uv-task-executor.js";
import type { StartupArmExecutionCode } from "../actions/startup-arm-execution.js";
import type { WaterPumpExecutionCode } from "./water-pump-execution.js";
import type { WaterPositionExecutionCode } from "./water-position-execution.js";
import type { WaterValveExecutionCode } from "./water-valve-execution.js";

type ExecutionCode = UvExecutionCode | StartupArmExecutionCode | WaterPumpExecutionCode | WaterPositionExecutionCode | WaterValveExecutionCode;
type Result = Readonly<{ status: unknown }>;
type UnitIdentity = Readonly<{ operation_id: string; unit_id: string; kind: ExecutionUnitKind.Device | ExecutionUnitKind.Parallel }>;
type Saved = Extract<SavedDeviceObservationResult, { status: SavedObservationStatus.Saved }>;
type EffectIdentity = Readonly<{ operation_id: string; generation: string; epoch: number; correlation: Correlation }>;

export function currentReservedTask(task: SimulationTaskEntity, version: number, unit: UnitIdentity): boolean {
  const current = task.value.inflight_unit;
  return task.version === version && (current?.kind === ExecutionUnitKind.Device || current?.kind === ExecutionUnitKind.Parallel) && current.kind === unit.kind && current.unit_id === unit.unit_id
    && current.operation_id === unit.operation_id;
}

export class TerminalObservations {
  readonly values: DeviceEvidence[] = [];
  constructor(private readonly operation_id: string) {}
  capture(evidence: DeviceEvidence): void {
    if (this.values.length === 0 && evidence.operation_id === this.operation_id && evidence.observation.kind === ObservationKind.Terminal)
      this.values.push(immutableCopy(evidence));
  }
}

export function resolveDurableReceipt<F>(result: CommitResult | null, epoch: number, current: (epoch: number) => boolean,
  unavailable: () => F, changed: () => F): DurableReceipt | F {
  if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return unavailable();
  return result.receipt.storage_epoch === epoch && current(epoch) ? result.receipt : changed();
}

export async function executeDurableTransaction<R extends Result, O extends { capture(value: DeviceEvidence): void }>(
  device: DevicePort, reserve: () => Promise<DurableReceipt | R>, confirm: (receipt: DurableReceipt) => R | Promise<R> | null,
  observations: O, dispatch: (observations: O, receipt: DurableReceipt) => Promise<R>): Promise<R> {
  const receipt = await reserve();
  if ("status" in receipt) return receipt;
  const stopped = confirm(receipt);
  if (stopped !== null) return stopped;
  const unsubscribe = device.observe(value => observations.capture(value));
  try { return await dispatch(observations, receipt); } finally { unsubscribe(); }
}

export async function awaitAndRecordRegistration(ticket: DeviceTicket, identity: EffectIdentity, recorder: DeviceFactRecorder,
  current: (epoch: number) => boolean): Promise<Readonly<{ registered: Registered; durable: boolean }> | null> {
  const registered = await ticket.registered;
  if (registered.status !== DeviceTicketStatus.Registered || registered.operation_id !== identity.operation_id
    || registered.communication_generation !== identity.generation) return null;
  const result = await recorder.recordRegistered(registered, identity.correlation);
  return { registered, durable: result.status === WriteStatus.Durable && result.receipt.storage_epoch === identity.epoch && current(identity.epoch) };
}

type FailureCodes<C> = Readonly<{ DeviceNotRegistered: C; RegistrationNotDurable: C; DeviceTerminalUnavailable: C; ObservationNotDurable: C }>;
export async function settleTerminalTicket<R, C extends ExecutionCode>(ticket: DeviceTicket, identity: EffectIdentity, observations: readonly DeviceEvidence[],
  recorder: DeviceFactRecorder, current: (epoch: number) => boolean, codes: FailureCodes<C>, block: (code: C) => R,
  settle: (registered: Registered, saved: Saved) => Promise<R>): Promise<R> {
  const registration = await awaitAndRecordRegistration(ticket, identity, recorder, current);
  const terminal = await ticket.terminal, evidence = observations[0];
  const saved = evidence && await recorder.recordObservation(evidence, identity.correlation);
  if (!registration) return block(codes.DeviceNotRegistered);
  if (!registration.durable) return block(codes.RegistrationNotDurable);
  if (terminal.status !== DeviceTicketStatus.Terminal || terminal.operation_id !== identity.operation_id
    || terminal.pico_request_id !== registration.registered.pico_request_id || terminal.communication_generation !== identity.generation
    || evidence?.observation.kind !== ObservationKind.Terminal || !sameValue(terminal.result, evidence.observation.result))
    return block(codes.DeviceTerminalUnavailable);
  if (saved?.status !== SavedObservationStatus.Saved || saved.receipt.storage_epoch !== identity.epoch || !current(identity.epoch))
    return block(codes.ObservationNotDurable);
  return settle(registration.registered, saved);
}
