export enum DshClientCode {
  InvalidArguments = "INVALID_ARGUMENTS", InstanceMismatch = "INSTANCE_MISMATCH", ClientError = "CLIENT_ERROR",
  UnknownTool = "UNKNOWN_TOOL", Cancelled = "CANCELLED",
}
export class DshClientError extends Error {
  constructor(readonly code: DshClientCode) { super(code); }
}
