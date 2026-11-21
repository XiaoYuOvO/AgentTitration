import type { Clock } from "../../ports/clock.js";

export class RuntimeClock implements Clock {
  private readonly shutdown = new AbortController();
  now(): number { return Date.now(); }
  monotonicNow(): number { return performance.now(); }
  stop(): void { this.shutdown.abort(); }
  sleep(duration_ms: number, signal?: AbortSignal): Promise<void> {
    const control = signal ? AbortSignal.any([this.shutdown.signal, signal]) : this.shutdown.signal;
    if (control.aborted) return Promise.reject(new Error("Software wait stopped."));
    return new Promise((done, reject) => {
      const finish = () => { control.removeEventListener("abort", abort); done(); };
      const timer = setTimeout(finish, duration_ms);
      const abort = () => { clearTimeout(timer); control.removeEventListener("abort", abort); reject(new Error("Software wait stopped.")); };
      control.addEventListener("abort", abort, { once: true });
    });
  }
}

export { RuntimeClock as RuntimeWaitClock };
