import type { FileSessionOperation, FileSessionReply, FileSessionRequest } from "./file-session-protocol.js";
import { FileSessionOp, FileSessionReplyKind } from "./file-session-protocol.js";

type AppendOperation = Extract<FileSessionOperation, { op: FileSessionOp.Append }> & { bytes: Uint8Array };
export type OwnedFileOperation = Exclude<FileSessionOperation, { op: FileSessionOp.Append }> | AppendOperation;
export type OwnedFileRequest = Exclude<FileSessionRequest, { op: FileSessionOp.Append }>
  | (Extract<FileSessionRequest, { op: FileSessionOp.Append }> & { bytes: Uint8Array });
export type FileReceiptRequest<O extends FileSessionOp> = { [P in O]: Extract<OwnedFileOperation, { op: P }> }[O];
type OpenedReceipt = Readonly<{ kind: FileSessionReplyKind.Opened; file_id: number }>;
type FileReceipt = Readonly<{ kind: FileSessionReplyKind.Read; bytes: Uint8Array; eof: boolean }>;
type AppendedReceipt = Readonly<{ kind: FileSessionReplyKind.Appended; start_offset: number; end_offset: number }>;
export type FileReceiptByOp = {
  [FileSessionOp.Open]: OpenedReceipt;
  [FileSessionOp.Create]: OpenedReceipt;
  [FileSessionOp.EnsureDirectory]: Readonly<{ kind: FileSessionReplyKind.DirectoryReady }>;
  [FileSessionOp.Read]: FileReceipt;
  [FileSessionOp.Append]: AppendedReceipt;
  [FileSessionOp.Sync]: Readonly<{ kind: FileSessionReplyKind.Synced }>;
  [FileSessionOp.ReplaceCredentials]: Readonly<{ kind: FileSessionReplyKind.Published }>;
  [FileSessionOp.PublishCreateOnly]: Readonly<{ kind: FileSessionReplyKind.Published }>;
  [FileSessionOp.RemoveVerified]: Readonly<{ kind: FileSessionReplyKind.Removed }>;
  [FileSessionOp.Close]: Readonly<{ kind: FileSessionReplyKind.Closed }>;
  [FileSessionOp.Shutdown]: Readonly<{ kind: FileSessionReplyKind.Drained }>;
};
export interface FileReceiptHandler<O extends FileSessionOp> {
  accept(reply: FileSessionReply, request: FileReceiptRequest<O>): FileReceiptByOp[O] | null;
}
class OpenReceiptHandler implements FileReceiptHandler<FileSessionOp.Open> {
  accept(reply: FileSessionReply): OpenedReceipt | null {
    if (reply.kind !== FileSessionReplyKind.Opened || reply.file_id === undefined) return null;
    return { kind: reply.kind, file_id: reply.file_id };
  }
}
class CreateReceiptHandler extends OpenReceiptHandler {
  override accept(reply: FileSessionReply): OpenedReceipt | null { return super.accept(reply); }
}
class DirectoryReceiptHandler implements FileReceiptHandler<FileSessionOp.EnsureDirectory> {
  accept(reply: FileSessionReply): FileReceiptByOp[FileSessionOp.EnsureDirectory] | null {
    return reply.kind === FileSessionReplyKind.DirectoryReady ? { kind: reply.kind } : null;
  }
}
class ReadContentHandler implements FileReceiptHandler<FileSessionOp.Read> {
  accept(reply: FileSessionReply, request: FileReceiptRequest<FileSessionOp.Read>): FileReceipt | null {
    if (reply.kind !== FileSessionReplyKind.Read || !(reply.bytes instanceof Uint8Array) || typeof reply.eof !== "boolean"
      || reply.bytes.byteLength > request.max_bytes) return null;
    return { kind: reply.kind, bytes: reply.bytes, eof: reply.eof };
  }
}
class AppendReceiptHandler implements FileReceiptHandler<FileSessionOp.Append> {
  accept(reply: FileSessionReply, request: FileReceiptRequest<FileSessionOp.Append>): AppendedReceipt | null {
    if (reply.kind !== FileSessionReplyKind.Appended
      || reply.start_offset !== request.expected_offset || reply.end_offset !== request.expected_offset + request.bytes.byteLength) return null;
    return { kind: reply.kind, start_offset: reply.start_offset, end_offset: reply.end_offset };
  }
}
class SyncReceiptHandler implements FileReceiptHandler<FileSessionOp.Sync> {
  accept(reply: FileSessionReply): FileReceiptByOp[FileSessionOp.Sync] | null {
    return reply.kind === FileSessionReplyKind.Synced ? { kind: reply.kind } : null;
  }
}
class RemoveReceiptHandler implements FileReceiptHandler<FileSessionOp.RemoveVerified> {
  accept(reply: FileSessionReply): FileReceiptByOp[FileSessionOp.RemoveVerified] | null {
    return reply.kind === FileSessionReplyKind.Removed ? { kind: reply.kind } : null;
  }
}
class PublicationReceiptHandler implements FileReceiptHandler<FileSessionOp.PublishCreateOnly> {
  accept(reply: FileSessionReply): FileReceiptByOp[FileSessionOp.PublishCreateOnly] | null {
    return reply.kind === FileSessionReplyKind.Published ? { kind: reply.kind } : null;
  }
}
class CloseReceiptHandler implements FileReceiptHandler<FileSessionOp.Close> {
  accept(reply: FileSessionReply): FileReceiptByOp[FileSessionOp.Close] | null {
    return reply.kind === FileSessionReplyKind.Closed ? { kind: reply.kind } : null;
  }
}
class DrainReceiptHandler implements FileReceiptHandler<FileSessionOp.Shutdown> {
  accept(reply: FileSessionReply): FileReceiptByOp[FileSessionOp.Shutdown] | null {
    return reply.kind === FileSessionReplyKind.Drained ? { kind: reply.kind } : null;
  }
}
export const fileReceiptHandlers: { readonly [O in FileSessionOp]: FileReceiptHandler<O> } = {
  [FileSessionOp.Open]: new OpenReceiptHandler(),
  [FileSessionOp.Create]: new CreateReceiptHandler(),
  [FileSessionOp.EnsureDirectory]: new DirectoryReceiptHandler(),
  [FileSessionOp.Read]: new ReadContentHandler(),
  [FileSessionOp.Append]: new AppendReceiptHandler(),
  [FileSessionOp.Sync]: new SyncReceiptHandler(),
  [FileSessionOp.PublishCreateOnly]: new PublicationReceiptHandler(),
  [FileSessionOp.ReplaceCredentials]: new PublicationReceiptHandler(),
  [FileSessionOp.RemoveVerified]: new RemoveReceiptHandler(),
  [FileSessionOp.Close]: new CloseReceiptHandler(),
  [FileSessionOp.Shutdown]: new DrainReceiptHandler(),
};
