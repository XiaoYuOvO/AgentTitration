import { randomUUID } from "node:crypto";
import { ClientPurpose } from "../../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import type { NativeCommandOf } from "../../../../contracts/src/device.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import type { SystemState } from "../../../../contracts/src/device-results.js";
import { DeviceTicketStatus, SendAuthorizationMode, SynchronizationStatus } from "../../ports/device.js";
import { PicoRejectionReason } from "../simulation/simulated-pico.js";
import type { RuntimeDeviceCommandsOptions } from "./runtime-device-commands.js";

type StopOperation = NativeOperation.State | NativeOperation.Halt;
function halt(state: SystemState): NativeCommandOf<NativeOperation.Halt> {
  return { operation: NativeOperation.Halt, params: state.active_id === 0
    ? { target_id: 0, state_version: state.state_version }
    : { target_id: state.active_id, state_version: 0 } };
}

export class RuntimeStorageStop {
  constructor(private readonly options: RuntimeDeviceCommandsOptions) {}

  async run(): Promise<void> {
    const { device, writer } = this.options;
    const fault = writer.status().fault;
    if (!fault) return;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (device.snapshot().communication_generation === null
        && (await device.synchronize()).status !== SynchronizationStatus.Synchronized) return;
      const observed = await this.submit({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
      if (!observed) {
        if (device.snapshot().communication_generation === null) continue;
        return;
      }
      const state = observed.result;
      if (state.operation !== NativeOperation.State || state.result_code !== TerminalCode.Ok || !("active_id" in state.payload)) return;
      if (device.snapshot().communication_generation !== observed.communication_generation) continue;
      const stopped = (await this.submit(halt(state.payload)))?.result;
      if (stopped?.result_code === TerminalCode.Rejected && this.targetChanged(stopped.reason)) continue;
      return;
    }
  }

  private targetChanged(reason: string): boolean {
    return reason === PicoRejectionReason.TargetMismatch || reason === PicoRejectionReason.StaleState;
  }

  private async submit(command: NativeCommandOf<StopOperation>) {
    const { device, policy, snapshot_refs } = this.options;
    if (policy.authorization(command.operation).mode !== SendAuthorizationMode.RestrictedStop) return null;
    const operation_id = randomUUID();
    const correlation = { purpose: ClientPurpose.Management, operation_id };
    const ticket = device.submit({ operation_id, unit_id: null, command, correlation, resources: [], member_effects: [],
      reservation_commit_ids: [], target_operation_id: null, snapshot_refs });
    const registered = await ticket.registered;
    if (registered.status === DeviceTicketStatus.Registered) await policy.recordRegistered(registered, correlation);
    const terminal = await ticket.terminal;
    return terminal.status === DeviceTicketStatus.Terminal ? terminal : null;
  }
}
