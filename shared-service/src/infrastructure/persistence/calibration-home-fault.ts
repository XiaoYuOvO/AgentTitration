import { NativeOperation } from "../../../../contracts/src/device.js";
import { TerminalCode, type HaltPayload, type NativeResult } from "../../../../contracts/src/device-results.js";
import type { CalibrationCase } from "../../../../contracts/src/calibration-disposition.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import type { HomeFaultSample } from "../../../../contracts/src/home-fault.js";

function stoppedHome(p: DeepReadonly<HaltPayload>) {
  if (p.target_operation === NativeOperation.Home && "payload" in p.target_data && p.target_data.payload.first_fault)
    return { id: p.target_id, sample: p.target_data.payload.first_fault };
}
export function retainedHomeFault(result: NativeResult) {
  if (result.result_code === TerminalCode.Rejected) return;
  if (result.operation === NativeOperation.Halt) return stoppedHome(result.payload);
  if (result.operation !== NativeOperation.Result || result.result_code !== TerminalCode.Ok) return;
  const p = result.payload;
  if (p.operation === NativeOperation.Home && "payload" in p.original_data && p.original_data.payload.first_fault)
    return { id: p.target_id, sample: p.original_data.payload.first_fault };
  if (p.operation === NativeOperation.Halt && "payload" in p.original_data) return stoppedHome(p.original_data.payload);
}
export function recordHomeFault(attempt: { first_home_fault?: CalibrationCase["first_home_fault"]; target_id: number },
  observed_at: string, sample: DeepReadonly<HomeFaultSample>) {
  attempt.first_home_fault ??= { pico_id: attempt.target_id, observed_at, sample: { ...sample, channels: sample.channels.map(row => ({ ...row })) } };
}
