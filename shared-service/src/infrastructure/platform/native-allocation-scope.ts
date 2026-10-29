import koffi from "koffi";

export class NativeAllocationScope {
  private readonly allocations: unknown[] = [];

  allocate(type: Parameters<typeof koffi.alloc>[0], length = 1): unknown {
    const pointer: unknown = koffi.alloc(type, length);
    this.allocations.push(pointer);
    return pointer;
  }

  release(): void {
    while (this.allocations.length > 0) {
      koffi.free(this.allocations[this.allocations.length - 1]);
      this.allocations.pop();
    }
  }
}
