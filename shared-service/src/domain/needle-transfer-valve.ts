import { DeviceMode } from "../../../contracts/src/simulation.js";
import { StandaloneCleanRoute } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";

export function needleTransferValve({ device_mode, actions }: SimulationSnapshot) {
  const { needle_transfer_valve, transfer_valve, pre_clean, attached_clean_route } = actions;
  const valve = needle_transfer_valve ?? (device_mode === DeviceMode.PicoField && attached_clean_route === StandaloneCleanRoute.SyringeOnly
    ? { output_us: pre_clean.dispense_us, settle_ms: pre_clean.valve_settle_ms } : undefined);
  return valve ? { intake_us: valve.output_us, dispense_us: valve.output_us, settle_ms: valve.settle_ms } : transfer_valve;
}
