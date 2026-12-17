import { Injectable, inject } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { toLocalIso } from "../app/core/time";
import {
  CsvFormat,
  MAX_DATA_ROWS,
  checkRow,
  detectFormat,
  parseCsv,
  parseHms,
  serializeCsv,
  specFor,
} from "./csv";
import { Project, Tag } from "./domain";
import { EntriesService } from "./entries.service";
import { ProjectsService } from "./projects.service";
import { RoundingMode } from "./rounding";
import { TagsService } from "./tags.service";

/** Localtimer export header — the shape the application stores (project since the domain grew it). */
export const OURS_COLUMNS = [
  "id",
  "description",
  "project",
  "start",
  "end",
  "duration",
  "tags",
  "jira_key",
  // The billed snapshot of ticket 02, appended so an export → import
  // round-trip is lossless: the exact duration stays in `duration`, the
  // rounded value travels here (empty cells mean rounding was off).
  "billed",
  "billed_increment",
  "billed_mode",
] as const;

/** One file column, as presented in the row-issue dialog. */
export interface ImportIssueColumn {
  name: string;
  /** The row's current value for this column. */
  value: string;
  /** Why the value is invalid, or null when the column is fine. */
  error: string | null;
  /** Best-effort corrected value, or null when unfixable. */
  fix: string | null;
  /** Re-validate an edited value (drives the dialog's live checking). */
  check: (value: string) => string | null;
}

/**
 * One unparseable row, everything a user needs to fix or judge it:
 * where it is (file, physical line, row number) and what is wrong
 * (per-column values, errors, and suggested fixes).
 */
export interface ImportIssue {
  /** Physical file line where the record starts (1-based; header = 1). */
  line: number;
  /** 1-based data row number (1 = first row after the header). */
  row: number;
  /** Total data rows in the file. */
  total: number;
  /** File name, for display. */
  file: string;
  /** Row-level problem (e.g. wrong field count), or null. */
  rowMessage: string | null;
  /** One entry per file column, in file order. */
  columns: ImportIssueColumn[];
}

export type ImportResolution =
  | { kind: "values"; values: string[] } // import this (edited/fixed) row
  | { kind: "skip" } // discard the row
  | { kind: "cancel" }; // abort the whole import

export interface ImportResult {
  /** Entries appended. */
  imported: number;
  /** Rows the user skipped (or that were unfixable without a handler). */
  skipped: number;
  /** Rows that failed, were fixed, and then imported. */
  fixed: number;
  /** True when the user cancelled the import. */
  cancelled: boolean;
}

export type IssueHandler = (issue: ImportIssue) => Promise<ImportResolution>;

@Injectable({ providedIn: "root" })
export class CsvService {
  private readonly entries = inject(EntriesService);
  private readonly tags = inject(TagsService);
  private readonly projects = inject(ProjectsService);

