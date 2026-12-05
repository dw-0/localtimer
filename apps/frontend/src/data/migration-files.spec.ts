import { readdirSync } from "node:fs";
import { join } from "node:path";
import { MIGRATION_FILES } from "./migration-files";

const migrationsDir = join(__dirname, "..", "..", "..", "..", "migrations");

describe("migration file list", () => {
  it("matches the migrations directory on disk, in order", () => {
    const onDisk = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(MIGRATION_FILES).toEqual(onDisk);
  });
});
