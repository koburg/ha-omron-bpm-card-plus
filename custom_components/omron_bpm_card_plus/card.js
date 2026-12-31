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
    this._historyLimit = 0;
    this._pageSize = 20;
  }

  static getConfigForm() {
    const labels = {
      user_1_name: "Navn for bruger 1",
      user_2_name: "Navn for bruger 2",
      history_limit: "Vis seneste målinger",
      page_size: "Målinger pr. side (0 = alle)",
      show_indicator: "Vis vejledende blodtryksniveau",
      entry_id: "Arkivets integrations-ID (valgfrit)",
    };
    return {
      schema: [
        { name: "user_1_name", selector: { text: {} } },
        { name: "user_2_name", selector: { text: {} } },
        { name: "history_limit", default: "0", selector: { select: { options: [
          { value: "0", label: "Alle" },
          ...[5, 10, 15, 20].map((n) => ({ value: String(n), label: `Seneste ${n}` })),
        ] } } },
        { name: "page_size", default: 20, selector: { number: { min: 0, step: 1, mode: "box" } } },
        { name: "show_indicator", default: true, selector: { boolean: {} } },
        { name: "entry_id", selector: { text: {} } },
      ],
      computeLabel: (field) => labels[field.name],
    };
  }

  setConfig(config) {
    const rawLimit = config.history_limit === undefined ? "0" : String(config.history_limit);
    const historyLimit = Number(rawLimit);
    const pageSize = config.page_size === undefined ? 20 : config.page_size;
    if (!["0", "5", "10", "15", "20"].includes(rawLimit)) {
      throw new Error("Vælg alle eller de seneste 5, 10, 15 eller 20 målinger.");
    }
    if (!Number.isSafeInteger(pageSize) || pageSize < 0) {
      throw new Error("Målinger pr. side skal være et helt tal på mindst 0.");
    }
    if (config.show_indicator !== undefined && typeof config.show_indicator !== "boolean") {
      throw new Error("Visning af blodtryksniveau skal være slået til eller fra.");
    }
    for (const key of ["user_1_name", "user_2_name", "entry_id"]) {
      if (config[key] !== undefined && typeof config[key] !== "string") {
        throw new Error(`${key} skal være tekst.`);
      }
    }
    const entryChanged = this._started && (config.entry_id || null) !== (this._config.entry_id || null);
    const settingsChanged = this._historyLimit !== historyLimit || this._pageSize !== pageSize;
    this._config = config;
    this._historyLimit = historyLimit;
    this._pageSize = pageSize;
    if (entryChanged) {
      this._revision++;
      this._initialization = null;
      this._closeExport();
      this._unsubscribe?.();
      this._unsubscribe = null;
      this._started = false;
      this._unlocked = false;
      this._data = { records: [], total: 0 };
    }
    if (!this._started) this._entry = config.entry_id || null;
    if (this._started && this._unlocked && settingsChanged) {
      this._page = 0;
      this._refreshHistory();
    } else if (this._started) {
      this._render();
    }
    this._initialize();
  }

  set hass(hass) {
    this._hass = hass;
    this._initialize();
  }

  disconnectedCallback() {
    this._revision++;
    this._initialization = null;
    this._closeExport();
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
    const initialization = this._initialization = {};
    this._render();
    try {
      if (!this._entry) {
        const entries = await this._hass.callWS({ type: "omron_bpm_card_plus/entries" });
        if (this._initialization !== initialization) return;
        if (entries.length !== 1) {
          throw new Error("Tilføj integrationen, eller angiv entry_id når der er flere.");
        }
        this._entry = entries[0].entry_id;
      }
      const unsubscribe = await this._hass.connection.subscribeEvents((event) => {
        if (this._initialization !== initialization) return;
        if (event.data.entry_id !== this._entry) return;
        if (event.data.locked) {
          this._closeExport();
          this._unlocked = false;
          this._data = { records: [], total: 0 };
          this._render();
        } else if (this._unlocked) {
          this._load();
        }
      }, "omron_bpm_card_plus_updated");
      if (this._initialization !== initialization) {
        unsubscribe();
        return;
      }
      this._unsubscribe = unsubscribe;
      await this._status(initialization);
    } catch (error) {
      if (this._initialization !== initialization) return;
      this._error = error.message || "Kunne ikke indlæse integrationen.";
      this._render();
    }
  }

  async _call(type, data = {}) {
    return this._hass.callWS({ type: `omron_bpm_card_plus/${type}`, entry_id: this._entry, ...data });
  }

  async _status(initialization = this._initialization) {
    const status = await this._call("status");
    if (this._initialization !== initialization) return;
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
      await this._ensurePage(user, revision);
    } catch (error) {
      if (user !== this._user || revision !== this._revision || !this._unlocked) return;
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
      this._closeExport();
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

  _historyRecords() {
    return this._historyLimit ? this._data.records.slice(0, this._historyLimit) : this._data.records;
  }

  _pageRecords() {
    const records = this._historyRecords();
    return this._pageSize ? records.slice(this._page * this._pageSize, (this._page + 1) * this._pageSize) : records;
  }

  _userName(user) {
    return this._config?.[`user_${user}_name`]?.trim() || `Bruger ${user}`;
  }

  _historyTotal() {
    return this._historyLimit ? Math.min(this._historyLimit, this._data.total) : this._data.total;
  }

  async _ensurePage(user, revision) {
    const pageEnd = this._pageSize ? (this._page + 1) * this._pageSize : Infinity;
    const target = Math.min(pageEnd, this._historyLimit || Infinity);
    while (this._data.records.length < target && this._data.records.length < this._data.total) {
      const offset = this._data.records.length;
      const next = await this._call("query", { user, offset });
      if (user !== this._user || revision !== this._revision || !this._unlocked) return;
      if (!next.records.length) throw new Error("Kunne ikke hente flere målinger.");
      this._data.records.push(...next.records);
      this._data.total = next.total;
    }
  }

  async _refreshHistory() {
    const user = this._user;
    const revision = ++this._revision;
    const task = this._historyTask = {};
    this._busy = true;
    this._error = "";
    this._render();
    try {
      await this._ensurePage(user, revision);
    } catch (error) {
      if (user === this._user && revision === this._revision && this._unlocked) {
        this._error = error.message || "Kunne ikke hente målinger.";
      }
    } finally {
      if (this._historyTask === task) {
        this._historyTask = null;
        this._busy = false;
        this._render();
      }
    }
  }

  async _older() {
    if (this._busy || !this._pageSize || (this._page + 1) * this._pageSize >= this._historyTotal()) return;
    this._busy = true;
    this._error = "";
    const user = this._user;
    const revision = this._revision;
    const task = this._historyTask = {};
    this._page++;
    try {
      await this._ensurePage(user, revision);
    } catch (error) {
      if (user === this._user && revision === this._revision && this._unlocked) {
        this._page--;
        this._error = error.message || "Kunne ikke hente ældre målinger.";
      }
    } finally {
      if (this._historyTask === task) {
        this._historyTask = null;
        this._busy = false;
        this._render();
      }
    }
  }

  _closeExport() {
    if (this._exportWindow && !this._exportWindow.closed) this._exportWindow.close();
    this._exportWindow = null;
  }

  _exportHtml(records, userName, scope) {
    const esc = (value) => this._escape(value);
    const rows = records.map((record) => `<tr><td>${esc(this._date(record.measured_at))}<br><small>${esc(record.measured_at)}</small></td><td>${esc(record.sys)}</td><td>${esc(record.dia)}</td><td>${esc(record.bpm)}</td><td>${esc(this._flags(record))}</td></tr>`).join("");
    return `<!doctype html><html lang="da"><head><meta charset="utf-8"><title>Omron målinger</title>
      <style>
        body{font-family:system-ui,sans-serif;color:#173c3b;margin:32px}h1{font-size:24px;margin-bottom:6px}
        .info{color:#425d59;font-size:13px}.actions{margin:20px 0}.actions button{font:inherit;padding:10px 14px;cursor:pointer}
        table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;padding:9px 6px;border-bottom:1px solid #d5e0dc}
        th{font-size:11px;color:#425d59}thead{display:table-header-group}tr{break-inside:avoid}
        .note{font-size:12px;margin-top:20px} @media print{body{margin:0}.actions{display:none}} @page{margin:15mm}
      </style></head><body>
      <h1>Omron · blodtryksmålinger</h1>
      <p class="info">${esc(userName)} · ${esc(scope)} · ${records.length} målinger<br>Tidspunkter vises i denne enheds lokale tidszone og i arkivets oprindelige format.</p>
      <div class="actions"><button id="print-pdf" type="button">Udskriv / Gem som PDF</button>
      <p>Vælg “Gem som PDF” i udskriftsdialogen, og luk vinduet efter brug. PDF-filen er ikke krypteret og indeholder følsomme helbredsoplysninger.</p></div>
      <table><thead><tr><th>Tidspunkt</th><th>SYS<br>mmHg</th><th>DIA<br>mmHg</th><th>Puls<br>bpm</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="note">En enkeltmåling er ikke en diagnose. Personlige mål og symptomer skal vurderes individuelt.</p>
      </body></html>`;
  }

  async _exportPdf(all) {
    if (this._busy || !this._unlocked) return;
    this._closeExport();
    let popup;
    try {
      popup = window.open("", "_blank");
    } catch (error) {
      this._error = `Kunne ikke åbne eksportvinduet: ${error.message}`;
      this._render();
      return;
    }
    if (!popup) {
      this._error = "Eksportvinduet blev blokeret. Tillad pop op-vinduer og prøv igen.";
      this._render();
      return;
    }
    this._exportWindow = popup;
    const user = this._user;
    const revision = this._revision;
    const expectedTotal = this._data.total;
    const target = this._historyTotal();
    const userName = this._userName(user);
    const scope = all ? "Alle valgte målinger" : `Side ${this._page + 1}`;
    const records = all ? this._historyRecords().slice() : this._pageRecords();
    const task = this._historyTask = {};
    this._busy = true;
    this._error = "";
    this._render();
    try {
      popup.opener = null;
      popup.document.title = "Eksport af Omron-målinger";
      popup.document.body.textContent = "Henter målinger til eksport …";
      while (all && records.length < target) {
        const next = await this._call("query", { user, offset: records.length });
        if (revision !== this._revision || user !== this._user || !this._unlocked) {
          throw new Error("Arkivet eller visningen blev ændret under eksporten. Prøv igen.");
        }
        if (popup.closed) throw new Error("Eksportvinduet blev lukket. Prøv igen.");
        if (next.total !== expectedTotal) {
          throw new Error("Arkivet blev ændret under eksporten. Prøv igen.");
        }
        if (!next.records.length) throw new Error("Kunne ikke hente alle valgte målinger.");
        records.push(...next.records.slice(0, target - records.length));
      }
      if (!records.length) throw new Error("Der er ingen målinger at eksportere.");
      if (popup.closed) throw new Error("Eksportvinduet blev lukket. Prøv igen.");
      popup.document.open();
      popup.document.write(this._exportHtml(records, userName, scope));
      popup.document.close();
      popup.document.getElementById("print-pdf").addEventListener("click", () => popup.print());
      popup.focus();
    } catch (error) {
      if (!popup.closed) popup.close();
      if (this._exportWindow === popup) this._exportWindow = null;
      this._error = error.message || "Kunne ikke eksportere målingerne.";
    } finally {
      if (this._historyTask === task) {
        this._historyTask = null;
        this._busy = false;
        this._render();
      }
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

  _readingIndicator(record) {
    if (!record || !Number.isFinite(record.sys) || !Number.isFinite(record.dia) ||
        record.sys <= 0 || record.dia <= 0) return null;
    const low = record.sys <= 90 || record.dia <= 60;
    const grade = record.sys >= 175 || record.dia >= 105 ? 3 :
      record.sys >= 155 || record.dia >= 95 ? 2 :
      record.sys >= 135 || record.dia >= 85 ? 1 : 0;
    if (grade) return {
      kind: `grade${grade}`,
      symbol: "▲",
      label: `Interval for grad ${grade}${low ? " · lavt tal" : ""}`,
    };
    if (low) return { kind: "low", symbol: "◆", label: "Lavt tal i målingen" };
    if (this._flags(record) !== "—") {
      return { kind: "flagged", symbol: "!", label: "Måleren har markeret målingen" };
    }
    if (record.sys >= 125 || record.dia >= 80) {
      return { kind: "upper", symbol: "◆", label: "Højt normalt interval" };
    }
    return { kind: "below", symbol: "●", label: "Under 125/80" };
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
    const page = this._pageRecords();
    const latest = this._data.records[0];
    const assessment = this._readingIndicator(latest);
    const indicator = this._config?.show_indicator !== false ? assessment : null;
    const name = (n) => this._userName(n);
    const tabs = [1, 2].map((n) => `<button class="tab ${n === this._user ? "selected" : ""}" data-user="${n}" aria-pressed="${n === this._user}" ${this._busy ? "disabled" : ""}>${esc(name(n))}</button>`).join("");
    const rows = page.map((r) => `<tr><td>${esc(this._date(r.measured_at))}</td><td><strong>${esc(r.sys)} / ${esc(r.dia)}</strong> <span>mmHg</span></td><td>${esc(r.bpm)} <span>bpm</span></td><td>${esc(this._flags(r))}</td></tr>`).join("");
    this.shadowRoot.innerHTML = `
      <style>
        :host{display:block;color:var(--primary-text-color,#173c3b);font-family:var(--paper-font-body1_-_font-family,system-ui,sans-serif)}
        ha-card{overflow:hidden;background:var(--card-background-color,#fff);border-radius:24px;border:1px solid var(--divider-color,#dce8e4)}
        *{box-sizing:border-box} .wrap{padding:24px} .top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}
        .eyebrow{font-size:11px;font-weight:800;letter-spacing:.15em;text-transform:uppercase;color:#24877f}
        h2{font-size:24px;margin:6px 0 4px;line-height:1.15;letter-spacing:-.03em}.muted{color:var(--secondary-text-color,#6d8180);font-size:13px}
        .badge{border:1px solid #bee0d8;border-radius:20px;padding:7px 11px;color:#287f74;font-size:12px;font-weight:700}
        .tabs,.periods{display:flex;gap:6px;flex-wrap:wrap} .tabs{margin:20px 0 14px}
        button{font:inherit;cursor:pointer;border:0}button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #f1a86b;outline-offset:2px}
        .tab,.period{border-radius:12px;padding:9px 14px;background:var(--secondary-background-color,#f3f7f5);color:var(--secondary-text-color,#627775);font-weight:700;font-size:12px}
        .selected{background:#d9f0e9;color:#156f65}.hero{background:linear-gradient(125deg,#174d48,#277a6e);color:white;border-radius:20px;padding:22px}
        .hero-head{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;opacity:.85}
        .numbers{display:flex;align-items:flex-end;gap:9px;flex-wrap:wrap;margin:15px 0 2px}.reading{display:flex;flex-direction:column;gap:6px}.reading-label{font-size:11px;letter-spacing:.08em;font-weight:700;opacity:.8}.number{font-size:54px;font-weight:700;letter-spacing:-.06em;line-height:1}.slash{font-size:36px;font-weight:300;opacity:.58}.unit{font-size:14px;opacity:.8;padding-bottom:5px}
        .indicator{align-self:center;display:inline-flex;align-items:center;gap:7px;border-radius:12px;padding:8px 10px;font-size:12px;font-weight:700;line-height:1.3}.indicator.below{background:#d9f0e9;color:#12584f}.indicator.upper{background:#e8f0d7;color:#405512}.indicator.grade1{background:#fff0c8;color:#704200}.indicator.grade2{background:#ffe0c4;color:#783400}.indicator.grade3{background:#fbd9d9;color:#842323}.indicator.low{background:#dbeaf8;color:#164879}.indicator.flagged{background:#ebebeb;color:#353535}.indicator-note{margin-top:12px;color:#fff;font-size:12px;line-height:1.45}
        .hero-bottom{display:flex;gap:25px;margin-top:18px;padding-top:16px;border-top:1px solid #ffffff35;font-size:13px}.hero-bottom strong{font-size:18px;margin-right:5px}
        .section-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:23px 0 12px}.section-head h3{margin:0;font-size:16px}
        .legend{display:flex;gap:16px;font-size:12px;color:var(--secondary-text-color,#6d8180);margin:10px 0}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px}.sys{background:#1b837c}.dia{background:#c88762}
        svg{display:block;width:100%;height:130px;color:var(--secondary-text-color,#6d8180)} .empty-chart{padding:34px;text-align:center;color:var(--secondary-text-color,#6d8180);font-size:13px}
        .table{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:13px;text-align:left}th{font-size:10px;letter-spacing:.07em;color:var(--secondary-text-color,#6d8180);text-transform:uppercase}td,th{padding:12px 8px;border-bottom:1px solid var(--divider-color,#edf2ef);white-space:nowrap}td span{font-size:11px;color:var(--secondary-text-color,#6d8180)}
        .footer{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-top:16px}
        .history-controls{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0}.history-controls label{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--secondary-text-color,#6d8180)}.history-controls select,.history-controls input{font:inherit;color:var(--primary-text-color,#173c3b);background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#ccdcd5);border-radius:10px;padding:8px;max-width:160px}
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
          <div class="hero"><div class="hero-head"><span>SENESTE MÅLING · ${esc(name(this._user))}</span><span>${latest ? esc(this._date(latest.measured_at)) : "Ingen målinger endnu"}</span></div>
          <div class="numbers"><span class="reading"><span class="reading-label">SYS</span><span class="number">${latest ? esc(latest.sys) : "—"}</span></span><span class="slash">/</span><span class="reading"><span class="reading-label">DIA</span><span class="number">${latest ? esc(latest.dia) : "—"}</span></span><span class="unit">mmHg</span>${indicator ? `<span class="indicator ${indicator.kind}"><span aria-hidden="true">${indicator.symbol}</span>${indicator.label}</span>` : ""}</div>
          ${assessment ? `<div class="indicator-note">${indicator ? "Vejledende sammenligning med hjemmeblodtryk. " : ""}En enkeltmåling er ikke en diagnose; personlige mål og symptomer skal vurderes individuelt.${this._flags(latest) !== "—" ? " Måleren har markeret målingen; se status i tabellen." : ""}</div>` : ""}
          <div class="hero-bottom"><span><strong>${latest ? esc(latest.bpm) : "—"}</strong> bpm · puls</span><span><strong>${this._data.total}</strong> målinger i arkivet</span></div></div>
          <div class="section-head"><div><h3>Udvikling</h3><div class="muted">De seneste 60 målinger i perioden · oprindelig måletid</div></div><div class="periods">${[[30,"30 dage"],[90,"90 dage"],[0,"Alle"]].map(([n,label]) => `<button class="period ${n === this._days ? "selected" : ""}" data-days="${n}" aria-pressed="${n === this._days}">${label}</button>`).join("")}</div></div>
          <div class="legend"><span><i class="dot sys"></i>Systolisk</span><span><i class="dot dia"></i>Diastolisk</span></div>${this._chart(records)}
          <div class="section-head"><h3>Målinger</h3><span class="muted">${this._historyTotal()} valgte · ${this._data.total} i arkivet · side ${this._page + 1}</span></div>
          <div class="history-controls"><label>Vis målinger<select id="history-limit" ${this._busy ? "disabled" : ""}>${[[0,"Alle"],...[5,10,15,20].map((n) => [n,`Seneste ${n}`])].map(([n,label]) => `<option value="${n}" ${n === this._historyLimit ? "selected" : ""}>${label}</option>`).join("")}</select></label><label>Målinger pr. side · 0 = alle<input id="page-size" type="number" min="0" step="1" value="${this._pageSize}" ${this._busy ? "disabled" : ""}></label></div>
          <div class="table"><table><thead><tr><th>Tidspunkt</th><th>Blodtryk</th><th>Puls</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="4">Ingen målinger i arkivet.</td></tr>'}</tbody></table></div>
          <div class="footer"><button class="subtle" id="newer" ${this._page === 0 || this._busy ? "disabled" : ""}>← Nyere</button><button class="subtle" id="older" ${this._busy || !this._pageSize || (this._page + 1) * this._pageSize >= this._historyTotal() ? "disabled" : ""}>Ældre →</button></div>
          <div class="footer"><button class="action" id="export-page" ${this._busy || !page.length ? "disabled" : ""}>PDF · denne side</button><button class="action" id="export-all" ${this._busy || !this._historyTotal() ? "disabled" : ""}>PDF · alle valgte</button></div><div class="muted">PDF gemmes via udskriftsdialogen og er ikke krypteret.</div>
          <div class="footer"><button class="action" id="import" ${this._busy ? "disabled" : ""}>Hent målerens hukommelse</button><button class="action" id="choose-file" ${this._busy ? "disabled" : ""}>Importér JSON</button><input id="import-file" type="file" accept=".json,.txt,application/json,text/plain" hidden><button class="subtle" id="lock" ${this._busy ? "disabled" : ""}>Lås arkiv</button></div>`}
      </div></ha-card>`;
    this.shadowRoot.querySelector("#unlock")?.addEventListener("click", () => this._unlock());
    this.shadowRoot.querySelector("#import")?.addEventListener("click", () => this._import());
    this.shadowRoot.querySelector("#choose-file")?.addEventListener("click", () => this.shadowRoot.querySelector("#import-file").click());
    this.shadowRoot.querySelector("#import-file")?.addEventListener("change", (event) => this._importFile(event));
    this.shadowRoot.querySelector("#lock")?.addEventListener("click", () => this._lock());
    this.shadowRoot.querySelector("#older")?.addEventListener("click", () => this._older());
    this.shadowRoot.querySelector("#newer")?.addEventListener("click", () => { this._page--; this._render(); });
    this.shadowRoot.querySelector("#export-page")?.addEventListener("click", () => this._exportPdf(false));
    this.shadowRoot.querySelector("#export-all")?.addEventListener("click", () => this._exportPdf(true));
    this.shadowRoot.querySelector("#history-limit")?.addEventListener("change", (event) => {
      this._historyLimit = Number(event.target.value);
      this._page = 0;
      this._refreshHistory();
    });
    this.shadowRoot.querySelector("#page-size")?.addEventListener("change", (event) => {
      const value = event.target.value;
      const size = Number(value);
      if (value === "" || !Number.isSafeInteger(size) || size < 0) {
        this._error = "Målinger pr. side skal være et helt tal på mindst 0.";
        this._render();
        return;
      }
      this._pageSize = size;
      this._page = 0;
      this._refreshHistory();
    });
    this.shadowRoot.querySelectorAll("[data-user]").forEach((button) => button.addEventListener("click", () => {
      this._user = Number(button.dataset.user);
      this._page = 0;
      this._data = { records: [], total: 0 };
      this._load();
    }));
    this.shadowRoot.querySelectorAll("[data-days]").forEach((button) => button.addEventListener("click", () => {
      this._days = Number(button.dataset.days);
      this._render();
    }));
  }
}

customElements.define("omron-bpm-card-plus", OmronBpmCardPlus);
window.customCards = window.customCards || [];
window.customCards.push({ type: "omron-bpm-card-plus", name: "Omron BPM Card Plus", description: "Privat overblik over Omron-målinger" });
