import { StateCertainty, PhysicalUnknownReason } from "../../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState } from "../../../../contracts/src/simulation-device.js";

type KnownPosition = Extract<ResourcePhysicalState["position"], { knowledge: StateCertainty.Known }>;
type UnknownPosition = Extract<ResourcePhysicalState["position"], { knowledge: StateCertainty.Unknown }>;
type PhysicalEvidence = Pick<KnownPosition, "basis" | "evidence_ids" | "device_state_version">;
type KnownPhysical<T> = Omit<KnownPosition, "value"> & Readonly<{ value: T }>;
type UnknownPhysical<T> = Omit<UnknownPosition, "candidate"> & Readonly<{ candidate: (PhysicalEvidence & Readonly<{ value: T }>) | null }>;
export function recoverPhysical<T extends NonNullable<unknown>>(state: KnownPhysical<T> | UnknownPhysical<T>, device_state_version: number, event_id: string): UnknownPhysical<T> {
  const candidate = state.knowledge === StateCertainty.Known ? { value: state.value, basis: state.basis,
    evidence_ids: state.evidence_ids, device_state_version: state.device_state_version } : state.candidate;
  return { knowledge: StateCertainty.Unknown, value: null, basis: null,
    evidence_ids: [...new Set([...state.evidence_ids, event_id])], device_state_version, candidate,
    unknown_reason: state.knowledge === StateCertainty.Known ? PhysicalUnknownReason.RecoveryRequired : state.unknown_reason };
}
