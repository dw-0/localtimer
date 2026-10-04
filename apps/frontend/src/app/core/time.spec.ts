import {
  ROUNDING_15_MIN,
  ROUNDING_1_H,
  ROUNDING_OFF,
  ROUNDING_OPTIONS,
  clock,
  dateTime,
  dayLabel,
  dayOf,
  daySummary,
  durationHms,
  parseRounding,
  toLocalIso,
} from "./time";

describe("durationHms", () => {
  it("formats exact seconds as HH:MM:SS", () => {
    expect(durationHms(7509)).toBe("02:05:09");
    expect(durationHms(3600)).toBe("01:00:00");
    expect(durationHms(309)).toBe("00:05:09");
    expect(durationHms(60)).toBe("00:01:00");
    expect(durationHms(9)).toBe("00:00:09");
    expect(durationHms(0)).toBe("00:00:00");
  });

  it("never formats a negative duration", () => {
    expect(durationHms(-5)).toBe("00:00:00");
  });

  it("leaves stored seconds exact when rounding is off", () => {
    expect(durationHms(61, ROUNDING_OFF)).toBe("00:01:01");
    expect(durationHms(7509, 0)).toBe("02:05:09");
  });

  it("rounds the total to the 15 min step (nearest, half rounds up)", () => {
    expect(durationHms(800, ROUNDING_15_MIN)).toBe("00:15:00");
    expect(durationHms(480, ROUNDING_15_MIN)).toBe("00:15:00");
    expect(durationHms(420, ROUNDING_15_MIN)).toBe("00:00:00");
    expect(durationHms(1440, ROUNDING_15_MIN)).toBe("00:30:00");
  });

  it("rounds the total to the 1 h step (nearest, half rounds up)", () => {
    expect(durationHms(5400, ROUNDING_1_H)).toBe("02:00:00");
    expect(durationHms(2700, ROUNDING_1_H)).toBe("01:00:00");
    expect(durationHms(1800, ROUNDING_1_H)).toBe("01:00:00");
    expect(durationHms(1799, ROUNDING_1_H)).toBe("00:00:00");
  });

  it("rounds the sum, not the sum of rounded parts", () => {
    // three 8-minute entries: each rounded alone is 15m (45m),
    // but the 1440 s sum rounds to 30m
    expect(durationHms(480 + 480 + 480, ROUNDING_15_MIN)).toBe("00:30:00");
  });
});

describe("daySummary", () => {
  it("drops seconds", () => {
    expect(daySummary(5045)).toBe("1 h 24 min");
    expect(daySummary(59)).toBe("0 h 00 min");
  });

  it("rounds the sum, not the sum of rounded parts", () => {
    expect(daySummary(480 + 480 + 480, ROUNDING_15_MIN)).toBe("0 h 30 min");
  });
});

describe("clock", () => {
  it("formats the local clock part", () => {
    expect(clock(new Date(2026, 0, 15, 9, 5))).toBe("09:05");
  });
});

describe("dateTime", () => {
  it("combines the day label and the clock", () => {
    const d = new Date();
    d.setHours(12, 35, 0, 0);
    expect(dateTime(d)).toBe("Today · 12:35");
  });
});

describe("dayLabel", () => {
  it("labels today and yesterday", () => {
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    expect(dayLabel(dayOf(today))).toBe("Today");
    expect(dayLabel(dayOf(yesterday))).toBe("Yesterday");
  });
});

describe("dayOf", () => {
  it("takes the local date part of the stored ISO 8601 offset time", () => {
    expect(dayOf("2026-10-02T23:59:00+02:00")).toBe("2026-10-02");
    expect(dayOf("2026-12-31T00:00:01+01:00")).toBe("2026-12-31");
  });

  it("takes the local date of a Date", () => {
    expect(dayOf(new Date(2026, 0, 15, 10, 30))).toBe("2026-01-15");
  });

  it("stays with the local date of toLocalIso", () => {
    expect(dayOf(toLocalIso(new Date(2026, 0, 15, 10, 30, 45)))).toBe(
      "2026-01-15",
    );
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
});

describe("rounding steps", () => {
  it("offers off, 15 min, and 1 h", () => {
    expect(ROUNDING_OPTIONS.map((o) => o.value)).toEqual([
      ROUNDING_OFF,
      ROUNDING_15_MIN,
      ROUNDING_1_H,
    ]);
  });

  it("parses the stored setting", () => {
    expect(parseRounding("off")).toBe(ROUNDING_OFF);
    expect(parseRounding("900")).toBe(ROUNDING_15_MIN);
    expect(parseRounding("3600")).toBe(ROUNDING_1_H);
    expect(parseRounding("garbage")).toBe(ROUNDING_OFF);
  });
});
