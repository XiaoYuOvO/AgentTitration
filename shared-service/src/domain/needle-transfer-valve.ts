import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";

export function needleTransferValve({ needle_transfer_valve, transfer_valve }: SimulationSnapshot["actions"]) {
  if (!needle_transfer_valve) return transfer_valve;
  const { output_us, settle_ms } = needle_transfer_valve;
  return { intake_us: output_us, dispense_us: output_us, settle_ms };
}
