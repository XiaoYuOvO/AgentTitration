import type { DeviceListView } from "../../../contracts/src/service-requests.js";
import type { SimulationDevice } from "../../../contracts/src/simulation-device.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";

type Fact = SimulationDevice["resources"]["SYRINGE"]["stopped"];
type Observation = Pick<Fact, "knowledge" | "basis" | "unknown_reason" | "evidence_ids"> & { value: unknown };
type EvidenceQuery = { device_id: string; device_state_version: number; path: string; offset?: number; limit?: number };

function observed(fact: Observation) {
  return { value: fact.value, basis: fact.basis, knowledge: fact.knowledge, evidence_count: fact.evidence_ids.length,
    ...(fact.unknown_reason && { unknown_reason: fact.unknown_reason }) };
}

function summary({ locked, state }: DeviceListView["devices"][number]) {
  const { liquid_path, resources } = state;
  return { locked, state: {
    device_id: state.device_id, device_state_version: state.device_state_version, device_mode: state.device_mode,
    mock: state.mock, hardware_verified: state.hardware_verified, comm_state: state.comm_state, mode: state.mode,
    armed: observed(state.armed), unresolved_effect_count: state.unresolved_effects.length,
    resources: Object.fromEntries(Object.entries(resources).map(([name, r]) => [name, {
      stopped: observed(r.stopped), reference: observed(r.reference), position: observed(r.position), counter_source: r.counter_source,
    }])),
    liquid_path: { knowledge: liquid_path.knowledge, invalidated_by: liquid_path.invalidated_by, evidence_count: liquid_path.evidence_ids.length,
      syringe_contents: observed(liquid_path.syringe_contents), valve: { output_us: observed(liquid_path.valve.output_us) } },
  } };
}

export function deviceDiagnostics(data: DeviceListView, evidence?: EvidenceQuery) {
  if (!evidence) return { devices: data.devices.map(summary) };
  const state = data.devices.find(row => row.state.device_id === evidence.device_id.toLowerCase())?.state;
  if (!state) return { status: 404, error: { code: ApiErrorCode.NotFound, message: "当前实例中没有该设备。", details: null } };
  if (state.device_state_version !== evidence.device_state_version) {
    return { status: 409, error: { code: ApiErrorCode.PreconditionFailed, message: "设备状态已变化，请重新读取摘要。", details: { device_state_version: state.device_state_version } } };
  }
  let node: unknown = state;
  for (const key of evidence.path.split(".")) {
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, key)) {
      node = undefined;
      break;
    }
    node = Reflect.get(node, key);
  }
  const ids: unknown = evidence.path === "unresolved_effects" ? state.unresolved_effects
    : node && typeof node === "object" && "evidence_ids" in node ? node.evidence_ids : undefined;
  if (!Array.isArray(ids)) return { status: 400, error: { code: ApiErrorCode.InvalidRequest, message: "该路径没有证据列表。", details: null } };
  const start = evidence.offset ?? 0, end = start + (evidence.limit ?? 30);
  return { device_id: state.device_id, device_state_version: state.device_state_version, path: evidence.path,
    total: ids.length, evidence_ids: ids.slice(start, end), next_offset: end < ids.length ? end : null };
}
