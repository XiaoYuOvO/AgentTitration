import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ObservationKind } from "../../../../../contracts/src/journal.js";
import type { Correlation, SendIntentPayload } from "../../../../../contracts/src/journal.js";
import { DeviceTicketStatus } from "../../../ports/device.js";
import type { DeviceEvidence, DeviceFactRecorder, DevicePort, DeviceTicket } from "../../../ports/device.js";

type StopOptions = Readonly<{ device: DevicePort; recorder: DeviceFactRecorder; snapshot_refs: SendIntentPayload["snapshot_refs"]; next_id: () => string }>;

type Motion = Readonly<{ ticket: DeviceTicket; generation: string; correlation: Correlation; hasTerminal: () => boolean }>;

async function stopMotion(options: StopOptions, motion: Motion): Promise<void> {
  const { device, recorder } = options;
  const target = await motion.ticket.registered;
  if (motion.hasTerminal() || target.status !== DeviceTicketStatus.Registered || target.operation_id !== motion.ticket.operation_id
    || target.communication_generation !== motion.generation || device.snapshot().communication_generation !== motion.generation) return;
  const operation_id = options.next_id();
  const correlation = { ...motion.correlation, operation_id };
  let evidence: DeviceEvidence | undefined;
  const unsubscribe = device.observe(value => {
    if (value.operation_id === operation_id && value.observation.kind === ObservationKind.Terminal) evidence ??= value;
  });
  try {
    const ticket = device.submit({ operation_id, unit_id: null, correlation, resources: [], member_effects: [],
      snapshot_refs: options.snapshot_refs, reservation_commit_ids: [], target_operation_id: target.operation_id,
      command: { operation: NativeOperation.Halt, params: { target_id: target.pico_request_id, state_version: 0 } } });
    const registered = await ticket.registered;
    if (registered.status === DeviceTicketStatus.Registered) await recorder.recordRegistered(registered, correlation);
    await ticket.terminal;
    if (evidence) await recorder.recordObservation(evidence, correlation);
  } finally { unsubscribe(); }
}

export function watchTitrationVisionLoss(options: StopOptions, motion: Motion, loss: AbortSignal): () => Promise<void> {
  let halt: Promise<void> | undefined;
  const onLoss = () => { halt ??= stopMotion(options, motion).catch(() => undefined); };
  if (loss.aborted) onLoss();
  else loss.addEventListener("abort", onLoss, { once: true });
  return async () => {
    loss.removeEventListener("abort", onLoss);
    await halt;
  };
}
