import type { ReadSessionOperation, ReadSessionReply, ReadSessionRequest } from "./read-session-protocol.js";
import { ReadSessionOp, ReadSessionReplyKind } from "./read-session-protocol.js";

type AppendOperation = Extract<ReadSessionOperation, { op: ReadSessionOp.Append }> & { bytes: Uint8Array };
export type OwnedReadOperation = Exclude<ReadSessionOperation, { op: ReadSessionOp.Append }> | AppendOperation;
export type OwnedReadRequest = Exclude<ReadSessionRequest, { op: ReadSessionOp.Append }>
  | (Extract<ReadSessionRequest, { op: ReadSessionOp.Append }> & { bytes: Uint8Array });
type OpenedReceipt = Readonly<{ kind: ReadSessionReplyKind.Opened; file_id: number }>;
type ReadReceipt = Readonly<{ kind: ReadSessionReplyKind.Read; bytes: Uint8Array; eof: boolean }>;
type AppendedReceipt = Readonly<{ kind: ReadSessionReplyKind.Appended; start_offset: number; end_offset: number }>;
export type ReadReceiptByOp = {
  [ReadSessionOp.Open]: OpenedReceipt;
  [ReadSessionOp.Create]: OpenedReceipt;
  [ReadSessionOp.EnsureDirectory]: Readonly<{ kind: ReadSessionReplyKind.DirectoryReady }>;
  [ReadSessionOp.Read]: ReadReceipt;
  [ReadSessionOp.Append]: AppendedReceipt;
  [ReadSessionOp.Sync]: Readonly<{ kind: ReadSessionReplyKind.Synced }>;
  [ReadSessionOp.PublishCreateOnly]: Readonly<{ kind: ReadSessionReplyKind.Published }>;
  [ReadSessionOp.Close]: Readonly<{ kind: ReadSessionReplyKind.Closed }>;
  [ReadSessionOp.Shutdown]: Readonly<{ kind: ReadSessionReplyKind.Drained }>;
};
export interface ReadReceiptHandler<R> {
  accept(reply: ReadSessionReply, request: OwnedReadRequest): R | null;
}
class OpenReceiptHandler implements ReadReceiptHandler<OpenedReceipt> {
  accept(reply: ReadSessionReply): OpenedReceipt | null {
    if (reply.kind !== ReadSessionReplyKind.Opened || reply.file_id === undefined) return null;
    return { kind: reply.kind, file_id: reply.file_id };
  }
}
class CreateReceiptHandler extends OpenReceiptHandler {
  override accept(reply: ReadSessionReply): OpenedReceipt | null { return super.accept(reply); }
}
class DirectoryReceiptHandler implements ReadReceiptHandler<ReadReceiptByOp[ReadSessionOp.EnsureDirectory]> {
  accept(reply: ReadSessionReply): ReadReceiptByOp[ReadSessionOp.EnsureDirectory] | null {
    return reply.kind === ReadSessionReplyKind.DirectoryReady ? { kind: reply.kind } : null;
  }
}
class ReadContentHandler implements ReadReceiptHandler<ReadReceipt> {
  accept(reply: ReadSessionReply, request: OwnedReadRequest): ReadReceipt | null {
    if (reply.kind !== ReadSessionReplyKind.Read || !(reply.bytes instanceof Uint8Array) || typeof reply.eof !== "boolean"
      || request.op !== ReadSessionOp.Read || reply.bytes.byteLength > request.max_bytes) return null;
    return { kind: reply.kind, bytes: reply.bytes, eof: reply.eof };
  }
}
class AppendReceiptHandler implements ReadReceiptHandler<AppendedReceipt> {
  accept(reply: ReadSessionReply, request: OwnedReadRequest): AppendedReceipt | null {
    if (reply.kind !== ReadSessionReplyKind.Appended || request.op !== ReadSessionOp.Append
      || reply.start_offset !== request.expected_offset || reply.end_offset !== request.expected_offset + request.bytes.byteLength) return null;
    return { kind: reply.kind, start_offset: reply.start_offset, end_offset: reply.end_offset };
  }
}
class SyncReceiptHandler implements ReadReceiptHandler<ReadReceiptByOp[ReadSessionOp.Sync]> {
  accept(reply: ReadSessionReply): ReadReceiptByOp[ReadSessionOp.Sync] | null {
    return reply.kind === ReadSessionReplyKind.Synced ? { kind: reply.kind } : null;
  }
}
class PublicationReceiptHandler implements ReadReceiptHandler<ReadReceiptByOp[ReadSessionOp.PublishCreateOnly]> {
  accept(reply: ReadSessionReply): ReadReceiptByOp[ReadSessionOp.PublishCreateOnly] | null {
    return reply.kind === ReadSessionReplyKind.Published ? { kind: reply.kind } : null;
  }
}
class CloseReceiptHandler implements ReadReceiptHandler<ReadReceiptByOp[ReadSessionOp.Close]> {
  accept(reply: ReadSessionReply): ReadReceiptByOp[ReadSessionOp.Close] | null {
    return reply.kind === ReadSessionReplyKind.Closed ? { kind: reply.kind } : null;
  }
}
class DrainReceiptHandler implements ReadReceiptHandler<ReadReceiptByOp[ReadSessionOp.Shutdown]> {
  accept(reply: ReadSessionReply): ReadReceiptByOp[ReadSessionOp.Shutdown] | null {
    return reply.kind === ReadSessionReplyKind.Drained ? { kind: reply.kind } : null;
  }
}
export const readReceiptHandlers: { readonly [O in ReadSessionOp]: ReadReceiptHandler<ReadReceiptByOp[O]> } = {
  [ReadSessionOp.Open]: new OpenReceiptHandler(),
  [ReadSessionOp.Create]: new CreateReceiptHandler(),
  [ReadSessionOp.EnsureDirectory]: new DirectoryReceiptHandler(),
  [ReadSessionOp.Read]: new ReadContentHandler(),
  [ReadSessionOp.Append]: new AppendReceiptHandler(),
  [ReadSessionOp.Sync]: new SyncReceiptHandler(),
  [ReadSessionOp.PublishCreateOnly]: new PublicationReceiptHandler(),
  [ReadSessionOp.Close]: new CloseReceiptHandler(),
  [ReadSessionOp.Shutdown]: new DrainReceiptHandler(),
};
