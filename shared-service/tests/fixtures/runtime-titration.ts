import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ActionType } from "../../../contracts/src/plan.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { createSimulationSnapshot, SimulationSnapshotVariant } from "../../src/infrastructure/simulation/snapshot-fixture.js";
import { createAcceptanceResourcesFixture } from "./acceptance-resources.js";

export async function stageTitrationRuntime(runtime: string, multipleEndpoints = false) {
  let snapshot = createSimulationSnapshot(SimulationSnapshotVariant.LargeTarget);
  const source = snapshot.sources.find(entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === 0 && entry.grid.y === 0);
  if (!source?.batch_id) throw new Error("Titration source unavailable.");
  const resources = createAcceptanceResourcesFixture();
  resources.batches[0]!.batch_id = source.batch_id;
  const project = resources.projects[0]!;
  if (multipleEndpoints) {
    project.content.end_points.push({ ...project.content.end_points[0]!, name: "第二终点" });
    project.content_hash = createHash("sha256").update(canonicalJson(project.content)).digest("hex");
    const { content_hash: _hash, calibrations, ...rest } = snapshot;
    const content = { ...rest, calibrations: { ...calibrations,
      SYRINGE: { ...calibrations.SYRINGE, steps_per_sec_per_raw: { numerator: "2", denominator: "1" } } } };
    snapshot = { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") };
  }
  await writeFile(join(runtime, "config/simulation.json"), JSON.stringify(snapshot));
  await writeFile(join(runtime, "data/vision-resources.json"), JSON.stringify(resources));
  const plan = { initial_volumes_ml: { "0": 0 }, move_list: [{ action: ActionType.Titrate,
    source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 5, target_tube: 0, post_clean_count: 0,
    vision_project_id: project.vision_project_id, vision_project_version: project.vision_project_version }] };
  return { plan, resources, source, valve: snapshot.actions.transfer_valve };
}

export enum SimulatedVisionScenario {
  Complete = "complete",
  WaitForReady = "wait-for-ready",
  BrakeAndContinue = "brake-and-continue",
  BrakeBeforeDispatch = "brake-before-dispatch",
  StopAndContinue = "stop-and-continue",
  MultipleEndpoints = "multiple-endpoints",
  NaturalDuringSegment = "natural-during-segment",
  UnavailableAndResume = "unavailable-and-resume",
  ReviseBudgetAndResume = "revise-budget-and-resume",
  DisconnectBeforeDose = "disconnect-before-dose",
  DisconnectDuringDose = "disconnect-during-dose",
  WaitForWindowControl = "wait-for-window-control",
}

export function launchSimulatedVision(runtime: string, volume_ml: number, scenario = SimulatedVisionScenario.Complete) {
  const entry = fileURLToPath(new URL("./simulated-vision-client.mjs", import.meta.url));
  const child = spawn(process.execPath, [entry, runtime, String(volume_ml), scenario], { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true });
  const exited = once(child, "close");
  const ready = Promise.race([once(child, "message"), exited]).then(([signal]) => {
    if (signal !== "ready") throw new Error("Simulated vision exited before handshake.");
  });
  return { child, exited, ready };
}
