import { describe, expect, it } from "vitest";
import { average, median } from "../src/status";

describe("average", () => {
  it("平均値を返す", () => {
    expect(average([10, 20, 30])).toBe(20);
  });
});

describe("median", () => {
  it("奇数個の中央値を数値順で返す", () => {
    expect(median([2, 100, 11])).toBe(11);
  });

  it("偶数個の中央値を返す", () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("入力配列を変更しない", () => {
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });
});
