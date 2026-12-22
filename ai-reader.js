/* AI reader for pasted messages (hours, "otro formato" and invoices). Sends the text to
   the Supabase Edge Function "leer-mensaje" (which holds the Anthropic key) and turns the answer into the same shape the
   local WhatsApp readers return, so the forms fill the same way. If the function is not set
   up, there is no internet or no session, the caller falls back to the local reader. */
window.AiReader = (function () {
  "use strict";
  const FN = "leer-mensaje";
  const TIMEOUT = 45000;
  let missing = false; // function not deployed: stop trying for this visit

  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
  const isTime = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ""));
  const num = v => (typeof v === "number" && Number.isFinite(v) ? v : null);

  function available() {
    return !missing && Boolean(window.TrentonConfig?.ready?.() && window.TrentonSupabase && navigator.onLine !== false);
  }
  // Known names from the Directorio, so the AI writes them the same way every time.
  async function knownNames(kind) {
    try {
      const data = await window.Directory?.load?.();
      return ((kind === "invoice" ? data?.clients : data?.employees) || []).map(e => e.name).filter(Boolean);
    } catch (_) { return []; }
  }

  async function call(kind, text, options) {
    const body = { text, kind, defaultDate: options.defaultDate || "", today: today(), defaultRate: options.defaultRate ?? null, names: await knownNames(kind) };
    const client = window.TrentonSupabase.client;
    const run = client.functions.invoke(FN, { body });
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("La IA tardó demasiado.")), TIMEOUT); });
    const { data, error } = await Promise.race([run, timeout]).finally(() => clearTimeout(timer));
    if (error) {
      const status = error.context?.status;
      if (status === 404) missing = true;
      let message = "";
      try { message = (await error.context?.json?.())?.error || ""; } catch (_) {}
      throw new Error(message || (status === 404 ? "La IA todavía no está configurada." : "No se pudo usar la IA."));
    }
    if (!data?.result) throw new Error(data?.error || "La IA no devolvió datos.");
    return data.result;
  }

  // Same shape as HoursWhatsAppParser.parse
  function toHours(out, fallbackRate) {
    const entries = (out.entries || []).filter(e => String(e.employee || "").trim()).map(e => ({
      employee: String(e.employee).trim().slice(0, 120),
      date: isDate(e.date) ? e.date : (isDate(out.report_date) ? out.report_date : ""),
      timeIn: isTime(e.time_in) ? e.time_in : "",
      timeOut: isTime(e.time_out) ? e.time_out : "",
      lunch: Math.max(0, Math.round(num(e.lunch_minutes) || 0)),
      rate: num(e.rate) ?? num(out.default_rate) ?? fallbackRate ?? null,
      hoursOverride: (!isTime(e.time_in) || !isTime(e.time_out)) && num(e.hours) != null ? num(e.hours) : ""
    }));
    return {
      fields: { address: String(out.address || "").trim(), reportDate: isDate(out.report_date) ? out.report_date : "", defaultRate: num(out.default_rate), description: String(out.description || "").trim() },
      entries, warnings: (out.warnings || []).map(String), corrections: out.corrections || [], ai: true
    };
  }
  // Same shape as JobPDF.parseJobText
  function toJob(out, fallbackRate) {
    const calc = window.HoursPDF?.calcHours;
    const entries = (out.entries || []).filter(e => String(e.employee || "").trim()).map(e => {
      const timeIn = isTime(e.time_in) ? e.time_in : "", timeOut = isTime(e.time_out) ? e.time_out : "";
      const lunch = Math.max(0, Math.round(num(e.lunch_minutes) || 0));
      let hours = num(e.hours);
      if (hours == null && timeIn && timeOut && calc) hours = Math.round(calc({ timeIn, timeOut, lunch }) * 100) / 100;
      return {
        date: isDate(e.date) ? e.date : (isDate(out.report_date) ? out.report_date : ""),
        employee: String(e.employee).trim().slice(0, 120), description: String(e.description || "").trim().slice(0, 240),
        timeIn, timeOut, lunch, hoursOverride: hours ?? "", hours: hours ?? 0,
        rate: num(e.rate) ?? num(out.default_rate) ?? fallbackRate ?? 0
      };
    });
    return { fields: { jobAddress: String(out.address || "").trim(), defaultRate: num(out.default_rate) }, entries, warnings: (out.warnings || []).map(String), corrections: out.corrections || [], ai: true };
  }

  // Same shape as WhatsAppInvoiceParser.parse: only the fields that were found are set.
  function toInvoice(out) {
    const fields = {};
    const put = (key, value) => { const v = typeof value === "string" ? value.trim() : value; if (v !== "" && v != null) fields[key] = v; };
    if (out.doc_title === "INVOICE" || out.doc_title === "ESTIMATE") fields.docTitle = out.doc_title;
    put("billName", out.bill_name);
    put("billAddress", out.bill_address);
    put("invoiceNumber", out.invoice_number ? (String(out.invoice_number).trim().startsWith("#") ? String(out.invoice_number).trim() : "#" + String(out.invoice_number).trim()) : "");
    if (isDate(out.issued_date)) fields.issuedDate = out.issued_date;
    put("approval", out.approval);
    if (out.show_approval === false) fields.showApproval = false;
    put("note", out.note);
    const deposit = num(out.deposit_percent);
    if (deposit != null && deposit >= 0 && deposit <= 100) fields.deposit = Math.round(deposit);
    const items = (out.items || []).map(i => ({ description: String(i.description || "").trim(), qty: num(i.qty) > 0 ? num(i.qty) : 1, price: num(i.price) }))
      .filter(i => i.description || i.price != null);
    let detectedTotal = null;
    if (items.length) {
      fields.description = items[0].description || "";
      if (!fields.description) delete fields.description;
      fields.qty = items[0].qty;
      if (items[0].price != null) fields.price = items[0].price;
      if (items.length > 1) fields.items = items.map(i => ({ description: i.description, qty: i.qty, price: i.price ?? 0 }));
      const priced = items.filter(i => i.price != null);
      if (priced.length) detectedTotal = Math.round(priced.reduce((t, i) => t + i.qty * i.price * 100, 0)) / 100;
    }
    return { fields, detectedTotal, review: (out.warnings || []).map(String), error: "", corrections: out.corrections || [], ai: true };
  }

  async function read(kind, text, options = {}) {
    const out = await call(kind, text, options);
    if (kind === "invoice") return toInvoice(out);
    return kind === "job" ? toJob(out, options.defaultRate) : toHours(out, options.defaultRate);
  }

  // "Josue Zuniga → Josué Zúñiga · Woodfeild → Woodfield"
  function correctionsHtml(parsed, esc) {
    const list = (parsed.corrections || []).filter(c => c && c.original && c.corrected && c.original !== c.corrected).slice(0, 12);
    if (!list.length) return "";
    return `<p class="ai-fixes"><strong>Corregí:</strong> ${list.map(c => `${esc(c.original)} → <b>${esc(c.corrected)}</b>`).join(" · ")}</p>`;
  }

  return { read, available, correctionsHtml };
})();
