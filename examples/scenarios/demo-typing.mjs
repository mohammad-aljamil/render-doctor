// Scenario: type into the search box, move the mouse over the list, select a row, then toggle the theme.
export const path = '/';
export default async function ({ page, step }) {
  await page.waitForSelector('#q');
  await step('type-query');
  await page.click('#q');
  await page.keyboard.type('hello world', { delay: 30 });
  await step('hover-list');
  const box = await page.locator('ul').boundingBox();
  for (let i = 0; i < 12; i++) await page.mouse.move(box.x + 40, box.y + 10 + i * 6);
  await step('select-row');
  await page.locator('li').nth(5).click();
  await step('toggle-theme');
  await page.click('#toggle');
  await page.waitForTimeout(200);
}
