import { isBillableIncrement, RoundingMode } from "./rounding";
import { SettingsService } from "./settings.service";

/**
 * The `settings` table is a key/value store of strings. This module is the
 * single place where a stored string becomes a typed value (`undefined` when
 * the row is unset or corrupt) and back, so no consumer re-tests `"1"` or
 * re-narrows a mode.
 *
 * It lives in `data/` on purpose: `RoundingService` and `JiraService` read the
 * same keys as the settings UI without importing the view layer.
 */

export type Theme = "system" | "light" | "dark";
export type Accent = "ember" | "moss" | "sky" | "slate";
/** The persisted timeline pane; its display labels stay in the feature layer. */
export type TimelineVariant = "week" | "day" | "month";

const THEMES: Theme[] = ["system", "light", "dark"];
export const ACCENTS: Accent[] = ["ember", "moss", "sky", "slate"];
const TIMELINE_VARIANT_VALUES: TimelineVariant[] = ["week", "day", "month"];

export const CORE_TIME_DEFAULTS = { start: "08:00", end: "18:00" };

export interface PersistedSettings {
  theme: Theme;
  accent: Accent;
  timelineVariant: TimelineVariant;
  coreStart: string;
  coreEnd: string;
  weekendVisible: boolean;
  /** Jira mode: an optional ticket key shown before the description. */
  jiraMode: boolean;
  /** Jira instance root (https://...); the backend appends /rest/api/2.
   *  Deliberately empty by default: the input is not prefilled with a company
   *  instance, it shows a generic placeholder until the user types their own. */
  jiraBase: string;
  /** Time rounding (ticket 03): round tracked time to a billable increment. */
  roundingEnabled: boolean;
  /** The billable increment in minutes (integer > 0). */
  roundingIncrement: number;
  /** How the increment is applied: up / down / nearest. */
  roundingMode: RoundingMode;
}

interface Codec<T> {
  parse: (raw: string | null) => T | undefined;
  format: (value: T) => string;
  fallback: T;
}

/** A stored value is valid only when it is one of `values`. */
function fromValues<T extends string>(
  values: readonly T[],
  fallback: T,
): Codec<T> {
  return {
    parse: (raw) => values.find((v) => v === raw),
    format: String,
    fallback,
  };
}

const flag: Codec<boolean> = {
  parse: (raw) => (raw === "1" ? true : raw === "0" ? false : undefined),
  format: (v) => (v ? "1" : "0"),
  fallback: false,
};

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

const clock: Codec<string> = {
  parse: (raw) => (raw !== null && HH_MM.test(raw) ? raw : undefined),
  format: String,
  fallback: CORE_TIME_DEFAULTS.start,
};

const text: Codec<string> = {
  parse: (raw) => (raw !== null && raw.trim() !== "" ? raw : undefined),
  format: String,
  fallback: "",
};

const ROUNDING_MODES: RoundingMode[] = ["up", "down", "nearest"];

const CODECS: { [K in keyof PersistedSettings]: Codec<PersistedSettings[K]> } =
  {
    theme: fromValues(THEMES, "system"),
    accent: fromValues(ACCENTS, "ember"),
    timelineVariant: fromValues(TIMELINE_VARIANT_VALUES, "week"),
    coreStart: clock,
    coreEnd: { ...clock, fallback: CORE_TIME_DEFAULTS.end },
    weekendVisible: { ...flag, fallback: true },
    jiraMode: flag,
    jiraBase: text,
    roundingEnabled: flag,
    roundingIncrement: {
      parse: (raw) =>
        isBillableIncrement(Number(raw)) ? Number(raw) : undefined,
      format: String,
      fallback: 15,
    },
    roundingMode: fromValues(ROUNDING_MODES, "nearest"),
  };

export type SettingKey = keyof PersistedSettings;

/** Every key's default; the signals start here, before the first read lands. */
export const SETTINGS_DEFAULTS: PersistedSettings = {
  theme: CODECS.theme.fallback,
  accent: CODECS.accent.fallback,
  timelineVariant: CODECS.timelineVariant.fallback,
  coreStart: CODECS.coreStart.fallback,
  coreEnd: CODECS.coreEnd.fallback,
  weekendVisible: CODECS.weekendVisible.fallback,
  jiraMode: CODECS.jiraMode.fallback,
  jiraBase: CODECS.jiraBase.fallback,
  roundingEnabled: CODECS.roundingEnabled.fallback,
  roundingIncrement: CODECS.roundingIncrement.fallback,
  roundingMode: CODECS.roundingMode.fallback,
};

/** The decoded stored value, or `undefined` when unset or corrupt. */
export async function decodeSetting<K extends SettingKey>(
  settings: SettingsService,
  key: K,
): Promise<PersistedSettings[K] | undefined> {
  return CODECS[key].parse(await settings.get(key));
}

/** The stored value, or the declared default when unset or corrupt. */
export async function readSetting<K extends SettingKey>(
  settings: SettingsService,
  key: K,
): Promise<PersistedSettings[K]> {
  const value = await decodeSetting(settings, key);
  return value ?? CODECS[key].fallback;
}

export async function writeSetting<K extends SettingKey>(
  settings: SettingsService,
  key: K,
  value: PersistedSettings[K],
): Promise<void> {
  await settings.set(key, CODECS[key].format(value));
}

/** A core window applies only when both halves are valid and ordered. */
export function parseCoreTimes(
  start: string,
  end: string,
): { start: string; end: string } | undefined {
  const from = clock.parse(start);
  const to = clock.parse(end);
  if (from === undefined || to === undefined || from >= to) return undefined;
  return { start: from, end: to };
}

/** The keys whose stored value decoded; an absent key keeps its default. */
export type StoredSettings = {
  [K in keyof PersistedSettings]?: PersistedSettings[K];
};

/** Reads every key in parallel and decodes it; absent = unset or corrupt. */
export async function readStoredSettings(
  settings: SettingsService,
): Promise<StoredSettings> {
  const [
    theme,
    accent,
    timelineVariant,
    coreStart,
    coreEnd,
    weekendVisible,
    jiraMode,
    jiraBase,
    roundingEnabled,
    roundingIncrement,
    roundingMode,
  ] = await Promise.all([
    decodeSetting(settings, "theme"),
    decodeSetting(settings, "accent"),
    decodeSetting(settings, "timelineVariant"),
    decodeSetting(settings, "coreStart"),
    decodeSetting(settings, "coreEnd"),
    decodeSetting(settings, "weekendVisible"),
    decodeSetting(settings, "jiraMode"),
    decodeSetting(settings, "jiraBase"),
    decodeSetting(settings, "roundingEnabled"),
    decodeSetting(settings, "roundingIncrement"),
    decodeSetting(settings, "roundingMode"),
  ]);
  // A stored window survives only when both halves are valid and ordered.
  const core = parseCoreTimes(coreStart ?? "", coreEnd ?? "");
  return {
    theme,
    accent,
    timelineVariant,
    coreStart: core?.start,
    coreEnd: core?.end,
    weekendVisible,
    jiraMode,
    jiraBase,
    roundingEnabled,
    roundingIncrement,
    roundingMode,
  };
}
