import { Injectable, inject } from "@angular/core";
import { toLocalIso } from "../app/core/time";
import { parseCsv, parseHms, serializeCsv } from "./csv";
import { EntriesService } from "./entries.service";
import { ProjectsService } from "./projects.service";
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
] as const;

export interface ImportResult {
  /** Entries appended. */
  imported: number;
  /** Malformed rows left out. */
  skipped: number;
}

@Injectable({ providedIn: "root" })
export class CsvService {
  private readonly entries = inject(EntriesService);
  private readonly tags = inject(TagsService);
  private readonly projects = inject(ProjectsService);

  /** Full history in the Localtimer format, sorted by start (spec). */
  async exportText(): Promise<string> {
    const [rows, tagRows, projectRows] = await Promise.all([
      this.entries.list(),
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
        e.duration,
        e.tagIds.map(tagName).join(";"),
      ]);
    return serializeCsv([OURS_COLUMNS, ...body]);
  }

  /**
   * Append-only import (no dedupe — spec: repeated imports append, the user
   * deletes duplicates manually). Detects the format by the header row.
   */
  async importText(text: string): Promise<ImportResult> {
    const rows = parseCsv(text).filter((r) => r.some((c) => c.trim() !== ""));
    if (rows.length < 2) {
      throw new Error("CSV is empty");
    }
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const first = header[0] ?? "";
    if (first === "id") return this.importOurs(rows, header);
    if (first === "email") return this.importToggl(rows, header);
    throw new Error(
      "Unrecognized CSV — expected a Localtimer export or a Toggl Time Logs export",
    );
  }

  private async importOurs(
    rows: string[][],
    header: string[],
  ): Promise<ImportResult> {
    const col = (name: string) => header.indexOf(name);
    const iDesc = col("description");
    const iStart = col("start");
    const iDuration = col("duration");
    if ([iDesc, iStart, iDuration].some((i) => i < 0)) {
      throw new Error("Not a Localtimer export (missing columns)");
    }
    const iProject = col("project");
    const iTags = col("tags");
    const result: ImportResult = { imported: 0, skipped: 0 };
    for (const r of rows.slice(1)) {
      const startedAt = (r[iStart] ?? "").trim();
      const durationRaw = (r[iDuration] ?? "").trim();
      const duration = Number(durationRaw);
      if (
        !startedAt ||
        Number.isNaN(Date.parse(startedAt)) ||
        !durationRaw ||
        !Number.isFinite(duration) ||
        !Number.isInteger(duration) ||
        duration < 0
      ) {
        result.skipped++;
        continue;
      }
      const [projectId, tagIds] = await this.ensureRefs(
        r,
        iProject,
        iTags,
        ";",
      );
      await this.entries.create({
        description: r[iDesc] ?? "",
        startedAt,
        duration,
        projectId,
        tagIds,
      });
      result.imported++;
    }
    return result;
  }

  /**
   * Toggl 2.0 "Time Logs" CSV. Mapped: Project, Description,
   * Start date + Start time (local wall clock), Duration, Tags.
   * Omitted: Email, Client, Billable, Task — no local equivalent
   * (user decision, 2026-10-04).
   */
  private async importToggl(
    rows: string[][],
    header: string[],
  ): Promise<ImportResult> {
    const col = (name: string) => header.indexOf(name);
    const iDate = col("start date");
    const iTime = col("start time");
    const iDuration = col("duration");
    if ([iDate, iTime, iDuration].some((i) => i < 0)) {
      throw new Error("Not a Toggl Time Logs export (missing columns)");
    }
    const iDesc = col("description");
    const iProject = col("project");
    const iTags = col("tags");
    const result: ImportResult = { imported: 0, skipped: 0 };
    for (const r of rows.slice(1)) {
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec((r[iDate] ?? "").trim());
      const time = /^(\d{1,2}):(\d{2}):(\d{2})$/.exec((r[iTime] ?? "").trim());
      const duration = parseHms((r[iDuration] ?? "").trim());
      if (!date || !time || duration === null) {
        result.skipped++;
        continue;
      }
      // Local wall clock, not a UTC instant — the sample's times are local.
      const startedAt = toLocalIso(
        new Date(
          Number(date[1]),
          Number(date[2]) - 1,
          Number(date[3]),
          Number(time[1]),
          Number(time[2]),
          Number(time[3]),
        ),
      );
      const [projectId, tagIds] = await this.ensureRefs(
        r,
        iProject,
        iTags,
        ",",
      );
      await this.entries.create({
        description: iDesc < 0 ? "" : (r[iDesc] ?? ""),
        startedAt,
        duration,
        projectId,
        tagIds,
      });
      result.imported++;
    }
    return result;
  }

  /** Upsert one project (by name) and any tags (by label) for a row. */
  private async ensureRefs(
    r: string[],
    iProject: number,
    iTags: number,
    tagSep: string,
  ): Promise<[number | null, number[]]> {
    const projectName = iProject < 0 ? "" : (r[iProject] ?? "").trim();
    const projectId = projectName
      ? (await this.projects.ensure(projectName)).id
      : null;
    const labels =
      iTags < 0
        ? []
        : [
            ...new Set((r[iTags] ?? "").split(tagSep).map((t) => t.trim())),
          ].filter((t) => t !== "");
    const tags = await Promise.all(labels.map((l) => this.tags.ensure(l)));
    return [projectId, tags.map((t) => t.id)];
  }
}
