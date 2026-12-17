import {
  billedSecondsFor,
  billedSecondsForJira,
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

describe("billedSecondsFor", () => {
  const up15: RoundingRate = { increment: 15, mode: "up" };

  it("rounds the exact total ONCE — the members are not rounded first", () => {
    // The reported bug: 3:06:00 -> (3:15) plus 3s -> (0:15) summed to 3:30.
    // The group total must be roundBilled(3:06:03) = 3:15, not 3:15 + 0:15.
    expect(billedSecondsFor([{ duration: 11160 }, { duration: 3 }], up15)).toBe(
      11700,
    );
  });

  it("is null when the rate is null (rounding off)", () => {
    expect(billedSecondsFor([{ duration: 100 }], null)).toBeNull();
  });

  it("a single entry equals its own rounding", () => {
    expect(
      billedSecondsFor([{ duration: 960 }], { increment: 15, mode: "nearest" }),
    ).toBe(900);
  });

  it("an empty group under a rate totals 0", () => {
    expect(billedSecondsFor([], up15)).toBe(0);
  });
});

describe("billedSecondsForJira", () => {
  it("rounds the exact total once under the rate", () => {
    expect(
      billedSecondsForJira(
        [{ duration: 11160 }, { duration: 3 }],
        { increment: 15, mode: "up" },
      ),
    ).toBe(11700);
  });

  it("falls back to the exact total when rounding is off", () => {
    expect(billedSecondsForJira([{ duration: 1800 }, { duration: 3 }], null)).toBe(
      1803,
    );
  });

  it("an empty group totals 0", () => {
    expect(billedSecondsForJira([], { increment: 15, mode: "up" })).toBe(0);
    expect(billedSecondsForJira([], null)).toBe(0);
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
