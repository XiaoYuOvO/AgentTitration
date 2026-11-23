import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, Purpose, Uuid } from "./common.js";
import { CredentialStatus } from "./runtime.js";

export enum CredentialOperation { Rotate = "rotate", Revoke = "revoke" }
export const CredentialTargetSchema = Type.Object({ purpose: Purpose, operation: Type.Enum(CredentialOperation) }, { additionalProperties: false });
export const CredentialUpdateHttpSchema = Type.Object({ request_id: Uuid, service_instance_id: Uuid,
  expected_credential_version: PositiveInteger }, { additionalProperties: false });
export const CredentialUpdateSchema = Type.Object({ ...CredentialTargetSchema.properties, expected_credential_version: PositiveInteger }, { additionalProperties: false });
export const CredentialReceiptSchema = Type.Object({ purpose: Purpose, credential_version: PositiveInteger, status: Type.Enum(CredentialStatus) }, { additionalProperties: false });
export type CredentialUpdate = Static<typeof CredentialUpdateSchema>;
export type CredentialReceipt = Static<typeof CredentialReceiptSchema>;
