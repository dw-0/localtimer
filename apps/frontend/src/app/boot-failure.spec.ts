import { toast } from "@spartan-ng/brain/sonner";
import { notifyDatalessBoot, renderBootFailure } from "./boot-failure";

jest.mock("@spartan-ng/brain/sonner", () => ({ toast: { error: jest.fn() } }));

describe("boot failure surfaces (M2)", () => {
  afterEach(() => {
    document.body.innerHTML = "";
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
