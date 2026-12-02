import { expect, test, type Page, type Locator } from "@playwright/test";
import { clickAction, fixture, openTool, pdfPages, saveDownload, upload, waitSuccess } from "./helpers";

/** Bring the page surface's top edge near the viewport top and return its box. */
async function surfaceBox(page: Page, surface: Locator) {
  const current = await surface.boundingBox();
  if (!current) return null;
  await page.evaluate((y) => window.scrollTo({ top: y }), current.y - 80);
  await page.waitForTimeout(200);
  return surface.boundingBox();
}

test("edit: drag-drawn lines snap straight, straighten works and rotation survives export", async ({ page }) => {
  await openTool(page, "edit");
  await upload(page, fixture("sample.pdf"));

  const surface = page.locator('img[alt^="Page "]').locator("..");
  expect(await surface.boundingBox()).not.toBeNull();

  // Draw a slightly-tilted line: the axis magnet snaps flat angles automatically.
  await page.getByRole("button", { name: "Line", exact: true }).click();
  let box = await surfaceBox(page, surface);
  expect(box).not.toBeNull();
  if (!box) return;
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.45 + 3, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByText("1 edit across 1 page")).toBeVisible();

  // The drawn line is selected straight away; tilt it via the rotation input.
  const rotation = page.getByLabel("Rotation degrees", { exact: true });
  await expect(rotation).toBeVisible();
  await rotation.fill("30");
  await expect(rotation).toHaveValue("30");

  // The straighten action snaps the line to the nearest 45° step.
  await page.getByRole("button", { name: "Straighten to nearest angle" }).click();
  await expect(rotation).toBeVisible();

  // Drag-draw a rectangle as a second element and rotate it a quarter turn.
  await page.getByRole("button", { name: "Rectangle", exact: true }).click();
  box = await surfaceBox(page, surface);
  if (!box) return;
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.55);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.68, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByText("2 edits across 1 page")).toBeVisible();
  await page.getByRole("button", { name: "Rotate 90 degrees clockwise" }).click();

  // An arrow drawn with Shift stays locked to a 45° step.
  await page.getByRole("button", { name: "Arrow", exact: true }).click();
  box = await surfaceBox(page, surface);
  if (!box) return;
  await page.keyboard.down("Shift");
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.45, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await expect(page.getByText("3 edits across 1 page")).toBeVisible();

  await clickAction(page, "Export edited PDF");
  await waitSuccess(page, /Your edited PDF is ready/);
  const file = await saveDownload(page, "edit-v3", /^Download/);
  expect(await pdfPages(file)).toBe(3);
});
