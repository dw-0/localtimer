import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";

describe("migrations", () => {
  it("indexes time_entries(started_at) for windowed loads", async () => {
    const exec = new NodeSqliteExecutor();
    const rows = await exec.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'time_entries'",
    );
    expect(rows.map((r) => r.name)).toEqual(
      expect.arrayContaining(["idx_time_entries_started_at"]),
    );
  });

  it("uniquely indexes tags and projects case-insensitively (migration 0003)", async () => {
    const exec = new NodeSqliteExecutor();
    const rows = await exec.select<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index'",
    );
    const names = rows.map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["idx_tags_lower_label"]));
    expect(names).toEqual(expect.arrayContaining(["idx_projects_lower_name"]));
    await exec.execute("INSERT INTO tags (label) VALUES ('Work')");
    await expect(async () => {
      await exec.execute("INSERT INTO tags (label) VALUES ('work')");
    }).rejects.toThrow();
    await exec.execute("INSERT INTO projects (name) VALUES ('App')");
    await expect(async () => {
      await exec.execute("INSERT INTO projects (name) VALUES ('app')");
    }).rejects.toThrow();
  });

  it("adds the billed (rounded) time columns to time_entries (migration 0010)", async () => {
    const exec = new NodeSqliteExecutor();
    const rows = await exec.select<{ name: string }>(
      "PRAGMA table_info(time_entries)",
    );
    const names = rows.map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining(["billed", "billed_increment", "billed_mode"]),
    );
    // A fresh row has all three NULL until computed.
    await exec.execute(
      "INSERT INTO time_entries (description, started_at, duration) VALUES (?, ?, ?)",
      ["t", "2026-10-02T09:00:00+02:00", 60],
    );
    const row = await exec.select<{ billed: number | null; billed_increment: number | null; billed_mode: string | null }>(
      "SELECT billed, billed_increment, billed_mode FROM time_entries",
    );
    expect(row).toEqual([{ billed: null, billed_increment: null, billed_mode: null }]);
  });

  it("creates jira_assigned_issues with the assigned flag defaulting to 1 (migration 0009)", async () => {
    const exec = new NodeSqliteExecutor();
    await exec.execute(
      "INSERT INTO jira_assigned_issues (issue_key, summary, status, fetched_at) VALUES (?, ?, ?, ?)",
      ["TPROJ-9", "Snapshot row", "To Do", "2026-01-01T00:00:00.000Z"],
    );
    const row = await exec.select<{
      assigned: number;
      project_key: string | null;
      updated: string | null;
    }>(
      "SELECT assigned, project_key, updated FROM jira_assigned_issues WHERE issue_key = ?",
      ["TPROJ-9"],
    );
    expect(row).toEqual([{ assigned: 1, project_key: null, updated: null }]);
    await expect(async () => {
      await exec.execute(
        "INSERT INTO jira_assigned_issues (issue_key, summary, status, fetched_at) VALUES ('TPROJ-9', 'x', 'y', 'z')",
      );
    }).rejects.toThrow();
  });
});
