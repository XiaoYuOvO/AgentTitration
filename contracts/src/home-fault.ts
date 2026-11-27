import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger } from "./common.js";
import { Identifier, Steps } from "./device.js";

export enum HomeFaultStage { Precheck = "PRECHECK", Search = "SEARCH", Park = "PARK", Verify = "VERIFY" }
export enum HomeGroup { X = "X", Y = "Y", Xy = "XY", Z = "Z" }
const raw = (min: number, max: number) => Type.Union([Type.Integer({ minimum: min, maximum: max }), Type.Null()]);
const channel = Type.Object({ run: raw(0, 4), negative_switch: raw(0, 1), positive_switch: raw(0, 1),
  driver_error: raw(0, 4), pulse_count: Type.Union([Steps, Type.Null()]) }, { additionalProperties: false });
export const HomeFaultSchema = Type.Object({ reason: Identifier, group: Type.Enum(HomeGroup), stage: Type.Enum(HomeFaultStage),
  elapsed_ms: NonNegativeInteger, channel: raw(1, 4), channels: Type.Array(channel, { minItems: 4, maxItems: 4 }) }, { additionalProperties: false });
export type HomeFaultSample = Static<typeof HomeFaultSchema>;
