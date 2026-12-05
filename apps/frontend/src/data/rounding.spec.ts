import {
  billedTotalForJira,
  displayBilledTotal,
  isStale,
  rateFromSettings,
  roundBilled,
  RoundingMode,
  RoundingRate,
} from "./rounding";

describe("roundBilled", () => {
  it("nearest: 16 min -> 15 min", () => {
    expect(roundBilled(960, 15, "nearest")).toBe(900);
  });

  it("nearest: 29 min -> 30 min", () => {
    expect(roundBilled(1740, 15, "nearest")).toBe(1800);
  });

  it("nearest: an exact tie (7.5 min) rounds UP to 15 min", () => {
    expect(roundBilled(450, 15, "nearest")).toBe(900);
  });

  it("down: 5 min hits the floor rule -> 15 min, not 0", () => {
    expect(roundBilled(300, 15, "down")).toBe(900);
  });

  it("up: 5 min -> 15 min", () => {
    expect(roundBilled(300, 15, "up")).toBe(900);
  });

  it("nearest: 5 min (0.33 of an increment) -> floor rule -> 15 min", () => {
    expect(roundBilled(300, 15, "nearest")).toBe(900);
  });

  it("seconds <= 0 -> 0", () => {
    expect(roundBilled(0, 15, "nearest")).toBe(0);
    expect(roundBilled(0, 15, "up")).toBe(0);
    expect(roundBilled(0, 15, "down")).toBe(0);
    expect(roundBilled(-10, 15, "up")).toBe(0);
  });

  it("an exact multiple stays put in every mode", () => {
    expect(roundBilled(1800, 15, "nearest")).toBe(1800);
    expect(roundBilled(1800, 15, "up")).toBe(1800);
    expect(roundBilled(1800, 15, "down")).toBe(1800);
  });

  it("large values: 100h exact at a 60-min increment", () => {
    expect(roundBilled(360000, 60, "nearest")).toBe(360000);
    expect(roundBilled(360000, 60, "up")).toBe(360000);
    expect(roundBilled(360000, 60, "down")).toBe(360000);
  });

  it("1 second bills as one increment in every mode (floor rule)", () => {
    expect(roundBilled(1, 15, "up")).toBe(900);
    expect(roundBilled(1, 15, "down")).toBe(900);
    expect(roundBilled(1, 15, "nearest")).toBe(900);
  });

  it("up: any sub-multiple ceils to the next multiple", () => {
    expect(roundBilled(901, 15, "up")).toBe(1800);
    expect(roundBilled(1799, 15, "up")).toBe(1800);
  });

  it("down: any sub-multiple floors to the previous multiple", () => {
    expect(roundBilled(1799, 15, "down")).toBe(900);
    expect(roundBilled(901, 15, "down")).toBe(900);
  });

  it("nearest: just below the halfway point floors (floor rule -> one increment)", () => {
    expect(roundBilled(449, 15, "nearest")).toBe(900); // 7m29s -> 0, floor rule -> 900
  });

  it("nearest: just above the halfway point ceils", () => {
    expect(roundBilled(451, 15, "nearest")).toBe(900);
  });

  it("works with a 1-minute increment", () => {
    expect(roundBilled(61, 1, "up")).toBe(120);
    expect(roundBilled(61, 1, "down")).toBe(60);
    expect(roundBilled(61, 1, "nearest")).toBe(60);
    expect(roundBilled(90, 1, "nearest")).toBe(120); // 90s tie -> up
  });

  it("works with a 30-minute increment", () => {
    expect(roundBilled(1500, 30, "nearest")).toBe(1800); // 25 min -> 30 min
    expect(roundBilled(1499, 30, "nearest")).toBe(1800); // 24m59s is closer to 30 min
    expect(roundBilled(899, 30, "nearest")).toBe(1800); // 14m59s -> 0, floor rule -> 30 min
    expect(roundBilled(2700, 30, "nearest")).toBe(3600); // 45 min is an exact tie -> up
    expect(roundBilled(1500, 30, "down")).toBe(1800); // 25 min -> 0, floor rule -> 30 min
    expect(roundBilled(3599, 30, "down")).toBe(1800); // 59m59s -> 30 min
    expect(roundBilled(1500, 30, "up")).toBe(1800);
    expect(roundBilled(1801, 30, "up")).toBe(3600);
    expect(roundBilled(1801, 30, "down")).toBe(1800);
  });
});

