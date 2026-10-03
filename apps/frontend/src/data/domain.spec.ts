import {
  ROUNDING_15_MIN,
  ROUNDING_1_H,
  ROUNDING_OFF,
  dayOf,
  formatDuration,
  roundSeconds,
  toLocalIso,
} from "./domain";

describe("formatDuration", () => {
  it("formats exact seconds as h/m/s, omitting zero leading units", () => {
    expect(formatDuration(7509)).toBe("2h 05m 09s");
    expect(formatDuration(3600)).toBe("1h 00m 00s");
    expect(formatDuration(309)).toBe("5m 09s");
    expect(formatDuration(60)).toBe("1m 00s");
    expect(formatDuration(9)).toBe("9s");
    expect(formatDuration(0)).toBe("0s");
  });

  it("never formats a negative duration", () => {
    expect(formatDuration(-5)).toBe("0s");
  });

  it("leaves stored seconds exact when rounding is off", () => {
    expect(formatDuration(61, ROUNDING_OFF)).toBe("1m 01s");
    expect(formatDuration(7509, 0)).toBe("2h 05m 09s");
  });

  it("rounds to the 15 min step (nearest, half rounds up)", () => {
    expect(formatDuration(800, ROUNDING_15_MIN)).toBe("15m 00s");
    expect(formatDuration(480, ROUNDING_15_MIN)).toBe("15m 00s");
    expect(formatDuration(420, ROUNDING_15_MIN)).toBe("0s");
    expect(formatDuration(1440, ROUNDING_15_MIN)).toBe("30m 00s");
  });

  it("rounds to the 1 h step (nearest, half rounds up)", () => {
    expect(formatDuration(5400, ROUNDING_1_H)).toBe("2h 00m 00s");
    expect(formatDuration(2700, ROUNDING_1_H)).toBe("1h 00m 00s");
    expect(formatDuration(1800, ROUNDING_1_H)).toBe("1h 00m 00s");
    expect(formatDuration(1799, ROUNDING_1_H)).toBe("0s");
  });
});

describe("toLocalIso", () => {
  it("serializes with the local date and a UTC offset suffix", () => {
    const d = new Date(2026, 0, 15, 10, 30, 45);
    expect(toLocalIso(d)).toMatch(/^2026-01-15T10:30:45[+-]\d{2}:\d{2}$/);
  });

  it("round-trips to the same instant", () => {
    const d = new Date(2026, 0, 15, 10, 30, 45);
    expect(new Date(toLocalIso(d)).getTime()).toBe(d.getTime());
  });

  it("keeps dayOf on the local date", () => {
    expect(dayOf(toLocalIso(new Date(2026, 0, 15, 10, 30, 45)))).toBe(
      "2026-01-15",
    );
  });
});

describe("roundSeconds", () => {
  it("returns exact seconds when the step is 0", () => {
    expect(roundSeconds(1440, 0)).toBe(1440);
  });

  it("rounds the sum, not the sum of rounded parts", () => {
    // three 8-minute entries: each rounds to 15m (45m total),
    // but the 1440s sum rounds to 30m
    expect(roundSeconds(480, ROUNDING_15_MIN)).toBe(900);
    expect(roundSeconds(480 * 3, ROUNDING_15_MIN)).toBe(1800);
    expect(formatDuration(480 * 3, ROUNDING_15_MIN)).toBe("30m 00s");
  });
});
