import { OperationPhase } from "../../../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../../../contracts/src/device.js";
import { ObservationKind, SavedObservationStatus } from "../../../../../contracts/src/journal.js";
import type { Correlation, SavedDeviceObservationResult } from "../../../../../contracts/src/journal.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { DeviceTicketStatus } from "../../../ports/device.js";
import type { DeviceEvidence, DeviceTerminal, DeviceFactRecorder, Registered } from "../../../ports/device.js";
import type { CleanParallelFacts } from "./clean-parallel-support.js";

type Saved = Extract<SavedDeviceObservationResult, { status: SavedObservationStatus.Saved }> | null;
type SavedTriple = readonly [Saved, Saved, Saved];
function member(evidence: DeviceEvidence, index: 0 | 1): boolean {
  const value = evidence.observation;
  return value.kind === ObservationKind.Member && value.member.index === index
    && value.member.phase === OperationPhase.Terminal && value.member.operation === NativeOperation.PumpMove;
}
const selectors = [(value: DeviceEvidence) => member(value, 0), (value: DeviceEvidence) => member(value, 1),
  (value: DeviceEvidence) => value.observation.kind === ObservationKind.Terminal && value.observation.result.operation === NativeOperation.Parallel] as const;
function durable(value: Saved, epoch: number): value is Extract<SavedDeviceObservationResult, { status: SavedObservationStatus.Saved }> {
  return value?.status === SavedObservationStatus.Saved && value.receipt.storage_epoch === epoch;
}
export class CleanParallelObservations {
  private readonly values: [DeviceEvidence | null, DeviceEvidence | null, DeviceEvidence | null] = [null, null, null];
  constructor(private readonly operation_id: string) {}
  capture(evidence: DeviceEvidence): void {
    if (evidence.operation_id !== this.operation_id) return;
    for (const index of [0, 1, 2] as const) {
      if (this.values[index] === null && selectors[index](evidence)) this.values[index] = immutableCopy(evidence);
    }
  }
  private async saveOne(value: DeviceEvidence | null, recorder: DeviceFactRecorder, correlation: Correlation): Promise<Saved> {
    if (value === null) return null;
    try { const result = await recorder.recordObservation(value, correlation); return result.status === SavedObservationStatus.Saved ? result : null; } catch { return null; }
  }
  async save(recorder: DeviceFactRecorder, correlation: Correlation): Promise<SavedTriple> {
    return [await this.saveOne(this.values[0], recorder, correlation), await this.saveOne(this.values[1], recorder, correlation),
      await this.saveOne(this.values[2], recorder, correlation)];
  }
  matches(terminal: DeviceTerminal, registered: Registered, generation: string): boolean {
    const [first, second, group] = this.values;
    if (!first || !second || !group || group.observation.kind !== ObservationKind.Terminal || terminal.status !== DeviceTicketStatus.Terminal) return false;
    return terminal.operation_id === this.operation_id && terminal.communication_generation === generation && terminal.pico_request_id === registered.pico_request_id
      && sameValue(terminal.result, group.observation.result) && [first, second, group].every(value => value.communication_generation === generation
        && value.originating_communication_generation === generation && value.pico_request_id === registered.pico_request_id);
  }
  facts(saved: SavedTriple, epoch: number): CleanParallelFacts | null {
    const [first, second, group] = saved;
    return durable(first, epoch) && durable(second, epoch) && durable(group, epoch) ? { members: [first, second], group } : null;
  }
}
