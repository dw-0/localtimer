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
    expect(names).toEqual(
      expect.arrayContaining(["idx_projects_lower_name"]),
    );
    await exec.execute("INSERT INTO tags (label) VALUES ('Work')");
    await expect(async () => {
      await exec.execute("INSERT INTO tags (label) VALUES ('work')");
    }).rejects.toThrow();
    await exec.execute("INSERT INTO projects (name) VALUES ('App')");
    await expect(async () => {
      await exec.execute("INSERT INTO projects (name) VALUES ('app')");
    }).rejects.toThrow();
  });
});
