import koffi from "koffi";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NativeAllocationScope } from "../../src/infrastructure/platform/native-allocation-scope.js";

afterEach(() => vi.restoreAllMocks());

describe("原生调用内存登记", () => {
  it("每次调用独立登记并按逆序释放", () => {
    const first = {}, second = {}, other = {};
    const allocate = vi.spyOn(koffi, "alloc").mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(other);
    const free = vi.spyOn(koffi, "free").mockImplementation(() => {});
    const memory = new NativeAllocationScope(), separate = new NativeAllocationScope();
    expect(memory.allocate("uint8_t", 8)).toBe(first);
    expect(memory.allocate("uint16_t", 4)).toBe(second);
    separate.allocate("uint8_t");
    expect(allocate.mock.calls).toEqual([["uint8_t", 8], ["uint16_t", 4], ["uint8_t", 1]]);
    memory.release();
    memory.release();
    expect(free.mock.calls).toEqual([[second], [first]]);
    separate.release();
    expect(free.mock.calls).toEqual([[second], [first], [other]]);
  });

  it("释放失败保留失败项，后续释放不重复处理成功项", () => {
    const first = {}, second = {}, third = {}, failure = new Error("free failed");
    vi.spyOn(koffi, "alloc").mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(third);
    const free = vi.spyOn(koffi, "free").mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw failure; });
    const memory = new NativeAllocationScope();
    memory.allocate("uint8_t");
    memory.allocate("uint8_t");
    memory.allocate("uint8_t");
    expect(() => memory.release()).toThrow(failure);
    expect(free.mock.calls).toEqual([[third], [second]]);
    free.mockImplementation(() => {});
    memory.release();
    expect(free.mock.calls).toEqual([[third], [second], [second], [first]]);
  });
});