  /** Full history in the Localtimer format, sorted by start (spec). */
  async exportText(): Promise<string> {
    const [rows, tagRows, projectRows] = await Promise.all([
      this.entries.listAll(),
      this.tags.list(),
      this.projects.list(),
    ]);
    const tagName = (id: number) =>
      tagRows.find((t) => t.id === id)?.label ?? "";
    const projectName = (id: number | null) =>
      id === null ? "" : (projectRows.find((p) => p.id === id)?.name ?? "");
    const body = [...rows]
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id - b.id)
      .map((e) => [
        e.id,
        e.description,
        projectName(e.projectId),
        e.startedAt,
        toLocalIso(new Date(Date.parse(e.startedAt) + e.duration * 1000)),
        // The exact recorded duration — the billed snapshot travels in its
        // own columns below, so a round-trip restores both without loss.
        e.duration,
        e.tagIds.map(tagName).join(";"),
        e.jiraKey ?? "",
        e.billed ?? "",
        e.billedIncrement ?? "",
        e.billedMode ?? "",
      ]);
    return serializeCsv([OURS_COLUMNS, ...body]);
  }

  async nativeSave(text: string, defaultPath: string): Promise<string | null> {
    return invoke<string | null>("export_csv", {
      content: text,
      defaultPath,
    });
  }

  /**
   * Append-only import (no dedupe — spec: repeated imports append, the user
   * deletes duplicates manually). The format is detected by column names
   * (order- and case-insensitive), so the current 13-column Toggl export
   * (User first, BOM-prefixed) and the older 12-column one both work.
   *
   * Rows that validate import immediately. A row that fails validation
   * yields an {@link ImportIssue} via `onIssue` and awaits a resolution;
   * without a handler, bad rows are skipped. Values coming back from a
   * resolution are re-validated — nothing unparseable is ever imported.
   */
  async importText(
    text: string,
    onIssue?: IssueHandler,
    file = "import.csv",
  ): Promise<ImportResult> {
    const parsed = parseCsv(text);
    const rows = parsed.rows;
    if (rows.length < 2) {
      throw new Error("CSV is empty");
    }
    const header = rows[0];
    const format = detectFormat(header);
    if (!format) {
      throw new Error(
        "Unrecognized CSV — expected a Localtimer export or a Toggl Time Logs export",
      );
    }
    const spec = specFor(format, header);
    const data = rows.slice(1);
    if (data.length > MAX_DATA_ROWS) {
      throw new Error(
        `CSV has ${data.length} data rows, more than the ${MAX_DATA_ROWS} import limit — split the file`,
      );
    }
    // One import resolves each distinct project/tag name once; the rest of
    // the rows reuse the cached promise (a 10k-row Toggl export with a few
    // recurring names would otherwise pay a SELECT per row per name).
    const tagCache = new Map<string, Promise<Tag>>();
    const projectCache = new Map<string, Promise<Project>>();
    const result: ImportResult = {
      imported: 0,
      skipped: 0,
      fixed: 0,
      cancelled: false,
    };
    for (let i = 0; i < data.length; i++) {
      const values = data[i].map((c) => c.trim());
      if (!values.some((v) => v !== "")) continue; // fully empty row
      const check = checkRow(spec, values);
      if (check.ok) {
        await this.insertRow(format, header, values, tagCache, projectCache);
        result.imported++;
        continue;
      }
      if (!onIssue) {
        result.skipped++;
        continue;
      }
      const issue = this.makeIssue(spec, values, check, i, parsed.lines, file);
      const resolution = await onIssue(issue);
      if (resolution.kind === "cancel") {
        result.cancelled = true;
        break;
      }
      if (resolution.kind === "skip") {
        result.skipped++;
        continue;
      }
      const recheck = checkRow(spec, resolution.values);
      if (recheck.ok) {
        await this.insertRow(
          format,
          header,
          resolution.values,
          tagCache,
          projectCache,
        );
        result.imported++;
        result.fixed++;
      } else {
        result.skipped++;
      }
    }
    return result;
  }

  private makeIssue(
    spec: ReturnType<typeof specFor>,
    values: string[],
    check: ReturnType<typeof checkRow>,
    index: number,
    lines: number[],
    file: string,
  ): ImportIssue {
    const n = spec.columns.length;
    const normalized =
      values.length < n
        ? [...values, ...Array<string>(n - values.length).fill("")]
        : values.slice(0, n);
    return {
      line: lines[index + 1] ?? index + 2,
      row: index + 1,
      total: lines.length - 1,
      file,
      rowMessage: check.rowMessage,
      columns: spec.columns.map((c, j) => ({
        name: c.name,
        value: normalized[j] ?? "",
        error: check.messages[j] ?? null,
        fix:
          check.fixed !== null && check.messages[j] !== null
            ? (check.fixed[j] ?? null)
            : null,
        check: c.check,
      })),
    };
  }

  /**
   * Persist one validated row: ensure its project/tags exist, map the
   * format's time columns into local storage, insert the entry.
   * Precondition: the row passed checkRow for this format.
   */
  private async insertRow(
    format: CsvFormat,
    header: string[],
    values: string[],
    tagCache: Map<string, Promise<Tag>>,
    projectCache: Map<string, Promise<Project>>,
  ): Promise<void> {
    const i = (name: string) =>
      header.findIndex((h) => h.trim().toLowerCase() === name);
    const iProject = i("project");
    const iTags = i("tags");
    const iDesc = i("description");
    // Toggl files may carry a jira_key column; the branch maps only its own
    // columns, so the key is silently ignored there.
    const iJira = format === "toggl" ? -1 : i("jira_key");
    // The billed snapshot columns of our own export (ticket 03 follow-up);
    // a Toggl file never carries them.
    const iBilled = format === "toggl" ? -1 : i("billed");
    const iBilledIncrement = format === "toggl" ? -1 : i("billed_increment");
    const iBilledMode = format === "toggl" ? -1 : i("billed_mode");
    const projectName = iProject < 0 ? "" : (values[iProject] ?? "").trim();
    const projectId = projectName
      ? (
          await this.cachedEnsure(projectCache, projectName, (n) =>
            this.projects.ensure(n),
          )
        ).id
      : null;
    // Tags: comma (Toggl) or semicolon (our own export) separated.
    const labels =
      iTags < 0
        ? []
        : [
            ...new Set(
              (values[iTags] ?? "").split(/[;,]/).map((t) => t.trim()),
            ),
          ].filter((t) => t !== "");
    const tagIds = (
      await Promise.all(
        labels.map((l) =>
          this.cachedEnsure(tagCache, l, (name) => this.tags.ensure(name)),
        ),
      )
    ).map((t) => t.id);

    let startedAt: string;
    let duration: number;
    if (format === "toggl") {
      const iDate = i("start date");
      const iTime = i("start time");
      const iDur = i("duration");
      // Validated HH:MM:SS / YYYY-MM-DD by checkRow; the exports carry no
      // timezone, so the wall-clock time is local.
      const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(values[iDate].trim());
      const t = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec(values[iTime].trim());
      const dur = parseHms(values[iDur].trim());
      // insertRow only runs on rows that passed checkRow — this guard makes
      // that invariant checkable (and the regex captures non-null).
      if (!d || !t || dur === null) {
        throw new Error("insertRow received an unvalidated row");
      }
      startedAt = toLocalIso(
        new Date(
          Number(d[1]),
          Number(d[2]) - 1,
          Number(d[3]),
          Number(t[1]),
          Number(t[2]),
          Number(t[3]),
        ),
      );
      duration = dur;
    } else {
      const iStart = i("start");
      const iDur = i("duration");
      startedAt = values[iStart].trim();
      duration = Number(values[iDur].trim());
    }

    // A lossless round-trip: the exact duration travels in `duration`, the
    // billed snapshot in its own columns — written verbatim instead of
    // re-stamped under the current rate. The trio is all-or-nothing: an
    // older export (no columns) or a hand-edited partial trio falls back to
    // the recompute-on-write stamp of ticket 02.
    const billedCell = (idx: number) =>
      idx < 0 ? "" : (values[idx] ?? "").trim();
    const billed = billedCell(iBilled);
    const billedIncrement = billedCell(iBilledIncrement);
    const billedMode = billedCell(iBilledMode);
    const billedSnapshot =
      billed !== "" && billedIncrement !== "" && billedMode !== ""
        ? {
            billed: Number(billed),
            increment: Number(billedIncrement),
            // checkRow validated the mode against up/down/nearest.
            mode: billedMode as RoundingMode,
          }
        : null;

    await this.entries.create({
      description: iDesc < 0 ? "" : (values[iDesc] ?? ""),
      startedAt,
      duration,
      projectId,
      tagIds,
      jiraKey: iJira < 0 ? null : (values[iJira] ?? ""),
      billedSnapshot,
    });
  }

  /** Per-import memoization: the first caller runs the lookup, the rest reuse it. */
  private cachedEnsure<T>(
    cache: Map<string, Promise<T>>,
    name: string,
    ensure: (name: string) => Promise<T>,
  ): Promise<T> {
    let p = cache.get(name);
    if (!p) {
      p = ensure(name);
      cache.set(name, p);
    }
    return p;
  }
}
