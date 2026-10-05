import { Injectable, inject } from "@angular/core";
import { EXECUTOR } from "./executor";

@Injectable({ providedIn: "root" })
export class SettingsService {
  private readonly exec = inject(EXECUTOR);

  /** null = unset; readers apply defaults (theme system, accent ember). */
  async get(key: string): Promise<string | null> {
    const rows = await this.exec.select<{ value: string }>(
      "SELECT value FROM settings WHERE key = ?",
      [key],
    );
    return rows[0]?.value ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    await this.exec.execute(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [key, value],
    );
  }

  async delete(key: string): Promise<void> {
    await this.exec.execute("DELETE FROM settings WHERE key = ?", [key]);
  }
}
