import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";

export const TitrationResidueDispositionSchema = Type.Object({
  endpoint_event_id: Uuid, expected_device_state_version: PositiveInteger, syringe_volume_ml: Type.Literal(0),
  syringe_position_steps: Type.Integer({ minimum: -2147483648, maximum: 2147483647 }),
  note: Type.String({ minLength: 1, maxLength: 1024 }),
}, { additionalProperties: false });
export type TitrationResidueDisposition = Static<typeof TitrationResidueDispositionSchema>;
