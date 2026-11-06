jest.mock("@spartan-ng/brain/sonner", () => ({
  toast: { error: jest.fn() },
}));

import { toast } from "@spartan-ng/brain/sonner";
import { safeRun } from "./errors";

describe("safeRun", () => {
  it("runs the function and toasts nothing on success", async () => {
    let ran = false;
    safeRun("Update failed", async () => {
      ran = true;
    });
    await Promise.resolve();
    expect(ran).toBe(true);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("toasts the label and logs on failure instead of an unhandled rejection", async () => {
    const errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    const err = new Error("disk full");
    let threw = false;
    try {
      safeRun("Update failed", async () => {
        throw err;
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(false);
    await Promise.resolve();
    expect(toast.error).toHaveBeenCalledWith(
      "Update failed",
      expect.anything(),
    );
    expect(errorSpy).toHaveBeenCalledWith("Update failed", err);
    errorSpy.mockRestore();
  });
});
