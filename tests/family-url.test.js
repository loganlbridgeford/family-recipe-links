'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PUBLIC = 'https://family-recipe-links.vercel.app';

function loadDb(location) {
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    location,
    localStorage: {
      store: {},
      getItem(key) {
        return this.store[key] || null;
      },
      setItem(key, value) {
        this.store[key] = String(value);
      },
      removeItem(key) {
        delete this.store[key];
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/config.js'), 'utf8'), sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/db.js'), 'utf8'), sandbox);
  sandbox.APP_CONFIG.HOUSEHOLD = { invite_code: '5SPAE4J5', name: 'Cursor Agent Kitchen' };
  return sandbox;
}

function test(name, fn) {
  try {
    fn();
    console.log('ok', name);
  } catch (err) {
    console.error('not ok', name);
    throw err;
  }
}

test('iPhone invite URL uses the public site', () => {
  const ctx = loadDb({ origin: 'capacitor://localhost', pathname: '/' });
  assert.strictEqual(ctx.APP_CONFIG.PUBLIC_URL, PUBLIC);
  assert.strictEqual(ctx.DB.familyUrl(), `${PUBLIC}/?family=5SPAE4J5`);
});

test('web invite URL uses the public site', () => {
  const ctx = loadDb({
    origin: 'https://family-recipe-links.vercel.app',
    pathname: '/'
  });
  assert.strictEqual(ctx.DB.familyUrl(), `${PUBLIC}/?family=5SPAE4J5`);
});

test('family code reads the active household', () => {
  const ctx = loadDb({ origin: 'capacitor://localhost', pathname: '/' });
  assert.strictEqual(ctx.DB.familyCode(), '5SPAE4J5');
});

test('join still accepts the public invite URL', () => {
  const ctx = loadDb({ origin: 'capacitor://localhost', pathname: '/' });
  assert.strictEqual(
    ctx.DB.parseFamilyCode(`${PUBLIC}/?family=5SPAE4J5`),
    '5SPAE4J5'
  );
  assert.strictEqual(ctx.DB.parseFamilyCode('5SPAE4J5'), '5SPAE4J5');
});
