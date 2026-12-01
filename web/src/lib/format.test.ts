import { describe, expect, it } from "vitest";
import { countdown, formatAmount, formatDuration, formatSplit, parseAmount, quote, timeAgo } from "./format";

describe("parseAmount", () => {
  it("parses plain and decimal input into 6-decimal units", () => {
    expect(parseAmount("20")).toBe(20_000_000n);
    expect(parseAmount("12.5")).toBe(12_500_000n);
    expect(parseAmount(".5")).toBe(500_000n);
    expect(parseAmount("0.000001")).toBe(1n);
    expect(parseAmount("1,000")).toBe(1_000_000_000n);
    expect(parseAmount(" 3 ")).toBe(3_000_000n);
  });

  it("rejects anything that is not a positive amount the token can represent", () => {
    for (const bad of ["", ".", "0", "0.0", "-1", "1e3", "abc", "1.2.3", "0.0000001", "12..5"]) {
      expect(parseAmount(bad), bad).toBeUndefined();
    }
  });
});

describe("quote", () => {
  it("takes the 0.1% solver fee from the output", () => {
    expect(quote(20_000_000n)).toEqual({ output: 19_980_000n, fee: 20_000n });
  });

  it("never gives more than the input and the parts always add up", () => {
    for (const input of [1n, 7n, 999n, 1_000n, 123_456_789n]) {
      const { output, fee } = quote(input);
      expect(output + fee).toBe(input);
      expect(output <= input).toBe(true);
    }
  });
});

describe("formatAmount", () => {
  it("trims zeros and groups thousands", () => {
    expect(formatAmount(19_980_000n)).toBe("19.98");
    expect(formatAmount(10_000_000_000n)).toBe("10,000");
    expect(formatAmount(12_487_500n, 6)).toBe("12.4875");
    expect(formatAmount(12_487_500n)).toBe("12.48");
    expect(formatAmount(0n)).toBe("0");
  });
});

describe("time formatting", () => {
  it("formats durations and splits", () => {
    expect(formatDuration(1310)).toBe("1.31 s");
    expect(formatDuration(64_000)).toBe("1 min 04 s");
    expect(formatDuration(-1)).toBe("–");
    expect(formatSplit(4370)).toBe("+4.37");
  });

  it("formats relative times and countdowns", () => {
    const now = 1_000_000_000;
    expect(timeAgo(now / 1000 - 2, now)).toBe("just now");
    expect(timeAgo(now / 1000 - 90, now)).toBe("1 min ago");
    expect(timeAgo(now / 1000 - 7200, now)).toBe("2 h ago");
    expect(countdown(now / 1000 + 125, now)).toBe("2:05");
    expect(countdown(now / 1000 - 5, now)).toBe("0:00");
  });
});