describe("rateFromSettings", () => {
  it("rounding off -> null", () => {
    expect(rateFromSettings(false, 15, "nearest")).toBeNull();
  });

  it("a non-integer increment -> null", () => {
    expect(rateFromSettings(true, 12.5, "nearest")).toBeNull();
  });

  it("an increment <= 0 -> null", () => {
    expect(rateFromSettings(true, 0, "nearest")).toBeNull();
    expect(rateFromSettings(true, -15, "up")).toBeNull();
  });

  it("enabled with a valid increment -> the rate as configured", () => {
    expect(rateFromSettings(true, 15, "nearest")).toEqual({
      increment: 15,
      mode: "nearest",
    });
    expect(rateFromSettings(true, 6, "up")).toEqual({
      increment: 6,
      mode: "up",
    });
    expect(rateFromSettings(true, 30, "down")).toEqual({
      increment: 30,
      mode: "down",
    });
  });
});

describe("billedTotalForJira", () => {
  it("sums the billed snapshots when every entry has one", () => {
    expect(
      billedTotalForJira([
        { billed: 900, duration: 960 },
        { billed: 1800, duration: 1740 },
      ]),
    ).toBe(2700);
  });

  it("falls back to the exact duration when a billed value is NULL", () => {
    expect(
      billedTotalForJira([
        { billed: 900, duration: 960 },
        { billed: null, duration: 1740 },
      ]),
    ).toBe(2640);
  });

  it("an empty group totals 0", () => {
    expect(billedTotalForJira([])).toBe(0);
  });
});

describe("displayBilledTotal", () => {
  it("sums the billed snapshots when every entry has one", () => {
    expect(
      displayBilledTotal([
        { billed: 900, duration: 960 },
        { billed: 1800, duration: 1740 },
      ]),
    ).toBe(2700);
  });

  it("is null when ANY entry has a NULL billed value (no duration fallback)", () => {
    expect(
      displayBilledTotal([
        { billed: 900, duration: 960 },
        { billed: null, duration: 1740 },
      ]),
    ).toBeNull();
  });

  it("an empty group totals 0", () => {
    expect(displayBilledTotal([])).toBe(0);
  });
});

describe("isStale", () => {
  const entry = (
    billed: number | null,
    billedIncrement: number | null,
    billedMode: RoundingMode | null,
  ) => ({ billed, billedIncrement, billedMode });
  const rate: RoundingRate = { increment: 15, mode: "nearest" };

  it("a NULL billed (rounding off / not yet computed) is never stale", () => {
    expect(isStale(entry(null, null, null), rate)).toBe(false);
    expect(isStale(entry(null, null, null), null)).toBe(false);
  });

  it("a null current rate (rounding off) is never stale", () => {
    expect(isStale(entry(900, 15, "nearest"), null)).toBe(false);
  });

  it("the same rate is not stale", () => {
    expect(isStale(entry(900, 15, "nearest"), rate)).toBe(false);
  });

  it("a different increment is stale", () => {
    expect(
      isStale(entry(900, 15, "nearest"), { increment: 30, mode: "nearest" }),
    ).toBe(true);
  });

  it("a different mode is stale", () => {
    expect(
      isStale(entry(900, 15, "nearest"), { increment: 15, mode: "up" }),
    ).toBe(true);
  });

  it("a stored rate of null (billed set but no rate recorded) is not stale", () => {
    expect(isStale(entry(900, null, null), rate)).toBe(false);
    expect(isStale(entry(900, null, "nearest"), rate)).toBe(false);
    expect(isStale(entry(900, 15, null), rate)).toBe(false);
  });
});
