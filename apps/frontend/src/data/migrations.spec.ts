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
});
