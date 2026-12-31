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
