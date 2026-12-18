import { expect, test, type Page } from '@playwright/test';

function game(fsId: string, title: string) {
  return {
    fs_id: fsId,
    title,
    image_url_sq_s: 'https://example.test/game.jpg',
    price_regular_f: 19.99,
    price_discounted_f: 4.99,
    price_discount_percentage_f: 75,
    price_has_discount_b: true,
    excerpt: 'Synthetic catalog entry.',
    url: '/es-es/games/example',
    pretty_game_categories_txt: ['Adventure'],
    publisher: 'Synthetic Publisher',
    system_names_txt: ['Nintendo Switch'],
    pretty_agerating_s: 'PEGI 7',
    pretty_date_s: '2026-01-01',
    price_lowest_f: 4.99,
  };
}

const reviewed = (fsId: string) => ({
  steam_id: Number(fsId), score_pct: 90, votes: 500, matched_title: 'Synthetic', url: `https://store.steampowered.com/app/${fsId}/`,
});

async function stubEnrichment(page: Page, steam: Record<string, unknown> = {}) {
  await page.route('**/game.jpg', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="#fff"/></svg>',
  }));
  await page.route('**/api/preferences', (route) => route.fulfill({
    json: { hiddenGames: [], watchGames: {}, thinkingAbout: [] },
  }));
  for (const path of ['ratings', 'media']) {
    await page.route(`**/api/${path}`, (route) => route.fulfill({ json: {} }));
  }
  await page.route('**/api/steam', (route) => route.fulfill({ json: steam }));
  await page.route('**/api/curated', (route) => route.fulfill({ json: { nintendolife: {}, ntdeals: {} } }));
  await page.route('**/api/offer-end-dates', (route) => route.fulfill({ json: { checked_at: null, records: {} } }));
}

async function login(page: Page) {
  await page.goto('/');
  await page.getByPlaceholder('Enter password...').fill('synthetic-e2e-password');
  await page.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Nintendo Deals' })).toBeVisible();
}

test('search keeps keyboard focus after the debounced query is applied', async ({ page }) => {
  await stubEnrichment(page);
  await page.route('**/api/games*', (route) => {
    const search = new URL(route.request().url()).searchParams.get('search') ?? '';
    route.fulfill({ json: { games: [game('1001', `Result for ${search || 'catalog'}`)], total: 1 } });
  });
  await login(page);

  const input = page.getByPlaceholder('Search games...');
  await input.click();
  await input.pressSequentially('zel');
  await expect(page.getByText('Result for zel')).toBeVisible();
  await expect(input).toBeFocused();

  await page.keyboard.type('da');
  await expect(input).toHaveValue('zelda');
  await expect(page.getByText('Result for zelda')).toBeVisible();
});

test('a slow earlier catalog response cannot replace a newer sort result', async ({ page }) => {
  await stubEnrichment(page, { '2001': reviewed('2001'), '2002': reviewed('2002') });
  await page.route('**/api/games*', async (route) => {
    const sort = new URL(route.request().url()).searchParams.get('sort');
    if (sort === 'popularity') {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return route.fulfill({ json: { games: [game('2001', 'Stale popularity result')], total: 1 } });
    }
    return route.fulfill({ json: { games: [game('2002', 'Fresh discount result')], total: 1 } });
  });
  await page.goto('/');
  await page.getByPlaceholder('Enter password...').fill('synthetic-e2e-password');
  await page.getByRole('button', { name: 'Enter', exact: true }).click();

  await page.getByRole('combobox').selectOption('discount');
  await expect(page.getByText('Fresh discount result')).toBeVisible();
  await page.waitForTimeout(2000);
  await expect(page.getByText('Fresh discount result')).toBeVisible();
  await expect(page.getByText('Stale popularity result')).toHaveCount(0);
});

test('personal tabs list every saved game, including games outside the loaded deals', async ({ page }) => {
  await stubEnrichment(page);
  await page.route('**/api/preferences', (route) => route.fulfill({ json: {
    hiddenGames: ['3001'],
    watchGames: { '3002': { threshold: 10, title: 'Expensive watched game' }, '3999': { threshold: 5, title: 'Delisted game' } },
    thinkingAbout: [],
  } }));
  await page.route('**/api/games*', (route) => route.fulfill({ json: { games: [game('3001', 'Loaded hidden game')], total: 1 } }));
  const lookups: string[] = [];
  let failFirstLookup = true;
  await page.route('**/api/game?ids=*', (route) => {
    const ids = new URL(route.request().url()).searchParams.get('ids') ?? '';
    lookups.push(ids);
    if (failFirstLookup) {
      failFirstLookup = false;
      return route.fulfill({ status: 502, json: { error: 'synthetic outage' } });
    }
    const expensive = { ...game('3002', 'Expensive watched game'), price_discounted_f: 39.99, price_sorting_f: 39.99, price_has_discount_b: false };
    return route.fulfill({ json: { games: ids.split(',').includes('3002') ? [expensive] : [] } });
  });
  await login(page);

  await page.getByRole('button', { name: /^Hidden/ }).click();
  await expect(page.getByRole('heading', { name: 'Loaded hidden game' })).toBeVisible();

  await page.getByRole('button', { name: /^Watched/ }).click();
  await expect(page.getByText('Could not load your saved games from Nintendo.')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Expensive watched game' })).toBeVisible();
  await expect(page.getByText('39.99 €')).toBeVisible();
  await expect(page.getByText('1 saved game is no longer in the Nintendo catalog.')).toBeVisible();
  expect(lookups).toEqual(['3999,3002', '3999,3002']);
});
