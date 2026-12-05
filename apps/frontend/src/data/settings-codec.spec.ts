import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "./executor";
import {
  decodeSetting,
  readStoredSettings,
  SETTINGS_DEFAULTS,
  writeSetting,
  type SettingKey,
} from "./settings-codec";
import { SettingsService } from "./settings.service";

const KEYS: SettingKey[] = [
  "theme",
  "accent",
  "timelineVariant",
  "coreStart",
  "coreEnd",
  "weekendVisible",
  "jiraMode",
  "jiraBase",
  "roundingEnabled",
  "roundingIncrement",
  "roundingMode",
];

const VALUES = {
  theme: "dark",
  accent: "moss",
  timelineVariant: "month",
  coreStart: "07:15",
  coreEnd: "19:45",
  weekendVisible: false,
  jiraMode: true,
  jiraBase: "https://jira.example.com",
  roundingEnabled: true,
  roundingIncrement: 30,
  roundingMode: "up",
} as const;

describe("settings codec", () => {
  let settings: SettingsService;

  beforeEach(async () => {
    await TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [{ provide: EXECUTOR, useValue: new NodeSqliteExecutor() }],
    }).compileComponents();
    settings = TestBed.inject(SettingsService);
  });

  it("round-trips every key through the same declaration", async () => {
    for (const key of KEYS) {
      await writeSetting(settings, key, VALUES[key]);
    }
    expect(await readStoredSettings(settings)).toEqual(VALUES);
  });

  it("decodes an unset or corrupt value as undefined, so the caller keeps its default", async () => {
    for (const key of KEYS) {
      expect(await decodeSetting(settings, key)).toBeUndefined();
      // `jiraBase` accepts any non-blank text, so a blank row stands in for a
      // corrupt one there.
      await settings.set(key, key === "jiraBase" ? "  " : "garbage");
      expect(await decodeSetting(settings, key)).toBeUndefined();
    }
  });

  it("applies a stored core window only when both halves are valid and ordered", async () => {
    await settings.set("coreStart", "18:00");
    await settings.set("coreEnd", "08:00");
    expect(await readStoredSettings(settings)).toEqual({});

    await settings.set("coreStart", "09:00");
    await settings.set("coreEnd", "garbage");
    expect(await readStoredSettings(settings)).toEqual({});
  });

  it("declares a default for every key", () => {
    for (const key of KEYS) {
      expect(SETTINGS_DEFAULTS[key]).toBeDefined();
    }
  });
});
