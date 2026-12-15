import { seedDefaultData } from "./seed";
import { expect, test } from "./test";

/**
 * The running-time editor in the timer header: clicking the running clock
 * opens the datetime-local input; clicking away anywhere in the app must
 * close it again. The input opens unfocused, so the dismissal cannot rely
 * on blur — it listens for the outside click itself.
 */
test.describe("timer header start-time editor", () => {
  test("clicking away from the open editor closes it", async ({ page }) => {
    await seedDefaultData();
    await page.goto("/");
    await page.locator("div[data-entry-row]", { hasText: "standup" }).waitFor();

    // Start a run: the header switches to the pulsing running clock.
    await page.getByRole("button", { name: "Start", exact: true }).click();
    const clock = page.locator('button[aria-label="Edit start time"]');
    await expect(clock).toBeVisible();

    // Clicking the running time opens the inline start-time editor.
    await clock.click();
    const input = page.locator('input[type="datetime-local"]');
    await expect(input).toBeVisible();

    // A click anywhere else in the app closes it again — no detour through
    // the input required. The pulsing dot is neutral ground in the header.
    await page.locator('span[class*="animate-timer-pulse"]').click();
    await expect(input).toHaveCount(0);
    await expect(clock).toBeVisible();
  });
});
