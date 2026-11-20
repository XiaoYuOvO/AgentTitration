import { Type, type Static } from "@sinclair/typebox";
import { Uuid } from "./common.js";
import { RequestStatus } from "./runtime.js";

export const ServiceShutdownPath = "/service/shutdown";
export const ShutdownReasonSchema = Type.String({ pattern: "\\S", maxLength: 1024 });
export const ServiceShutdownHttpSchema = Type.Object({ service_instance_id: Uuid, request_id: Uuid, reason: ShutdownReasonSchema },
  { additionalProperties: false });
export type ServiceShutdownHttp = Static<typeof ServiceShutdownHttpSchema>;
export type ServiceShutdownAccepted = Readonly<{ status: RequestStatus.Accepted }>;
