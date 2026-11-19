import { SerialPort } from "serialport";
import { ByteWriteOutcome } from "../../ports/device.js";
import type { ByteTransport, ByteWriteResult } from "../../ports/device.js";

export enum VirtualSerialCode {
  Closed = "CLOSED",
  PortError = "PORT_ERROR",
  WriteLimit = "WRITE_LIMIT",
  WriteFailed = "WRITE_FAILED",
}
const emulated = /^COM0COM\\PORT\\CNC([AB])([0-9]+)$/i;
const comName = /^COM[1-9][0-9]*$/;

type Endpoint = Readonly<{ path: string; pnpId: string }>;
export async function verifyVirtualSerialPair(names: readonly string[]): Promise<readonly [Endpoint, Endpoint]> {
  if (names.length !== 2 || names[0] === names[1] || names.some(name => !comName.test(name))) throw new Error("Two distinct COM names are required.");
  const ports = await SerialPort.list();
  const [first, second] = names.map(name => ports.find(port => port.path === name));
  const left = emulated.exec(first?.pnpId ?? ""), right = emulated.exec(second?.pnpId ?? "");
  if (!first?.pnpId || !second?.pnpId || !left || !right || left[1]!.toUpperCase() === right[1]!.toUpperCase() || left[2] !== right[2]) {
    throw new Error("COM names do not identify the two endpoints of one com0com pair.");
  }
  return [{ path: first.path, pnpId: first.pnpId }, { path: second.path, pnpId: second.pnpId }];
}

const notWritten = (code: VirtualSerialCode): ByteWriteResult => ({ outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code });
const uncertain = (code: VirtualSerialCode): ByteWriteResult => ({ outcome: ByteWriteOutcome.PossiblyWritten, bytes_written: null, code });

class VirtualSerialTransport implements ByteTransport {
  private readonly bytesListeners = new Set<(bytes: Uint8Array) => void>();
  private readonly closeListeners = new Set<(code: VirtualSerialCode) => void>();
  private readonly pending = new Set<(result: ByteWriteResult) => void>();
  private closed: VirtualSerialCode | null = null;
  private closing: Promise<void> | null = null;

  constructor(private readonly port: SerialPort) {
    port.on("data", (data: Buffer) => { if (this.closed === null) for (const listener of this.bytesListeners) listener(Uint8Array.from(data)); });
    port.on("close", () => this.invalidate(VirtualSerialCode.Closed));
    port.on("error", () => this.fail(VirtualSerialCode.PortError));
  }

  write(bytes: Uint8Array): Promise<ByteWriteResult> {
    if (this.closed || !this.port.isOpen) return Promise.resolve(notWritten(this.closed ?? VirtualSerialCode.Closed));
    if (bytes.byteLength < 1 || bytes.byteLength > 8192 || this.pending.size >= 32) return Promise.resolve(notWritten(VirtualSerialCode.WriteLimit));
    const buffer = Buffer.from(bytes);
    return new Promise(resolve => {
      const finish = (result: ByteWriteResult) => { if (this.pending.delete(finish)) resolve(result); };
      this.pending.add(finish);
      try {
        this.port.write(buffer, error => {
          if (error) { this.fail(VirtualSerialCode.WriteFailed); return; }
          if (this.closed) return;
          this.port.drain(drainError => {
            if (drainError) this.fail(VirtualSerialCode.WriteFailed);
            else finish({ outcome: ByteWriteOutcome.Written, bytes_written: buffer.byteLength, code: null });
          });
        });
      } catch { this.fail(VirtualSerialCode.WriteFailed); }
    });
  }

  onBytes(listener: (bytes: Uint8Array) => void): () => void {
    this.bytesListeners.add(listener);
    return () => { this.bytesListeners.delete(listener); };
  }

  onClose(listener: (code: VirtualSerialCode) => void): () => void {
    this.closeListeners.add(listener);
    return () => { this.closeListeners.delete(listener); };
  }

  close(): Promise<void> {
    this.invalidate(VirtualSerialCode.Closed);
    this.closing ??= new Promise((resolve, reject) => {
      if (!this.port.isOpen) { resolve(); return; }
      this.port.close(error => { if (error) reject(error); else resolve(); });
    });
    return this.closing;
  }

  private fail(code: VirtualSerialCode): void {
    this.invalidate(code);
    void this.close().catch(() => {});
  }

  private invalidate(code: VirtualSerialCode): void {
    if (this.closed) return;
    this.closed = code;
    for (const finish of this.pending) finish(uncertain(code));
    for (const listener of this.closeListeners) listener(code);
    this.bytesListeners.clear();
    this.closeListeners.clear();
  }
}

export async function openVirtualSerialTransport(endpoint: Endpoint): Promise<ByteTransport> {
  const matching = (await SerialPort.list()).find(port => port.path === endpoint.path && port.pnpId === endpoint.pnpId);
  if (!matching?.pnpId || !emulated.test(matching.pnpId)) throw new Error("Virtual serial endpoint identity changed.");
  const port = new SerialPort({ path: endpoint.path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: "none", lock: true, autoOpen: false });
  const transport = new VirtualSerialTransport(port);
  await new Promise<void>((resolve, reject) => port.open(error => { if (error) reject(error); else resolve(); }));
  return transport;
}
