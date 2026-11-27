import { randomUUID } from "node:crypto";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import type { NativeCommandDescription } from "../../../../contracts/src/device.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../../contracts/src/device-results.js";
import { DeviceStateEvidenceSchema, DeviceStateOperation } from "../../../../contracts/src/device-state-commit.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../contracts/src/journal.js";
import type { Correlation, SendIntentPayload } from "../../../../contracts/src/journal.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { prepareDeviceStateOperation } from "../../application/device/prepare-device-state-operation.js";
import { DeviceTicketStatus } from "../../ports/device.js";
import type { DeviceEvidence, DevicePort, TransportUncertainty } from "../../ports/device.js";
import { JournalDevicePolicy } from "../device/journal-device-policy.js";
import type { SavedObservationResult } from "../device/journal-device-policy.js";
import type { AuthoritativeJournalStore } from "../persistence/journal-writer.js";
import { RuntimeFailureCode } from "../../../../contracts/src/runtime-failures.js";
import { technicalFailureCode } from "../../domain/runtime-failures.js";

export enum RuntimeDeviceCode {
  SynchronizationFailed = "synchronization_failed",
  RegistrationUnavailable = "registration_unavailable",
  RegistrationNotDurable = "registration_not_durable",
  TerminalUnavailable = "terminal_unavailable",
  CommandFailed = "command_failed",
  ObservationNotDurable = "observation_not_durable",
  StateEvidenceUnavailable = "state_evidence_unavailable",
  StateNotDurable = "state_not_durable",
  DeviceNotReady = "device_not_ready",
}
export class RuntimeDeviceError extends Error {
  constructor(readonly code: RuntimeDeviceCode, message: string = code) { super(message); this.name = "RuntimeDeviceError"; }
}
export class RuntimeDeviceNotSubmitted extends RuntimeDeviceError {}
export class RuntimeDeviceReceiptError extends RuntimeDeviceError {
  readonly receiptCode: RuntimeFailureCode;
  constructor(code: RuntimeDeviceCode, receipt: Pick<TransportUncertainty, "code" | "pico_request_id">) {
    const cause = technicalFailureCode(receipt);
    super(code, `Pico #${receipt.pico_request_id ?? "?"} · ${code} · ${cause}`);
    this.receiptCode = cause;
  }
}
export class RuntimeDeviceTerminalError extends RuntimeDeviceError {
  constructor(readonly result: NativeResult) {
    super(RuntimeDeviceCode.CommandFailed, `${result.operation} ${result.result_code} · ${result.reason}`);
    this.name = "RuntimeDeviceTerminalError";
  }
}
export function requireRuntimeDevice(condition: boolean, code: RuntimeDeviceCode): asserts condition {
  if (!condition) throw new RuntimeDeviceError(code);
}
const validateEvidence = createValidator(DeviceStateEvidenceSchema);
type Saved = Extract<SavedObservationResult, { status: SavedObservationStatus.Saved }>;
export type RuntimeDeviceCommandsOptions = Readonly<{ device: DevicePort; policy: JournalDevicePolicy; writer: AuthoritativeJournalStore;
  device_id: string; snapshot_refs: SendIntentPayload["snapshot_refs"] }>;
export class RuntimeDeviceCommands {
  private readonly options: RuntimeDeviceCommandsOptions;
  constructor(options: RuntimeDeviceCommandsOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  async execute(command: NativeCommandDescription, project = false, operation = DeviceStateOperation.Observe, trace?: Correlation,
    inspect?: (saved: Saved) => void, profileHash?: string): Promise<NativeResult> {
    const operation_id = randomUUID(), correlation = { purpose: ClientPurpose.Management, ...trace, operation_id }, observations: DeviceEvidence[] = [];
    const { device, policy } = this.options;
    const unsubscribe = device.observe(evidence => { if (evidence.operation_id === operation_id) observations.push(evidence); });
    try {
      const ticket = device.submit({ operation_id, unit_id: null, command, correlation, resources: [], member_effects: [],
        reservation_commit_ids: [], target_operation_id: null, snapshot_refs: profileHash ? { ...this.options.snapshot_refs, config_hash: profileHash } : this.options.snapshot_refs });
      const registered = await ticket.registered;
      if (registered.status === DeviceTicketStatus.NotSubmitted) throw new RuntimeDeviceNotSubmitted(RuntimeDeviceCode.RegistrationUnavailable, registered.code);
      if (registered.status !== DeviceTicketStatus.Registered) throw new RuntimeDeviceReceiptError(RuntimeDeviceCode.RegistrationUnavailable, registered);
      requireRuntimeDevice((await policy.recordRegistered(registered, correlation)).status === WriteStatus.Durable, RuntimeDeviceCode.RegistrationNotDurable);
      const terminal = await ticket.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal) throw new RuntimeDeviceReceiptError(RuntimeDeviceCode.TerminalUnavailable, terminal);
      let applied = false;
      for (const observation of observations) {
        const saved = await policy.recordObservation(observation, correlation);
        requireRuntimeDevice(saved.status === SavedObservationStatus.Saved, RuntimeDeviceCode.ObservationNotDurable);
        inspect?.(saved);
        if (project) applied = (await this.publish(saved, operation)) || applied;
      }
      if (terminal.result.result_code !== TerminalCode.Ok) throw new RuntimeDeviceTerminalError(terminal.result);
      requireRuntimeDevice(!project || applied, RuntimeDeviceCode.StateEvidenceUnavailable);
      return terminal.result;
    } finally { unsubscribe(); }
  }
  private async publish(saved: Saved, operation: DeviceStateOperation): Promise<boolean> {
    const { kind } = saved.fact.observation;
    if (kind !== ObservationKind.Terminal && kind !== ObservationKind.SystemState && kind !== ObservationKind.ResourceState) return false;
    const { event_id, ...fact } = saved.fact, evidence = validateEvidence({ event_id, fact });
    if (!evidence.valid) return false;
    const { writer, device_id } = this.options;
    const draft = prepareDeviceStateOperation(operation, { device: writer.peekDevice(device_id)!, evidence: evidence.value, commit_id: randomUUID() });
    requireRuntimeDevice((await writer.commit(draft)).status === WriteStatus.Durable, RuntimeDeviceCode.StateNotDurable);
    return true;
  }
}
