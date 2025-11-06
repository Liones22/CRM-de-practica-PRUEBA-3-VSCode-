/*!
 * CRM — Lead · CRUD en memoria (localStorage)
 * - Lead + Notas + Tarjetas + Cuentas/Deudas + Heatmap (modal)
 * - Editar SIEMPRE por modal; eliminar SIEMPRE con confirmación
 * - Heatmap sin datos de ejemplo por defecto
 */

window.CRM = (function ($, window, document) {
  "use strict";

  /* =========================
   * Persistencia (Store)
   * ========================= */
  const PERSIST = true;
  const LS_KEY = "crm_lead_store_v2"; // nueva versión

  const DefaultStore = () => ({
    lead: {
      first_name: "",
      middle_name: "",
      last_name: "",
      client_id: "",
      phone: "",
      email: "",
      address_line1: "",
      address_line2: "",
      city: "",
      region: "",
      postal_code: "",
      ssn_itin: "",
      state_id: "",
      state_id_us_state: "",
      expiration_date: "",
      programa: "",
      debt_type: "",
      debt_amount: "",
      contact_channels: [],
      status: "Para procesar",
      invoice: { channel: "", type: "", format: "" },
    },
    notes: [], // {id, rep, text, dateISO, status}
    cards: [], // {id, holder, numberRaw, numberMasked, type, expiry, cvc, zip, category}
    debts: [], // {id, name, value, note}
    heatmap: {
      years: [2021, 2022, 2023, 2024, 2025],
      statuses: {
        2021: Array(12).fill("noinfo"),
        2022: Array(12).fill("noinfo"),
        2023: Array(12).fill("noinfo"),
        2024: Array(12).fill("noinfo"),
        2025: Array(12).fill("noinfo"),
      },
      amounts: {},      // {year: [12 nums]}
      notes: {},        // {year: [12 strings]}  <-- NUEVO
      lastSaved: {},    // 'YYYY-M' -> {amount, afs, status, note}  <-- nota incluida
    },
    summary: {
      start: "",
      end: "",
      term: 0,
      installment: 0,
      paid: 0,
      totalPaid: 0,
      remaining: 0,
      nextDue: "",
      status: "",
    },
  });

  let Store = loadStore();
  function loadStore() {
    if (PERSIST) {
      try {
        const raw = localStorage.getItem(LS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return upgrade(parsed);
        }
      } catch {}
    }
    return DefaultStore();
  }
  function upgrade(st) {
    const def = DefaultStore();
    st.lead  = Object.assign(def.lead,  st.lead  || {});
    st.notes = Array.isArray(st.notes) ? st.notes : [];
    st.cards = Array.isArray(st.cards) ? st.cards : [];
    st.debts = Array.isArray(st.debts) ? st.debts : [];
    st.heatmap = Object.assign(def.heatmap, st.heatmap || {});
    st.heatmap.statuses  = st.heatmap.statuses  || def.heatmap.statuses;
    st.heatmap.amounts   = st.heatmap.amounts   || {};
    st.heatmap.notes     = st.heatmap.notes     || {}; // <-- asegura notas
    st.heatmap.lastSaved = st.heatmap.lastSaved || {};
    st.summary = Object.assign(def.summary, st.summary || {});
    return st;
  }
  function saveStore() {
    if (!PERSIST) return;
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(Store));
    } catch (e) {
      console.warn("LS save:", e?.message || e);
    }
  }

  /* =========================
   * Utils
   * ========================= */
  const Utils = {
    onlyDigits: (s) => String(s || "").replace(/\D+/g, ""),
    chunk4: (s) => s.match(/.{1,4}/g)?.join("-") ?? s,
    norm: (s) =>
      String(s || "")
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase()
        .trim(),
    sanitizeMoneyText: (txt, maxDecimals = 2) => {
      let s = String(txt || "")
        .replace(/,/g, ".")
        .replace(/[^0-9.]/g, "");
      const parts = s.split(".");
      if (parts.length > 2) s = parts.shift() + "." + parts.join("");
      const [int = "", dec] = s.split(".");
      if (s.endsWith(".") && (dec === undefined || dec === "")) return int + ".";
      return dec !== undefined ? `${int}.${String(dec).slice(0, maxDecimals)}` : int;
    },
    esc: (s) =>
      String(s || "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;"),
  };
  function fmtCOP(n) {
    return new Intl.NumberFormat("es-CO", {
      style: "currency",
      currency: "COP",
      minimumFractionDigits: 2,
    }).format(Number(n || 0));
  }
  function fmtUSD(n) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
    }).format(Number(n || 0));
  }
  function randomId() {
    try {
      return crypto.randomUUID();
    } catch {
      return "id-" + Math.random().toString(36).slice(2);
    }
  }

  /* =========================
   * Foundation + jQuery UI
   * ========================= */
  function initFrameworks() {
    $(document).foundation();
    const opts = { collapsible: true, heightStyle: "content", active: 0 };
    $("#accordion").accordion(opts);
    $("#accordion2").accordion(opts);
    $("#accordion3").accordion(opts);

    // <<< NUEVO: acordeones de Historial entre los <hr /> del panel Pagos
    $("#accordionReductions").accordion(opts);
    $("#accordionRefunds").accordion(opts);
    // >>>

    try { $(document).tooltip({ track: true }); } catch (e) {}
  }

  /* =========================
   * Confirm modal (reutilizable)
   * ========================= */
  const Confirm = (function () {
    let cb = null;
    const $m = $("#confirmModal");
    $("#confirmOk").on("click", function () {
      const fn = cb; cb = null;
      $m.foundation("close");
      if (typeof fn === "function") fn();
    });
    $("#confirmCancel").on("click", function () { cb = null; });
    return {
      open(msg, title, onOk) {
        $("#confirmMessage").text(msg || "¿Deseas continuar?");
        $("#confirmTitle").text(title || "Confirmar acción");
        cb = onOk;
        $m.foundation("open");
      },
    };
  })();

  /* =========================
   * Editor + Notas (CRUD + modal edición)
   * ========================= */
  function initEditorAndNotes() {
    const $page = $("#page");
    const $statusRight = $("#status-right");
    const $tbody = $("#notesTbody");

    function updateWordCount() {
      const text = ($page[0].innerText || "").trim();
      const w = text ? text.split(/\s+/).length : 0;
      $statusRight.text(`${w} palabra${w === 1 ? "" : "s"}`);
    }
    $page.on("input", updateWordCount);
    updateWordCount();

    // Crear
    $("#btnSaveNote").on("click", function () {
      const text = ($page[0].innerText || "").trim();
      if (!text) return alert("Escribe una nota.");
      const note = {
        id: randomId(),
        rep: "Agente",
        text,
        dateISO: new Date().toISOString(),
        status: Store.lead.status || "Para procesar",
      };
      Store.notes.unshift(note);
      saveStore();
      render();
      $page.empty();
      updateWordCount();
    });

    $("#btnClearNote").on("click", function () {
      $page.empty();
      updateWordCount();
    });

    // Render
    function render() {
      $tbody.empty();
      (Store.notes || []).forEach((n) => {
        const tr = $(`
          <tr data-id="${n.id}">
            <td>${Utils.esc(n.rep || "Agente")}</td>
            <td>${Utils.esc(n.text).replace(/\n/g, "<br>")}</td>
            <td>${new Date(n.dateISO).toLocaleString("es-CO")}</td>
            <td><span class="badge ${badgeCls(n.status)}">${Utils.esc(n.status || "—")}</span></td>
            <td>
              <div class="button-group">
                <button type="button" class="button tiny warning btn-note-edit">Editar</button>
                <button type="button" class="button tiny alert btn-note-del">Eliminar</button>
              </div>
            </td>
          </tr>
        `);
        $tbody.append(tr);
      });
    }
    function badgeCls(s) {
      const k = Utils.norm(s);
      if (k.includes("cancelado")) return "badge-cancelled";
      if (k.includes("verificacion")) return "badge-review";
      if (k.includes("para procesar")) return "badge-new";
      return "badge-review";
    }

    // Editar por modal
    const $noteModal = $("#noteEditModal");
    $("#notesTbody").on("click", ".btn-note-edit", function () {
      const id = $(this).closest("tr").data("id");
      const n = Store.notes.find((x) => x.id === id);
      if (!n) return;
      $("#note_edit_id").val(n.id);
      $("#note_edit_text").val(n.text);
      $("#note_edit_status").val(n.status || "Para procesar");
      $noteModal.foundation("open");
    });
    $("#noteEditForm").on("submit", function (e) {
      e.preventDefault();
      const id = $("#note_edit_id").val();
      const n = Store.notes.find((x) => x.id === id);
      if (!n) return;
      n.text = $("#note_edit_text").val();
      n.status = $("#note_edit_status").val();
      saveStore();
      render();
      $noteModal.foundation("close");
    });

    // Eliminar con confirmación
    $("#notesTbody").on("click", ".btn-note-del", function () {
      const id = $(this).closest("tr").data("id");
      Confirm.open("¿Eliminar esta nota?", "Eliminar nota", () => {
        Store.notes = Store.notes.filter((n) => n.id !== id);
        saveStore();
        render();
      });
    });

    render();
  }

  /* =========================
   * Programa + Deuda USD
   * ========================= */
  function initPrograma() {
    const $labelPorqueNo = $("#labelPorqueNo");
    const $tipoDeuda = $("#tipoDeuda");
    const $montoDeuda = $("#montoDeuda");
    const $debtType = $("#debt_type");
    const $debtAmount = $("#debt_amount");
    const $debtRaw = $("#debt_amount_raw");

    function setDebtVisibility(show) {
      $labelPorqueNo.toggle(show);
      $tipoDeuda.toggle(show);
      $montoDeuda.toggle(show);
      $debtType.prop("disabled", !show).prop("required", show);
      $debtAmount.prop("disabled", !show).prop("required", show);
    }
    $(document).on("change", 'input[name="programa"]', function () {
      setDebtVisibility(this.value === "no");
    });

    function formatVisibleAndSyncHidden() {
      if ($debtAmount.is(":disabled")) return;
      const sanitized = Utils.sanitizeMoneyText($debtAmount.val(), 2);
      if (!sanitized) {
        $debtAmount.val("");
        $debtRaw.val("");
        return;
      }
      const n = Number(sanitized);
      $debtAmount.val(fmtUSD(n));
      $debtRaw.val(n.toFixed(2));
    }
    $debtAmount.attr("inputmode", "decimal");
    $debtAmount.on("input", function () {
      this.value = Utils.sanitizeMoneyText(this.value, 2);
    });
    $debtAmount.on("focus", function () {
      const raw = $debtRaw.val();
      this.value = Utils.sanitizeMoneyText(raw || this.value, 2);
      setTimeout(() => this.select(), 0);
    });
    $debtAmount.on("blur", formatVisibleAndSyncHidden);

    // Estado inicial
    const prog = Store.lead.programa || "";
    setDebtVisibility(prog === "no");
    if (prog === "no") $("#programa_no").prop("checked", true);
    else if (prog === "yes") $("#programa_si").prop("checked", true);

    if (Store.lead.debt_type) $debtType.val(Store.lead.debt_type);
    if (Store.lead.debt_amount) {
      $debtRaw.val(Store.lead.debt_amount);
      $debtAmount.val(Store.lead.debt_amount);
      formatVisibleAndSyncHidden();
    }
  }

  /* =========================
   * Invoice
   * ========================= */
  function initInvoice() {
    const $block = $("#showInChoice");
    const $type = $("#invoice_type");
    const $fmt = $("#invoice_format");
    function enable(on) {
      $block.toggle(on);
      $type.prop("disabled", !on).prop("required", on);
      $fmt.prop("disabled", !on).prop("required", on);
    }
    $("#invoice_channel").on("change", function () {
      enable(!!$(this).val());
    });

    const inv = Store.lead.invoice || {};
    $("#invoice_channel").val(inv.channel || "");
    enable(!!inv.channel);
    if (inv.type) $type.val(inv.type);
    if (inv.format) $fmt.val(inv.format);

    $("#btnSendInvoice").on("click", function () {
      Store.lead.invoice = {
        channel: $("#invoice_channel").val() || "",
        type: $("#invoice_type").val() || "",
        format: $("#invoice_format").val() || "",
      };
      saveStore();
      alert("Preferencias de Invoice guardadas.");
    });
  }

  /* =========================
   * Teléfono CO
   * ========================= */
  function initPhone() {
    $("#phone").on("blur", function () {
      const v = Utils.onlyDigits(this.value);
      const m = v.match(/^(?:57)?(\d{10})$/);
      if (m) this.value = "+57 " + m[1];
    });
  }

  /* =========================
   * Tarjetas (CRUD) + Edit modal
   * ========================= */
  function initCards() {
    const $grid = $("#cardsGrid");

    // Helpers de tarjeta
    function luhn(number) {
      const d = Utils.onlyDigits(number);
      let sum = 0, dbl = false;
      for (let i = d.length - 1; i >= 0; i--) {
        let n = parseInt(d[i], 10);
        if (dbl) { n *= 2; if (n > 9) n -= 9; }
        sum += n; dbl = !dbl;
      }
      return sum % 10 === 0;
    }
    function detectType(first4) {
      const f4 = String(first4 || "");
      const f1 = f4[0] || "";
      const f2 = f4.slice(0, 2);
      const f3 = parseInt(f4.slice(0, 3) || "0", 10);
      const n2 = parseInt(f2 || "0", 10);
      const n4 = parseInt(f4 || "0", 10);
      if (f4.startsWith("6011") || f2 === "65" || (f3 >= 644 && f3 <= 649)) return "discover";
      if (n2 >= 51 && n2 <= 55) return "mastercard";
      if (n4 >= 2221 && n4 <= 2720) return "mastercard";
      if (f1 === "4") return "visa";
      if (f2 === "34" || f2 === "37") return "amex";
      return "default";
    }
    function mask(raw, type) {
      const last4 = raw.slice(-4);
      return type === "amex" ? `**** ****** *${last4}` : `**** **** **** ${last4}`;
    }
    function formatForType(digits, type) {
      if (type === "amex")
        return digits.replace(/(\d{1,4})(\d{1,6})?(\d{1,5})?/, (_, a, b, c) => [a, b, c].filter(Boolean).join("-"));
      return Utils.chunk4(digits);
    }

    function render() {
      $grid.empty();
      (Store.cards || []).forEach((c) => {
        const pretty = (c.type || "").replace(/^./, (s) => s.toUpperCase());
        $grid.append(`
          <div class="cell" style="border:1px solid #ccc;border-radius:8px;padding:1rem;text-align:center;">
            <h5>${pretty || "Tarjeta"} ${Utils.esc(c.numberMasked || "")}</h5>
            <p style="margin:.25rem 0"><small>Titular: ${Utils.esc(c.holder)}</small></p>
            <p style="margin:.25rem 0"><small>Vence: ${Utils.esc(c.expiry)}</small></p>
            <div class="button-group" style="margin-top:.5rem">
              <button type="button" class="button warning btn-card-edit" data-id="${c.id}">Editar</button>
              <button type="button" class="button alert btn-card-del" data-id="${c.id}">Eliminar</button>
            </div>
          </div>
        `);
      });
    }

    // Crear (form principal)
    $("#addCardForm").on("submit", function (e) {
      e.preventDefault();
      const holder = $("#card_holder").val().trim();
      const numFmt = $("#card_number").val().trim();
      const raw = Utils.onlyDigits(numFmt);
      const type = detectType(raw.slice(0, 4));
      const need = type === "amex" ? 15 : 16;
      const expiry = $("#card_expiry").val().trim();
      const cvc = $("#card_cvc").val().trim();
      const zip = $("#card_zip").val().trim();
      const category = $("#card_category").val();

      if (!holder) return alert("Titular requerido.");
      if (raw.length !== need || !luhn(raw)) return alert("Número de tarjeta inválido.");
      if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) return alert("Fecha de vencimiento inválida (MM/AA).");
      if (!/^\d{3,4}$/.test(cvc)) return alert("CVC inválido.");
      if (!category) return alert("Selecciona una categoría.");

      const id = randomId();
      Store.cards.push({
        id,
        holder,
        numberRaw: raw,
        numberMasked: mask(raw, type),
        type,
        expiry,
        cvc,
        zip,
        category,
      });
      saveStore();
      render();
      this.reset();
      alert("Tarjeta agregada.");
    });

    // Editar (modal)
    const $cardModal = $("#cardEditModal");
    $("#cardsGrid").on("click", ".btn-card-edit", function () {
      const id = $(this).data("id");
      const c = Store.cards.find((x) => x.id === id);
      if (!c) return;
      $("#card_edit_id").val(c.id);
      $("#card_edit_holder").val(c.holder);
      $("#card_edit_number").val(formatForType(c.numberRaw, c.type));
      $("#card_edit_expiry").val(c.expiry);
      $("#card_edit_cvc").val(c.cvc);
      $("#card_edit_type").val(c.type || "default");
      $("#card_edit_zip").val(c.zip);
      $("#card_edit_category").val(c.category);
      $cardModal.foundation("open");
    });
    $("#cardEditForm").on("submit", function (e) {
      e.preventDefault();
      const id = $("#card_edit_id").val();
      const c = Store.cards.find((x) => x.id === id);
      if (!c) return;
      const holder = $("#card_edit_holder").val().trim();
      const numFmt = $("#card_edit_number").val().trim();
      const raw = Utils.onlyDigits(numFmt);
      const type = detectType(raw.slice(0, 4));
      const need = type === "amex" ? 15 : 16;
      const expiry = $("#card_edit_expiry").val().trim();
      const cvc = $("#card_edit_cvc").val().trim();
      const zip = $("#card_edit_zip").val().trim();
      const category = $("#card_edit_category").val();

      if (!holder) return alert("Titular requerido.");
      if (raw.length !== need || !luhn(raw)) return alert("Número de tarjeta inválido.");
      if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiry)) return alert("Fecha de vencimiento inválida (MM/AA).");
      if (!/^\d{3,4}$/.test(cvc)) return alert("CVC inválido.");
      if (!category) return alert("Selecciona una categoría.");

      Object.assign(c, {
        holder,
        numberRaw: raw,
        numberMasked: mask(raw, type),
        type,
        expiry,
        cvc,
        zip,
        category,
      });
      saveStore();
      render();
      $cardModal.foundation("close");
    });

    // Eliminar (confirm)
    $("#cardsGrid").on("click", ".btn-card-del", function () {
      const id = $(this).data("id");
      Confirm.open("¿Eliminar esta tarjeta?", "Eliminar tarjeta", () => {
        Store.cards = Store.cards.filter((c) => c.id !== id);
        saveStore();
        render();
      });
    });

    render();
  }

  /* =========================
   * Cuentas/Deudas (CRUD + modal)
   * ========================= */
  function initDebts() {
    const $tbody = $("#debtsTbody");
    const $form = $("#debtForm");
    const $id = $("#debt_id");
    const $name = $("#debt_name");
    const $val = $("#debt_value");
    const $note = $("#debt_note");

    function sanitizeInput($el) {
      $el.val(Utils.sanitizeMoneyText($el.val(), 2));
    }
    $val.on("input", function () { sanitizeInput($val); });
    $val.on("focus", function () {
      this.value = Utils.sanitizeMoneyText(this.value, 2);
      setTimeout(() => this.select(), 0);
    });
    $val.on("blur", function () { this.value = Utils.sanitizeMoneyText(this.value, 2); });

    function render() {
      $tbody.empty();
      (Store.debts || []).forEach((d) => {
        $tbody.append(`
          <tr data-id="${d.id}">
            <td>${Utils.esc(d.name)}</td>
            <td>${fmtCOP(d.value || 0)}</td>
            <td>${Utils.esc(d.note || "")}</td>
            <td>
              <div class="button-group">
                <button type="button" class="button tiny warning btn-debt-edit">Editar</button>
                <button type="button" class="button tiny alert btn-debt-del">Eliminar</button>
              </div>
            </td>
          </tr>
        `);
      });
    }

    function clearForm() {
      $id.val("");
      $name.val("");
      $val.val("");
      $note.val("");
    }

    $form.on("submit", function (e) {
      e.preventDefault();
      const id = $id.val().trim();
      const name = $name.val().trim();
      const value = Number(Utils.sanitizeMoneyText($val.val(), 2) || 0);
      const note = $note.val().trim();

      if (!name) return alert("Nombre requerido.");
      if (id) {
        const d = Store.debts.find((x) => x.id === id);
        if (!d) return;
        Object.assign(d, { name, value, note });
        alert("Deuda actualizada.");
      } else {
        Store.debts.push({ id: randomId(), name, value, note });
        alert("Deuda agregada.");
      }
      saveStore();
      render();
      clearForm();
    });

    $("#btnDebtClear").on("click", clearForm);

    // Edit modal
    const $modal = $("#debtEditModal");
    $("#debtsTbody").on("click", ".btn-debt-edit", function () {
      const id = $(this).closest("tr").data("id");
      const d = Store.debts.find((x) => x.id === id);
      if (!d) return;
      $("#debt_edit_id").val(d.id);
      $("#debt_edit_name").val(d.name);
      $("#debt_edit_value").val(Number(d.value || 0).toFixed(2));
      $("#debt_edit_note").val(d.note || "");
      $modal.foundation("open");
    });

    $("#debtEditForm").on("submit", function (e) {
      e.preventDefault();
      const id = $("#debt_edit_id").val();
      const d = Store.debts.find((x) => x.id === id);
      if (!d) return;
      d.name = $("#debt_edit_name").val().trim();
      d.value = Number(Utils.sanitizeMoneyText($("#debt_edit_value").val(), 2) || 0);
      d.note = $("#debt_edit_note").val().trim();
      saveStore();
      render();
      $modal.foundation("close");
    });

    // Delete with confirmation
    $("#debtsTbody").on("click", ".btn-debt-del", function () {
      const id = $(this).closest("tr").data("id");
      Confirm.open("¿Eliminar esta deuda/cuenta?", "Eliminar deuda", () => {
        Store.debts = Store.debts.filter((d) => d.id !== id);
        saveStore();
        render();
      });
    });

    render();
  }

  /* =========================
   * Status Proxy
   * ========================= */
  function initStatusProxy() {
    const box = document.getElementById("statusBox");
    const sel = document.getElementById("status");
    if (!box || !sel) return;
    const vis = box.querySelector(".visual");
    if (!vis) return;

    const COLORS = {
      "para procesar":          { bg: "#7e22ce", fg: "#fff" },
      "verificacion pendiente": { bg: "#ffd60a", fg: "#000" },
      "necesita atencion":      { bg: "#e53935", fg: "#fff" },
      "en espera":              { bg: "#1e88e5", fg: "#fff" },
      "cancelado":              { bg: "#000000", fg: "#fff" },
    };

    function render() {
      const txt = sel.options[sel.selectedIndex].textContent.trim();
      const c = COLORS[Utils.norm(txt)];
      vis.textContent = txt;
      if (c) {
        vis.style.background = c.bg;
        vis.style.color = c.fg;
        vis.style.borderColor = c.bg;
      } else {
        vis.style.background = "transparent";
        vis.style.color = "inherit";
        vis.style.borderColor = "#d1d5db";
      }
      Store.lead.status = txt;
      saveStore();
    }
    function open()  { box.classList.add("open"); }
    function close() { box.classList.remove("open"); render(); }

    sel.addEventListener("change", close);
    sel.addEventListener("blur",   close);
    sel.addEventListener("mousedown", open);
    sel.addEventListener("touchstart", open, { passive: true });
    sel.addEventListener("keydown", (e) => {
      if ([" ", "Spacebar", "Enter", "ArrowDown", "ArrowUp", "F4"].includes(e.key)) openMenu();
    });

    // init
    const current = Store.lead.status || "Para procesar";
    for (let i = 0; i < sel.options.length; i++)
      if (sel.options[i].textContent.trim() === current) {
        sel.selectedIndex = i; break;
      }
    render();
    close();
  }

  /* =========================
   * Heatmap (estructura) + tooltips con NOTA
   * ========================= */
  function initHeatmap() {
    const grid = document.getElementById("heatmap");
    if (!grid) return;
    const MONTHS = ["ENE","FEB","MAR","ABR","MAY","JUN","JUL","AGO","SEP","OCT","NOV","DIC"];
    const LABELS = {
      ok:"Al día", d30:"30 días en mora", d60:"60 días en mora", d90:"90 días en mora",
      d120:"120 días en mora", d150:"150 días en mora", d180:"180 días en mora", noinfo:"Sin información", postponement: "Aplazado"
    };

    function ensureYear(y){
      Store.heatmap.amounts[y] ||= Array(12).fill(0);
      Store.heatmap.statuses[y] ||= Array(12).fill("noinfo");
      Store.heatmap.notes[y]   ||= Array(12).fill("");
    }
    function tooltipText(year, mi, status){
      const base = `${MONTHS[mi]} ${year} — ${LABELS[status] || "—"}`;
      const note = (Store.heatmap.notes?.[year]?.[mi] || "").trim();
      return note ? `${base} — Nota: ${note}` : base;
    }

    function renderHeaders() {
      grid.innerHTML = "";
      const corner = document.createElement("div");
      corner.className = "th year";
      corner.textContent = "AÑO";
      grid.appendChild(corner);
      MONTHS.forEach((m) => {
        const el = document.createElement("div");
        el.className = "th";
        el.textContent = m;
        grid.appendChild(el);
      });
    }
    function renderRows() {
      const years = Store.heatmap.years.slice();
      for (const y of years) {
        ensureYear(y);
        const yEl = document.createElement("div");
        yEl.className = "year";
        yEl.textContent = y;
        grid.appendChild(yEl);

        const row = Store.heatmap.statuses[y] || Array(12).fill("noinfo");
        for (let i = 0; i < 12; i++) {
          const st = row[i] || "noinfo";
          const cell = document.createElement("div");
          cell.className = `cell ${st}`;
          const tip = tooltipText(y, i, st);
          cell.setAttribute("data-title", tip);
          cell.setAttribute("title", tip);
          const amt = Number(Store.heatmap.amounts?.[y]?.[i] || 0);
          if (amt > 0) cell.textContent = fmtCOP(amt);
          grid.appendChild(cell);
        }
      }
    }

    // API públicas
    window.setHeatmapData = function (years, statuses) {
      Store.heatmap.years = Array.isArray(years) ? years.slice() : Store.heatmap.years;
      if (statuses && typeof statuses === "object") Store.heatmap.statuses = Object.assign({}, statuses);
      Store.heatmap.years.forEach(ensureYear);
      saveStore();
      renderHeaders();
      renderRows();
    };
    window.setHeatmapStatus = function (year, monthIndex, status) {
      const valid = ["ok","d30","d60","d90","d120","d150","d180","noinfo"];
      if (!valid.includes(status)) return;
      ensureYear(year);
      Store.heatmap.statuses[year][monthIndex] = status;
      saveStore();
      // repinta una celda + tooltip
      const years = Store.heatmap.years;
      const yIdx = years.indexOf(year);
      if (yIdx < 0) return;
      const start = 13 + yIdx * 13 + 1;
      const cell = grid.children[start + monthIndex];
      if (!cell) return;
      cell.className = "cell " + status;
      const tip = tooltipText(year, monthIndex, status);
      cell.setAttribute("data-title", tip);
      cell.setAttribute("title", tip);
    };
    window.setHeatmapAmounts = function (newData) {
      Object.keys(newData || {}).forEach((y) => {
        const yr = parseInt(y, 10);
        ensureYear(yr);
        const arr = newData[y] || [];
        for (let i = 0; i < 12; i++) Store.heatmap.amounts[yr][i] = Number(arr[i] || 0);
      });
      saveStore();
      // repintar montos y tooltips (estado no cambia aquí)
      const years = Store.heatmap.years;
      for (let r = 0; r < years.length; r++) {
        const y = years[r];
        for (let i = 0; i < 12; i++) {
          const start = 13 + r * 13 + 1;
          const cell = grid.children[start + i];
          if (!cell) continue;
          const amt = Number(Store.heatmap.amounts?.[y]?.[i] || 0);
          cell.textContent = amt > 0 ? fmtCOP(amt) : "";
          const st = Store.heatmap.statuses[y]?.[i] || "noinfo";
          const tip = tooltipText(y, i, st);
          cell.setAttribute("data-title", tip);
          cell.setAttribute("title", tip);
        }
      }
    };

    renderHeaders();
    renderRows();
  }

  /* =========================
   * Heatmap Modal (AFS auto una vez + confirm delete)
   * + NOTAS por celda y tooltip con nota
   * ========================= */
  (function HeatmapModal() {
    const grid = document.getElementById("heatmap");
    if (!grid) return;
    const HEADER = 13, COLS = 13;
    const MONTHS = ["ENE","FEB","MAR","ABR","MAY","JUN","JUL","AGO","SEP","OCT","NOV","DIC"];
    const LABELS = {
      ok:"Al día", d30:"30 días en mora", d60:"60 días en mora", d90:"90 días en mora",
      d120:"120 días en mora", d150:"150 días en mora", d180:"180 días en mora", noinfo:"Sin información", postponement: "Aplazado"
    };

    function ensureYear(y) {
      Store.heatmap.amounts[y]  ||= Array(12).fill(0);
      Store.heatmap.statuses[y] ||= Array(12).fill("noinfo");
      Store.heatmap.notes[y]    ||= Array(12).fill("");
    }
    function tooltipText(year, mi, status){
      const base = `${MONTHS[mi]} ${year} — ${LABELS[status] || "—"}`;
      const note = (Store.heatmap.notes?.[year]?.[mi] || "").trim();
      return note ? `${base} — Nota: ${note}` : base;
    }
    function updateCellTooltip(cell, year, mi, statusOverride){
      const st = statusOverride || (cell.className.match(/\b(ok|d30|d60|d90|d120|d150|d180|noinfo|postponement)\b/) || [, "noinfo"])[1];
      const tip = tooltipText(year, mi, st);
      cell.setAttribute("data-title", tip);
      cell.setAttribute("title", tip);
    }

    const $modal  = $("#hmModal"),
          $amount = $("#hmAmount"),
          $afs    = $("#hmAFS"),
          $disc   = $("#hmDiscount"),
          $status = $("#hmStatus"),
          $year   = $("#hmYear"),
          $month  = $("#hmMonth");

    // Inyecta campo de NOTAS si no existe
    const $form = $("#hmForm");
    if ($form.length && !$("#hmNote").length) {
      const $noteBlock = $(`
        <div class="cell small-12">
          <label for="hmNote">Notas</label>
          <textarea id="hmNote" rows="3" placeholder="Ej.: Cliente pidió plazo hasta el 20/11"></textarea>
        </div>
      `);
      $form.append($noteBlock);
    }
    const $note = $("#hmNote");

    let sel = { year: null, monthIndex: null, cellEl: null },
        afsAutofilled = false,
        afsTouched = false;

    function sanitize(txt) {
      return window.CRM?.Utils?.sanitizeMoneyText
        ? window.CRM.Utils.sanitizeMoneyText(txt, 2)
        : String(txt || "")
            .replace(/,/g, ".")
            .replace(/[^0-9.]/g, "")
            .replace(/^(\d*)(?:\.(\d{0,2}).*)?$/, (_, i, d) => (d !== undefined ? `${i}.${d}` : i));
    }
    function nparse(v) { const s = sanitize(v); return s ? Number(s) : 0; }
    function setInput($el, n) { $el.val(n === "" ? "" : Number(n || 0).toFixed(2)); }
    function updateDisc() {
      const a = nparse($amount.val()), f = nparse($afs.val());
      const d = (a || 0) - (f || 0);
      if (!a && !f) $disc.val(""); else $disc.val(d.toFixed(2));
    }

    function loadCell(y, m, cell) {
      ensureYear(y);
      const key = `${y}-${m}`;
      const S = Store.heatmap.lastSaved[key];
      if (S) {
        setInput($amount,  S.amount ?? 0);
        setInput($afs,     S.afs ?? 0);
        $status.val(S.status || "noinfo");
        $note.val(S.note || "");
      } else {
        const amt = Number(Store.heatmap.amounts[y][m] || 0);
        const st  = (cell.className.match(/\b(ok|d30|d60|d90|d120|d150|d180|noinfo|postponement)\b/) || [, "noinfo"])[1];
        setInput($amount, amt);
        $afs.val("");
        $status.val(st);
        $note.val(Store.heatmap.notes[y][m] || "");
      }
      updateDisc();
    }

    grid.addEventListener("click", function (e) {
      const cell = e.target.closest(".cell");
      if (!cell || !grid.contains(cell)) return;
      const idxAbs = Array.prototype.indexOf.call(grid.children, cell);
      const rel = idxAbs - HEADER;
      if (rel < 0) return;
      const row = Math.floor(rel / COLS);
      const col = rel % COLS;
      if (col === 0) return;

      const yearEl = grid.children[HEADER + row * COLS];
      const year = parseInt(yearEl.textContent.trim(), 10);
      const m = col - 1;

      sel = { year, monthIndex: m, cellEl: cell };
      afsAutofilled = false;
      afsTouched = false;
      $year.val(String(year));
      $month.val(MONTHS[m]);
      loadCell(year, m, cell);
      $modal.foundation("open");
      setTimeout(() => $amount.trigger("focus").select(), 0);
    });

    $amount.attr("inputmode", "decimal");
    $afs.attr("inputmode", "decimal");
    $amount
      .on("input", function () {
        const before = this.value, caret = this.selectionStart, s = sanitize(before), delta = s.length - before.length;
        this.value = s;
        try { this.setSelectionRange(Math.max(0, caret + delta), Math.max(0, caret + delta)); } catch {}
        if (!afsAutofilled && !afsTouched && !$afs.val()) {
          $afs.val("89.95"); // auto UNA VEZ
          afsAutofilled = true;
        }
        updateDisc();
      })
      .on("focus", function () { this.value = sanitize(this.value); setTimeout(() => this.select(), 0); })
      .on("blur",  function () { this.value = sanitize(this.value); updateDisc(); });

    $afs
      .on("input", function () { this.value = sanitize(this.value); afsTouched = true; updateDisc(); })
      .on("focus", function () { this.value = sanitize(this.value); setTimeout(() => this.select(), 0); })
      .on("blur",  function () { this.value = sanitize(this.value); updateDisc(); });

    $("#hmBtnSave").on("click", function () {
      if (sel.year == null) return;
      ensureYear(sel.year);
      const amt = nparse($amount.val()),
            afs = nparse($afs.val()),
            st  = String($status.val() || "noinfo"),
            nt  = String(($note.val() || "").trim());

      Store.heatmap.amounts[sel.year][sel.monthIndex] = amt;
      Store.heatmap.statuses[sel.year][sel.monthIndex] = st;
      Store.heatmap.notes[sel.year][sel.monthIndex] = nt;

      sel.cellEl.textContent = amt > 0 ? fmtCOP(amt) : "";
      sel.cellEl.className = sel.cellEl.className.replace(/\b(ok|d30|d60|d90|d120|d150|d180|noinfo|postponement)\b/, "").trim();
      sel.cellEl.classList.add(st);
      updateCellTooltip(sel.cellEl, sel.year, sel.monthIndex, st);

      Store.heatmap.lastSaved[`${sel.year}-${sel.monthIndex}`] = {
        amount: amt, afs, status: st, note: nt,
      };
      saveStore();
      $modal.foundation("close");
    });

    $("#hmBtnDelete").on("click", function () {
      if (sel.year == null) return;
      Confirm.open("¿Eliminar el valor y marcar como Sin información?", "Eliminar celda", () => {
        ensureYear(sel.year);
        Store.heatmap.amounts[sel.year][sel.monthIndex] = 0;
        Store.heatmap.statuses[sel.year][sel.monthIndex] = "noinfo";
        Store.heatmap.notes[sel.year][sel.monthIndex] = "";

        sel.cellEl.textContent = "";
        sel.cellEl.className = sel.cellEl.className.replace(/\b(ok|d30|d60|d90|d120|d150|d180|noinfo|postponement)\b/, "").trim();
        sel.cellEl.classList.add("noinfo");
        updateCellTooltip(sel.cellEl, sel.year, sel.monthIndex, "noinfo");

        Store.heatmap.lastSaved[`${sel.year}-${sel.monthIndex}`] = {
          amount: 0, afs: 0, status: "noinfo", note: "",
        };
        saveStore();
        $modal.foundation("close");
      });
    });

    $("#hmBtnReset").on("click", function () {
      if (sel.year == null) return;
      const S = Store.heatmap.lastSaved[`${sel.year}-${sel.monthIndex}`];
      if (S) {
        setInput($amount, S.amount ?? 0);
        setInput($afs,    S.afs ?? 0);
        $status.val(S.status || "noinfo");
        $note.val(S.note || "");
        afsTouched = true; afsAutofilled = true;
        updateDisc();
      } else {
        loadCell(sel.year, sel.monthIndex, sel.cellEl);
        afsTouched = false; afsAutofilled = false;
      }
    });
  })();

  /* =========================
   * Topbar Guardar / Cerrar
   * ========================= */
  function initTopbar() {
    function collectLead() {
      const L = Store.lead;
      L.first_name = $("#first_name").val().trim();
      L.middle_name = $("#middle_name").val().trim();
      L.last_name = $("#last_name").val().trim();
      L.client_id = $("#client_id").val().trim();
      L.phone = $("#phone").val().trim();
      L.email = $("#email").val().trim();
      L.address_line1 = $("#address_line1").val().trim();
      L.address_line2 = $("#address_line2").val().trim();
      L.city = $("#city").val().trim();
      L.region = $("#region").val().trim();
      L.postal_code = $("#postal_code").val().trim();
      L.ssn_itin = $("#ssn_itin").val();
      L.state_id = $("#state_id").val().trim();
      L.state_id_us_state = $("#state_id_us_state").val().trim();
      L.expiration_date = $("#expiration_date").val();
      L.programa = $('input[name="programa"]:checked').val() || "";
      L.debt_type = $("#debt_type").val() || "";
      L.debt_amount = $("#debt_amount_raw").val() || "";
      const channels = [];
      $('input[name="contact_channels[]"]:checked').each(function () {
        channels.push($(this).val());
      });
      L.contact_channels = channels;
      L.invoice = {
        channel: $("#invoice_channel").val() || "",
        type: $("#invoice_type").val() || "",
        format: $("#invoice_format").val() || "",
      };
      $("#sidebarClientName").text(
        [L.first_name, L.middle_name, L.last_name].filter(Boolean).join(" ") || "—"
      );
      $("#sidebarClientId").text(L.client_id || "—");
    }
    function hydrate() {
      const L = Store.lead;
      $("#first_name").val(L.first_name);
      $("#middle_name").val(L.middle_name);
      $("#last_name").val(L.last_name);
      $("#client_id").val(L.client_id);
      $("#phone").val(L.phone);
      $("#email").val(L.email);
      $("#address_line1").val(L.address_line1);
      $("#address_line2").val(L.address_line2);
      $("#city").val(L.city);
      $("#region").val(L.region);
      $("#postal_code").val(L.postal_code);
      $("#ssn_itin").val(L.ssn_itin);
      $("#state_id").val(L.state_id);
      $("#state_id_us_state").val(L.state_id_us_state);
      $("#expiration_date").val(L.expiration_date);
      if (L.programa === "yes") $("#programa_si").prop("checked", true).trigger("change");
      if (L.programa === "no")  $("#programa_no").prop("checked", true).trigger("change");
      $("#debt_type").val(L.debt_type);
      if (L.debt_amount) {
        $("#debt_amount_raw").val(L.debt_amount);
        $("#debt_amount").val(L.debt_amount).trigger("blur");
      }
      $('input[name="contact_channels[]"]').prop("checked", false);
      (L.contact_channels || []).forEach((v) =>
        $(`input[name="contact_channels[]"][value="${v}"]`).prop("checked", true)
      );
      $("#invoice_channel").val(L.invoice?.channel || "").trigger("change");
      $("#invoice_type").val(L.invoice?.type || "");
      $("#invoice_format").val(L.invoice?.format || "");
      $("#sidebarClientName").text(
        [L.first_name, L.middle_name, L.last_name].filter(Boolean).join(" ") || "—"
      );
      $("#sidebarClientId").text(L.client_id || "—");
    }

    $("#btnSaveTop").on("click", () => { collectLead(); saveStore(); alert("Datos guardados."); });
    $("#btnSaveCloseTop").on("click", () => { collectLead(); saveStore(); alert("Datos guardados. (Cerrar simulado)"); });
    $("#btnCloseTop").on("click", () => { if (confirm("¿Descartar cambios no guardados?")) hydrate(); });

    hydrate();
  }

  /* =========================
   * INIT
   * ========================= */
  $(function () {
    initFrameworks();
    initEditorAndNotes();
    initPrograma();
    initInvoice();
    initPhone();
    initCards();
    initDebts();
    initStatusProxy();
    initHeatmap();
    initTopbar();
  });

  return { Utils };
})(jQuery, window, document);
