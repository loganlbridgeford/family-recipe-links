import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function browserEscapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function loadEscapeHtml() {
  const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const match = src.match(/function escapeHtml\(str\) \{[\s\S]*?\n\}/);
  assert.ok(match, 'escapeHtml is missing from app.js');
  const document = {
    createElement() {
      return {
        set textContent(value) {
          this._text = value == null ? '' : String(value);
        },
        get innerHTML() {
          return browserEscapeHtml(this._text == null ? '' : this._text);
        }
      };
    }
  };
  return new Function('document', `${match[0]}; return escapeHtml;`)(document);
}

function makeStore() {
  const rows = new Map();
  const key = (household, week) => `${household}|${week}`;
  let readGate = null;
  return {
    rows,
    holdReads() {
      let release;
      const waited = new Promise((resolve) => {
        release = resolve;
      });
      let seen = 0;
      readGate = {
        async wait() {
          seen += 1;
          if (seen >= 2) release();
          await waited;
        }
      };
    },
    from() {
      const filters = [];
      let payload = null;
      let mode = 'select';
      const api = {
        select() {
          return api;
        },
        eq(col, val) {
          filters.push([col, val]);
          return api;
        },
        maybeSingle: async () => {
          if (mode === 'select') {
            if (readGate) await readGate.wait();
            const row = [...rows.values()].find((item) =>
              filters.every(([col, val]) => String(item[col]) === String(val))
            );
            return { data: row ? clone(row) : null, error: null };
          }
          return api._run();
        },
        single: async () => api._run(),
        update(body) {
          mode = 'update';
          payload = body;
          return api;
        },
        upsert(body) {
          mode = 'upsert';
          payload = body;
          return api;
        },
        insert(body) {
          mode = 'insert';
          payload = Array.isArray(body) ? body[0] : body;
          return api;
        },
        then(resolve, reject) {
          return api._run().then(resolve, reject);
        },
        async _run() {
          if (mode === 'update') {
            const row = [...rows.values()].find((item) =>
              filters.every(([col, val]) => String(item[col]) === String(val))
            );
            if (!row) return { data: null, error: null };
            Object.assign(row, clone(payload));
            return { data: clone(row), error: null };
          }
          if (mode === 'upsert' || mode === 'insert') {
            const rowKey = key(payload.household_id, payload.week_start);
            const existing = rows.get(rowKey);
            if (mode === 'insert' && existing) {
              return { data: null, error: { message: 'duplicate key value', code: '23505' } };
            }
            const next = Object.assign(existing ? clone(existing) : { id: `row-${rows.size}` }, clone(payload));
            rows.set(rowKey, next);
            return { data: clone(next), error: null };
          }
          return { data: null, error: { message: `unknown mode ${mode}` } };
        }
      };
      return api;
    }
  };
}

function loadDb(store) {
  const window = {
    APP_CONFIG: {
      HOUSEHOLD_ID: 'hh-test',
      HOUSEHOLD: {},
      FAMILY_CODE: 'TESTCODE',
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_ANON_KEY: 'anon',
      DAYS: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      MEAL_SLOTS: ['breakfast', 'lunch', 'dinner']
    },
    supabase: {
      createClient() {
        return { from: () => store.from() };
      }
    },
    crypto: { randomUUID: () => `id-${Math.random().toString(16).slice(2)}` },
    location: { origin: 'http://127.0.0.1', protocol: 'http:' },
    fetch: async () => ({})
  };
  window.window = window;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'js/db.js'), 'utf8'), window);
  return window.DB;
}

async function testEscapeHtml() {
  const escapeHtml = loadEscapeHtml();
  const raw = `Buy "milk" <script>window.__xss=1</script> & 'eggs'`;
  const escaped = escapeHtml(raw);
  assert.equal(escaped.includes('"'), false, `quote survived: ${escaped}`);
  assert.equal(escaped.includes("'"), false, `apostrophe survived: ${escaped}`);
  assert.equal(escaped.includes('<script>'), false, `tag survived: ${escaped}`);
  assert.match(escaped, /&quot;/);
  assert.match(escaped, /&lt;script&gt;/);
  assert.match(escaped, /&amp;/);
  assert.match(escaped, /&#39;/);
}

async function testConcurrentTaskAdds() {
  const store = makeStore();
  const clientA = loadDb(store);
  const clientB = loadDb(store);
  await clientA.addTask({ title: 'seed' });
  store.holdReads();
  await Promise.all([
    clientA.addTask({ title: 'from-A' }),
    clientB.addTask({ title: 'from-B' })
  ]);
  const titles = (await clientA.listTasks()).map((task) => task.title).sort();
  assert.deepEqual(titles, ['from-A', 'from-B', 'seed']);
}

async function testOpenAccessSqlNeutralized() {
  const sql = fs.readFileSync(path.join(root, 'supabase/001_household_planner.sql'), 'utf8');
  assert.equal(/households_public_all/.test(sql), false);
  assert.equal(/using\s*\(\s*true\s*\)\s*with check\s*\(\s*true\s*\)/i.test(sql), false);
  assert.match(sql, /004_rls_family_code\.sql/);
}

const tests = [
  ['escapeHtml encodes quotes, tags, and ampersands', testEscapeHtml],
  ['concurrent To Do saves keep both items', testConcurrentTaskAdds],
  ['001_household_planner.sql cannot reopen public access', testOpenAccessSqlNeutralized]
];

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(err && err.stack ? err.stack : err);
  }
}

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log(`${tests.length} passed`);
