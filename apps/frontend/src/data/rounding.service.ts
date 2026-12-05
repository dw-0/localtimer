import { inject, Injectable } from "@angular/core";
import { dayShift } from "../app/core/time";
import { BatchStatement, EXECUTOR } from "./executor";
import {
  rateFromSettings,
  roundBilled,
  RoundingMode,
  RoundingRate,
} from "./rounding";
import { decodeSetting, readSetting } from "./settings-codec";
import { SettingsService } from "./settings.service";

/**
 * The rounding service (ticket 02): reads the current rate from the settings
 * table and provides the recompute operations. `billed` is a historical
 * snapshot — recomputed on create, on every committed edit (via
 * EntriesService), and on manual refresh (the recompute* methods here).
 * There is deliberately NO automatic sweep: enabling rounding or changing
 * the rate never touches existing entries; only a manual "recompute all"
 * fires the full sweep.
 *
 * Settings keys are decoded by `settings-codec` (string values in the `settings`
 * table):
 * - `roundingEnabled`: "1" / "0"
 * - `roundingIncrement`: integer minutes as a string
 * - `roundingMode`: "up" / "down" / "nearest"
 */
@Injectable({ providedIn: "root" })
export class RoundingService {
  private readonly settings = inject(SettingsService);
  private readonly exec = inject(EXECUTOR);

  /** The current rate, or null when rounding is off / misconfigured. */
  async currentRate(): Promise<RoundingRate | null> {
    const [enabled, increment, mode] = await Promise.all([
      readSetting(this.settings, "roundingEnabled"),
      // A corrupt or unset increment means "misconfigured", not "the default":
      // the rate stays null until the user sets one (AppSettings.load keeps the
      // default instead, so the UI and the billed figures agree on a valid row).
      decodeSetting(this.settings, "roundingIncrement"),
      readSetting(this.settings, "roundingMode"),
    ]);
    return rateFromSettings(enabled, increment, mode);
  }

  /** The billed triple for a duration under the current rate (all-null when off). */
  async billedFor(duration: number): Promise<{
    billed: number | null;
    increment: number | null;
    mode: RoundingMode | null;
  }> {
    const rate = await this.currentRate();
    if (rate === null) {
      return { billed: null, increment: null, mode: null };
    }
    return {
      billed: roundBilled(duration, rate.increment, rate.mode),
      increment: rate.increment,
      mode: rate.mode,
    };
  }

  /** Recompute billed for one entry (no-op if the id is gone). */
  async recomputeEntry(id: number): Promise<void> {
    const rows = await this.exec.select<{ duration: number }>(
      "SELECT duration FROM time_entries WHERE id = ?",
      [id],
    );
    if (rows.length === 0) return;
    const t = await this.billedFor(rows[0].duration);
    await this.exec.execute(
      "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
      [t.billed, t.increment, t.mode, id],
    );
  }

  /** Recompute billed for a set of entry ids (a group). */
  async recomputeGroup(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    const ph = ids.map(() => "?").join(",");
    const rows = await this.exec.select<{ id: number; duration: number }>(
      `SELECT id, duration FROM time_entries WHERE id IN (${ph})`,
      ids,
    );
    await this.exec.transaction(await this.updateStatements(rows));
  }

  /** Recompute billed for every entry of a local day (YYYY-MM-DD). */
  async recomputeDay(day: string): Promise<void> {
    const rows = await this.exec.select<{ id: number; duration: number }>(
      "SELECT id, duration FROM time_entries WHERE started_at >= ? AND started_at < ?",
      [`${day}T`, `${dayShift(day, 1)}T`],
    );
    await this.exec.transaction(await this.updateStatements(rows));
  }

  /** Full sweep: recompute billed for every entry. Returns the count touched. */
  async recomputeAll(): Promise<number> {
    const rows = await this.exec.select<{ id: number; duration: number }>(
      "SELECT id, duration FROM time_entries",
    );
    const rate = await this.currentRate();
    if (rate === null) {
      // Rounding off: the snapshot is cleared, not recomputed.
      await this.exec.execute(
        "UPDATE time_entries SET billed = NULL, billed_increment = NULL, billed_mode = NULL",
      );
      return rows.length;
    }
    await this.exec.transaction(
      rows.map((r): BatchStatement => ({
        sql: "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
        params: [
          roundBilled(r.duration, rate.increment, rate.mode),
          rate.increment,
          rate.mode,
          r.id,
        ],
      })),
    );
    return rows.length;
  }

  /**
   * One UPDATE per row under the current rate; all three columns NULL when
   * rounding is off. Grouped into a single transaction by the caller.
   */
  private async updateStatements(
    rows: { id: number; duration: number }[],
  ): Promise<BatchStatement[]> {
    const rate = await this.currentRate();
    return rows.map((r): BatchStatement => ({
      sql: "UPDATE time_entries SET billed = ?, billed_increment = ?, billed_mode = ? WHERE id = ?",
      params:
        rate === null
          ? [null, null, null, r.id]
          : [
              roundBilled(r.duration, rate.increment, rate.mode),
              rate.increment,
              rate.mode,
              r.id,
            ],
    }));
  }
}
