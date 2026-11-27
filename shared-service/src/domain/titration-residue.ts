import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType, ResiduePolicy } from "../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { wholeStepsIn } from "./intake-volume.js";
import { nominalVolumeNl } from "./numeric.js";
import { pumpDeltaInRange, pumpPositionInRange } from "./pump-motion-limits.js";

export function discardSteps(task: SimulationTaskEntity, device: SimulationDeviceEntity["value"]): number | undefined {
  const { plan, action_index, snapshot } = task.value, action = plan.move_list[action_index];
  if (action?.action !== ActionType.Titrate || !("residue_policy" in action) || action.residue_policy !== ResiduePolicy.DiscardToWaste) return;
  const path = device.liquid_path, pump = device.resources.SYRINGE;
  if (path.knowledge !== StateCertainty.Known || pump.position.knowledge !== StateCertainty.Known) return;
  const contents = path.syringe_contents.value, source = snapshot.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.active
    && entry.grid.x === action.source.x && entry.grid.y === action.source.y);
  if (!source || source.source_id !== contents.source_id || source.batch_id !== contents.batch_id) return;
  const one = nominalVolumeNl(1n, snapshot.calibrations.SYRINGE), volume = contents.volume_nl;
  const steps = wholeStepsIn(volume, one), profile = snapshot.resource_profiles.SYRINGE;
  const delta = -steps * BigInt(profile.direction), start = BigInt(pump.position.value);
  const cleanStroke = action.post_clean_count > 0 ? BigInt(snapshot.actions.post_clean.aspirate.delta_steps * profile.direction) : 0n;
  if (!pumpPositionInRange(profile, start + delta + cleanStroke)) return;
  if (steps <= 0n || !pumpDeltaInRange(profile, steps, delta) || !pumpPositionInRange(profile, start + delta)
    || steps * BigInt(one.numerator) * BigInt(volume.denominator) !== BigInt(volume.numerator) * BigInt(one.denominator)) return;
  return Number(steps);
}
