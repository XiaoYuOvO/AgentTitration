import { Board, NativeOperation } from "../../../../contracts/src/device.js";
import { EnableStatus, MotionMode, ProbeRunState, ReferenceKind } from "../../../../contracts/src/device-results.js";
import type { NativeResultPayloadMap, ResultHead } from "../../../../contracts/src/device-results.js";
import { checkResultHead, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

const MIN_STEPS = -2_147_483_648;
const MAX_STEPS = 2_147_483_647;
export type ManagementResultOperation = NativeOperation.Arm | NativeOperation.Disarm | NativeOperation.Recover
  | NativeOperation.Reference | NativeOperation.Enable | NativeOperation.Probe;

abstract class ManagementResultHandler<O extends ManagementResultOperation> extends ResultHandler<O> {
  protected abstract readPayload(fields: ResultFields): NativeResultPayloadMap[O];
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<O> {
    checkResultHead(this.operation, code, head);
    return { operation: this.operation, result_code: code, ...head, payload: this.readPayload(fields) };
  }
}
abstract class ModeResultHandler<O extends NativeOperation.Arm | NativeOperation.Disarm | NativeOperation.Recover> extends ManagementResultHandler<O> {
  protected override readPayload(fields: ResultFields): NativeResultPayloadMap[O] {
    return { state_version: fields.integer(1, MAX_STEPS), mode: fields.enumeration(Object.values(MotionMode)) };
  }
}
class ArmResultHandler extends ModeResultHandler<NativeOperation.Arm> { override readonly operation = NativeOperation.Arm; }
class DisarmResultHandler extends ModeResultHandler<NativeOperation.Disarm> { override readonly operation = NativeOperation.Disarm; }
class RecoverResultHandler extends ModeResultHandler<NativeOperation.Recover> { override readonly operation = NativeOperation.Recover; }
class ReferenceResultHandler extends ManagementResultHandler<NativeOperation.Reference> {
  override readonly operation = NativeOperation.Reference;
  protected override readPayload(fields: ResultFields): NativeResultPayloadMap[NativeOperation.Reference] {
    return { resource_version: fields.integer(1, MAX_STEPS), ref_kind: fields.enumeration(Object.values(ReferenceKind)),
      reference_steps: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true) };
  }
}
class EnableResultHandler extends ManagementResultHandler<NativeOperation.Enable> {
  override readonly operation = NativeOperation.Enable;
  protected override readPayload(fields: ResultFields): NativeResultPayloadMap[NativeOperation.Enable] {
    return { state_version: fields.integer(1, MAX_STEPS), board: fields.enumeration(Object.values(Board)),
      enable_status: fields.enumeration(Object.values(EnableStatus)) };
  }
}
class ProbeResultHandler extends ManagementResultHandler<NativeOperation.Probe> {
  override readonly operation = NativeOperation.Probe;
  protected override readPayload(fields: ResultFields): NativeResultPayloadMap[NativeOperation.Probe] {
    const count = () => fields.nullableInteger(MIN_STEPS, MAX_STEPS, true);
    const payload = { state_version: fields.integer(1, MAX_STEPS), board: fields.enumeration(Object.values(Board)),
      run_state: fields.enumeration(Object.values(ProbeRunState)), counter_source: fields.counterSource(),
      count0: count(), count1: count(), count2: count(), count3: count(), count4: count() };
    if (payload.board === Board.B1 && payload.count4 !== null) throw new ResultDataError();
    if (fields.remaining) {
      const width = payload.board === Board.B1 ? 4 : 5;
      if (fields.remaining !== width) throw new ResultDataError();
      return { ...payload, driver_errors: Array.from({ length: width }, () => fields.integer(0, MAX_STEPS)) };
    }
    return payload;
  }
}
export const managementResultHandlers = Object.freeze({
  [NativeOperation.Arm]: new ArmResultHandler(), [NativeOperation.Disarm]: new DisarmResultHandler(),
  [NativeOperation.Recover]: new RecoverResultHandler(), [NativeOperation.Reference]: new ReferenceResultHandler(),
  [NativeOperation.Enable]: new EnableResultHandler(), [NativeOperation.Probe]: new ProbeResultHandler(),
} satisfies { readonly [O in ManagementResultOperation]: ResultHandler<O> });

export function isManagementResultOperation(operation: NativeOperation): operation is ManagementResultOperation {
  return Object.hasOwn(managementResultHandlers, operation);
}
