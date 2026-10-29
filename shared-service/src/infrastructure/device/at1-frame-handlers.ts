import { At1EventCode, DevicePortErrorCode } from "./at1-error-codes.js";
import { FrameKind } from "../../ports/device.js";
import type { WireFrame } from "../../ports/device.js";

export type FrameTarget = Readonly<{
  synchronize: (frame: WireFrame) => void; acknowledge: (frame: WireFrame) => void;
  result: (frame: WireFrame) => void; fail: (code: DevicePortErrorCode.ProtocolError) => void;
}>;
abstract class FrameHandler<K extends FrameKind> {
  abstract readonly kind: K;
  abstract receive(frame: WireFrame, target: FrameTarget): void;
}
class QueryFrameHandler extends FrameHandler<FrameKind.Q> {
  override readonly kind = FrameKind.Q;
  override receive(): void {}
}
class AcknowledgeFrameHandler extends FrameHandler<FrameKind.A> {
  override readonly kind = FrameKind.A;
  override receive(frame: WireFrame, target: FrameTarget): void { target.acknowledge(frame); }
}
class ResultFrameHandler extends FrameHandler<FrameKind.R> {
  override readonly kind = FrameKind.R;
  override receive(frame: WireFrame, target: FrameTarget): void {
    if (frame.id === 0) target.synchronize(frame);
    else target.result(frame);
  }
}
class ErrorFrameHandler extends FrameHandler<FrameKind.E> {
  override readonly kind = FrameKind.E;
  override receive(frame: WireFrame, target: FrameTarget): void { if (frame.code === At1EventCode.Error) target.fail(DevicePortErrorCode.ProtocolError); }
}
const frameHandlers: { readonly [K in FrameKind]: FrameHandler<K> } = Object.freeze({
  [FrameKind.Q]: new QueryFrameHandler(), [FrameKind.A]: new AcknowledgeFrameHandler(),
  [FrameKind.R]: new ResultFrameHandler(), [FrameKind.E]: new ErrorFrameHandler(),
});
export function receiveDeviceFrame(frame: WireFrame, target: FrameTarget): void { frameHandlers[frame.kind].receive(frame, target); }
