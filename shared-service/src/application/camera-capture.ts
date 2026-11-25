export type CaptureFrame = Readonly<{ sequence: number; captured_at: string; received_ms: number; jpeg: Buffer }>;
const recentMs = 1500;
const waitMs = 2500;

export class CameraCapture {
  readonly #waiters = new Set<() => void>();
  readonly #abort = new AbortController();
  readonly closed: Promise<void>;
  #latest: CaptureFrame | undefined;
  #sequence = 0;
  #ended = false;

  constructor(frames: (signal: AbortSignal) => AsyncIterable<Buffer>) {
    this.closed = this.read(frames);
  }

  private notify(): void { for (const wait of this.#waiters) wait(); }

  private async read(frames: (signal: AbortSignal) => AsyncIterable<Buffer>): Promise<void> {
    try {
      for await (const jpeg of frames(this.#abort.signal)) {
        if (this.#abort.signal.aborted) break;
        this.#latest = { sequence: ++this.#sequence, captured_at: new Date().toISOString(), received_ms: performance.now(), jpeg };
        this.notify();
      }
    } catch {
      // Consumers receive a bounded unavailable result if the source fails.
    } finally {
      this.#ended = true;
      this.#latest = undefined;
      this.notify();
    }
  }

  get ended(): boolean { return this.#ended || this.#abort.signal.aborted; }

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

  stop(): void {
    this.#abort.abort();
    this.notify();
  }
}
