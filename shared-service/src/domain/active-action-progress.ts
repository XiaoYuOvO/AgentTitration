import type { AddProgress, DropwiseProgress, ShakeProgress, StartupProgress, TitrationProgress, WaterProgress } from "../../../contracts/src/action-progress.js";

export type ActiveAddProgress = Extract<AddProgress, { completed: false }>;
export type ActiveDropwiseProgress = Extract<DropwiseProgress, { completed: false }>;
export type ActiveShakeProgress = Extract<ShakeProgress, { completed: false }>;
export type ActiveStartupProgress = Extract<StartupProgress, { completed: false }>;
export type ActiveTitrationProgress = Extract<TitrationProgress, { completed: false }>;
export type ActiveWaterProgress = Extract<WaterProgress, { completed: false }>;
