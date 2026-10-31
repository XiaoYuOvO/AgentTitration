import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { SimulationInventoryEntitySchema } from "./inventory.js";
import { SimulationTaskEntitySchema } from "./simulation-task.js";

export const RecoveryInputSchema = Type.Object({ recovery_event_id: Uuid,
  now_ms: Type.Integer({ minimum: -62167219200000, maximum: 253402300799999 }), device: SimulationDeviceEntitySchema,
  tasks: Type.Array(SimulationTaskEntitySchema), inventories: Type.Array(SimulationInventoryEntitySchema),
}, { additionalProperties: false });
export type RecoveryInput = DeepReadonly<Static<typeof RecoveryInputSchema>>;
