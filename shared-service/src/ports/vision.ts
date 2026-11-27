import type { TitrationStage } from "../../../contracts/src/action-progress.js";
import type { SyringeContents } from "../../../contracts/src/liquid-path.js";
import type { StateCertainty } from "../../../contracts/src/physical-state.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { VisionModelSnapshot, VisionProjectSnapshot } from "../../../contracts/src/vision-project.js";
import type { VisionBinding, VisionReady } from "../../../contracts/src/vision-session.js";
import type { VisionCameraStream } from "../../../contracts/src/usb-camera.js";

export enum VisionConnectionState { Available = "available", Occupied = "occupied" }
export type VisionConnection = Readonly<{ connection_id: string }> & (
  Readonly<{ state: VisionConnectionState.Available; binding_id: null }>
  | Readonly<{ state: VisionConnectionState.Occupied; binding_id: string }>
);
export type VisionProjectDelivery = Readonly<{
  binding: VisionBinding; project: VisionProjectSnapshot; models: readonly VisionModelSnapshot[];
  layout: SimulationSnapshot["layout"]; mechanical_stage: TitrationStage.Source | TitrationStage.Target | TitrationStage.Vision; dose_epoch: null;
  budget_nl: string; used_steps: string; reserved_steps: string; syringe_capacity_nl: string;
  syringe_contents: Extract<SyringeContents, { knowledge: StateCertainty.Known }>;
  camera_device_key?: string;
  camera_stream?: VisionCameraStream | null;
}>;
export interface VisionPort {
  connections(): readonly VisionConnection[];
  waitForConnection(signal: AbortSignal, mock: boolean): Promise<string>;
  deliver(context: VisionProjectDelivery, signal: AbortSignal): Promise<VisionReady>;
  connectionLoss?(binding: VisionBinding): AbortSignal | undefined;
  release(binding: VisionBinding): void;
}
