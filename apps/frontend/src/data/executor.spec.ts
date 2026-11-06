import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";

describe("Executor.transaction (node:sqlite test executor)", () => {
  it("commits every statement when all succeed", async () => {
    const exec = new NodeSqliteExecutor();
    await exec.transaction([
      { sql: "INSERT INTO tags (label) VALUES ('a')" },
      { sql: "INSERT INTO tags (label) VALUES ('b')" },
    ]);
    expect(
      (await exec.select<{ label: string }>("SELECT label FROM tags")).map(
        (r) => r.label,
      ),
    ).toEqual(["a", "b"]);
  });

  it("rolls back every statement when one fails mid-batch", async () => {
    const exec = new NodeSqliteExecutor();
    await expect(
      exec.transaction([
        { sql: "INSERT INTO tags (label) VALUES ('a')" },
        { sql: "INSERT INTO tags (label) VALUES ('a')" }, // UNIQUE violation
      ]),
    ).rejects.toThrow();
    expect(await exec.select("SELECT label FROM tags")).toEqual([]);
  });

  it("binds parameters per statement", async () => {
    const exec = new NodeSqliteExecutor();
    await exec.transaction([
      { sql: "INSERT INTO tags (label) VALUES (?)", params: ["x"] },
      {
        sql: "UPDATE tags SET color = ? WHERE label = ?",
        params: ["#fff", "x"],
      },
    ]);
    expect(await exec.select("SELECT color FROM tags")).toEqual([
      { color: "#fff" },
    ]);
  });
});
