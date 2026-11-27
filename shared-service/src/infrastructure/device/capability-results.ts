import { NativeOperation, DeviceResource } from "../../../../contracts/src/device.js";
import { CapabilityUnit, type ResultHead } from "../../../../contracts/src/device-results.js";
import { ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { checkOrdinaryHead } from "./ordinary-results.js";
import { ResultDataError, type ResultFields } from "./result-fields.js";

export function decodeCapabilityResult(
  code: NonRejectedCode, head: ResultHead, fields: ResultFields,
): OperationResult<NativeOperation.Capabilities> {
  checkOrdinaryHead(NativeOperation.Capabilities, code, head);
  const flag = () => fields.enumeration(["0", "1"]) === "1";
  const nonnegative = () => fields.nullableInteger(0, Number.MAX_SAFE_INTEGER);
  const payload = {
    page: fields.integer(0, Number.MAX_SAFE_INTEGER),
    next_page: fields.integer(-1, Number.MAX_SAFE_INTEGER, true),
    resource: fields.enumeration([
      DeviceResource.Platform, DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack, DeviceResource.Valve,
      DeviceResource.ParMoveWater, DeviceResource.ParSyringeWater,
    ] as const),
    unit: fields.enumeration(Object.values(CapabilityUnit)),
    can_move: flag(), can_home: flag(), can_abort: flag(), can_halt: flag(),
    can_report_executed_steps: flag(), ref_required: flag(),
    min_position: fields.nullableInteger(-2_147_483_648, 2_147_483_647, true),
    max_position: fields.nullableInteger(-2_147_483_648, 2_147_483_647, true),
    max_delta: nonnegative(), min_speed: nonnegative(), max_speed: nonnegative(), verified: flag(),
  };
  if (fields.remaining) {
    if (!payload.can_home || !(payload.resource === DeviceResource.X || payload.resource === DeviceResource.Y || payload.resource === DeviceResource.Z))
      throw new ResultDataError();
    const search_steps = fields.integer(-2_147_483_647, 2_147_483_647, true);
    const park_steps = fields.integer(0, 2_147_483_647), margin_steps = fields.integer(0, 2_147_483_647);
    if (payload.min_position === null || payload.max_position === null || payload.max_position <= payload.min_position
      || (park_steps && (payload.resource !== DeviceResource.Z || search_steps > 0))
      || Math.abs(search_steps) !== payload.max_position - payload.min_position + park_steps + margin_steps) throw new ResultDataError();
    return { operation: NativeOperation.Capabilities, result_code: code, ...head, payload: { ...payload, home_search: { search_steps, park_steps, margin_steps } } };
  }
  return { operation: NativeOperation.Capabilities, result_code: code, ...head, payload };
}

export class CapabilityResultHandler extends ResultHandler<NativeOperation.Capabilities> {
  override readonly operation = NativeOperation.Capabilities;
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Capabilities> {
    return decodeCapabilityResult(code, head, fields);
  }
}
