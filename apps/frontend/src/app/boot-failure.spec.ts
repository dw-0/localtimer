import { toast } from "@spartan-ng/brain/sonner";
import type { SchemaDiagnosis } from "../data/executor";
import {
  notifyDatalessBoot,
  renderBootFailure,
  selectBootFailureMessage,
} from "./boot-failure";

jest.mock("@spartan-ng/brain/sonner", () => ({ toast: { error: jest.fn() } }));

describe("boot failure surfaces (M2)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    (toast.error as jest.Mock).mockReset();
  });

  it("renders a failed bootstrap as a readable error screen", () => {
    renderBootFailure(new Error("boom"));
    const pre = document.body.querySelector("pre");
    expect(pre).not.toBeNull();
    expect(pre?.textContent).toContain("Localtimer failed to start.");
    expect(pre?.textContent).toContain("boom");
  });

  it("escapes HTML in the error text", () => {
    renderBootFailure(new Error("<script>alert(1)</script>"));
    expect(document.body.innerHTML).not.toContain("<script>");
    expect(document.body.querySelector("pre")?.textContent).toContain(
      "<script>alert(1)</script>",
    );
  });

  it("renders non-Error rejections as plain strings", () => {
    renderBootFailure("something went wrong");
    expect(document.body.querySelector("pre")?.textContent).toContain(
      "something went wrong",
    );
  });

  it("notifies a dataless packaged-app boot with a persistent toast", () => {
    notifyDatalessBoot();
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Database unavailable"),
      expect.objectContaining({ duration: Infinity }),
    );
  });
});

describe("dataless-boot message selection", () => {
  afterEach(() => (toast.error as jest.Mock).mockReset());

  const newer = (version: number): SchemaDiagnosis => ({
    state: "newerThanThisBuild",
    version,
    known: 11,
  });

  it("names the version, the intact data and the fix for a newer database", () => {
    const message = selectBootFailureMessage(newer(12));
    expect(message.description).toContain("12");
    expect(message.description.toLowerCase()).toContain("intact");
    expect(message.description.toLowerCase()).toContain("update localtimer");
    expect(message.title.toLowerCase()).not.toContain("unavailable");
  });

  it("keeps the generic message for an unreadable, corrupt or fresh database", () => {
    for (const diagnosis of [
      null,
      { state: "fresh", version: 0, known: 11 },
      { state: "upToDate", version: 10, known: 11 },
    ] as (SchemaDiagnosis | null)[]) {
      expect(selectBootFailureMessage(diagnosis)).toEqual({
        title: "Database unavailable",
        description: expect.stringContaining("running without your data"),
      });
    }
  });

  it("shows the newer-version toast, not the generic one, on a newer database", () => {
    notifyDatalessBoot(newer(12));
    expect(toast.error).toHaveBeenCalledWith(
      expect.not.stringContaining("Database unavailable"),
      expect.objectContaining({ duration: Infinity }),
    );
  });
});
