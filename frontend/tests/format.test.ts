import { describe, expect, it } from "vitest";
import { duration, inr, money, pct, tone } from "../src/lib/format";

describe("formatting", () => {
  it("formats rupees in the Indian system", () => {
    expect(inr(100000)).toBe("₹1,00,000.00");
    expect(inr(null)).toBe("—");
  });
  it("signs profit and loss", () => {
    expect(money(1234.5)).toBe("+₹1,234.50");
    expect(money(-56.1)).toBe("−₹56.10");
    expect(pct(-2.255)).toMatch(/^−2\.2[56]%$/);
    expect(tone(0)).toBe("flat");
  });
  it("formats durations", () => {
    expect(duration(90061)).toBe("1d 1h");
    expect(duration(3700)).toBe("1h 1m");
  });
});
