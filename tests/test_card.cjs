const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

global.HTMLElement = class {
  attachShadow() {
    this.shadowRoot = {
      innerHTML: "",
      querySelector: () => null,
      querySelectorAll: () => [],
    };
  }
};
let Card;
global.customElements = { define: (_name, value) => { Card = value; } };
global.window = {};
require(path.join(__dirname, "../custom_components/omron_bpm_card_plus/card.js"));

test("card escapes user-controlled text", () => {
  const card = new Card();
  assert.equal(card._escape('<script>"&</script>'), "&lt;script&gt;&quot;&amp;&lt;/script&gt;");
});

test("chart places readings using elapsed time rather than record order", () => {
  const card = new Card();
  const records = [
    { measured_at: "2026-01-11T00:00:00Z", sys: 120, dia: 80 },
    { measured_at: "2026-01-02T00:00:00Z", sys: 122, dia: 82 },
    { measured_at: "2026-01-01T00:00:00Z", sys: 123, dia: 83 },
  ];
  const result = card._chart(records);
  const firstLine = result.match(/<polyline points="([^"]+)"/)[1];
  assert.deepEqual(firstLine.split(" ").map((p) => Number(p.split(",")[0])), [10, 58, 490]);
});

test("locked archive does not render previous measurement values", () => {
  const card = new Card();
  card._entry = "demo";
  card._unlocked = false;
  card._data = { records: [{ sys: 155, dia: 88, bpm: 73, measured_at: "2026-01-01T00:00:00Z" }], total: 1 };
  card._render();
  assert.match(card.shadowRoot.innerHTML, /Arkivkode/);
  assert.doesNotMatch(card.shadowRoot.innerHTML, />155</);
});

test("imports a Jinja-wrapped JSON file without evaluating it", async () => {
  const card = new Card();
  let captured;
  card._call = async (type, data) => {
    assert.equal(type, "import_json");
    captured = data.snapshot;
    return { inserted: 1 };
  };
  card._load = async () => {};
  const file = {
    size: 64,
    text: async () => '{% set action_response = {"records":[],"count":0,"unread_users":{}} %}',
  };
  await card._importFile({ target: { files: [file], value: "selected" } });
  assert.deepEqual(captured, { records: [], count: 0, unread_users: {} });
  assert.match(card._notice, /1 nye/);
});

test("loads older pages from the archive", async () => {
  const card = new Card();
  const record = { measured_at: "2026-01-01T00:00:00Z", sys: 120, dia: 80, bpm: 65 };
  card._days = 0;
  card._unlocked = true;
  card._data = { records: Array(20).fill(record), total: 21 };
  card._call = async (type, options) => {
    assert.equal(type, "query");
    assert.equal(options.offset, 20);
    return { records: [record], total: 21 };
  };
  await card._older();
  assert.equal(card._page, 1);
  assert.equal(card._data.records.length, 21);
});

test("visual editor exposes aliases and persistent history settings", () => {
  const form = Card.getConfigForm();
  assert.deepEqual(form.schema.map((field) => field.name),
    ["user_1_name", "user_2_name", "history_limit", "page_size", "show_indicator", "entry_id"]);
  const card = new Card();
  card.setConfig({ history_limit: "10", page_size: 5, user_1_name: "Alex" });
  assert.equal(card._historyLimit, 10);
  assert.equal(card._pageSize, 5);
  assert.throws(() => card.setConfig({ history_limit: "" }), /seneste/);
  assert.throws(() => card.setConfig({ page_size: -1 }), /helt tal/);
  assert.throws(() => card.setConfig({ show_indicator: "false" }), /slået til eller fra/);
});

test("limits the newest readings independently of the chart period and page size", () => {
  const card = new Card();
  card.setConfig({ user_1_name: '<Alex & Co>', page_size: 3 });
  card._entry = "demo";
  card._unlocked = true;
  const records = Array.from({ length: 25 }, (_, i) => ({
    measured_at: "2020-01-01T00:00:00Z", sys: 120 + i, dia: 80, bpm: 65,
  }));
  card._data = { records, total: records.length };
  for (const limit of [5, 10, 15, 20]) {
    card._historyLimit = limit;
    assert.equal(card._historyRecords().length, limit);
    card._page = 1;
    card._render();
    assert.equal((card.shadowRoot.innerHTML.match(/<tr><td>/g) || []).length, Math.min(3, limit - 3));
    assert.match(card.shadowRoot.innerHTML, /&lt;Alex &amp; Co&gt;/);
    assert.match(card.shadowRoot.innerHTML, />SYS</);
    assert.match(card.shadowRoot.innerHTML, />DIA</);
  }
  assert.equal(card._filtered().length, 0);
});

