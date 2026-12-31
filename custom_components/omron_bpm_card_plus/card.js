class OmronBpmCardPlus extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._user = 1;
    this._days = 90;
    this._page = 0;
    this._revision = 0;
    this._data = { records: [], total: 0 };
    this._busy = false;
    this._error = "";
    this._notice = "";
  }

  setConfig(config) {
    this._config = config;
    this._entry = config.entry_id || null;
    this._initialize();
  }

  set hass(hass) {
    this._hass = hass;
    this._initialize();
  }

  disconnectedCallback() {
    if (this._unsubscribe) this._unsubscribe();
    this._unsubscribe = null;
    this._started = false;
  }

  connectedCallback() {
    this._initialize();
  }

  getCardSize() { return 9; }
  getGridOptions() { return { columns: 12, min_columns: 6, rows: "auto" }; }

  async _initialize() {
    if (!this.isConnected || !this._hass || !this._config || this._started) return;
    this._started = true;
    this._render();
    try {
      if (!this._entry) {
        const entries = await this._hass.callWS({ type: "omron_bpm_card_plus/entries" });
        if (entries.length !== 1) {
          throw new Error("Tilføj integrationen, eller angiv entry_id når der er flere.");
        }
        this._entry = entries[0].entry_id;
      }
      this._unsubscribe = await this._hass.connection.subscribeEvents((event) => {
        if (event.data.entry_id !== this._entry) return;
        if (event.data.locked) {
          this._unlocked = false;
          this._data = { records: [], total: 0 };
          this._render();
        } else if (this._unlocked) {
          this._load();
        }
      }, "omron_bpm_card_plus_updated");
      await this._status();
    } catch (error) {
      this._error = error.message || "Kunne ikke indlæse integrationen.";
      this._render();
    }
  }

  async _call(type, data = {}) {
    return this._hass.callWS({ type: `omron_bpm_card_plus/${type}`, entry_id: this._entry, ...data });
  }

  async _status() {
    const status = await this._call("status");
    this._unlocked = status.unlocked;
    if (this._unlocked) await this._load();
    else this._render();
  }

  async _load() {
    const user = this._user;
    const revision = ++this._revision;
    try {
      const data = await this._call("query", { user });
      if (user !== this._user || revision !== this._revision || !this._unlocked) return;
      this._data = data;
      this._page = 0;
      this._error = "";
    } catch (error) {
      this._error = error.message || "Kunne ikke læse arkivet.";
    }
    this._render();
  }

  async _unlock() {
    const password = this.shadowRoot.querySelector("#password");
    const confirm = this.shadowRoot.querySelector("#confirm");
    if (!password || !confirm) return;
    const value = password.value;
    if (value !== confirm.value) {
      this._error = "Koderne er ikke ens.";
      this._render();
      return;
    }
    password.value = "";
    confirm.value = "";
    this._busy = true;
    this._error = "";
    this._render();
    try {
      await this._call("unlock", { password: value });
      this._unlocked = true;
      this._notice = "Arkivet er låst op. Hent målerens hukommelse for at indlæse manglende målinger.";
      await this._load();
    } catch (error) {
      this._error = error.message || "Kunne ikke låse arkivet op.";
    } finally {
      this._busy = false;
      this._render();
    }
  }

  async _import() {
    this._busy = true;
    this._error = "";
    this._notice = "Forbinder til måleren. Det kan tage flere minutter.";
    this._render();
    try {
      const result = await this._call("import");
      this._notice = `${result.inserted} nye målinger er gemt.`;
      await this._load();
    } catch (error) {
      this._error = error.message || "Kunne ikke hente målerens hukommelse.";
      this._notice = "";
    } finally {
      this._busy = false;
      this._render();
    }
  }

  async _lock() {
    try {
      await this._call("lock");
      this._unlocked = false;
      this._data = { records: [], total: 0 };
      this._notice = "";
      this._error = "";
    } catch (error) {
      this._error = error.message || "Kunne ikke låse arkivet.";
    }
    this._render();
  }

  _filtered() {
    const cutoff = this._days ? Date.now() - this._days * 86400000 : 0;
    return this._data.records.filter((record) => Date.parse(record.measured_at) >= cutoff);
  }

  _hasOlder() {
    if (this._data.records.length >= this._data.total) return false;
    if (!this._days || !this._data.records.length) return true;
    const last = this._data.records[this._data.records.length - 1];
    return Date.parse(last.measured_at) >= Date.now() - this._days * 86400000;
  }

  async _older() {
    if (this._busy) return;
    this._busy = true;
    this._error = "";
    const user = this._user;
    const revision = this._revision;
    try {
      while (this._filtered().length <= (this._page + 1) * 20 && this._hasOlder()) {
        const offset = this._data.records.length;
        const next = await this._call("query", { user, offset });
        if (user !== this._user || revision !== this._revision || !this._unlocked) return;
        if (!next.records.length) throw new Error("Kunne ikke hente flere målinger.");
        this._data.records.push(...next.records);
        this._data.total = next.total;
      }
      if (this._filtered().length > (this._page + 1) * 20) this._page++;
    } catch (error) {
      this._error = error.message || "Kunne ikke hente ældre målinger.";
    } finally {
      this._busy = false;
      this._render();
    }
  }

  async _importFile(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    this._busy = true;
    this._error = "";
    this._notice = "";
    this._render();
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("Filen er større end 5 MB.");
      let text = (await file.text()).trim();
      if (text.startsWith("{%")) {
        const match = text.match(/^\{%\s*set\s+\w+\s*=\s*([\s\S]*?)\s*%\}\s*$/);
        if (!match) throw new Error("Jinja-indpakningen kunne ikke genkendes.");
        text = match[1];
      }
      const snapshot = JSON.parse(text);
      const result = await this._call("import_json", { snapshot });
      this._notice = `${result.inserted} nye målinger er importeret fra filen.`;
      await this._load();
    } catch (error) {
      this._error = error.message || "Import fra fil mislykkedes.";
    } finally {
      this._busy = false;
      this._render();
    }
  }

  _escape(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  }

  _date(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Ukendt tidspunkt" :
      new Intl.DateTimeFormat("da-DK", { dateStyle: "medium", timeStyle: "short" }).format(date);
  }

  _flags(record) {
    return [
      [record.irregular_pulse, "Uregelmæssig puls"],
      [record.body_movement, "Bevægelse"],
      [record.cuff_loose, "Løs manchet"],
      [record.improper_position, "Position"],
      [record.possible_afib, "Mulig AFib"],
    ].filter(([active]) => active).map(([, label]) => label).join(", ") || "—";
  }

  _chart(records) {
    const values = [...records].reverse().slice(-60);
    if (values.length < 2) return '<div class="empty-chart">Mindst to målinger giver en graf.</div>';
    const readings = values.flatMap((r) => [r.sys, r.dia]);
    const min = Math.min(...readings) - 10;
    const max = Math.max(...readings) + 10;
    const start = Date.parse(values[0].measured_at);
    const end = Date.parse(values[values.length - 1].measured_at);
    const points = (key) => values.map((r, i) => {
      const x = start === end ? 10 + i * 480 / (values.length - 1) :
        10 + (Date.parse(r.measured_at) - start) * 480 / (end - start);
      const y = 110 - (r[key] - min) * 90 / (max - min);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    return `<svg viewBox="0 0 500 125" role="img" aria-label="Udvikling i systolisk og diastolisk blodtryk">
      <path d="M10 25H490 M10 65H490 M10 105H490" stroke="currentColor" opacity=".1" fill="none"/>
      <polyline points="${points("sys")}" fill="none" stroke="#1b837c" stroke-width="3" vector-effect="non-scaling-stroke"/>
      <polyline points="${points("dia")}" fill="none" stroke="#c88762" stroke-width="3" vector-effect="non-scaling-stroke"/>
    </svg>`;
  }

  _render() {
    if (!this.shadowRoot) return;
    const esc = (x) => this._escape(x);
    const records = this._filtered();
    const latest = this._data.records[0];
    const tabs = [1, 2].map((n) => `<button class="tab ${n === this._user ? "selected" : ""}" data-user="${n}" aria-pressed="${n === this._user}">Bruger ${n}</button>`).join("");
    const rows = records.slice(this._page * 20, (this._page + 1) * 20).map((r) => `<tr><td>${esc(this._date(r.measured_at))}</td><td><strong>${esc(r.sys)} / ${esc(r.dia)}</strong> <span>mmHg</span></td><td>${esc(r.bpm)} <span>bpm</span></td><td>${esc(this._flags(r))}</td></tr>`).join("");
    this.shadowRoot.innerHTML = `
      <style>
        :host{display:block;color:var(--primary-text-color,#173c3b);font-family:var(--paper-font-body1_-_font-family,system-ui,sans-serif)}
        ha-card{overflow:hidden;background:var(--card-background-color,#fff);border-radius:24px;border:1px solid var(--divider-color,#dce8e4)}
        *{box-sizing:border-box} .wrap{padding:24px} .top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}
        .eyebrow{font-size:11px;font-weight:800;letter-spacing:.15em;text-transform:uppercase;color:#24877f}
        h2{font-size:24px;margin:6px 0 4px;line-height:1.15;letter-spacing:-.03em}.muted{color:var(--secondary-text-color,#6d8180);font-size:13px}
        .badge{border:1px solid #bee0d8;border-radius:20px;padding:7px 11px;color:#287f74;font-size:12px;font-weight:700}
        .tabs,.periods{display:flex;gap:6px;flex-wrap:wrap} .tabs{margin:20px 0 14px}
        button{font:inherit;cursor:pointer;border:0}button:focus-visible,input:focus-visible{outline:3px solid #f1a86b;outline-offset:2px}
        .tab,.period{border-radius:12px;padding:9px 14px;background:var(--secondary-background-color,#f3f7f5);color:var(--secondary-text-color,#627775);font-weight:700;font-size:12px}
        .selected{background:#d9f0e9;color:#156f65}.hero{background:linear-gradient(125deg,#174d48,#277a6e);color:white;border-radius:20px;padding:22px}
        .hero-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;opacity:.85}
        .numbers{display:flex;align-items:baseline;gap:9px;flex-wrap:wrap;margin:15px 0 2px}.number{font-size:54px;font-weight:700;letter-spacing:-.06em;line-height:1}.slash{font-size:36px;font-weight:300;opacity:.58}.unit{font-size:14px;opacity:.8}
        .hero-bottom{display:flex;gap:25px;margin-top:18px;padding-top:16px;border-top:1px solid #ffffff35;font-size:13px}.hero-bottom strong{font-size:18px;margin-right:5px}
        .section-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:23px 0 12px}.section-head h3{margin:0;font-size:16px}
        .legend{display:flex;gap:16px;font-size:12px;color:var(--secondary-text-color,#6d8180);margin:10px 0}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px}.sys{background:#1b837c}.dia{background:#c88762}
        svg{display:block;width:100%;height:130px;color:var(--secondary-text-color,#6d8180)} .empty-chart{padding:34px;text-align:center;color:var(--secondary-text-color,#6d8180);font-size:13px}
        .table{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:13px;text-align:left}th{font-size:10px;letter-spacing:.07em;color:var(--secondary-text-color,#6d8180);text-transform:uppercase}td,th{padding:12px 8px;border-bottom:1px solid var(--divider-color,#edf2ef);white-space:nowrap}td span{font-size:11px;color:var(--secondary-text-color,#6d8180)}
        .footer{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:16px}
        .action{background:#e2f2ed;color:#176e64;border-radius:12px;padding:10px 14px;font-weight:700;font-size:12px}.subtle{background:transparent;color:var(--secondary-text-color,#6d8180);padding:8px;font-size:12px}
        .message{margin:14px 0;padding:12px;border-radius:12px;background:var(--secondary-background-color,#f4f8f6);font-size:13px}.error{border-left:3px solid #bf5555;color:var(--error-color,#a63b3b)}
        .locked{padding:24px 0 4px;max-width:480px}.locked label{display:block;font-size:12px;font-weight:700;margin:14px 0 6px}.locked input{width:100%;padding:11px;border:1px solid var(--divider-color,#ccdcd5);border-radius:10px;background:var(--card-background-color,#fff);color:var(--primary-text-color,#173c3b)}
        .locked .action{margin-top:16px}button:disabled{opacity:.55;cursor:wait}@media(max-width:420px){.wrap{padding:17px}.number{font-size:43px}.hero{padding:18px}}
      </style>
      <ha-card><div class="wrap">
        <div class="top"><div><div class="eyebrow">Omron · dit private overblik</div><h2>Blodtryk & velvære</h2><div class="muted">Dine målinger, samlet ét sted</div></div><div class="badge">${this._unlocked ? "● Lokalt arkiv" : "🔒 Låst arkiv"}</div></div>
        ${this._error ? `<div class="message error" role="alert">${esc(this._error)}</div>` : ""}
        ${this._notice ? `<div class="message" role="status">${esc(this._notice)}</div>` : ""}
        ${!this._entry ? '<div class="message">Indlæser integrationen …</div>' : !this._unlocked ? `
          <div class="locked"><div class="muted">Første gang opretter koden et krypteret arkiv. Brug den samme kode efter hver genstart; en glemt kode kan ikke gendannes.</div>
          <label for="password">Arkivkode · mindst 12 tegn</label><input id="password" type="password" autocomplete="off">
          <label for="confirm">Gentag arkivkode</label><input id="confirm" type="password" autocomplete="off">
          <button class="action" id="unlock" ${this._busy ? "disabled" : ""}>Lås op</button></div>` : `
          <div class="tabs">${tabs}</div>
          <div class="hero"><div class="hero-head"><span>SENESTE MÅLING · BRUGER ${this._user}</span><span>${latest ? esc(this._date(latest.measured_at)) : "Ingen målinger endnu"}</span></div>
          <div class="numbers"><span class="number">${latest ? esc(latest.sys) : "—"}</span><span class="slash">/</span><span class="number">${latest ? esc(latest.dia) : "—"}</span><span class="unit">mmHg</span></div>
          <div class="hero-bottom"><span><strong>${latest ? esc(latest.bpm) : "—"}</strong> bpm · puls</span><span><strong>${this._data.total}</strong> målinger i arkivet</span></div></div>
          <div class="section-head"><div><h3>Udvikling</h3><div class="muted">De seneste 60 målinger i perioden · oprindelig måletid</div></div><div class="periods">${[[30,"30 dage"],[90,"90 dage"],[0,"Alle"]].map(([n,label]) => `<button class="period ${n === this._days ? "selected" : ""}" data-days="${n}" aria-pressed="${n === this._days}">${label}</button>`).join("")}</div></div>
          <div class="legend"><span><i class="dot sys"></i>Systolisk</span><span><i class="dot dia"></i>Diastolisk</span></div>${this._chart(records)}
          <div class="section-head"><h3>Målinger</h3><span class="muted">${this._data.total} i arkivet · side ${this._page + 1}</span></div>
          <div class="table"><table><thead><tr><th>Tidspunkt</th><th>Blodtryk</th><th>Puls</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="4">Ingen målinger i perioden.</td></tr>'}</tbody></table></div>
          <div class="footer"><button class="subtle" id="newer" ${this._page === 0 || this._busy ? "disabled" : ""}>← Nyere</button><button class="subtle" id="older" ${this._busy || (records.length <= (this._page + 1) * 20 && !this._hasOlder()) ? "disabled" : ""}>Ældre →</button></div>
          <div class="footer"><button class="action" id="import" ${this._busy ? "disabled" : ""}>Hent målerens hukommelse</button><button class="action" id="choose-file" ${this._busy ? "disabled" : ""}>Importér JSON</button><input id="import-file" type="file" accept=".json,.txt,application/json,text/plain" hidden><button class="subtle" id="lock" ${this._busy ? "disabled" : ""}>Lås arkiv</button></div>`}
      </div></ha-card>`;
    this.shadowRoot.querySelector("#unlock")?.addEventListener("click", () => this._unlock());
    this.shadowRoot.querySelector("#import")?.addEventListener("click", () => this._import());
    this.shadowRoot.querySelector("#choose-file")?.addEventListener("click", () => this.shadowRoot.querySelector("#import-file").click());
    this.shadowRoot.querySelector("#import-file")?.addEventListener("change", (event) => this._importFile(event));
    this.shadowRoot.querySelector("#lock")?.addEventListener("click", () => this._lock());
    this.shadowRoot.querySelector("#older")?.addEventListener("click", () => this._older());
    this.shadowRoot.querySelector("#newer")?.addEventListener("click", () => { this._page--; this._render(); });
    this.shadowRoot.querySelectorAll("[data-user]").forEach((button) => button.addEventListener("click", () => {
      this._user = Number(button.dataset.user);
      this._page = 0;
      this._data = { records: [], total: 0 };
      this._load();
    }));
    this.shadowRoot.querySelectorAll("[data-days]").forEach((button) => button.addEventListener("click", () => {
      this._days = Number(button.dataset.days);
      this._page = 0;
      this._render();
    }));
  }
}

customElements.define("omron-bpm-card-plus", OmronBpmCardPlus);
window.customCards = window.customCards || [];
window.customCards.push({ type: "omron-bpm-card-plus", name: "Omron BPM Card Plus", description: "Privat overblik over Omron-målinger" });
