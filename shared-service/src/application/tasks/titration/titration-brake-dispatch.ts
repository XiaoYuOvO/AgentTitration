import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ObservationKind, WriteStatus } from "../../../../../contracts/src/journal.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { sameValue } from "../../../domain/collections.js";
import { DeviceTicketStatus } from "../../../ports/device.js";
import type { DeviceEvidence, Registered } from "../../../ports/device.js";
import type { TitrationSegmentExecutorOptions } from "./titration-segment-execution.js";

type Options = Pick<TitrationSegmentExecutorOptions, "device" | "recorder" | "snapshot_refs"> & Readonly<{ next_id: () => string }>;
type Request = Readonly<{ target: Registered; correlation: Correlation; storage_epoch: number; allowed: () => boolean }>;
type Control = Readonly<{ evidence: DeviceEvidence; correlation: Correlation }>;

async function dispatch(options: Options, request: Request): Promise<Control | undefined> {
  const { device, recorder, snapshot_refs, next_id } = options, { target } = request;
  if (!request.allowed() || device.snapshot().communication_generation !== target.communication_generation) return;
  const operation_id = next_id(), correlation = { ...request.correlation, operation_id };
  let evidence: DeviceEvidence | undefined;
  const unsubscribe = device.observe(value => {
    if (value.operation_id === operation_id && value.observation.kind === ObservationKind.Terminal) evidence ??= value;
  });
  try {
    const ticket = device.submit({ operation_id, unit_id: null, correlation, resources: [], member_effects: [], snapshot_refs,
      reservation_commit_ids: [], target_operation_id: target.operation_id,
      command: { operation: NativeOperation.Abort, params: { target_id: target.pico_request_id } } });
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered || registered.communication_generation !== target.communication_generation) return;
    const saved = await recorder.recordRegistered(registered, correlation), terminal = await ticket.terminal;
    if (saved.status !== WriteStatus.Durable || saved.receipt.storage_epoch !== request.storage_epoch
      || terminal.status !== DeviceTicketStatus.Terminal || terminal.operation_id !== operation_id
      || terminal.communication_generation !== registered.communication_generation || terminal.pico_request_id !== registered.pico_request_id) return;
    if (evidence?.observation.kind === ObservationKind.Terminal && sameValue(evidence.observation.result, terminal.result)) {
      return { evidence, correlation };
    }
  } finally { unsubscribe(); }
}

export function watchRegisteredTitrationBrake(options: Options, request: Request, signal: AbortSignal): () => Promise<Control | undefined> {
  let pending: Promise<Control | undefined> | undefined;
  const onBrake = () => { pending ??= dispatch(options, request).catch(() => undefined); };
  if (signal.aborted) onBrake();
  else signal.addEventListener("abort", onBrake, { once: true });
  return async () => {
    signal.removeEventListener("abort", onBrake);
    return pending;
  };
}
