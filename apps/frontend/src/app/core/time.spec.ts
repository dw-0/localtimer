import {
  GOAL_SECONDS,
  clock,
  dateTime,
  dayLabel,
  dayOf,
  dayShift,
  daySummary,
  durationHms,
  monthOf,
  pad2,
  toLocalIso,
  weekOf,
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
});

describe("daySummary", () => {
  it("drops seconds", () => {
    expect(daySummary(5045)).toBe("1 h 24 min");
    expect(daySummary(59)).toBe("0 h 00 min");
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

  it("appends the year only for days in another year", () => {
    const daysAgo = (n: number) => {
      const d = new Date();
      d.setDate(d.getDate() - n);
      return d;
    };
    // 400 days back is always a different year, so the year shows.
    expect(dayLabel(dayOf(daysAgo(400)))).toMatch(/\d{4}$/);
    const back = daysAgo(200);
    const hasYear = back.getFullYear() !== new Date().getFullYear();
    expect(dayLabel(dayOf(back)).match(/\d{4}$/) !== null).toBe(hasYear);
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

describe("weekOf / monthOf", () => {
  it("keys Mon–Sun weeks by the Monday, accepting Date and epoch ms", () => {
    // 2026-10-01 is a Thursday; its week starts Monday 2026-09-28
    expect(weekOf(new Date(2026, 9, 1))).toBe("2026-09-28");
    expect(weekOf(new Date(2026, 9, 1).getTime())).toBe("2026-09-28");
    expect(weekOf(new Date(2026, 9, 5))).toBe("2026-10-05"); // Monday itself
    expect(weekOf(new Date(2026, 9, 11))).toBe("2026-10-05"); // Sunday stays in the week
    expect(weekOf(new Date(2026, 9, 12))).toBe("2026-10-12"); // next Monday
  });

  it("keys calendar months by YYYY-MM", () => {
    expect(monthOf(new Date(2026, 0, 1))).toBe("2026-01");
    expect(monthOf(new Date(2026, 11, 31))).toBe("2026-12");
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

describe("dayShift", () => {
  it("shifts a local YYYY-MM-DD day by whole days, across month and year boundaries", () => {
    expect(dayShift("2026-08-01", -1)).toBe("2026-07-31");
    expect(dayShift("2026-08-01", 1)).toBe("2026-08-02");
    expect(dayShift("2026-03-01", -1)).toBe("2026-02-28");
    expect(dayShift("2024-03-01", -1)).toBe("2024-02-29");
    expect(dayShift("2027-01-01", -1)).toBe("2026-12-31");
    expect(dayShift("2026-08-01", -90)).toBe("2026-05-03");
  });
});

describe("GOAL_SECONDS", () => {
  it("is the single 8 h day-goal constant used by the day-report budget", () => {
    expect(GOAL_SECONDS).toBe(8 * 3600);
  });
});

describe("pad2", () => {
  it("zero-pads to two digits and passes longer values through", () => {
    expect(pad2(0)).toBe("00");
    expect(pad2(5)).toBe("05");
    expect(pad2(42)).toBe("42");
    expect(pad2(100)).toBe("100");
  });
});
