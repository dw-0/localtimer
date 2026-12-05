import { TimeEntry } from "../../../data/domain";
import type { TimelineVariant } from "../../../data/settings-codec";
import { dayOf, dayShift, pad2 } from "../../core/time";

/** Seconds in a day — the day-local axis of every timeline variant. */
export const DAY_SECONDS = 86400;

export interface TimeWindow {
  startSec: number;
  endSec: number;
}

/** Hours of display padding added around the core working time. */
export const CORE_PADDING_SEC = 3600;

/**
 * Display window covering `days`: at least `core` plus one hour of padding
 * on each side, extended on the hour when entries run outside it.
 */
export function windowForDays(
  days: string[],
  entries: TimeEntry[],
  core: TimeWindow,
): TimeWindow {
  let startSec = Math.max(0, core.startSec - CORE_PADDING_SEC);
  let endSec = Math.min(DAY_SECONDS, core.endSec + CORE_PADDING_SEC);
  for (const day of days) {
    for (const b of timelineForDay(day, entries).blocks) {
      if (b.startSec < startSec) startSec = b.startSec;
      if (b.endSec > endSec) endSec = b.endSec;
    }
  }
  return {
    startSec: Math.floor(startSec / 3600) * 3600,
    endSec: Math.ceil(endSec / 3600) * 3600,
  };
}

/** Per-project tracked seconds of a day, largest first. */
export function projectBreakdown(
  tl: DayTimeline,
): { projectId: number | null; seconds: number }[] {
  const byProject = new Map<number | null, number>();
  for (const b of tl.blocks) {
    const key = b.entry.projectId;
    byProject.set(key, (byProject.get(key) ?? 0) + b.entry.duration);
  }
  return [...byProject.entries()]
    .map(([projectId, seconds]) => ({ projectId, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
}

export interface TimelineBlock {
  entry: TimeEntry;
  /** Day-local seconds of the (clamped) start. */
  startSec: number;
  /** Day-local seconds of the (clamped) end; clamped to the next midnight. */
  endSec: number;
  /** Parallel lane for overlapping entries, 0 = front. */
  lane: number;
}

export interface DayGap {
  /** Day-local seconds of the untracked window between two consecutive entries. */
  startSec: number;
  endSec: number;
  seconds: number;
}

export interface DayTimeline {
  day: string;
  blocks: TimelineBlock[];
  /** Parallel lanes in use (1 when nothing overlaps). */
  laneCount: number;
  /** Untracked windows between consecutive entries, within the active window only. */
  gaps: DayGap[];
  /** Seconds of pairwise overlap between consecutive entries. */
  overlapSeconds: number;
  /** Raw sum of entry durations (matches the ledger's day total). */
  trackedSeconds: number;
  /** Day-local seconds of first start / last end; null when the day is empty. */
  windowStart: number | null;
  windowEnd: number | null;
}

function localSeconds(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}

/**
 * One day's entries on a day-local 24h axis. Entry day follows the app
 * convention (calendar day of started_at); entries crossing midnight are
 * clamped to that day's boundaries, so the axis never exceeds 24h.
 */
export function timelineForDay(day: string, entries: TimeEntry[]): DayTimeline {
  const placed = entries
    .filter((e) => dayOf(e.startedAt) === day)
    .map((e) => {
      const startSec = localSeconds(e.startedAt);
      return {
        entry: e,
        startSec,
        endSec: Math.min(DAY_SECONDS, startSec + e.duration),
      };
    })
    .sort((a, b) => a.startSec - b.startSec || a.entry.id - b.entry.id);

  // Greedy lane assignment: first lane whose last block ended by this start.
  const laneEnds: number[] = [];
  const blocks: TimelineBlock[] = placed.map((p) => {
    let lane = laneEnds.findIndex((end) => end <= p.startSec);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = p.endSec;
    return { entry: p.entry, startSec: p.startSec, endSec: p.endSec, lane };
  });

  const gaps: DayGap[] = [];
  let overlapSeconds = 0;
  for (let i = 1; i < placed.length; i++) {
    const prevEnd = placed[i - 1].endSec;
    if (placed[i].startSec > prevEnd) {
      gaps.push({
        startSec: prevEnd,
        endSec: placed[i].startSec,
        seconds: placed[i].startSec - prevEnd,
      });
    } else if (placed[i].startSec < prevEnd) {
      overlapSeconds += prevEnd - placed[i].startSec;
    }
  }

  return {
    day,
    blocks,
    laneCount: Math.max(1, laneEnds.length),
    gaps,
    overlapSeconds,
    trackedSeconds: placed.reduce((s, p) => s + p.entry.duration, 0),
    windowStart: placed.length ? placed[0].startSec : null,
    windowEnd: placed.length ? Math.max(...placed.map((p) => p.endSec)) : null,
  };
}

/** Monday..Sunday of the week containing `anchorDay` (the app's week). */
export function weekDays(anchorDay: string): string[] {
  const [yy, mm, dd] = anchorDay.split("-").map(Number);
  const monday = new Date(yy, mm - 1, dd);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => dayShift(dayOf(monday), i));
}

/** ISO calendar week number (KW) of the ISO week containing `day`. */
export function isoWeekOf(day: string): number {
  const [yy, mm, dd] = day.split("-").map(Number);
  const thursday = new Date(yy, mm - 1, dd);
  thursday.setDate(thursday.getDate() + 3 - ((thursday.getDay() + 6) % 7));
  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  firstThursday.setDate(4 + 3 - ((firstThursday.getDay() + 6) % 7));
  return (
    1 +
    Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 86400000))
  );
}

/** 42 Monday-aligned cells covering the month of `anchorDay`. */
export function monthGridDays(anchorDay: string): string[] {
  const [yy, mm] = anchorDay.split("-").map(Number);
  const first = new Date(yy, mm - 1, 1);
  const start = new Date(first);
  start.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => dayShift(dayOf(start), i));
}

/** Day-local seconds of "HH:MM"; falls back to 00:00 when unparseable. */
export function timeToSec(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h > 23 || min > 59 ? 0 : h * 3600 + min * 60;
}

/** Saturday or Sunday of a local YYYY-MM-DD day. */
export function isWeekendDay(day: string): boolean {
  const [yy, mm, dd] = day.split("-").map(Number);
  const wd = new Date(yy, mm - 1, dd).getDay();
  return wd === 0 || wd === 6;
}

/**
 * Entries falling on Sat/Sun of `days`; null when there are none.
 */
export function weekendStats(
  days: string[],
  entries: TimeEntry[],
): { count: number; seconds: number } | null {
  let count = 0;
  let seconds = 0;
  for (const day of days) {
    if (!isWeekendDay(day)) continue;
    const tl = timelineForDay(day, entries);
    count += tl.blocks.length;
    seconds += tl.trackedSeconds;
  }
  return count === 0 ? null : { count, seconds };
}

/** "09:05" for day-local seconds (minute precision). */
export function secClock(sec: number): string {
  return `${pad2(Math.floor(sec / 3600))}:${pad2(Math.floor((sec % 3600) / 60))}`;
}
/**
 * A block's display text: the Jira key in front of the description when Jira
 * mode is on (`ABC-123 | Fix the bug`), the plain description otherwise.
 */
export function blockText(entry: TimeEntry, jiraMode: boolean): string {
  const key = jiraMode ? entry.jiraKey : null;
  return key ? `${key} | ${entry.description}` : entry.description;
}

// The persisted value is decoded in `data/settings-codec`; re-exported here so
// the pane components keep importing the variant from the timeline module.
export type { TimelineVariant };

export const TIMELINE_VARIANTS: { key: TimelineVariant; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];
