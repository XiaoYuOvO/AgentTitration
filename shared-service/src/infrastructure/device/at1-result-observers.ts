import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../../contracts/src/device.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import type { NativeResult, SystemState } from "../../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import type { DeviceObservation } from "../../../../contracts/src/journal.js";

type ObservedOperation = NativeOperation.Parallel | NativeOperation.State;
type ObservedResultMap = { readonly [O in ObservedOperation]: Extract<NativeResult, { operation: O }> };
export type ResultObservationTarget = Readonly<{
  command: NativeCommandDescription; emit: (observation: DeviceObservation) => void; rememberSystem: (state: SystemState) => void;
}>;
abstract class ResultObserver<O extends ObservedOperation> {
  abstract readonly operation: O;
  before(_result: ObservedResultMap[O], _target: ResultObservationTarget): void {}
  after(_result: ObservedResultMap[O], _target: ResultObservationTarget): void {}
}
class ParallelResultObserver extends ResultObserver<NativeOperation.Parallel> {
  override readonly operation = NativeOperation.Parallel;
  override before(result: ObservedResultMap[NativeOperation.Parallel], target: ResultObservationTarget): void {
    if (result.result_code === TerminalCode.Rejected) return;
    for (const member of result.payload.members) target.emit({ kind: ObservationKind.Member, member });
  }
}
class StateResultObserver extends ResultObserver<NativeOperation.State> {
  override readonly operation = NativeOperation.State;
  override after(result: ObservedResultMap[NativeOperation.State], target: ResultObservationTarget): void {
    if (result.result_code !== TerminalCode.Ok) return;
    const command = target.command;
    if (command.operation === NativeOperation.State && command.params.resource === DeviceResource.System && "armed" in result.payload) {
      target.rememberSystem(result.payload);
      target.emit({ kind: ObservationKind.SystemState, state: result.payload });
    } else if (command.operation === NativeOperation.State && "resource_version" in result.payload) {
      target.emit({ kind: ObservationKind.ResourceState, resource: command.params.resource, state: result.payload });
    }
  }
}
const observers: { readonly [O in ObservedOperation]: ResultObserver<O> } = Object.freeze({
  [NativeOperation.Parallel]: new ParallelResultObserver(), [NativeOperation.State]: new StateResultObserver(),
});
function observed(result: NativeResult): result is ObservedResultMap[ObservedOperation] { return Object.hasOwn(observers, result.operation); }
function before<O extends ObservedOperation>(kind: O, result: ObservedResultMap[O], target: ResultObservationTarget): void { observers[kind].before(result, target); }
function after<O extends ObservedOperation>(kind: O, result: ObservedResultMap[O], target: ResultObservationTarget): void { observers[kind].after(result, target); }
export function observeResultBefore(result: NativeResult, target: ResultObservationTarget): void { if (observed(result)) before(result.operation, result, target); }
export function observeResultAfter(result: NativeResult, target: ResultObservationTarget): void { if (observed(result)) after(result.operation, result, target); }
