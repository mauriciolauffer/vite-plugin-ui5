import { expect, test } from "@playwright/test";

test("app loads", async ({ page }) => {
  const { expectedText } = test.info().project.metadata as { expectedText: string };
  await page.goto("/");
  await expect(page.getByText(expectedText).first()).toBeVisible({ timeout: 30_000 });
});
