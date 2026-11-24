import { SerialPort } from "serialport";
import { ByteWriteOutcome } from "../../ports/device.js";
import type { ByteTransport, ByteWriteResult } from "../../ports/device.js";

export enum SerialCode {
  Closed = "CLOSED",
  PortError = "PORT_ERROR",
  WriteLimit = "WRITE_LIMIT",
  WriteFailed = "WRITE_FAILED",
}
const notWritten = (code: SerialCode): ByteWriteResult => ({ outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code });
const uncertain = (code: SerialCode): ByteWriteResult => ({ outcome: ByteWriteOutcome.PossiblyWritten, bytes_written: null, code });

class SerialTransport implements ByteTransport {
  private readonly bytesListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<(code: SerialCode) => void>();
  private readonly pending = new Set<(result: ByteWriteResult) => void>();
  private closed: SerialCode | null = null;
  private closing: Promise<void> | null = null;

  constructor(private readonly port: SerialPort) {
    port.on("data", (data: Buffer) => { if (this.closed === null) for (const listener of this.bytesListeners) listener(Uint8Array.from(data)); });
    port.on("close", () => this.invalidate(SerialCode.Closed));
    port.on("error", () => this.fail(SerialCode.PortError));
  }

  write(bytes: Uint8Array): Promise<ByteWriteResult> {
    if (this.closed || !this.port.isOpen) return Promise.resolve(notWritten(this.closed ?? SerialCode.Closed));
    if (bytes.byteLength < 1 || bytes.byteLength > 8192 || this.pending.size >= 32) return Promise.resolve(notWritten(SerialCode.WriteLimit));
    const buffer = Buffer.from(bytes);
    return new Promise(resolve => {
      const finish = (result: ByteWriteResult) => { if (this.pending.delete(finish)) resolve(result); };
      this.pending.add(finish);
      try {
        this.port.write(buffer, error => {
          if (error) { this.fail(SerialCode.WriteFailed); return; }
          if (this.closed) return;
          this.port.drain(drainError => {
            if (drainError) this.fail(SerialCode.WriteFailed);
            else finish({ outcome: ByteWriteOutcome.Written, bytes_written: buffer.byteLength, code: null });
          });
        });
      } catch { this.fail(SerialCode.WriteFailed); }
    });
  }

  onBytes(listener: (bytes: Uint8Array) => void): () => void {
    this.bytesListeners.add(listener);
    return () => { this.bytesListeners.delete(listener); };
  }

  onClose(listener: (code: SerialCode) => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  close(): Promise<void> {
    this.invalidate(SerialCode.Closed);
    this.closing ??= new Promise<void>((resolve, reject) => {
      if (!this.port.isOpen) { resolve(); return; }
      this.port.close(error => { if (error) reject(error); else resolve(); });
    }).catch(error => { this.closing = null; throw error; });
    return this.closing;
  }

  private fail(code: SerialCode): void {
    this.invalidate(code);
    void this.close().catch(() => {});
  }

  private invalidate(code: SerialCode): void {
    if (this.closed) return;
    this.closed = code;
    for (const finish of this.pending) finish(uncertain(code));
    for (const listener of this.closeListeners) listener(code);
    this.bytesListeners.clear();
    this.closeListeners.clear();
  }
}

export async function openSerialByteTransport(path: string): Promise<ByteTransport> {
  const port = new SerialPort({ path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none", lock: true, autoOpen: false });
  const transport = new SerialTransport(port);
  await new Promise<void>((resolve, reject) => port.open(error => { if (error) reject(error); else resolve(); }));
  return transport;
}