test("loads all readings across archive batches when all per page is selected", async () => {
  const card = new Card();
  card.setConfig({ page_size: 0 });
  card._unlocked = true;
  const records = Array.from({ length: 1002 }, (_, i) => ({ sys: i }));
  card._data = { records: records.slice(0, 500), total: records.length };
  const offsets = [];
  card._call = async (_type, { offset }) => {
    offsets.push(offset);
    return { records: records.slice(offset, offset + 500), total: records.length };
  };
  await card._refreshHistory();
  assert.deepEqual(offsets, [500, 1000]);
  assert.equal(card._historyRecords().length, 1002);
  assert.equal(card._page, 0);
});

test("respects the selected count even with all readings per page", async () => {
  const card = new Card();
  card.setConfig({ history_limit: "15", page_size: 0 });
  card._unlocked = true;
  card._data = { records: Array(500).fill({}), total: 1000 };
  card._call = async () => { throw new Error("Should not fetch more"); };
  await card._refreshHistory();
  assert.equal(card._historyRecords().length, 15);
  assert.equal(card._error, "");
});

test("reports a failed history fetch without advancing the page", async () => {
  const card = new Card();
  card.setConfig({ page_size: 500 });
  card._unlocked = true;
  card._data = { records: Array(500).fill({}), total: 501 };
  card._call = async () => { throw new Error("Hentning fejlede"); };
  await card._older();
  assert.equal(card._page, 0);
  assert.equal(card._error, "Hentning fejlede");
  assert.equal(card._busy, false);
});

test("releases the busy state when an update supersedes history loading", async () => {
  const card = new Card();
  card.setConfig({ page_size: 0 });
  card._unlocked = true;
  card._data = { records: [], total: 1 };
  let resolveQuery;
  card._call = () => new Promise((resolve) => { resolveQuery = resolve; });
  const pending = card._refreshHistory();
  card._revision++;
  resolveQuery({ records: [{}], total: 1 });
  await pending;
  assert.equal(card._busy, false);
  assert.equal(card._data.records.length, 0);
});

test("compares either component against home reference levels without diagnosing", () => {
  const card = new Card();
  for (const [sys, dia, kind] of [
    [122, 78, "below"], [124, 79, "below"],
    [125, 79, "upper"], [124, 80, "upper"], [134, 84, "upper"],
    [135, 80, "grade1"], [120, 85, "grade1"], [154, 94, "grade1"],
    [155, 80, "grade2"], [120, 95, "grade2"], [174, 104, "grade2"],
    [175, 80, "grade3"], [120, 105, "grade3"],
    [135, 105, "grade3"], [175, 85, "grade3"],
    [90, 70, "low"], [110, 60, "low"],
    [135, 60, "grade1"], [90, 105, "grade3"],
  ]) {
    assert.equal(card._readingIndicator({ sys, dia }).kind, kind, `${sys}/${dia}`);
  }
  assert.match(card._readingIndicator({ sys: 135, dia: 60 }).label, /grad 1 · lavt tal/);
  assert.equal(card._readingIndicator({ sys: 122, dia: 78, cuff_loose: true }).kind, "flagged");
  assert.equal(card._readingIndicator({ sys: 140, dia: 80, body_movement: true }).kind, "grade1");
  assert.equal(card._readingIndicator(null), null);
  assert.equal(card._readingIndicator({ sys: 0, dia: 78 }), null);
  assert.equal(card._readingIndicator({ sys: 122 }), null);
});

test("renders the reference and measurement-flag caveats beside the latest reading", () => {
  const card = new Card();
  card.setConfig({});
  card._entry = "demo";
  card._unlocked = true;
  card._data = {
    records: [{ sys: 135, dia: 80, bpm: 70, body_movement: true, measured_at: "2026-01-01T00:00:00Z" }],
    total: 1,
  };
  card._render();
  assert.match(card.shadowRoot.innerHTML, /Interval for grad 1/);
  assert.match(card.shadowRoot.innerHTML, /En enkeltmåling er ikke en diagnose/);
  assert.match(card.shadowRoot.innerHTML, /Måleren har markeret målingen/);
});

test("visual editor can hide the level while keeping the single-measurement caveat", () => {
  const card = new Card();
  card.setConfig({ show_indicator: false });
  card._entry = "demo";
  card._unlocked = true;
  card._data = {
    records: [{ sys: 175, dia: 80, bpm: 70, measured_at: "2026-01-01T00:00:00Z" }],
    total: 1,
  };
  card._render();
  assert.doesNotMatch(card.shadowRoot.innerHTML, /<span class="indicator grade3">/);
  assert.match(card.shadowRoot.innerHTML, /En enkeltmåling er ikke en diagnose/);
  card._started = true;
  card.setConfig({ show_indicator: true });
  assert.match(card.shadowRoot.innerHTML, /<span class="indicator grade3">/);
});

function exportWindow() {
  const listeners = {};
  const popup = {
    closed: false,
    document: {
      body: {},
      open() {},
      write(html) { this.html = html; },
      close() {},
      getElementById(id) {
        assert.equal(id, "print-pdf");
        return { addEventListener: (event, handler) => { listeners[event] = handler; } };
      },
    },
    close() { this.closed = true; },
    focus() {},
    print() { this.printed = true; },
  };
  popup.listeners = listeners;
  return popup;
}

