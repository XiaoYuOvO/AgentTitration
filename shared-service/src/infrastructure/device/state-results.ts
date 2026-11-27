import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { StateResource } from "../../../../contracts/src/device.js";
import { CommunicationState, MotionMode, ReferenceKind, ResultPresence } from "../../../../contracts/src/device-results.js";
import type { PlatformState, ResourceState, ResultHead, SystemState } from "../../../../contracts/src/device-results.js";
import { checkResultHead } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

type PhysicalResource = Exclude<StateResource, DeviceResource.System | DeviceResource.Platform>;
type StatePayloadMap = { readonly [R in PhysicalResource]: ResourceState } & {
  readonly [DeviceResource.System]: SystemState; readonly [DeviceResource.Platform]: PlatformState;
};
abstract class StatePayloadHandler<R extends StateResource> {
  abstract readonly resource: R;
  abstract decode(fields: ResultFields): StatePayloadMap[R];
}
const version = (fields: ResultFields) => fields.integer(1, 2_147_483_647);
const identifier = (fields: ResultFields) => fields.integer(0, 2_147_483_647);
const steps = (fields: ResultFields) => fields.nullableInteger(-2_147_483_648, 2_147_483_647, true);
const flag = (fields: ResultFields) => fields.enumeration(["0", "1"]) === "1";
const reference = (fields: ResultFields) => fields.enumeration(Object.values(ReferenceKind));

class SystemStateHandler extends StatePayloadHandler<DeviceResource.System> {
  override readonly resource = DeviceResource.System;
  override decode(fields: ResultFields): SystemState {
    const payload = { state_version: version(fields), mode: fields.enumeration(Object.values(MotionMode)), armed: flag(fields),
      comm_state: fields.enumeration(Object.values(CommunicationState)), last_received_id: identifier(fields), active_id: identifier(fields),
      active_operation: fields.enumeration([NativeOperation.Home, NativeOperation.MoveXy, NativeOperation.MoveZ, NativeOperation.PumpMove,
        NativeOperation.CameraMove, NativeOperation.RackMove, NativeOperation.Valve, NativeOperation.Parallel, ResultPresence.None]),
      active_count: fields.integer(0, Number.MAX_SAFE_INTEGER), last_terminal_id: identifier(fields), active_control_id: identifier(fields),
      active_control_operation: fields.enumeration([NativeOperation.Abort, NativeOperation.Halt, ResultPresence.None]),
      heartbeat_remaining_ms: fields.integer(0, Number.MAX_SAFE_INTEGER), fault_code: fields.reason() };
    if (payload.active_id === 0) {
      if (payload.active_operation !== ResultPresence.None || payload.active_count !== 0) throw new ResultDataError();
    } else if (payload.active_operation === ResultPresence.None || payload.active_count === 0) throw new ResultDataError();
    if ((payload.active_control_id === 0) !== (payload.active_control_operation === ResultPresence.None)) throw new ResultDataError();
    return payload;
  }
}
class PlatformStateHandler extends StatePayloadHandler<DeviceResource.Platform> {
  override readonly resource = DeviceResource.Platform;
  override decode(fields: ResultFields): PlatformState {
    return { state_version: version(fields), platform_version: version(fields), x_ref: reference(fields), x_est: steps(fields),
      y_ref: reference(fields), y_est: steps(fields), z_ref: reference(fields), z_est: steps(fields), z_safe: flag(fields),
      ...(fields.remaining && { z_stopped: flag(fields) }) };
  }
}
abstract class ResourceStateHandler<R extends PhysicalResource> extends StatePayloadHandler<R> {
  override decode(fields: ResultFields): StatePayloadMap[R] {
    return { state_version: version(fields), resource_version: version(fields), ref_kind: reference(fields), estimated_steps: steps(fields),
      board_steps: steps(fields), board_source: fields.counterSource(), output_us: fields.nullableInteger(0, Number.MAX_SAFE_INTEGER),
      busy: flag(fields), age_ms: fields.integer(0, Number.MAX_SAFE_INTEGER), fault_code: fields.reason() };
  }
}
class XStateHandler extends ResourceStateHandler<DeviceResource.X> { override readonly resource = DeviceResource.X; }
class YStateHandler extends ResourceStateHandler<DeviceResource.Y> { override readonly resource = DeviceResource.Y; }
class ZStateHandler extends ResourceStateHandler<DeviceResource.Z> { override readonly resource = DeviceResource.Z; }
class SyringeStateHandler extends ResourceStateHandler<DeviceResource.Syringe> { override readonly resource = DeviceResource.Syringe; }
class WaterStateHandler extends ResourceStateHandler<DeviceResource.Water> { override readonly resource = DeviceResource.Water; }
class UvStateHandler extends ResourceStateHandler<DeviceResource.Uv> { override readonly resource = DeviceResource.Uv; }
class CameraStateHandler extends ResourceStateHandler<DeviceResource.Camera> { override readonly resource = DeviceResource.Camera; }
class RackStateHandler extends ResourceStateHandler<DeviceResource.Rack> { override readonly resource = DeviceResource.Rack; }
class ValveStateHandler extends ResourceStateHandler<DeviceResource.Valve> { override readonly resource = DeviceResource.Valve; }
const stateHandlers = Object.freeze({
  [DeviceResource.System]: new SystemStateHandler(), [DeviceResource.Platform]: new PlatformStateHandler(),
  [DeviceResource.X]: new XStateHandler(), [DeviceResource.Y]: new YStateHandler(), [DeviceResource.Z]: new ZStateHandler(),
  [DeviceResource.Syringe]: new SyringeStateHandler(), [DeviceResource.Water]: new WaterStateHandler(), [DeviceResource.Uv]: new UvStateHandler(),
  [DeviceResource.Camera]: new CameraStateHandler(), [DeviceResource.Rack]: new RackStateHandler(), [DeviceResource.Valve]: new ValveStateHandler(),
} satisfies { readonly [R in StateResource]: StatePayloadHandler<R> });

export function decodeStateResult(
  resource: StateResource, code: NonRejectedCode, head: ResultHead, fields: ResultFields,
): OperationResult<NativeOperation.State> {
  checkResultHead(NativeOperation.State, code, head);
  return { operation: NativeOperation.State, result_code: code, ...head, payload: stateHandlers[resource].decode(fields) };
}
