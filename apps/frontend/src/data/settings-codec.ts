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
  /** Tag-report chip selection, in click order; empty = no filter. */
  tagReportTags: number[];
  /** Tag-report project scope; 0 = all projects. */
  tagReportProject: number;
  /** Tag groups folded shut in the tag report dialog. */
  tagReportCollapsed: number[];
  /** Decimal-hours display in the tag report. */
  tagReportDecimal: boolean;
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

/**
 * The tag-report selection as a JSON array of positive integer tag ids,
 * deduped and click-ordered. Corrupt or non-array rows decode to `undefined`
 * so the default (no filter) wins.
 */
const tagIdList: Codec<number[]> = {
  parse: (raw) => {
    if (raw === null) return undefined;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!Array.isArray(parsed)) return undefined;
    const ids = parsed.filter((v): v is number => Number.isInteger(v) && v > 0);
    return [...new Set(ids)];
  },
  format: (v) => JSON.stringify(v),
  fallback: [] as number[],
};

/** Project scope as a positive integer id; `0` means "all projects". */
const projectIdOrZero: Codec<number> = {
  parse: (raw) => {
    if (raw === null) return undefined;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : undefined;
  },
  format: String,
  fallback: 0,
};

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
    tagReportTags: tagIdList,
    tagReportProject: projectIdOrZero,
    tagReportCollapsed: tagIdList,
    tagReportDecimal: flag,
  };

export type SettingKey = keyof PersistedSettings;

/**
 * One Jira auto-apply rule (ticket 02): a Jira project key (the text before
 * the first `-`, uppercase-normalized — one rule per key) maps to an app
 * project (required) plus 0..n Jira custom field ids used as tag sources.
 * Deliberately free of instance details: everything the user configures lives
 * here, nothing is hardcoded.
 */
export interface JiraRule {
  /** Jira project segment, e.g. `PROJECTKEY` — always uppercase, unique. */
  projectKey: string;
  /** The app project the rule assigns; renames follow the id. */
  projectId: number;
  /** Jira custom field ids (`customfield_xxxxx`); empty = project only. */
  tagSources: string[];
}

/** A rule row: projectKey uppercase and non-empty, projectId a number. */
function isValidRule(r: unknown): r is JiraRule {
  if (typeof r !== "object" || r === null) return false;
  const rule = r as Partial<JiraRule>;
  const key = rule.projectKey;
  if (typeof key !== "string" || key.trim() === "") return false;
  if (typeof rule.projectId !== "number" || !Number.isFinite(rule.projectId)) {
    return false;
  }
  if (!Array.isArray(rule.tagSources)) return false;
  return rule.tagSources.every(
    (s): s is string => typeof s === "string" && s.trim() !== "",
  );
}

/**
 * One rule list that survives decoding: uppercase, trimmed project keys,
 * blank tag sources dropped, duplicate keys rejected (the settings UI refuses
 * them at save time with `validateJiraRules`, so a stored duplicate means the
 * row was written elsewhere — the whole list is dropped rather than silently
 * picking a winner, since the model forbids two rules per key). A key typed in
 * lower case is accepted and upper-cased here: normalization belongs to the
 * codec, so the stored row is never the only defense.
 */ export function parseJiraRules(raw: string | null): JiraRule[] {
  if (raw === null || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set<string>();
  const rules: JiraRule[] = [];
  for (const item of parsed) {
    if (!isValidRule(item)) return [];
    const key = item.projectKey.trim().toUpperCase();
    if (seen.has(key)) return [];
    seen.add(key);
    rules.push({
      projectKey: key,
      projectId: item.projectId,
      tagSources: item.tagSources.map((s) => s.trim()),
    });
  }
  return rules;
}

/** The stored shape of the rule list; a JSON string in the `settings` table. */
export function serializeJiraRules(rules: JiraRule[]): string {
  return JSON.stringify(rules);
}

/**
 * Save-time check for the settings UI: `null` = the list is saveable, an
 * uppercase non-empty duplicate key otherwise ("a rule for this project key
 * already exists"). The returned list is normalized (uppercase keys, trimmed
 * tag sources) and stops at the duplicate — the caller shows the message and
 * keeps its own editor state.
 */
export function validateJiraRules(rules: readonly JiraRule[]): {
  rules: JiraRule[];
  duplicateKey: string | null;
} {
  const seen = new Set<string>();
  const normalized: JiraRule[] = [];
  for (const r of rules) {
    const key = (r.projectKey ?? "").trim().toUpperCase();
    if (seen.has(key)) return { rules: normalized, duplicateKey: key };
    seen.add(key);
    normalized.push({
      projectKey: key,
      projectId: r.projectId,
      tagSources: (r.tagSources ?? []).map((s) => s.trim()),
    });
  }
  return { rules: normalized, duplicateKey: null };
}

/** Read the rule list; unset or corrupt reads as an empty list, never null. */
export async function readJiraRules(
  settings: SettingsService,
): Promise<JiraRule[]> {
  return parseJiraRules(await settings.get("jiraRules"));
}

export async function writeJiraRules(
  settings: SettingsService,
  rules: JiraRule[],
): Promise<void> {
  await settings.set("jiraRules", serializeJiraRules(rules));
}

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
  tagReportTags: CODECS.tagReportTags.fallback,
  tagReportProject: CODECS.tagReportProject.fallback,
  tagReportCollapsed: CODECS.tagReportCollapsed.fallback,
  tagReportDecimal: CODECS.tagReportDecimal.fallback,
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
    tagReportTags,
    tagReportProject,
    tagReportCollapsed,
    tagReportDecimal,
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
    decodeSetting(settings, "tagReportTags"),
    decodeSetting(settings, "tagReportProject"),
    decodeSetting(settings, "tagReportCollapsed"),
    decodeSetting(settings, "tagReportDecimal"),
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
    tagReportTags,
    tagReportProject,
    tagReportCollapsed,
    tagReportDecimal,
  };
}