function exportRecord(i) {
  return { measured_at: "2026-01-01T10:01:02+01:00", sys: 120 + i, dia: 80, bpm: 65 };
}

test("exports only the visible page, escaping aliases and retaining timestamps and flags", async () => {
  const card = new Card();
  card.setConfig({ page_size: 2, user_1_name: "<Alex & Co>" });
  card._unlocked = true;
  card._data = { records: Array.from({ length: 5 }, (_, i) => exportRecord(i)), total: 5 };
  card._data.records[2].body_movement = true;
  card._page = 1;
  const popup = exportWindow();
  window.open = () => popup;
  await card._exportPdf(false);
  const html = popup.document.html;
  assert.match(html, /&lt;Alex &amp; Co&gt; · Side 2 · 2 målinger/);
  assert.match(html, /2026-01-01T10:01:02\+01:00/);
  assert.match(html, />122<\/td>/);
  assert.match(html, />123<\/td>/);
  assert.doesNotMatch(html, />120<\/td>|>124<\/td>/);
  assert.match(html, /Bevægelse/);
  assert.match(html, /En enkeltmåling er ikke en diagnose/);
  popup.listeners.click();
  assert.equal(popup.printed, true);
  assert.equal(popup.closed, false);
});

test("exports every selected reading across archive batches for the selected user", async () => {
  const card = new Card();
  card.setConfig({ page_size: 20, user_2_name: "Bruger to" });
  card._unlocked = true;
  card._user = 2;
  const records = Array.from({ length: 1002 }, (_, i) => exportRecord(i));
  card._data = { records: records.slice(0, 500), total: records.length };
  const offsets = [];
  card._call = async (type, options) => {
    assert.equal(type, "query");
    assert.equal(options.user, 2);
    offsets.push(options.offset);
    return { records: records.slice(options.offset, options.offset + 500), total: records.length };
  };
  const popup = exportWindow();
  window.open = () => popup;
  await card._exportPdf(true);
  assert.deepEqual(offsets, [500, 1000]);
  assert.match(popup.document.html, /Bruger to · Alle valgte målinger · 1002 målinger/);
  assert.equal((popup.document.html.match(/<tr><td>/g) || []).length, 1002);
  assert.equal(card._busy, false);
});

test("all selected export respects the latest-reading limit", async () => {
  const card = new Card();
  card.setConfig({ history_limit: "5", page_size: 2 });
  card._unlocked = true;
  card._data = { records: Array.from({ length: 10 }, (_, i) => exportRecord(i)), total: 10 };
  card._call = async () => { throw new Error("Should not fetch more"); };
  const popup = exportWindow();
  window.open = () => popup;
  await card._exportPdf(true);
  assert.match(popup.document.html, /Alle valgte målinger · 5 målinger/);
  assert.equal((popup.document.html.match(/<tr><td>/g) || []).length, 5);
});

test("reports blocked popups and never exports a locked archive", async () => {
  const card = new Card();
  card.setConfig({});
  let calls = 0;
  window.open = () => { calls++; return null; };
  await card._exportPdf(true);
  assert.equal(calls, 0);
  card._unlocked = true;
  await card._exportPdf(true);
  assert.equal(calls, 1);
  assert.match(card._error, /blokeret/);
  window.open = () => { throw new Error("Browseren nægtede adgang"); };
  await card._exportPdf(true);
  assert.match(card._error, /Browseren nægtede adgang/);
});

test("does not export incomplete data when a query fails or the archive changes", async (t) => {
  for (const scenario of ["failure", "changed total", "changed view", "locked"]) {
    await t.test(scenario, async () => {
      const card = new Card();
      card.setConfig({});
      card._unlocked = true;
      card._data = { records: [exportRecord(0)], total: 2 };
      const popup = exportWindow();
      window.open = () => popup;
      card._call = async () => {
        if (scenario === "failure") throw new Error("Hentning fejlede");
        if (scenario === "changed view") card._revision++;
        if (scenario === "locked") card._unlocked = false;
        return { records: [exportRecord(1)], total: scenario === "changed total" ? 3 : 2 };
      };
      await card._exportPdf(true);
      assert.equal(popup.closed, true);
      assert.equal(popup.document.html, undefined);
      assert.match(card._error, scenario === "failure" ? /Hentning fejlede/ : /ændret/);
      assert.equal(card._busy, false);
    });
  }
});

test("closes an export window when the card locks", async () => {
  const card = new Card();
  card.setConfig({});
  card._unlocked = true;
  card._data = { records: [exportRecord(0)], total: 1 };
  const popup = exportWindow();
  window.open = () => popup;
  await card._exportPdf(false);
  card._call = async () => {};
  await card._lock();
  assert.equal(popup.closed, true);
  assert.equal(card._exportWindow, null);
});
