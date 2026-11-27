import type { SyncPayload } from "../../../../contracts/src/device-results.js";

export class RetainedResultSchedule {
  private readonly entries = new Map<number, { due: number; failures: number }>();
  private highWater = 0;
  get size() { return this.entries.size; }
  synchronize(state: Pick<SyncPayload, "last_received_id" | "active_id" | "active_control_id" | "last_terminal_id">) {
    if (state.last_received_id < this.highWater) this.clear();
    this.highWater = state.last_received_id;
    for (const id of [state.active_id, state.active_control_id, state.last_terminal_id])
      if (id && !this.entries.has(id)) this.entries.set(id, { due: 0, failures: 0 });
  }
  ready(now: number) { return [...this.entries].filter(([, entry]) => entry.due <= now).map(([id]) => id); }
  defer(id: number, now: number) {
    const entry = this.entries.get(id);
    if (entry) { entry.due = now + Math.min(30_000, 2_000 * 2 ** Math.min(entry.failures, 4)); entry.failures++; }
  }
  complete(id: number) { this.entries.delete(id); }
  clear() { this.entries.clear(); }
}
