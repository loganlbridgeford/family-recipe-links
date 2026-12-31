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
  '.png': 'image/png'
};

const FORBIDDEN = new Set(['SHDDPSXK', 'NDUURKC2']);

function startServer() {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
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

const server = await startServer();
const { port } = server.address();
const origin = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
const stamp = Date.now().toString(36).toUpperCase();
const familyName = `Throwaway ${stamp}`;
let createdCode = '';

async function removeThrowaway(code) {
  if (!code || FORBIDDEN.has(code)) return;
  const config = await readFile(join(ROOT, 'js/config.js'), 'utf8');
  const url = config.match(/SUPABASE_URL: '([^']+)'/)[1];
  const key = config.match(/SUPABASE_ANON_KEY:\s*'([^']+)'/)[1];
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'x-family-code': code,
    Prefer: 'return=representation'
  };
  const listed = await fetch(`${url}/rest/v1/households?select=id,name,invite_code,slug`, { headers });
  const rows = await listed.json();
  if (!Array.isArray(rows) || rows.length !== 1) return;
  const row = rows[0];
  const rowCode = String(row.invite_code || row.slug || '').toUpperCase();
  if (rowCode !== code || !String(row.name || '').startsWith('Throwaway')) return;
  for (const table of ['recipes', 'meal_plans', 'household_members']) {
    await fetch(`${url}/rest/v1/${table}?household_id=eq.${row.id}`, { method: 'DELETE', headers });
  }
  await fetch(`${url}/rest/v1/households?id=eq.${row.id}`, { method: 'DELETE', headers });
}

try {
  await page.goto(`${origin}/index.html`);
  await page.locator('#familyGate').waitFor({ state: 'visible' });
  await page.locator('#gateFamilyName').fill(familyName);
  await page.locator('#gateYourName').fill('Tester');
  await page.getByRole('button', { name: 'Start our family' }).click();
  await page.locator('#familyGate').waitFor({ state: 'hidden', timeout: 20000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('familyPlanner.household') || 'null'));
  assert.ok(stored && stored.code, 'throwaway household was not stored');
  assert.equal(FORBIDDEN.has(stored.code), false, 'refusing to use a real family code');
  createdCode = stored.code;
  console.log(`created throwaway household ${stored.code}`);

  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Delete household' }).click();
  await page.getByLabel('Household name or code').fill(familyName);
  await page.getByRole('button', { name: 'Delete permanently' }).click();
  const error = page.locator('#deleteHouseholdError');
  await error.waitFor({ state: 'visible', timeout: 15000 });
  const message = await error.textContent();
  console.log(`delete response: ${message}`);
  if (/not installed/i.test(message || '')) {
    const still = await page.evaluate(() => localStorage.getItem('familyPlanner.household'));
    assert.ok(still, 'session cleared even though delete is unavailable');
    console.log('live missing-RPC path kept the household session');
  } else if (await page.locator('#familyGate').evaluate((el) => el.open)) {
    const still = await page.evaluate(() => localStorage.getItem('familyPlanner.household'));
    assert.equal(still, null);
    console.log('live delete succeeded for the throwaway household');
  } else {
    throw new Error(`unexpected delete result: ${message}`);
  }
} finally {
  await removeThrowaway(createdCode);
  await browser.close();
  server.close();
}
