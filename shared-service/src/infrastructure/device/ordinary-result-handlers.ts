import { NativeOperation } from "../../../../contracts/src/device.js";
import { HomeFaultStage, HomeGroup, type HomeFaultSample } from "../../../../contracts/src/home-fault.js";
import { Effect, ReferenceKind, TerminalCode } from "../../../../contracts/src/device-results.js";
import type { MovePayload, NativeResultPayloadMap, ResultHead } from "../../../../contracts/src/device-results.js";
import { checkResultHead, ResultHandler } from "./result-handler.js";
import type { NonRejectedCode, OperationResult } from "./result-handler.js";
import { ResultDataError, ResultFields } from "./result-fields.js";

const MIN_STEPS = -2_147_483_648;
const MAX_STEPS = 2_147_483_647;
type MovingOperation = NativeOperation.PumpMove | NativeOperation.MoveZ | NativeOperation.CameraMove | NativeOperation.RackMove;
export type OrdinaryResultOperation = MovingOperation | NativeOperation.MoveXy | NativeOperation.Home | NativeOperation.Valve;

abstract class MovingResultHandler<O extends MovingOperation> extends ResultHandler<O> {
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<O> {
    const payload: MovePayload = {
      resource_version: fields.integer(1, MAX_STEPS), requested_steps: fields.integer(MIN_STEPS, MAX_STEPS, true),
      sent_steps: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true), board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
    };
    checkResultHead(this.operation, code, head, payload.requested_steps === 0);
    if (code === TerminalCode.Aborted) {
      const executed = payload.board_delta;
      if (executed === null || Math.abs(executed) >= Math.abs(payload.requested_steps)
        || (executed !== 0 && Math.sign(executed) !== Math.sign(payload.requested_steps))
        || head.effect !== (executed === 0 ? Effect.None : Effect.Partial)) throw new ResultDataError();
    }
    return { operation: this.operation, result_code: code, ...head, payload };
  }
}
class PumpMoveResultHandler extends MovingResultHandler<NativeOperation.PumpMove> { override readonly operation = NativeOperation.PumpMove; }
class MoveZResultHandler extends MovingResultHandler<NativeOperation.MoveZ> { override readonly operation = NativeOperation.MoveZ; }
class CameraMoveResultHandler extends MovingResultHandler<NativeOperation.CameraMove> { override readonly operation = NativeOperation.CameraMove; }
class RackMoveResultHandler extends MovingResultHandler<NativeOperation.RackMove> { override readonly operation = NativeOperation.RackMove; }
class MoveXyResultHandler extends ResultHandler<NativeOperation.MoveXy> {
  override readonly operation = NativeOperation.MoveXy;
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.MoveXy> {
    const payload = {
      platform_version: fields.integer(1, MAX_STEPS), dx_requested: fields.integer(MIN_STEPS, MAX_STEPS, true),
      dy_requested: fields.integer(MIN_STEPS, MAX_STEPS, true), dx_sent: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
      dy_sent: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true), xl_board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
      xr_board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true), y_board_delta: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true),
    };
    checkResultHead(this.operation, code, head, payload.dx_requested === 0 && payload.dy_requested === 0);
    return { operation: this.operation, result_code: code, ...head, payload };
  }
}
class HomeResultHandler extends ResultHandler<NativeOperation.Home> {
  override readonly operation = NativeOperation.Home;
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Home> {
    const reference = () => fields.enumeration(Object.values(ReferenceKind));
    const estimate = () => fields.nullableInteger(MIN_STEPS, MAX_STEPS, true);
    const payload: NativeResultPayloadMap[NativeOperation.Home] = { platform_version: fields.integer(1, MAX_STEPS),
      x_ref: reference(), x_est: estimate(), y_ref: reference(), y_est: estimate(), z_ref: reference(), z_est: estimate(),
      ...(fields.remaining && { first_fault: this.readFault(code, fields) }) };
    checkResultHead(this.operation, code, head);
    return { operation: this.operation, result_code: code, ...head, payload };
  }
  private readFault(code: NonRejectedCode, fields: ResultFields): HomeFaultSample {
    if ((code !== TerminalCode.Failed && code !== TerminalCode.Unknown) || fields.identifier() !== "H1") throw new ResultDataError();
    const reason = fields.reason(), group = fields.enumeration(Object.values(HomeGroup)), stage = fields.enumeration(Object.values(HomeFaultStage));
    const elapsed_ms = fields.integer(0, MAX_STEPS), channel = fields.nullableInteger(1, 4);
    const channels = Array.from({ length: 4 }, () => ({ run: fields.nullableInteger(0, 4),
      negative_switch: fields.nullableInteger(0, 1), positive_switch: fields.nullableInteger(0, 1),
      driver_error: fields.nullableInteger(0, 4), pulse_count: fields.nullableInteger(MIN_STEPS, MAX_STEPS, true) }));
    return { reason, group, stage, elapsed_ms, channel, channels };
  }
}
class ValveResultHandler extends ResultHandler<NativeOperation.Valve> {
  override readonly operation = NativeOperation.Valve;
  override decode(code: NonRejectedCode, head: ResultHead, fields: ResultFields): OperationResult<NativeOperation.Valve> {
    const payload = { valve_version: fields.integer(1, MAX_STEPS), applied_us: fields.nullableInteger(0, Number.MAX_SAFE_INTEGER),
      settle_elapsed_ms: fields.integer(0, Number.MAX_SAFE_INTEGER) };
    checkResultHead(this.operation, code, head);
    return { operation: this.operation, result_code: code, ...head, payload };
  }
}
export const ordinaryResultHandlers = Object.freeze({
  [NativeOperation.PumpMove]: new PumpMoveResultHandler(), [NativeOperation.MoveZ]: new MoveZResultHandler(),
  [NativeOperation.CameraMove]: new CameraMoveResultHandler(), [NativeOperation.RackMove]: new RackMoveResultHandler(),
  [NativeOperation.MoveXy]: new MoveXyResultHandler(), [NativeOperation.Home]: new HomeResultHandler(), [NativeOperation.Valve]: new ValveResultHandler(),
} satisfies { readonly [O in OrdinaryResultOperation]: ResultHandler<O> });
export function isOrdinaryResultOperation(operation: NativeOperation): operation is OrdinaryResultOperation {
  return Object.hasOwn(ordinaryResultHandlers, operation);
}
