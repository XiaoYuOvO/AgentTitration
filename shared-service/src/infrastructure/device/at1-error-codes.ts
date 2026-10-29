export enum DevicePortErrorCode {
  InvalidTimeout = "INVALID_TIMEOUT",
  Closed = "CLOSED",
  Unsynced = "UNSYNCED",
  QueueFull = "QUEUE_FULL",
  AuthorizationChanged = "AUTHORIZATION_CHANGED",
  Withdrawn = "WITHDRAWN",
  Synchronizing = "SYNCHRONIZING",
  SyncTimeout = "SYNC_TIMEOUT",
  SyncWriteFault = "SYNC_WRITE_FAULT",
  SendNotAuthorized = "SEND_NOT_AUTHORIZED",
  RequestIdsExhausted = "REQUEST_IDS_EXHAUSTED",
  SendIntentFailed = "SEND_INTENT_FAILED",
  SendPreparationFailed = "SEND_PREPARATION_FAILED",
  SendIntentInvalidated = "SEND_INTENT_INVALIDATED",
  AckTimeout = "ACK_TIMEOUT",
  TerminalTimeout = "TERMINAL_TIMEOUT",
  WriteFault = "WRITE_FAULT",
  UnexpectedAck = "UNEXPECTED_ACK",
  UnassociatedResult = "UNASSOCIATED_RESULT",
  ResultBeforeAck = "RESULT_BEFORE_ACK",
  ProtocolError = "PROTOCOL_ERROR",
}

export type DeviceRejectionCode = DevicePortErrorCode.AuthorizationChanged | DevicePortErrorCode.Withdrawn
  | DevicePortErrorCode.SendNotAuthorized | DevicePortErrorCode.SendIntentFailed
  | DevicePortErrorCode.SendPreparationFailed | DevicePortErrorCode.SendIntentInvalidated;

export enum At1RegistrationCode {
  Registered = "REGISTERED",
}

export enum At1EventCode {
  Error = "ERROR",
}
