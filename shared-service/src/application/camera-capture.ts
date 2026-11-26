import type { VisionCameraStream } from "../../../contracts/src/usb-camera.js";
import type { RawCameraFormat, RawCameraStream, SharedCameraBuffer } from "../ports/camera.js";

export type CaptureFrame = Readonly<{ sequence: number; captured_at: string; received_ms: number; jpeg: Buffer }>;
export type RawCaptureSample = Readonly<{ sequence: number; captured_at: string; received_ms: number; bgr24: Buffer; format: RawCameraFormat }>;
const recentMs = 1500;
const waitMs = 2500;

export class CameraCapture {
  readonly #waiters = new Set<() => void>();
  readonly #abort = new AbortController();
  readonly closed: Promise<void>;
  #latest: CaptureFrame | undefined;
  #shared: SharedCameraBuffer | undefined;
  #sequence = 0;
  #ended = false;
  #readyResolve: ((stream: SharedCameraBuffer | null) => void) | undefined;
  readonly #ready: Promise<SharedCameraBuffer | null>;

  constructor(source: ((signal: AbortSignal) => AsyncIterable<Buffer>) | ((signal: AbortSignal) => Promise<RawCameraStream>)) {
    this.#ready = new Promise(resolve => { this.#readyResolve = resolve; });
    this.closed = this.read(source);
  }

  private notify(): void { for (const wait of this.#waiters) wait(); }

  private async read(source: ((signal: AbortSignal) => AsyncIterable<Buffer>) | ((signal: AbortSignal) => Promise<RawCameraStream>)): Promise<void> {
    try {
      const opened = await source(this.#abort.signal);
      if (Symbol.asyncIterator in opened) {
        this.#readyResolve?.(null);
        this.#readyResolve = undefined;
        for await (const jpeg of opened) {
          if (this.#abort.signal.aborted) break;
          this.#latest = { sequence: ++this.#sequence, captured_at: new Date().toISOString(), received_ms: performance.now(), jpeg };
          this.notify();
        }
      } else {
        const buffer = opened.shared;
        this.#shared = buffer;
        this.#readyResolve?.(buffer);
        this.#readyResolve = undefined;
        for await (const bgr24 of opened.frames) {
          if (this.#abort.signal.aborted) break;
          this.#sequence = buffer.write(bgr24, Date.now());
          this.notify();
        }
      }
    } catch {
      this.#readyResolve?.(null);
      this.#readyResolve = undefined;
    } finally {
      this.#ended = true;
      this.#latest = undefined;
      this.#shared?.close();
      this.#shared = undefined;
      this.notify();
    }
  }

  get ended(): boolean { return this.#ended || this.#abort.signal.aborted; }

  async descriptor(camera_id: string, abort?: AbortSignal): Promise<VisionCameraStream | null> {
    if (this.ended || abort?.aborted) return null;
    if (this.#shared) return this.#shared.descriptor(camera_id);
    let cancel: (() => void) | undefined;
    try {
      const buffer = await Promise.race([this.#ready, new Promise<null>(resolve => {
        cancel = () => resolve(null);
        abort?.addEventListener("abort", cancel, { once: true });
      })]);
      return buffer && !this.ended ? buffer.descriptor(camera_id) : null;
    } finally {
      if (cancel) abort?.removeEventListener("abort", cancel);
    }
  }

  next(after: number, abort?: AbortSignal): Promise<CaptureFrame | undefined> {
    return new Promise(resolve => {
      const finish = (frame?: CaptureFrame) => {
        clearTimeout(timer);
        this.#waiters.delete(check);
        abort?.removeEventListener("abort", check);
        resolve(frame);
      };
      const check = () => {
        if (this.#ended || this.#abort.signal.aborted || abort?.aborted) return finish();
        const frame = this.#latest;
        if (frame && frame.sequence > after && performance.now() - frame.received_ms <= recentMs) finish(frame);
      };
      const timer = setTimeout(finish, waitMs);
      this.#waiters.add(check);
      abort?.addEventListener("abort", check, { once: true });
      check();
    });
  }

  nextRaw(after: number, abort?: AbortSignal): Promise<RawCaptureSample | undefined> {
    return new Promise(resolve => {
      const finish = (sample?: RawCaptureSample) => {
        clearTimeout(timer);
        this.#waiters.delete(check);
        abort?.removeEventListener("abort", check);
        resolve(sample);
      };
      const check = () => {
        if (this.#ended || this.#abort.signal.aborted || abort?.aborted) return finish();
        const sample = this.#shared?.latest();
        if (sample && sample.sequence > after && performance.now() - sample.received_ms <= recentMs) {
          finish({ sequence: sample.sequence, captured_at: sample.captured_at, received_ms: sample.received_ms, bgr24: sample.bgr24, format: sample.format });
        }
      };
      const timer = setTimeout(finish, waitMs);
      this.#waiters.add(check);
      abort?.addEventListener("abort", check, { once: true });
      check();
    });
  }

  stop(): void {
    this.#abort.abort();
    this.notify();
  }
}
