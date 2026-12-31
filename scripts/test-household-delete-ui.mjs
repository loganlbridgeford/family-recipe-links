import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const ROOT = new URL('..', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json'
};

function startServer() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (path === '/privacy') path = '/privacy.html';
    if (path === '/support') path = '/support.html';
    try {
      const body = await readFile(join(ROOT, path));
      res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('missing');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function withPage(run) {
  const server = await startServer();
  const { port } = server.address();
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await run(page, `http://127.0.0.1:${port}`);
  } finally {
    await browser.close();
    server.close();
  }
}

await withPage(async (page, origin) => {
  await page.goto(`${origin}/privacy.html`);
  const privacyPad = await page.evaluate(() => getComputedStyle(document.body).paddingTop);
  assert.match(await page.content(), /viewport-fit=cover/);
  assert.match(await page.content(), /Settings &gt; Delete household|Settings > Delete household/);
  assert.ok(privacyPad);

  await page.goto(`${origin}/support.html`);
  assert.match(await page.content(), /viewport-fit=cover/);
  const supportPad = await page.evaluate(() => getComputedStyle(document.body).paddingBottom);
  assert.ok(supportPad);
});

await withPage(async (page, origin) => {
  const household = {
    id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    name: 'Throwaway Kitchen',
    slug: 'TESTAAA1',
    invite_code: 'TESTAAA1'
  };

  await page.addInitScript((row) => {
    localStorage.setItem('familyPlanner.household', JSON.stringify({
      id: row.id,
      name: row.name,
      code: row.invite_code
    }));
  }, household);

  let storageDeletes = 0;
  await page.route('**/*supabase.co/**', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/rest/v1/households') && req.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(household)
      });
      return;
    }
    if (url.includes('/rest/v1/rpc/delete_household')) {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'PGRST202',
          message: 'Could not find the function public.delete_household'
        })
      });
      return;
    }
    if (url.includes('/storage/v1/') && req.method() === 'DELETE') storageDeletes += 1;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '[]'
    });
  });

  await page.goto(`${origin}/index.html`);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Delete household' }).click();
  await page.getByLabel('Household name or code').fill('wrong');
  assert.equal(await page.getByRole('button', { name: 'Delete permanently' }).isDisabled(), true);
  await page.getByLabel('Household name or code').fill('Throwaway Kitchen');
  assert.equal(await page.getByRole('button', { name: 'Delete permanently' }).isDisabled(), false);
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await page.getByText('Household deletion is not installed on the server yet.').waitFor();
  assert.equal(await page.locator('#familyGate').evaluate((el) => el.open), false);
  assert.equal(storageDeletes, 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('familyPlanner.household') !== null), true);
});

await withPage(async (page, origin) => {
  const household = {
    id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    name: 'Throwaway Kitchen',
    slug: 'TESTAAA1',
    invite_code: 'TESTAAA1'
  };

  await page.addInitScript((row) => {
    localStorage.setItem('familyPlanner.household', JSON.stringify({
      id: row.id,
      name: row.name,
      code: row.invite_code
    }));
  }, household);

  await page.route('**/*supabase.co/**', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/rest/v1/households') && req.method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(household)
      });
      return;
    }
    if (url.includes('/rest/v1/rpc/delete_household')) {
      const body = req.postDataJSON();
      assert.equal(body.p_confirm, 'TESTAAA1');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ deleted: true, photos: [] })
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '[]'
    });
  });

  await page.goto(`${origin}/index.html`);
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Delete household' }).click();
  await page.getByLabel('Household name or code').fill('TESTAAA1');
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  await page.locator('#familyGate').waitFor({ state: 'visible' });
  const stored = await page.evaluate(() => localStorage.getItem('familyPlanner.household'));
  assert.equal(stored, null);
  assert.equal(await page.locator('#header-home h1').textContent(), 'Family');
});

console.log('ui household delete tests passed');
