(() => {
  "use strict";
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const WhatsAppInvoiceParser = window.WhatsAppInvoiceParser;

  const MAX_PDF_BYTES = 15 * 1024 * 1024;
  const Core = window.InvoiceCore, PDFs = window.InvoicePDF, Cloud = window.CloudDB;
  const stages = [
    { id: "created", title: "Factura creada", subtitle: "Recién registradas", className: "column-created" },
    { id: "working", title: "En trabajo", subtitle: "Trabajos en proceso", className: "column-working" },
    { id: "waiting", title: "Esperando cheque", subtitle: "Trabajos pendientes de cobro", className: "column-waiting" },
    { id: "paid", title: "Pagado", subtitle: "Trabajos cobrados", className: "column-paid" }
  ];
  const stageIcons = {
    created: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 3h8l5 5v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm7 1.5V9h4.5z"/></svg>',
    working: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm1 5h-2v6l5 3 .9-1.5-3.9-2.3z"/></svg>',
    waiting: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M6 2h12v3l-4.5 5 4.5 5v3H6v-3l4.5-5L6 5z"/></svg>',
    paid: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm.2 5h-1.7v1.2C8.8 8.5 8 9.6 8 11c0 1.8 1.5 2.6 3.4 3 1.2.3 1.7.6 1.7 1.2 0 .6-.6 1-1.7 1s-1.8-.4-2.1-1H7.7c.3 1.6 1.7 2.7 3.4 3V19h1.7v-1.1c1.9-.3 3.1-1.5 3.1-3.2 0-1.8-1.5-2.6-3.4-3-1.2-.3-1.7-.6-1.7-1.1 0-.6.6-1 1.6-1s1.6.4 1.8 1h1.5c-.3-1.5-1.6-2.5-3.3-2.8z"/></svg>'
  };
  stageIcons.sent = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 11.2 20.5 3.6c.6-.3 1.2.3.9.9L13.8 22c-.3.6-1.2.6-1.4-.1l-1.9-6.5-6.5-1.9c-.7-.2-.8-1.1-.1-1.4zm7.9 3.4 1.2 4.2 5.6-12.8z"/></svg>';
  // Shared with the hours and job boards so every kanban uses the same stage icons.
  window.TrentonStageIcons = stageIcons;

  const $ = (selector) => document.querySelector(selector);
  const money = (value) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) || 0);
  const esc = (value) => String(value ?? "").replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#039;", '"': "&quot;" }[char]));
  const makeId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let records = [];
  let ready = false;
  let editingId = null;
  let selectedPdf = null;
  let draggedId = null;
  let toastTimer;
  const COLUMN_PREVIEW = 5;
  const expandedColumns = new Set();
  let archive, hoursArchive, jobArchive, builderRecordId = null, savingBuilder = false, readingPdf = false;
  const DEFAULT_LOGO_URL = "assets/logo-ruben-clear.png"; // transparent background for the invoice
  let logoDataUrl = DEFAULT_LOGO_URL;
  const pdfUrls = new Map();
  const INVOICE_DRAFT_KEY = "trenton.draft.invoice";
  function invoiceDraftKey() {
    return window.CompanyApp?.draftKey?.("invoice") || INVOICE_DRAFT_KEY;
  }
  const DEFAULT_FROM_ADDRESS = "11804 Birchview Ct. Clinton MD 20735";
  const DEFAULT_APPROVAL = "ESTIMATED AND APPROVED BY DIEGO";
  const defaultApproval = () => (window.CompanyApp?.isOtras?.() ? "" : DEFAULT_APPROVAL);
  const INVOICE_DRAFT_FIELDS = ["builderInvoiceNumber", "builderIssuedDate", "builderDocTitle", "builderApproval", "builderShowApproval", "builderFromName", "builderBillName", "builderFromPhone", "builderBillAddress", "builderWorkAddress", "builderFromEmail", "builderFromAddress", "builderDescription", "builderQty", "builderPrice", "builderShowLines", "builderExtraLines", "builderTotalLabel", "builderDeposit", "builderNote"];
  // Checkboxes travel through the draft as "1" / "".
  const fieldValue = el => (el?.type === "checkbox" ? (el.checked ? "1" : "") : (el?.value || ""));
  const setFieldValue = (el, value) => { if (!el) return; if (el.type === "checkbox") el.checked = value === "1" || value === true; else el.value = value; };
  let invoiceDraftTimer = 0;
  let applyingInvoiceDraft = false;

  async function loadRecords() {
    records = await Cloud.listInvoices();
    fillAddressHistory();
  }

  async function saveRecord(record) {
    await Cloud.saveInvoice(record, records);
    updateSaved("En la nube y en este navegador");
  }

  async function saveMany(incoming) {
    await Cloud.saveMany(incoming, records);
    updateSaved("En la nube y en este navegador");
  }

  function replaceInMemory(record) {
    if (pdfUrls.has(record.id)) { URL.revokeObjectURL(pdfUrls.get(record.id)); pdfUrls.delete(record.id); }
    if (records.some(r => r.id === record.id)) records = records.map(r => r.id === record.id ? record : r);
    else records.unshift(record);
    fillAddressHistory();
  }

  async function download(blob, name, options = {}) {
    if (!blob) {
      showToast("No hay PDF para descargar.");
      return;
    }
    try {
      const result = await (window.TrentonFiles?.saveBlob || saveBlobFallback)(blob, name, options);
      if (result === "cancelled") showToast("Descarga cancelada.");
      if (result === "opened") showToast("El PDF se abrió. En el teléfono usa Compartir para guardarlo.");
    } catch (error) {
      showToast(error.message || "No se pudo descargar el PDF.");
    }
  }

  async function saveBlobFallback(blob, name) {
    const url = URL.createObjectURL(blob instanceof Blob ? blob : new Blob([blob], {type: "application/pdf"}));
    const a = document.createElement("a");
    a.href = url; a.download = name || "invoice.pdf"; a.rel = "noopener"; a.style.display = "none";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return "download";
  }

  async function removeRecord(record) {
    await Cloud.softDeleteInvoice(record);
  }

  function growTextarea(el) {
    if (!el) return;
    if (!el.offsetParent) return; // hidden: measured when its view opens
    el.style.height = "auto";
    const min = Number(el.dataset.minH) || 168;
    const max = Number(el.dataset.maxH) || 560;
    // Empty boxes grow to fit the example text (placeholder) so it is never cut off.
    let content = el.scrollHeight;
    if (!el.value && el.placeholder) { el.value = el.placeholder; content = el.scrollHeight; el.value = ""; }
    const next = Math.min(max, Math.max(min, content + 2));
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > max ? "auto" : "hidden";
  }
  function growAllTextareas() {
    document.querySelectorAll("textarea.js-grow").forEach(growTextarea);
  }
  window.growTextareas = growAllTextareas;
  let growTimer = 0;
  window.addEventListener("resize", () => { clearTimeout(growTimer); growTimer = setTimeout(growAllTextareas, 150); });

  function updateSaved(text) {
    $("#savedIndicator").innerHTML = `<i></i> ${esc(text)}`;
    // Same status in the sidebar (the desktop has no top bar).
    const sync = $("#sidebarSync");
    if (!sync) return;
    $("#sidebarSyncText").textContent = text;
    sync.title = text;
    sync.classList.toggle("is-offline", /no disponible/i.test(text));
  }

  function fillAddressHistory() {
    const list = $("#addressHistory");
    if (!list) return;
    const addresses = [...new Set(records.map(record => record.address).filter(Boolean))];
    list.innerHTML = addresses.map(address => `<option value="${esc(address)}"></option>`).join("");
  }

  function updateWelcome() {
    const greetingElement = $("#welcomeGreeting");
    if (greetingElement) greetingElement.textContent = window.AuthApp?.greeting() || "Buenos días, Lilian. 👋";
  }

  function showToast(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 6500);
  }

  function matchesSearch(record) {
    const query = $("#searchInput").value.trim().toLowerCase();
    if (!query) return true;
    return [record.address, record.invoiceNumber, record.description, record.pdfName].join(" ").toLowerCase().includes(query);
  }

  function updateStats() {
    const paid = records.filter((record) => record.stage === "paid");
    $("#statTotal").textContent = records.length;
    $("#statWorking").textContent = records.filter((record) => record.stage === "working").length;
    $("#statWaiting").textContent = records.filter((record) => record.stage === "waiting").length;
    // The workspace chooser shows these numbers before entering.
    try {
      if (records.length) localStorage.setItem(`rp.companyStats.${window.CompanyApp?.id?.() || "trenton"}`, JSON.stringify({ invoices: records.length, working: Number($("#statWorking").textContent), waiting: Number($("#statWaiting").textContent) }));
    } catch (_) { /* ignore */ }
    // Only money actually collected: a paid invoice that still owes something counts what was received.
    $("#statPaid").textContent = money(paid.reduce((sum, record) => sum + Core.collected(record), 0) / 100);
    window.DashStats?.render(records);
    const total = $("#navTotal");
    if (total) total.textContent = records.length;
  }

  function pdfUrl(record) {
    if (!record.pdfBlob) return "";
    if (!pdfUrls.has(record.id)) pdfUrls.set(record.id, URL.createObjectURL(record.pdfBlob));
    return pdfUrls.get(record.id);
  }

  function dollars(value) {
    return Math.max(0, Math.round((Number(value) || 0) * 100) / 100);
  }
  function parseMoneyInput(value) {
    if (value == null || value === "") return 0;
    const parsed = Core.amount(value);
    if (parsed != null) return dollars(parsed);
    const fallback = Number(String(value).replace(/[^\d.]/g, ""));
    return Number.isFinite(fallback) ? dollars(fallback) : 0;
  }
  function invoiceDue(record) {
    return record ? dollars(Core.owed(record)) : 0;
  }
  function dueLine(record) {
    const due = invoiceDue(record);
    const received = Number(record?.received || 0);
    if (received <= 0 && due <= 0) return "";
    return due > 0.004
      ? `<p class="card-due">${record?.stage === "paid" ? "Pago incompleto · se debe" : "Se debe"} ${money(due)}</p>`
      : `<p class="card-due is-clear">Saldo cubierto</p>`;
  }
  function syncInvoiceBalance() {
    const amount = parseMoneyInput($("#amount")?.value);
    const received = parseMoneyInput($("#amountReceived")?.value);
    const due = dollars(amount - received);
    if ($("#amountDue")) $("#amountDue").value = due.toFixed(2);
    if ($("#balanceLive")) $("#balanceLive").textContent = `Total ${money(amount)} · recibido ${money(received)} · se debe ${money(due)}`;
    return { received, due };
  }

  function cardDate(record) {
    const iso = Core.issuedDate(record);
    if (!iso) return "Sin fecha";
    const date = new Date(`${iso}T12:00:00`);
    const months = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
    return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
  }

  function cardTemplate(record) {
    const number = String(record.invoiceNumber || "SIN NÚMERO").startsWith("#") ? record.invoiceNumber : `#${record.invoiceNumber || "SIN NÚMERO"}`;
    const photos = (record.checkPhotos || []).length;
    const needsCheck = record.stage === "waiting" || record.stage === "paid";
    return `<article class="invoice-card${record.stage === "paid" && invoiceDue(record) > 0.004 ? " is-partial" : ""}" draggable="true" data-id="${esc(record.id)}" tabindex="0">
      <div class="card-top"><span class="card-invoice"><i class="card-dot"></i>${esc(number)}</span><button class="card-menu" type="button" data-action="menu" data-id="${esc(record.id)}" aria-label="Editar invoice"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="5.5" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="18.5" r="1.8" fill="currentColor"/></svg></button></div>
      <p class="card-date">${esc(cardDate(record))}</p>
      <h4 class="card-address"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M12 2a7 7 0 0 1 7 7c0 5.25-7 13-7 13S5 14.25 5 9a7 7 0 0 1 7-7zm0 9.5A2.5 2.5 0 1 0 12 6a2.5 2.5 0 0 0 0 5.5z"/></svg>${esc(record.address)}</h4>
      <div class="card-details"><span class="card-hours"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm1 5h-2v6l4.5 2.7.9-1.5L13 12.2z"/></svg>${Number(record.hours || 0)} hrs</span><span class="card-amount">${money(record.amount)}</span></div>
      ${dueLine(record)}
      ${needsCheck || photos ? `<div class="card-check">${photos ? `<button type="button" class="check-badge check-view" data-check-kind="invoice" data-id="${esc(record.id)}" title="Ver cheques">Cheque ×${photos}</button>` : `<span class="check-badge is-empty">Sin foto</span>`}</div>` : ""}
      <div class="card-foot">${needsCheck && !photos
        ? `<button class="card-link" type="button" data-action="attach-check" data-id="${esc(record.id)}">Subir cheque</button>`
        : `<button class="card-link" type="button" data-action="menu" data-id="${esc(record.id)}">Ver detalles <span aria-hidden="true">→</span></button>`}</div>
    </article>`;
  }

  function renderBoard() {
    const visible = records.filter(matchesSearch);
    $("#board").innerHTML = stages.map((stage) => {
      const items = visible.filter((record) => record.stage === stage.id);
      const expanded = expandedColumns.has(stage.id);
      const shown = expanded ? items : items.slice(0, COLUMN_PREVIEW);
      const hiddenCount = Math.max(0, items.length - shown.length);
      const more = items.length > COLUMN_PREVIEW
        ? `<button class="column-more" type="button" data-action="toggle-column" data-stage="${stage.id}">${expanded ? "Ver menos" : `Ver más (${hiddenCount})`}</button>`
        : "";
      return `<section class="kanban-column ${stage.className}${expanded ? " is-expanded" : ""}" data-stage="${stage.id}"><header class="column-head"><div class="column-title"><span class="column-icon">${stageIcons[stage.id]}</span><span class="column-name"><h3>${stage.title}</h3><small class="column-sub">${stage.subtitle}</small></span></div><span class="column-count">${items.length}</span></header><div class="column-cards">${items.length ? shown.map(cardTemplate).join("") + more : `<div class="empty-column">Sin invoices en esta fase</div>`}</div><button class="add-card-button" type="button" data-action="add" data-stage="${stage.id}">+ Agregar invoice</button></section>`;
    }).join("");
    wireBoardEvents();
  }

  function render() { updateWelcome(); updateStats(); renderBoard(); renderCheckDesk(); archive?.render(); hoursArchive?.render(); jobArchive?.render(); window.HoursApp?.render(); window.JobApp?.render(); window.DashFiles?.render(); window.Insights?.refresh?.(); }

  function replayViewAnimation(view) {
    const node = $(`#${view}View`);
    if (!node || node.classList.contains("hidden")) return;
    node.classList.remove("page-enter");
    void node.offsetWidth;
    node.classList.add("page-enter");
  }

  async function renderCheckPhotos(record) {
    const grid = $("#checkPhotoGrid");
    const panel = $("#checkEvidence");
    if (!grid || !panel) return;
    const show = Boolean(record) && (record.stage === "waiting" || record.stage === "paid" || (record.checkPhotos || []).length);
    panel.classList.toggle("hidden", !show && !record);
    if (!record) { grid.innerHTML = ""; return; }
    panel.classList.remove("hidden");
    const photos = record.checkPhotos || [];
    if (!photos.length) {
      grid.innerHTML = `<p class="check-empty">Todavía no hay fotos. Si ya llegó el cheque, adjúntalo aquí.</p>`;
      return;
    }
    const cards = [];
    for (const photo of photos) {
      try {
        const blob = await Cloud.ensureCheckPhoto(photo);
        const url = URL.createObjectURL(blob);
        cards.push(`<figure class="check-thumb"><img src="${url}" alt="${esc(photo.file_name || "Cheque")}" data-when="${esc(photo.captured_at || photo.created_at || "")}" title="Toca para ver en grande"><button type="button" class="mini-action delete" data-check-id="${esc(photo.id)}" aria-label="Quitar foto">×</button></figure>`);
      } catch (_) {
        cards.push(`<figure class="check-thumb"><span>No se pudo abrir</span></figure>`);
      }
    }
    grid.innerHTML = cards.join("");
  }

  function checkableRecords() {
    return records.filter(record => record.stage === "waiting" || record.stage === "paid" || (record.checkPhotos || []).length);
  }

  async function renderCheckDesk() {
    const select = $("#checkDeskInvoice");
    const status = $("#checkDeskStatus");
    const grid = $("#checkDeskGrid");
    if (!select || !status || !grid) return;
    const list = checkableRecords();
    const current = select.value;
    const empty = !list.length;
    $("#checkDesk")?.classList.toggle("is-empty", empty);
    select.disabled = empty;
    ["#checkDeskUploadButton", "#checkDeskGalleryButton", "#checkDeskCameraButton"].forEach(id => {
      const button = $(id);
      if (button) button.disabled = empty;
    });
    select.innerHTML = list.length
      ? list.map(record => `<option value="${esc(record.id)}">${esc(record.invoiceNumber)} · ${esc(record.address)}</option>`).join("")
      : `<option value="">Elige una invoice</option>`;
    if (current && list.some(record => record.id === current)) select.value = current;
    const record = records.find(item => item.id === select.value);
    if (!record) {
      status.textContent = "Todavía no hay invoices en Esperando cheque o Pagado.";
      grid.innerHTML = "";
      return;
    }
    const photos = record.checkPhotos || [];
    status.textContent = photos.length
      ? `${photos.length} foto${photos.length === 1 ? "" : "s"} del cheque guardada${photos.length === 1 ? "" : "s"} para ${record.invoiceNumber}.`
      : `Aún no hay foto del cheque de ${record.invoiceNumber}.`;
    if (!photos.length) { grid.innerHTML = ""; return; }
    const cards = [];
    for (const photo of photos) {
      try {
        const blob = await Cloud.ensureCheckPhoto(photo);
        const url = URL.createObjectURL(blob);
        cards.push(`<figure class="check-thumb"><img src="${url}" alt="${esc(photo.file_name || "Cheque")}" data-when="${esc(photo.captured_at || photo.created_at || "")}" title="Toca para ver en grande"><button type="button" class="mini-action delete" data-desk-check-id="${esc(photo.id)}" aria-label="Quitar foto">×</button></figure>`);
      } catch (_) {
        cards.push(`<figure class="check-thumb"><span>No se pudo abrir</span></figure>`);
      }
    }
    grid.innerHTML = cards.join("");
  }

  async function uploadCheckFiles(record, files) {
    if (!record) throw new Error("Elige primero una invoice.");
    const chosen = Array.from(files || []).filter(Boolean);
    if (!chosen.length) return record;
    for (const file of chosen) {
      const photo = await Cloud.addCheckPhoto(record.id, file);
      record.checkPhotos = [photo, ...(record.checkPhotos || [])];
    }
    replaceInMemory(record);
    return record;
  }

  function openCheckPicker(invoiceId, camera) {
    const picker = camera ? $("#checkDeskCamera") : $("#checkDeskFile");
    if (!picker) return;
    picker.dataset.invoiceId = invoiceId || "";
    picker.click();
  }

  function openModal(stage = "created", record = null) {
    editingId = record?.id || null;
    selectedPdf = null;
    $("#invoiceForm").reset();
    $("#recordId").value = editingId || "";
    $("#stage").value = record?.stage || stage;
    $("#modalTitle").textContent = record ? "Editar invoice" : "Nueva invoice";
    $("#saveButton").textContent = record ? "Guardar cambios" : "Guardar invoice";
    $("#formError").textContent = "";
    $("#fileStatus").textContent = "Formato PDF · hasta 15 MB";
    const savedPdf = Boolean(record && (record.pdfBlob || record.pdfPath));
    $("#currentFile").classList.toggle("hidden", !record?.pdfName || (savedPdf && Boolean(window.PdfPreview)));
    $("#currentFile").textContent = record?.pdfName ? `PDF actual: ${record.pdfName}. Puedes elegir otro para reemplazarlo.` : "";
    if (savedPdf) {
      window.PdfPreview?.show($("#invoicePdfSlot"), {
        name: record.pdfName || Core.fileName(record),
        status: "Guardado en la nube",
        load: () => Cloud.ensureInvoicePdf(record),
        onReplace: () => $("#pdfFile").click(),
        onShare: () => window.ShareLink?.copy("invoice", record),
        onSend: blob => window.SendPdf?.open("invoice", record, blob)
      });
    } else window.PdfPreview?.clear($("#invoicePdfSlot"));
    $("#recordIssuedDate").value = record ? Core.issuedDate(record) : "";
    $("#editGeneratedInvoiceButton").classList.toggle("hidden", !record?.invoiceData);
    if (record) {
      $("#address").value = record.address || "";
      $("#invoiceNumber").value = record.invoiceNumber || "";
      $("#amount").value = record.amount != null && record.amount !== "" ? dollars(record.amount).toFixed(2) : "";
      $("#hours").value = Number(record.hours) ? record.hours : "";
      $("#description").value = record.description || "";
      $("#amountReceived").value = (record.stage === "paid" ? Core.collected(record) / 100 : dollars(record.received)).toFixed(2);
      syncInvoiceBalance();
    } else {
      $("#amountReceived").value = "";
      syncInvoiceBalance();
    }
    renderCheckPhotos(record);
    $("#modalBackdrop").classList.remove("hidden");
    if (window.setModalOpen) window.setModalOpen(true);
    else document.body.classList.add("modal-open");
    if (!window.matchMedia("(max-width: 820px), (pointer: coarse)").matches) {
      setTimeout(() => $("#address").focus(), 50);
    }
  }

  function closeModal() {
    $("#modalBackdrop").classList.add("hidden");
    if (window.setModalOpen) window.setModalOpen(false);
    else document.body.classList.remove("modal-open");
    editingId = null;
    selectedPdf = null;
    window.PdfPreview?.clear($("#invoicePdfSlot"));
  }

  function readForm() {
    return { address: $("#address").value.trim(), invoiceNumber: $("#invoiceNumber").value.trim(), issuedDate: $("#recordIssuedDate").value, amount: Core.amount($("#amount").value), hours: Number($("#hours").value) || 0, description: $("#description").value.trim(), stage: $("#stage").value, received: syncInvoiceBalance().received, due: syncInvoiceBalance().due };
  }

  async function submitForm(event) {
    event.preventDefault();
    if (readingPdf || $("#saveButton").disabled) return;
    const data = readForm();
    if (!data.address || !data.invoiceNumber || data.amount == null || !Core.isoDate(data.issuedDate)) { $("#formError").textContent = "Completa dirección, número, fecha de emisión y un monto válido."; return; }
    if (data.amount < 0 || data.hours < 0) { $("#formError").textContent = "El monto y las horas no pueden ser negativos."; return; }
    if (selectedPdf && selectedPdf.size > MAX_PDF_BYTES) { $("#formError").textContent = "El PDF supera el límite de 15 MB."; return; }
    if (selectedPdf && selectedPdf.type !== "application/pdf" && !selectedPdf.name.toLowerCase().endsWith(".pdf")) { $("#formError").textContent = "Solo puedes subir archivos PDF."; return; }
    const previous = editingId ? records.find((record) => record.id === editingId) : null;
    if (!selectedPdf && !previous?.pdfBlob && !previous?.pdfPath && !previous?.invoiceData) { $("#formError").textContent = "Adjunta el PDF. Para crear una factura desde cero, usa Crear invoice."; return; }
    if (data.stage === "paid" && data.due > 0.004) {
      $("#formError").textContent = `Está en Pagado pero todavía se debe ${money(data.due)}. Toca “Pagó todo” o cambia la fase.`;
      return;
    }
    if (data.stage === "paid" && !(previous?.checkPhotos || []).length) {
      if (!confirm("¿Ya adjuntaste la foto del cheque? Puedes guardar pagada ahora y subirla después.")) return;
    }
    const wasEditing = Boolean(editingId);
    const record = { ...(previous || {}), ...data, id: editingId || makeId(), pdfBlob: selectedPdf || previous?.pdfBlob || null, pdfName: selectedPdf?.name || previous?.pdfName || "", updatedAt: new Date().toISOString(), paidAt: data.stage === "paid" ? (previous?.paidAt || new Date().toISOString()) : null };
    $("#saveButton").disabled = true;
    try {
      record.amount = Core.cents(data.amount) / 100;
      if (selectedPdf) {
        record.pdfBlob = selectedPdf.type && selectedPdf.type !== "application/pdf"
          ? new Blob([selectedPdf], { type: "application/pdf" })
          : selectedPdf;
        record.invoiceData = null;
        record.source = "imported";
        record.pdfHash = await PDFs.hash(record.pdfBlob);
        record.pdfPath = null;
      }
      else if (record.invoiceData && !record.pdfBlob) {
        const snapshot = {...record.invoiceData, invoiceNumber: record.invoiceNumber, issuedDate: record.issuedDate, workAddress: record.address, description: record.description};
        if (Core.cents(Core.invoiceTotal(snapshot)) !== Core.cents(record.amount)) {
          snapshot.qty = 1; snapshot.price = record.amount; snapshot.items = null; snapshot.extraItems = [];
          if (snapshot.note) throw new Error("Esta invoice tiene una nota de pago personalizada. Modifica el monto y la nota desde Crear invoice para que coincidan.");
        }
        await attachGeneratedPdf(record, snapshot);
      }
      record.pdfName = Core.fileName(record);
      await saveRecord(record);
      replaceInMemory(record);
      closeModal(); render(); showToast(wasEditing ? "Invoice actualizada en la nube" : "Invoice guardada en la nube y en este navegador");
    } catch (error) { console.error(error); $("#formError").textContent = error.message || "No se pudo guardar. Revisa la conexión e intenta de nuevo."; }
    finally { $("#saveButton").disabled = false; }
  }

  async function moveRecord(recordId, stage) {
    const previous = records.find((item) => item.id === recordId);
    if (!previous || previous.stage === stage) return;
    if (stage === "paid" && !(previous.checkPhotos || []).length) {
      if (!confirm("¿Ya adjuntaste la foto del cheque? Puedes marcarla pagada ahora y subir la evidencia después.")) return;
    }
    const record = {...previous};
    // "Pagado" means fully paid: a balance still owed has to be settled (or the move cancelled).
    if (stage === "paid" && invoiceDue(record) > 0.004) {
      if (!confirm(`La invoice ${record.invoiceNumber || ""} todavía debe ${money(invoiceDue(record))}. ¿Ya pagaron todo?\n\nAceptar: se marca el saldo cubierto y pasa a Pagado.\nCancelar: no se mueve.`)) return;
      record.received = dollars(record.amount);
      record.due = 0;
    }
    record.stage = stage;
    record.updatedAt = new Date().toISOString();
    record.paidAt = stage === "paid" ? (record.paidAt || new Date().toISOString()) : null;
    try { await saveRecord(record); replaceInMemory(record); render(); showToast(`Movida a “${stages.find((item) => item.id === stage).title}”`); } catch (error) { console.error(error); showToast(error.message || "No se pudo mover la invoice"); }
  }

  function wireBoardEvents() {
    document.querySelectorAll("#board .invoice-card").forEach((card) => {
      card.addEventListener("dragstart", (event) => { draggedId = card.dataset.id; card.classList.add("dragging"); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", draggedId); });
      card.addEventListener("dragend", () => { draggedId = null; card.classList.remove("dragging"); document.querySelectorAll("#board .kanban-column").forEach((column) => column.classList.remove("drag-over")); });
    });
    document.querySelectorAll("#board .kanban-column").forEach((column) => {
      column.addEventListener("dragover", (event) => { event.preventDefault(); column.classList.add("drag-over"); });
      column.addEventListener("dragleave", (event) => { if (!column.contains(event.relatedTarget)) column.classList.remove("drag-over"); });
      column.addEventListener("drop", (event) => { event.preventDefault(); column.classList.remove("drag-over"); const recordId = draggedId || event.dataTransfer.getData("text/plain"); moveRecord(recordId, column.dataset.stage); });
    });
  }

  async function openStoredPdf(record) {
    await Cloud.ensureInvoicePdf(record);
    replaceInMemory(record);
    if (record.pdfBlob && window.PdfPreview) return window.PdfPreview.open(record.pdfBlob, record.pdfName || `${record.invoiceNumber || "Invoice"}.pdf`);
    const url = pdfUrl(record);
    if (url) window.open(url, "_blank", "noopener");
  }

  async function handleBoardClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button) {
      // Tapping anywhere on a card opens its details (links and badges keep their own action).
      const card = event.target.closest(".invoice-card[data-id]");
      if (!card || event.target.closest("button, a, input, select, textarea, .check-view")) return;
      const record = records.find(item => item.id === card.dataset.id);
      if (record) openModal(record.stage, record);
      return;
    }
    const action = button.dataset.action;
    if (action === "toggle-column") {
      const stage = button.dataset.stage;
      if (expandedColumns.has(stage)) expandedColumns.delete(stage);
      else expandedColumns.add(stage);
      renderBoard();
      return;
    }
    if (action === "add") openModal(button.dataset.stage);
    if (action === "menu") { const record = records.find((item) => item.id === button.dataset.id); if (record) openModal(record.stage, record); }
    if (action === "open-pdf") { const record = records.find((item) => item.id === button.dataset.id); if (record) await openStoredPdf(record); }
    if (action === "next" || action === "back") { const record = records.find((item) => item.id === button.dataset.id); const index = stages.findIndex((stage) => stage.id === record?.stage); const next = index + (action === "next" ? 1 : -1); if (record && next >= 0 && next < stages.length) await moveRecord(record.id, stages[next].id); }
    if (action === "attach-check") {
      const record = records.find(item => item.id === button.dataset.id);
      if (!record) return;
      openCheckPicker(record.id, false);
    }
    if (action === "delete") {
      const record = records.find((item) => item.id === button.dataset.id);
      if (!record || !confirm(`¿Eliminar la invoice ${record.invoiceNumber} de ${record.address}? Se ocultará, no se borra del historial de la nube.`)) return;
      await removeRecord(record);
      if (pdfUrls.has(record.id)) { URL.revokeObjectURL(pdfUrls.get(record.id)); pdfUrls.delete(record.id); }
      records = records.filter((item) => item.id !== record.id);
      render(); showToast("Invoice archivada (eliminación suave)");
    }
  }

  async function selectPdf(file) {
    if (!file) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) { $("#formError").textContent = "Solo puedes subir archivos PDF."; return; }
    if (file.size > MAX_PDF_BYTES) { $("#formError").textContent = "El PDF supera el límite de 15 MB."; return; }
    selectedPdf = file;
    $("#currentFile").classList.add("hidden");
    window.PdfPreview?.show($("#invoicePdfSlot"), {
      name: file.name,
      status: "Nuevo · se guarda al tocar Guardar",
      load: async () => file,
      onReplace: () => $("#pdfFile").click()
    });
    readingPdf = true;
    if ($("#saveButton")) $("#saveButton").disabled = true;
    $("#fileStatus").textContent = file.name + " · Leyendo…";
    $("#formError").textContent = "";
    try {
      const result = await PDFs.read(file);
      if (selectedPdf !== file) return;
      if (result.fields.address) $("#address").value = result.fields.address;
      if (result.fields.invoiceNumber) $("#invoiceNumber").value = result.fields.invoiceNumber;
      if (result.fields.amount != null) $("#amount").value = result.fields.amount;
      if (result.fields.issuedDate) $("#recordIssuedDate").value = result.fields.issuedDate;
      $("#fileStatus").textContent = file.name + " · Revisa los datos antes de guardar.";
      $("#formError").textContent = result.warnings.join(" ");
    } catch (error) {
      if (selectedPdf === file) {
        $("#fileStatus").textContent = file.name + " · Completa los datos a mano y guarda.";
        $("#formError").textContent = error.message || "No se pudo leer el texto del PDF. El archivo sí quedó seleccionado.";
      }
    } finally {
      readingPdf = false;
      if ($("#saveButton")) $("#saveButton").disabled = false;
    }
  }

  // Extra concepts (beyond the main description/price) live as JSON in a hidden field so they
  // travel with the draft like every other field.
  function readExtraLines() {
    try {
      const list = JSON.parse($("#builderExtraLines")?.value || "[]");
      return Array.isArray(list) ? list.map(item => ({ description: String(item.description || ""), qty: item.qty ?? "1", price: item.price ?? "" })) : [];
    } catch (_) { return []; }
  }
  function writeExtraLines(list) {
    if ($("#builderExtraLines")) $("#builderExtraLines").value = list.length ? JSON.stringify(list) : "";
  }
  function renderExtraLines() {
    const box = $("#builderExtraList");
    if (!box) return;
    box.innerHTML = readExtraLines().map((item, i) => `
      <div class="line-row builder-extra-row" role="row" data-line="${i}">
        <label class="field"><span class="sr-only">Concepto ${i + 2}</span><input type="text" data-key="description" value="${esc(item.description)}" placeholder="Ej. Mano de obra"></label>
        <label class="field"><span class="sr-only">Cantidad</span><input type="number" min="0" step="0.01" inputmode="decimal" data-key="qty" value="${esc(item.qty)}"></label>
        <label class="field"><span class="sr-only">Precio (USD)</span><input type="number" min="0" step="0.01" inputmode="decimal" data-key="price" value="${esc(item.price)}" placeholder="Ej. 2800.00"></label>
        <output class="line-amount" data-amount="${i}">${esc(lineAmountText(item))}</output>
        <button type="button" class="builder-extra-remove" data-remove="${i}" aria-label="Quitar fila ${i + 2}"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M9 3h6l1 2h4v2H4V5h4zm-3 6h12l-1 12H7zm4 2v8h2v-8zm4 0v8h2v-8z"/></svg></button>
      </div>`).join("");
  }
  // Amount of one concept row (qty × price), shown in its "Monto" column.
  function lineAmountText(item) {
    const qty = Number(item?.qty) > 0 ? Number(item.qty) : 1;
    const price = Number(item?.price) || 0;
    return (Core.cents(qty * price) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function extraLinesChanged() {
    updateInvoicePreview();
    persistInvoiceDraft();
  }

  function invoiceData() {
    const split = WhatsAppInvoiceParser.splitPrice?.($("#builderDescription").value.trim()) || { text: $("#builderDescription").value.trim(), amount: null };
    const price = Number($("#builderPrice").value) || split.amount || 0;
    // Only concepts with something written count; half-filled ones are caught when saving.
    const extraItems = readExtraLines()
      .filter(item => item.description.trim() || Number(item.price) > 0)
      .map(item => ({ description: item.description.trim(), qty: Number(item.qty) > 0 ? Number(item.qty) : 1, price: Math.max(0, Number(item.price) || 0) }));
    return {
      invoiceNumber: $("#builderInvoiceNumber").value.trim(),
      issuedDate: $("#builderIssuedDate").value,
      docTitle: $("#builderDocTitle")?.value || "ESTIMATE",
      isEstimate: ($("#builderDocTitle")?.value || "ESTIMATE") === "ESTIMATE",
      totalLabel: $("#builderTotalLabel") ? $("#builderTotalLabel").value.trim() : "Materials and Labor",
      // Diego approves Trenton's work only; another company's invoice can leave this line empty.
      approval: $("#builderShowApproval")?.checked === false ? "" : ($("#builderApproval").value.trim() || (window.CompanyApp?.isOtras?.() ? "" : DEFAULT_APPROVAL)),
      fromName: $("#builderFromName").value.trim() || "Ruben Perla",
      billName: $("#builderBillName").value.trim(),
      fromPhone: $("#builderFromPhone").value.trim(),
      billAddress: $("#builderBillAddress").value.trim(),
      // Name of the card on the board and of the PDF file; it is not printed on the invoice.
      workAddress: $("#builderWorkAddress").value.trim(),
      fromEmail: $("#builderFromEmail").value.trim(),
      fromAddress: canonicalFromAddress($("#builderFromAddress")?.value),
      description: split.text,
      qty: Number($("#builderQty").value) > 0 ? Number($("#builderQty").value) : 1,
      price,
      showLines: Boolean($("#builderShowLines")?.checked),
      extraItems,
      items: [{ description: split.text, qty: Number($("#builderQty").value) > 0 ? Number($("#builderQty").value) : 1, price }, ...extraItems],
      total: Core.invoiceTotal({ items: [{ description: split.text, qty: $("#builderQty").value, price }, ...extraItems] }),
      deposit: Math.min(Math.max(Number($("#builderDeposit").value) || 0, 0), 100),
      note: $("#builderNote").value.trim(),
      sourceMessage: $("#whatsappText").value.trim(),
      logoDataUrl
    };
  }

  function defaultBill() {
    return window.CompanyApp?.isOtras?.()
      ? { name: "", address: "" }
      : { name: "Trenton Builders LLC", address: "1117 C St SE, Washington, DC 20003" };
  }

  function invoiceDraftDefaults() {
    return {
      builderIssuedDate: WhatsAppInvoiceParser.dateValue(),
      builderDocTitle: "ESTIMATE",
      builderShowApproval: "1",
      builderApproval: defaultApproval(),
      builderFromName: "Ruben Perla",
      builderBillName: defaultBill().name,
      builderFromPhone: "+1 (469) 650-4958",
      builderBillAddress: defaultBill().address,
      builderWorkAddress: "",
      builderFromEmail: "pr391665@gmail.com",
      builderFromAddress: DEFAULT_FROM_ADDRESS,
      builderDescription: "",
      builderQty: "1",
      builderPrice: "",
      builderShowLines: "",
      builderExtraLines: "",
      builderTotalLabel: "Materials and Labor",
      builderDeposit: "50",
      builderNote: "",
      whatsappText: ""
    };
  }

  function collectInvoiceDraft() {
    const fields = {};
    INVOICE_DRAFT_FIELDS.forEach((id) => { fields[id] = fieldValue($("#" + id)); });
    const customLogo = typeof logoDataUrl === "string" && logoDataUrl.startsWith("data:image/") && logoDataUrl.length < 350000;
    return {
      savedAt: Date.now(),
      recordId: builderRecordId,
      whatsappText: $("#whatsappText")?.value || "",
      fields,
      logoDataUrl: customLogo ? logoDataUrl : ""
    };
  }

  function normalizeAddress(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function canonicalFromAddress(value) {
    const current = normalizeAddress(value);
    if (!current) return DEFAULT_FROM_ADDRESS;
    const key = current.toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
    if (key === "birchview ct clinton md 20735" || key === "birchview ct. clinton md 20735") return DEFAULT_FROM_ADDRESS;
    if (key === "11804 birchview ct clinton md 20735") return DEFAULT_FROM_ADDRESS;
    return current;
  }

  function invoiceDraftIsDirty(draft) {
    if (!draft?.fields) return false;
    if ((draft.whatsappText || "").trim()) return true;
    if (draft.recordId) return true;
    if ((draft.logoDataUrl || "").startsWith("data:image/")) return true;
    const defaults = invoiceDraftDefaults();
    return INVOICE_DRAFT_FIELDS
      .filter((id) => id !== "builderInvoiceNumber" && id !== "builderIssuedDate")
      .some((id) => {
        const current = String(draft.fields[id] ?? "").trim();
        const expected = String(defaults[id] ?? "").trim();
        if (id === "builderFromAddress") return canonicalFromAddress(current) !== expected;
        return current !== expected;
      });
  }

  function readInvoiceDraft() {
    try { return JSON.parse(localStorage.getItem(invoiceDraftKey()) || "null"); }
    catch (_) { return null; }
  }

  function clearInvoiceDraft() {
    try { localStorage.removeItem(invoiceDraftKey()); } catch (_) { /* ignore */ }
    $("#invoiceDraftBanner")?.classList.add("hidden");
  }

  function persistInvoiceDraft(immediate) {
    if (applyingInvoiceDraft) return;
    const write = () => {
      const draft = collectInvoiceDraft();
      if (!invoiceDraftIsDirty(draft)) {
        clearInvoiceDraft();
        return;
      }
      try { localStorage.setItem(invoiceDraftKey(), JSON.stringify(draft)); }
      catch (error) { console.warn("No se pudo guardar el borrador de la invoice", error); }
    };
    if (immediate) {
      clearTimeout(invoiceDraftTimer);
      write();
      return;
    }
    clearTimeout(invoiceDraftTimer);
    invoiceDraftTimer = setTimeout(write, 280);
  }

  function showInvoiceDraftBanner() {
    $("#invoiceDraftBanner")?.classList.remove("hidden");
  }

  function applyInvoiceDraft(draft) {
    if (!draft?.fields) return false;
    applyingInvoiceDraft = true;
    INVOICE_DRAFT_FIELDS.forEach((id) => {
      if (draft.fields[id] != null && $("#" + id)) setFieldValue($("#" + id), draft.fields[id]);
    });
    if ($("#whatsappText") && draft.whatsappText != null) $("#whatsappText").value = draft.whatsappText;
    if (draft.recordId) builderRecordId = draft.recordId;
    if ((draft.logoDataUrl || "").startsWith("data:image/")) {
      logoDataUrl = draft.logoDataUrl;
      $("#paperLogo")?.classList.add("has-image");
      if ($("#paperLogo")) $("#paperLogo").innerHTML = `<img src="${logoDataUrl}" alt="Logo" />`;
    }
    if ($("#builderFromAddress")) $("#builderFromAddress").value = canonicalFromAddress($("#builderFromAddress").value);
    renderExtraLines();
    applyingInvoiceDraft = false;
    updateInvoicePreview();
    growAllTextareas();
    return true;
  }

  function restoreInvoiceDraft() {
    const draft = readInvoiceDraft();
    if (!invoiceDraftIsDirty(draft)) {
      clearInvoiceDraft();
      return false;
    }
    applyInvoiceDraft(draft);
    showInvoiceDraftBanner();
    return true;
  }

  function invoiceDateLabel(date) {
    const parsed = new Date(`${date}T12:00:00`);
    return Number.isNaN(parsed.getTime()) ? date : parsed.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" });
  }

  function updateInvoicePreview() {
    const data = invoiceData();
    const total = data.total;
    const note = data.note || Core.paymentNote(total, data.deposit, money);
    const values = {
      "#previewApproval": data.approval,
      "#previewInvoiceNumber": data.invoiceNumber,
      "#previewIssuedDate": invoiceDateLabel(data.issuedDate),
      "#previewFromNameParty": data.fromName,
      "#previewFromPhone": data.fromPhone,
      "#previewFromEmail": data.fromEmail,
      "#previewFromAddress": data.fromAddress,
      "#previewBillName": data.billName,
      "#previewBillAddress": data.billAddress,
      "#previewDescription": data.description,
      "#previewQty": data.qty,
      "#previewPrice": money(data.price),
      "#previewAmount": money(total),
      "#previewTotal": money(total).replace("$", "$ "),
      "#previewDocTitle": data.docTitle,
      "#previewTotalLabel": data.totalLabel ? `(${data.totalLabel})` : "",
      "#previewNote": String(note).replace(/^\s*note\s*:\s*/i, "")
    };
    Object.entries(values).forEach(([selector, value]) => { const element = $(selector); if (element) element.textContent = value; });
    // An estimate without an amount shows no TOTAL box and no payment note (same as its PDF).
    $("#invoicePaper")?.classList.toggle("no-amount", data.isEstimate && !(data.total > 0) && !data.note);
    // QTY / Price / Amount columns: optional with one concept, always shown with several.
    const showLines = (data.showLines || data.extraItems.length > 0) && data.total > 0;
    ["#previewQty", "#previewPrice", "#previewAmount"].forEach(selector => { const cell = $(selector); if (cell) cell.hidden = !showLines || !(data.price > 0); });
    if ($("#previewAmount")) $("#previewAmount").textContent = money(Core.cents(data.items[0].qty * data.items[0].price) / 100);
    // One table row per extra concept, under the main one.
    const tbody = $("#previewDescription")?.closest("tbody");
    if (tbody) {
      tbody.querySelectorAll("tr.extra-line").forEach(row => row.remove());
      tbody.classList.toggle("has-extra", data.extraItems.length > 0);
      data.extraItems.forEach(item => {
        const row = document.createElement("tr");
        row.className = "extra-line";
        const amount = Core.cents(item.qty * item.price) / 100;
        row.innerHTML = `<td>${esc(item.description || "—")}</td><td>${esc(item.qty)}</td><td>${esc(money(item.price))}</td><td>${esc(money(amount))}</td>`;
        tbody.appendChild(row);
      });
    }
    // Empty fields show their example (in grey) on the preview, so the sheet never looks broken.
    const examplePrice = Number((String($("#builderPrice")?.placeholder || "").match(/\d[\d.]*/) || ["0"])[0]) || 9200;
    // Live summary next to the deposit: total, what is asked up front and what is left.
    const summary = $("#builderTotals");
    if (summary) {
      if (total > 0) {
        const pct = Math.min(100, Math.max(0, Math.round(data.deposit)));
        const first = Math.round(Core.cents(total) * pct / 100) / 100;
        summary.innerHTML = `<div><small>Anticipo (${pct}%)</small><strong>${esc(money(first).replace("$", "$ "))}</strong></div><div><small>Saldo (${100 - pct}%)</small><strong>${esc(money(total - first).replace("$", "$ "))}</strong></div>`;
      } else {
        summary.innerHTML = '<div class="pay-empty"><small>Escribe el precio para ver el anticipo y el saldo.</small></div>';
      }
    }
    // "Monto" column of the concept rows.
    if ($("#builderMainAmount")) $("#builderMainAmount").textContent = lineAmountText(data.items[0]);
    readExtraLines().forEach((item, i) => { const cell = document.querySelector(`[data-amount="${i}"]`); if (cell) cell.textContent = lineAmountText(item); });
    const examples = {
      "#previewInvoiceNumber": data.invoiceNumber ? "" : $("#builderInvoiceNumber")?.placeholder,
      "#previewBillName": data.billName ? "" : $("#builderBillName")?.placeholder,
      "#previewBillAddress": data.billAddress ? "" : $("#builderBillAddress")?.placeholder,
      "#previewDescription": data.description ? "" : $("#builderDescription")?.placeholder,
      "#previewTotal": data.price > 0 ? "" : money(examplePrice).replace("$", "$ "),
      "#previewNote": data.price > 0 || data.note ? "" : Core.paymentNote(examplePrice, data.deposit, money)
    };
    Object.entries(examples).forEach(([selector, example]) => {
      const element = $(selector);
      if (!element) return;
      element.classList.toggle("is-example", Boolean(example));
      if (example) element.textContent = String(example).replace(/^Ej\.\s*/, "");
    });
  }

  // Freeze the page behind the mobile menu so it can't scroll (and keep its position on close).
  let sidebarLockedY = 0;
  function lockPageBehindSidebar(lock) {
    const body = document.body;
    const locked = body.classList.contains("sidebar-lock");
    if (lock && !locked) {
      sidebarLockedY = window.scrollY || window.pageYOffset || 0;
      body.style.top = `-${sidebarLockedY}px`;
      body.classList.add("sidebar-lock");
    } else if (!lock && locked) {
      body.classList.remove("sidebar-lock");
      body.style.top = "";
      window.scrollTo(0, sidebarLockedY);
    }
  }

  function setSidebarOpen(open) {
    const sidebar = $("#sidebar");
    if (!sidebar) return;
    sidebar.classList.toggle("open", open);
    sidebar.classList.remove("footer-hidden");
    $("#sidebarScrim")?.classList.toggle("visible", open);
    $("#sidebarScrim")?.setAttribute("aria-hidden", String(!open));
    lockPageBehindSidebar(open);
    const menu = $("#mobileMenu");
    menu?.setAttribute("aria-expanded", String(open));
    menu?.setAttribute("aria-label", open ? "Cerrar menú" : "Abrir menú");
    $("#sidebarToggle")?.setAttribute("aria-expanded", String(open));
    $("#sidebarToggle")?.setAttribute("aria-label", open ? "Cerrar menú" : "Abrir menú");
    $("#dockMore")?.classList.toggle("is-active", Boolean(open));
  }

  // On phone/tablet, hide "Cambiar empresa" / "Salir" while scrolling down the menu.
  function bindSidebarFooterAutoHide() {
    const sidebar = $("#sidebar");
    const scroller = sidebar?.querySelector(".sidebar-scroll");
    if (!scroller) return;
    const mobile = window.matchMedia("(max-width: 820px)");
    let lastTop = scroller.scrollTop;
    let lockUntil = 0;
    const setHidden = hidden => {
      if (sidebar.classList.contains("footer-hidden") === hidden) return;
      sidebar.classList.toggle("footer-hidden", hidden);
      lockUntil = Date.now() + 350; // ignore the scroll jump while the footer animates
    };
    scroller.addEventListener("scroll", () => {
      const top = scroller.scrollTop;
      const delta = top - lastTop;
      lastTop = top;
      if (!mobile.matches || Date.now() < lockUntil) return;
      const atEnd = top + scroller.clientHeight >= scroller.scrollHeight - 4;
      if (top <= 8 || atEnd || delta < -6) setHidden(false);
      else if (delta > 6) setHidden(true);
    }, { passive: true });
  }
  bindSidebarFooterAutoHide();

  function showView(view) {
    if (view !== "job") window.JobApp?.flushDraft?.();
    if (view !== "hours") window.HoursApp?.flushDraft?.();
    if (view !== "invoice") persistInvoiceDraft(true);
    $("#boardView").classList.toggle("hidden", view !== "board");
    $("#invoiceView").classList.toggle("hidden", view !== "invoice");
    $("#archiveView").classList.toggle("hidden", view !== "archive");
    $("#hoursArchiveView")?.classList.toggle("hidden", view !== "hoursArchive");
    $("#jobArchiveView")?.classList.toggle("hidden", view !== "jobArchive");
    $("#hoursView").classList.toggle("hidden", view !== "hours");
    $("#jobView")?.classList.toggle("hidden", view !== "job");
    $("#editorView")?.classList.toggle("hidden", view !== "editor");
    $("#settingsView")?.classList.toggle("hidden", view !== "settings");
    setSidebarOpen(false);
    replayViewAnimation(view);
    if (view === "board") {
      window.AuthApp?.replayWelcome?.();
      window.JobApp?.render?.();
    }
    if (view === "invoice") ensureBuilderBasics();
    if (view === "hours") window.HoursApp?.open();
    if (view === "job") window.JobApp?.open();
    if (view === "editor") window.PdfEditor?.open();
    if (view === "settings") window.SettingsPage?.open();
    requestAnimationFrame(growAllTextareas);
  }

  let invoiceReadRun = 0;
  async function fillInvoiceFromText() {
    const input = $("#whatsappText");
    const result = $("#whatsappResult");
    if (input.value.length > 16000) {
      result.textContent = "Pega un solo trabajo, con un máximo de 16,000 caracteres.";
      result.classList.remove("hidden");
      result.classList.add("is-error");
      return;
    }
    const run = ++invoiceReadRun;
    let parsed;
    // The AI understands loose text and fixes typos; the local reader is the fallback.
    if (input.value.trim() && window.AiReader?.available?.()) {
      const button = $("#fillInvoiceFromTextButton");
      button?.classList.add("is-busy"); button?.setAttribute("disabled", "");
      result.classList.remove("hidden", "is-error");
      result.innerHTML = '<p class="ai-wait"><i></i>Leyendo el mensaje con IA…</p>';
      try { parsed = await window.AiReader.read("invoice", input.value, { defaultDate: $("#builderIssuedDate").value }); }
      catch (error) { parsed = WhatsAppInvoiceParser.parse(input.value); parsed.aiNote = `Lector normal (${error.message || "IA no disponible"})`; }
      finally { button?.classList.remove("is-busy"); button?.removeAttribute("disabled"); }
      if (run !== invoiceReadRun) return;
      if (parsed.ai && !Object.keys(parsed.fields).length) { const fallback = WhatsAppInvoiceParser.parse(input.value); if (!fallback.error) parsed = { ...fallback, aiNote: "Lector normal" }; }
    } else parsed = WhatsAppInvoiceParser.parse(input.value);
    result.classList.remove("hidden");
    result.classList.toggle("is-error", Boolean(parsed.error));
    if (parsed.error) { result.textContent = parsed.error; return; }
    const fieldMap = {
      billName: ["builderBillName", "Compañía"],
      billAddress: ["builderBillAddress", "Dirección"],
      description: ["builderDescription", "Descripción"],
      approval: ["builderApproval", "Aprobación"],
      invoiceNumber: ["builderInvoiceNumber", "Número de invoice"],
      issuedDate: ["builderIssuedDate", "Fecha"],
      qty: ["builderQty", "Cantidad"],
      price: ["builderPrice", "Precio / total (USD)"],
      deposit: ["builderDeposit", "Anticipo"],
      note: ["builderNote", "Nota de pago"]
    };
    const applied = [];
    for (const [key, value] of Object.entries(parsed.fields)) {
      if (!fieldMap[key]) continue;
      const [elementId, label] = fieldMap[key];
      $("#" + elementId).value = String(value);
      if (key === "billAddress") $("#builderWorkAddress").value = String(value);
      const display = key === "price" ? money(value) : key === "deposit" ? value + "%" :
        key === "issuedDate" ? invoiceDateLabel(value) : String(value);
      applied.push({ label: key === "billAddress" ? "Dirección del cliente y nombre en el tablero" : label, display });
    }
    // Document type, approval line and extra concepts from the message.
    if (parsed.fields.docTitle) {
      $("#builderDocTitle").value = parsed.fields.docTitle;
      applied.push({ label: "Título del documento", display: parsed.fields.docTitle });
    }
    if (parsed.fields.showApproval === false) {
      $("#builderShowApproval").checked = false;
      applied.push({ label: "Aprobación", display: "No se muestra" });
    } else if (parsed.fields.approval) $("#builderShowApproval").checked = true;
    const extra = (parsed.fields.items || []).slice(1);
    writeExtraLines(extra.map(item => ({ description: item.description, qty: String(item.qty || 1), price: String(item.price) })));
    renderExtraLines();
    extra.forEach((item, i) => applied.push({ label: `Concepto ${i + 2}`, display: `${item.description} · ${money(item.price)}` }));
    const split = WhatsAppInvoiceParser.splitPrice($("#builderDescription").value);
    $("#builderDescription").value = split.text;
    if (split.amount != null && !(Number($("#builderPrice").value) > 0)) {
      $("#builderPrice").value = split.amount;
    }
    if (!(Number($("#builderQty").value) > 0)) $("#builderQty").value = 1;
    if (Number($("#builderPrice").value) > 0 && Number($("#builderQty").value) > 0 && !extra.length) {
      const total = Core.cents(Number($("#builderQty").value) * Number($("#builderPrice").value)) / 100;
      parsed.detectedTotal = parsed.detectedTotal ?? total;
    }
    updateInvoicePreview();
    const missing = ["billName", "billAddress", "description", "approval", "invoiceNumber", "issuedDate", "price", "deposit"]
      .filter((key) => !Object.prototype.hasOwnProperty.call(parsed.fields, key))
      .filter((key) => !(key === "approval" && parsed.fields.showApproval === false) && !(key === "price" && parsed.fields.docTitle === "ESTIMATE"))
      .map((key) => fieldMap[key][1].toLowerCase());
    const detectedMoney = parsed.detectedTotal != null
      ? `<p class="money-detected"><strong>Monto detectado:</strong> ${esc(money(parsed.detectedTotal))}</p>`
      : "";
    const how = parsed.ai ? '<p><span class="ai-tag">Leído con IA</span></p>' : (parsed.aiNote ? `<p><span class="ai-note">${esc(parsed.aiNote)}</span></p>` : "");
    result.innerHTML = how + (window.AiReader?.correctionsHtml?.(parsed, esc) || "") + detectedMoney + (applied.length
      ? "<p><strong>Campos completados. Revisa la factura antes de guardarla.</strong></p>" +
        "<table><thead><tr><th>Campo</th><th>Texto detectado</th></tr></thead><tbody>" +
        applied.map((item) => "<tr><td>" + esc(item.label) + "</td><td>" + esc(item.display).replace(/\n/g, "<br>") + "</td></tr>").join("") +
        "</tbody></table>"
      : "<p><strong>No encontré campos claros en el mensaje.</strong> Prueba indicando Dirección:, Descripción: y Total: en líneas separadas.</p>");
    if (missing.length) result.innerHTML += "<p class=\"import-review\"><strong>Revisa estos campos; no se detectaron con seguridad y conservan su valor actual:</strong> " + esc(missing.join(", ")) + ".</p>";
    for (const notice of parsed.review) result.innerHTML += "<p class=\"import-review\">" + esc(notice) + "</p>";
    result.innerHTML += "<p>Comprueba también la nota de pago. La invoice se guarda cuando pulses “Guardar invoice y PDF”.</p>";
    growAllTextareas();
    persistInvoiceDraft(true);
  }

  async function resetInvoiceBuilder(options = {}) {
    builderRecordId = null;
    $("#builderInvoiceNumber").value = await Cloud.nextInvoiceNumber(records);
    $("#builderIssuedDate").value = WhatsAppInvoiceParser.dateValue();
    $("#builderDocTitle").value = "ESTIMATE";
    $("#builderShowApproval").checked = true;
    $("#builderApproval").value = defaultApproval();
    $("#builderFromName").value = "Ruben Perla";
    $("#builderBillName").value = defaultBill().name;
    $("#builderFromPhone").value = "+1 (469) 650-4958";
    $("#builderBillAddress").value = defaultBill().address;
    $("#builderWorkAddress").value = "";
    $("#builderFromEmail").value = "pr391665@gmail.com";
    $("#builderFromAddress").value = DEFAULT_FROM_ADDRESS;
    $("#builderDescription").value = "";
    $("#builderQty").value = "1";
    $("#builderPrice").value = "";
    $("#builderShowLines").checked = false;
    writeExtraLines([]);
    renderExtraLines();
    $("#builderTotalLabel").value = "Materials and Labor";
    $("#builderDeposit").value = "50";
    $("#builderNote").value = "";
    $("#builderLogo").value = "";
    $("#whatsappText").value = "";
    $("#whatsappResult").textContent = "";
    $("#whatsappResult").classList.add("hidden");
    logoDataUrl = DEFAULT_LOGO_URL;
    document.querySelectorAll("#invoiceView .field.is-invalid").forEach(field => field.classList.remove("is-invalid"));
    $("#paperLogo").classList.add("has-image");
    $("#paperLogo").innerHTML = `<img src="${DEFAULT_LOGO_URL}" alt="Logo de Ruben Perla" />`;
    updateInvoicePreview();
    growAllTextareas();
    if (!options.keepDraft) clearInvoiceDraft();
  }

  // Next free number from the invoices already loaded (used offline and to check duplicates).
  function localNextInvoiceNumber() {
    const max = records.reduce((value, record) => {
      const number = Core.numberNorm(String(record.invoiceNumber || "").trim());
      return /^\d+$/.test(number) ? Math.max(value, Number(number)) : value;
    }, 0);
    return "#" + String(max + 1).padStart(3, "0");
  }
  // A restored draft or a failed cloud load can leave the date or the number empty: fill them in.
  function ensureBuilderBasics() {
    if (!Core.isoDate($("#builderIssuedDate").value)) $("#builderIssuedDate").value = WhatsAppInvoiceParser.dateValue();
    if (!$("#builderInvoiceNumber").value.trim()) $("#builderInvoiceNumber").value = localNextInvoiceNumber();
    updateInvoicePreview();
  }
  // Another invoice (not the one being edited) already using this number.
  function duplicateInvoiceNumber(number) {
    const key = Core.numberNorm(String(number || "").trim());
    return key ? records.find(record => record.id !== builderRecordId && Core.numberNorm(String(record.invoiceNumber || "").trim()) === key) : null;
  }
  // Check the builder before generating the PDF; marks the fields that need attention.
  function builderProblems(data) {
    const problems = [];
    const mark = (id, message) => { problems.push({ id, message }); };
    if (!data.workAddress) mark("builderWorkAddress", "el nombre para el tablero");
    if (!data.invoiceNumber) mark("builderInvoiceNumber", "el número de invoice");
    if (!Core.isoDate(data.issuedDate)) mark("builderIssuedDate", "la fecha de emisión");
    if (!data.billName) mark("builderBillName", "la empresa que paga");
    if (!data.description) mark("builderDescription", "la descripción del trabajo");
    if (!(Number($("#builderQty").value) > 0)) mark("builderQty", "una cantidad mayor que cero");
    // An ESTIMATE can be saved without an amount; an INVOICE always needs one.
    if (!(data.price > 0) && !data.isEstimate) mark("builderPrice", "un precio mayor que cero");
    // Extra concepts need both a description and a price (or be removed).
    document.querySelectorAll("#builderExtraList .builder-extra-row").forEach((row, i) => {
      const item = readExtraLines()[i] || {};
      const started = String(item.description || "").trim() || Number(item.price) > 0;
      if (!started) return;
      if (!String(item.description || "").trim()) { problems.push({ id: "", el: row.querySelector('[data-key="description"]'), message: `la descripción del concepto ${i + 2}` }); }
      if (!(Number(item.price) > 0) && !data.isEstimate) { problems.push({ id: "", el: row.querySelector('[data-key="price"]'), message: `el precio del concepto ${i + 2}` }); }
    });
    const deposit = Number($("#builderDeposit").value);
    if ($("#builderDeposit").value !== "" && (!(deposit >= 0) || deposit > 100)) mark("builderDeposit", "un anticipo entre 0% y 100%");
    document.querySelectorAll("#invoiceView .field.is-invalid").forEach(field => field.classList.remove("is-invalid"));
    problems.forEach(problem => (problem.el || $("#" + problem.id))?.closest(".field")?.classList.add("is-invalid"));
    return problems;
  }

  function withTimeout(work, ms, message) {
    const promise = typeof work === "function" ? work() : work;
    let timer = 0;
    return Promise.race([
      Promise.resolve(promise).finally(() => clearTimeout(timer)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
    ]);
  }

  async function logoBytes(data) {
    const url = typeof data.logoDataUrl === "string" && /^data:image\/(png|jpeg|webp);base64,/i.test(data.logoDataUrl) ? data.logoDataUrl : DEFAULT_LOGO_URL;
    try {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const response = await withTimeout(fetch(url, controller ? { signal: controller.signal } : undefined), 4000, "logo");
      if (!response.ok) return null;
      const buffer = await withTimeout(response.arrayBuffer(), 4000, "logo");
      if (!buffer || buffer.byteLength < 32 || buffer.byteLength > 1500000) return null;
      return buffer;
    } catch (error) {
      console.warn("No se pudo preparar el logo de la invoice", error);
      return null;
    }
  }

  async function attachGeneratedPdf(record, data) {
    const snapshot = {...data, recordId: record.id};
    if (!window.PDFLib || !PDFs?.generate) throw new Error("No se cargó el generador de PDF. Recarga la página.");
    let logo = null;
    try { logo = await logoBytes(snapshot); } catch (_) { logo = null; }
    try {
      record.pdfBlob = await PDFs.generate(snapshot, logo);
    } catch (error) {
      console.warn("Reintentando el PDF sin logo", error);
      record.pdfBlob = await PDFs.generate(snapshot, null);
    }
    if (!record.pdfBlob || record.pdfBlob.size < 80) throw new Error("El PDF salió vacío. Vuelve a intentar.");
    record.pdfHash = await PDFs.hash(record.pdfBlob);
    record.pdfName = Core.fileName(record);
    record.invoiceData = snapshot;
    record.source = "generated";
    record.issuedDate = snapshot.issuedDate;
    record.pdfPath = null;
  }

  function offerGeneratedPdf(blob, name) {
    const link = $("#generatedPdfLink");
    if (!link || !blob) return;
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = name || "invoice.pdf";
    link.textContent = "Si no se bajó, toca aquí para abrir el PDF";
    link.classList.remove("hidden");
  }

  async function saveGeneratedInvoice(alsoDownload = false) {
    if (savingBuilder) { showToast("Esta invoice ya se está guardando. Espera un momento."); return; }
    const data = invoiceData();
    const amount = data.total;
    const problems = builderProblems(data);
    if (problems.length || amount == null || (amount <= 0 && !data.isEstimate)) {
      const list = problems.map(problem => problem.message);
      showToast(list.length ? `Falta ${list.join(", ")}.` : "El total debe ser mayor que cero.");
      (problems[0]?.el || $("#" + (problems[0]?.id || "builderPrice")))?.focus();
      return;
    }
    const taken = duplicateInvoiceNumber(data.invoiceNumber);
    if (taken) {
      const free = localNextInvoiceNumber();
      if (confirm(`El número ${data.invoiceNumber} ya lo usa la invoice de ${taken.address || "otra dirección"}.\n\nAceptar: usar el siguiente libre (${free}).\nCancelar: revisar el número.`)) {
        $("#builderInvoiceNumber").value = free;
        data.invoiceNumber = free;
        updateInvoicePreview();
      } else {
        $("#builderInvoiceNumber").closest(".field")?.classList.add("is-invalid");
        $("#builderInvoiceNumber").focus();
        return;
      }
    }
    const previous = records.find(r => r.id === builderRecordId);
    const record = {...(previous || {}), id: previous?.id || makeId(), address: data.workAddress, invoiceNumber: data.invoiceNumber, issuedDate: data.issuedDate, amount: Core.cents(amount) / 100, hours: previous?.hours || 0, description: data.description, stage: previous?.stage || "created", updatedAt: new Date().toISOString(), paidAt: previous?.paidAt || null};
    savingBuilder = true;
    $("#saveGeneratedInvoiceButton").disabled = true; $("#printInvoiceButton").disabled = true;
    $("#saveGeneratedInvoiceButton").textContent = "Generando PDF…";
    try {
      await attachGeneratedPdf(record, data);
      offerGeneratedPdf(record.pdfBlob, record.pdfName);
      $("#saveGeneratedInvoiceButton").textContent = "Guardando en la nube…";
      try {
        await saveRecord(record);
        builderRecordId = record.id;
        replaceInMemory(record);
        render();
        $("#saveGeneratedInvoiceButton").textContent = "Descargando…";
        try { await download(record.pdfBlob, record.pdfName, { share: true }); }
        catch (downloadError) { console.warn(downloadError); }
        if (!alsoDownload) navClick("archive");
        clearInvoiceDraft();
        showToast(previous
          ? "Invoice actualizada. El PDF quedó en la nube, en este teléfono y se descargó."
          : "Invoice guardada. El PDF quedó en la nube, en este teléfono y se descargó.");
      } catch (cloudError) {
        console.error(cloudError);
        try { await download(record.pdfBlob, record.pdfName, { share: true }); }
        catch (downloadError) { console.warn(downloadError); }
        showToast("El PDF se generó y quedó en este teléfono, pero no en la nube: " + (cloudError.message || "revisa la conexión."));
      }
    } catch (error) {
      console.error(error);
      showToast(error.message || "No se pudo generar el PDF de la invoice.");
    }
    finally { savingBuilder = false; $("#saveGeneratedInvoiceButton").disabled = false; $("#printInvoiceButton").disabled = false; $("#saveGeneratedInvoiceButton").textContent = "Guardar invoice y PDF"; }
  }

  function setDock(view) {
    document.querySelectorAll(".dock-item[data-dock]").forEach(item => {
      item.classList.toggle("is-active", item.dataset.dock === view);
    });
    if (view) $("#dockMore")?.classList.remove("is-active");
  }

  function navClick(stage) {
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.nav === stage));
    const titles = {board: "Inicio", editor: "Editor PDF", settings: "Configuración", invoice: "Crear invoice", hours: "Horas trabajadas", job: "Otro formato de horas", reports: `Reportes ${window.CompanyApp?.toClient?.() || "a Trenton"}`, archive: "Invoices / PDFs", "hours-archive": "Horas / PDFs", "job-archive": "Reportes / PDFs", created: "Facturas creadas", working: "En trabajo", waiting: "Esperando cheque", paid: "Pagadas"};
    const label = $("#topbarSection");
    if (label) label.textContent = titles[stage] || "Inicio";
    if (stage === "invoice") { showView("invoice"); setDock("archive"); return; }
    if (stage === "hours") { showView("hours"); setDock("hours"); return; }
    if (stage === "job") { showView("job"); setDock("hours"); return; }
    if (stage === "editor") { showView("editor"); setDock(""); return; }
    if (stage === "settings") { showView("settings"); setDock(""); return; }
    if (stage === "reports") {
      showView("board");
      renderBoard();
      setDock("reports");
      const card = $("#jobHomeBoardSection") || $("#jobHomeBoard")?.closest(".board-section");
      if (card) setTimeout(() => card.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
      return;
    }
    if (stage === "hours-archive") { hoursArchive.open(); setDock("hours"); return; }
    if (stage === "job-archive") { jobArchive.open(); setDock("reports"); return; }
    if (stage === "board") { showView("board"); renderBoard(); setDock("board"); return; }
    archive.open(stage === "archive" ? "all" : stage);
    setDock("archive");
  }

  async function editGeneratedInvoice() {
    const record = records.find(r => r.id === editingId);
    if (!record?.invoiceData) return;
    // Wait for the reset: it fetches the next number and would otherwise overwrite the loaded data.
    await resetInvoiceBuilder({ keepDraft: true });
    builderRecordId = record.id;
    const data = record.invoiceData;
    const map = {invoiceNumber: "InvoiceNumber", issuedDate: "IssuedDate", docTitle: "DocTitle", totalLabel: "TotalLabel", approval: "Approval", fromName: "FromName", billName: "BillName", fromPhone: "FromPhone", billAddress: "BillAddress", workAddress: "WorkAddress", fromEmail: "FromEmail", fromAddress: "FromAddress", description: "Description", qty: "Qty", price: "Price", deposit: "Deposit", note: "Note"};
    Object.entries(map).forEach(([key, id]) => { if (data[key] != null) $("#builder" + id).value = data[key]; });
    $("#builderShowLines").checked = Boolean(data.showLines);
    $("#builderShowApproval").checked = Boolean(data.approval);
    writeExtraLines((data.extraItems || []).map(item => ({ description: item.description, qty: String(item.qty), price: String(item.price) })));
    renderExtraLines();
    $("#builderWorkAddress").value = record.address;
    $("#whatsappText").value = data.sourceMessage || "";
    logoDataUrl = /^data:image\/(png|jpeg|webp);base64,/i.test(data.logoDataUrl || "") ? data.logoDataUrl : DEFAULT_LOGO_URL;
    const img = document.createElement("img"); img.src = logoDataUrl; img.alt = "Logo de Ruben Perla";
    $("#paperLogo").replaceChildren(img);
    updateInvoicePreview(); growAllTextareas();
    closeModal(); navClick("invoice");
    persistInvoiceDraft(true);
    showInvoiceDraftBanner();
  }

  async function recoverExistingPdfs() {
    let changed = false;
    for (const previous of records.slice()) {
      if (previous.pdfBlob && !previous.pdfHash) {
        try {
          const record = {...previous, pdfHash: await PDFs.hash(previous.pdfBlob)};
          await saveRecord(record); replaceInMemory(record); changed = true;
        } catch (error) { console.error("No se pudo preparar el PDF de", previous.invoiceNumber, error); }
      }
    }
    if (changed) render();
  }

  async function migrateLegacy() {
    if (localStorage.getItem("trenton.migrated-local") === "1") return;
    const legacy = await window.LegacyLocal.readAll();
    if (!legacy.invoices.length && !legacy.hours.length) {
      localStorage.setItem("trenton.migrated-local", "1");
      return;
    }
    if (!confirm(`Hay ${legacy.invoices.length} invoices y ${legacy.hours.length} reportes en este navegador. ¿Subirlos ahora a la nube?`)) return;
    try {
      if (legacy.invoices.length) await Cloud.saveMany(legacy.invoices, records);
      for (const report of legacy.hours) await Cloud.saveHours(report);
      localStorage.setItem("trenton.migrated-local", "1");
      await loadRecords();
      showToast("Datos de este navegador subidos a la nube.");
    } catch (error) {
      showToast(error.message || "No se pudieron subir todos los datos locales.");
    }
  }

  archive = window.InvoiceArchive({
    records: () => records,
    saveMany,
    reload: loadRecords,
    render,
    pdfUrl,
    showView,
    edit: r => openModal(r.stage, r),
    stages, esc, money, makeId, download, toast: showToast,
    ensurePdf: Cloud.ensureInvoicePdf,
    remove: async (record) => {
      await removeRecord(record);
      if (pdfUrls.has(record.id)) { URL.revokeObjectURL(pdfUrls.get(record.id)); pdfUrls.delete(record.id); }
      records = records.filter(item => item.id !== record.id);
    }
  });
  hoursArchive = window.HoursArchive({
    records: () => (window.HoursApp?.reports?.() || []).map(record => {
      record.hoursFormat = "letter";
      return record;
    }),
    showView,
    download,
    toast: showToast,
    esc,
    money,
    ensurePdf: Cloud.ensureHoursPdf,
    openHours: () => navClick("hours"),
    openJob: () => navClick("job"),
    remove: async (record) => {
      await window.HoursApp.removeReport(record);
    }
  });
  jobArchive = window.JobArchive({
    records: () => window.JobApp?.reports?.() || [],
    showView,
    download,
    toast: showToast,
    esc,
    money,
    ensurePdf: Cloud.ensureJobPdf,
    openJob: () => navClick("job"),
    remove: async (record) => {
      await window.JobApp.removeReport(record);
    }
  });
  // Phone/tablet: show one kanban column at a time, picked from a tab bar above the board.
  function bindBoardTabs(boardId) {
    const board = document.getElementById(boardId);
    const holder = board?.closest(".board-scroll");
    if (!board || !holder) return;
    const tabs = document.createElement("div");
    tabs.className = "board-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Fases del tablero");
    holder.before(tabs);
    board.classList.add("has-tabs");
    let active = "";
    const paint = () => {
      const columns = [...board.querySelectorAll(":scope > .kanban-column")];
      if (!columns.length) { tabs.innerHTML = ""; return; }
      if (!columns.some(col => col.dataset.stage === active)) active = columns[0].dataset.stage;
      columns.forEach(col => col.classList.toggle("is-tab-active", col.dataset.stage === active));
      tabs.innerHTML = columns.map(col => {
        const on = col.dataset.stage === active;
        const title = esc(col.querySelector("h3")?.textContent || "");
        const count = esc(col.querySelector(".column-count")?.textContent || "0");
        const tone = (col.className.match(/column-(created|working|waiting|paid)/) || [])[1] || "created";
        return `<button type="button" role="tab" class="board-tab tone-${tone}${on ? " is-active" : ""}" aria-selected="${on}" data-stage="${esc(col.dataset.stage)}">${title}<span>${count}</span></button>`;
      }).join("");
    };
    tabs.addEventListener("click", event => {
      const tab = event.target.closest(".board-tab");
      if (!tab) return;
      active = tab.dataset.stage;
      paint();
      const current = tabs.querySelector(".board-tab.is-active");
      if (current) tabs.scrollLeft = current.offsetLeft - (tabs.clientWidth - current.offsetWidth) / 2;
    });
    new MutationObserver(paint).observe(board, { childList: true });
    paint();
  }
  ["board", "hoursHomeBoard", "jobHomeBoard"].forEach(bindBoardTabs);

  window.TrentonControl = { toast: showToast, records: () => records, render, archive, hoursArchive, jobArchive, download, showView, navClick,
    isReady: () => ready,
    async reload() { await loadRecords(); render(); archive?.render?.(); },
    edit: record => openModal(record.stage, record),
    openCheckPicker,
    async removeInvoiceCheck(recordId, photoId) {
      const record = records.find(item => item.id === recordId);
      const photo = record?.checkPhotos?.find(item => item.id === photoId);
      if (!photo || !confirm("¿Quitar esta foto del cheque?")) return;
      await Cloud.removeCheckPhoto(photo);
      record.checkPhotos = record.checkPhotos.filter(item => item.id !== photo.id);
      replaceInMemory(record);
      render();
    }
  };
  document.querySelectorAll("[data-archive]").forEach(button => button.addEventListener("click", () => navClick(button.dataset.archive === "all" ? "archive" : button.dataset.archive)));
  $("#editGeneratedInvoiceButton").addEventListener("click", editGeneratedInvoice);
  $("#newInvoiceButton").addEventListener("click", () => { if (builderRecordId) resetInvoiceBuilder(); navClick("invoice"); });
  $("#dockNewInvoice")?.addEventListener("click", () => { if (builderRecordId) resetInvoiceBuilder(); navClick("invoice"); });
  $("#dockMore")?.addEventListener("click", () => setSidebarOpen(!$("#sidebar").classList.contains("open")));
  $("#pdfDialogDownload")?.addEventListener("click", async event => {
    event.preventDefault();
    const kind = $("#pdfDialog")?.dataset.kind;
    const id = $("#pdfDialog")?.dataset.recordId;
    try {
      if (kind === "hours" || kind === "job") {
        const job = window.JobApp?.reports?.().find(item => item.id === id);
        const hours = window.HoursApp?.reports?.().find(item => item.id === id);
        const record = job || hours;
        if (!record) return showToast("No se encontró el PDF de horas.");
        if (job && window.JobApp?.rebuildPdf) await window.JobApp.rebuildPdf(record, true, false);
        else await Cloud.ensureHoursPdf(record);
        if (!record.pdfBlob) return showToast("No hay PDF de horas para descargar.");
        await download(record.pdfBlob, record.pdfName || "horas.pdf", { share: true });
        return;
      }
      const record = records.find(item => item.id === id);
      if (!record) return showToast("No se encontró el PDF.");
      await Cloud.ensureInvoicePdf(record);
      if (!record.pdfBlob) return showToast("No hay PDF para descargar.");
      await download(record.pdfBlob, Core.fileName(record), { share: true });
    } catch (error) {
      showToast(error.message || "No se pudo descargar el PDF.");
    }
  });
  document.querySelectorAll(".dock-item[data-dock]").forEach(item => item.addEventListener("click", () => navClick(item.dataset.dock)));
  $("#openArchiveButton").addEventListener("click", () => navClick("archive"));
  $("#openHoursArchiveButton")?.addEventListener("click", () => navClick("hours-archive"));
  $("#openHoursArchiveFromHours")?.addEventListener("click", () => navClick("hours-archive"));
  $("#openJobArchiveFromJob")?.addEventListener("click", () => navClick("job-archive"));
  $("#closeModalButton").addEventListener("click", closeModal);
  $("#cancelButton").addEventListener("click", closeModal);
  $("#modalBackdrop").addEventListener("click", (event) => { if (event.target === $("#modalBackdrop")) closeModal(); });
  $("#invoiceForm").addEventListener("submit", submitForm);
  $("#amount")?.addEventListener("input", syncInvoiceBalance);
  $("#amountReceived")?.addEventListener("input", syncInvoiceBalance);
  $("#amount")?.addEventListener("blur", event => {
    if (event.target.value.trim()) event.target.value = dollars(parseMoneyInput(event.target.value)).toFixed(2);
    syncInvoiceBalance();
  });
  $("#amountReceived")?.addEventListener("blur", event => {
    event.target.value = dollars(parseMoneyInput(event.target.value)).toFixed(2);
    syncInvoiceBalance();
  });
  $("#choosePdfButton").addEventListener("click", () => $("#pdfFile").click());
  $("#pdfFile").addEventListener("change", (event) => selectPdf(event.target.files[0]));
  $("#uploadArea").addEventListener("dragover", (event) => { event.preventDefault(); $("#uploadArea").classList.add("dragging"); });
  $("#uploadArea").addEventListener("dragleave", () => $("#uploadArea").classList.remove("dragging"));
  $("#uploadArea").addEventListener("drop", (event) => { event.preventDefault(); $("#uploadArea").classList.remove("dragging"); selectPdf(event.dataTransfer.files[0]); });
  $("#board").addEventListener("click", handleBoardClick);
  $("#searchInput").addEventListener("input", renderBoard);
  $("#clearFilterButton").addEventListener("click", () => { $("#searchInput").value = ""; document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.nav === "board")); renderBoard(); });
  document.querySelectorAll(".nav-item").forEach((item) => item.addEventListener("click", () => {
    if (!item.dataset.nav) return;
    navClick(item.dataset.nav);
  }));
  $("#mobileMenu").addEventListener("click", () => setSidebarOpen(!$("#sidebar").classList.contains("open")));
  $("#sidebarToggle")?.addEventListener("click", () => setSidebarOpen(!$("#sidebar").classList.contains("open")));
  // The collapsed desktop rail only shows icons: name each button for the hover tooltip.
  document.querySelectorAll("#sidebar .nav-item, #sidebar .sidebar-logout").forEach(item => {
    if (!item.title) item.title = (item.querySelector(".nav-title")?.textContent || item.textContent).trim();
  });
  $("#sidebarClose")?.addEventListener("click", () => setSidebarOpen(false));
  $("#sidebarScrim")?.addEventListener("click", () => setSidebarOpen(false));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") setSidebarOpen(false); });
  updateWelcome();
  setInterval(updateWelcome, 60000);
  $("#resetInvoiceButton").addEventListener("click", () => {
    if (invoiceDraftIsDirty(collectInvoiceDraft()) && !confirm("¿Limpiar los campos? Se pierde el trabajo sin guardar.")) return;
    resetInvoiceBuilder();
  });
  $("#keepInvoiceDraftButton")?.addEventListener("click", () => $("#invoiceDraftBanner")?.classList.add("hidden"));
  $("#discardInvoiceDraftButton")?.addEventListener("click", () => {
    if (!confirm("¿Descartar esta invoice sin guardar? Se limpia el borrador de este teléfono.")) return;
    resetInvoiceBuilder();
  });
  $("#printInvoiceButton").addEventListener("click", () => saveGeneratedInvoice(true));
  $("#saveGeneratedInvoiceButton").addEventListener("click", () => saveGeneratedInvoice(false));
  $("#fillInvoiceFromTextButton").addEventListener("click", fillInvoiceFromText);
  $("#whatsappText").addEventListener("paste", () => setTimeout(fillInvoiceFromText, 0));
  INVOICE_DRAFT_FIELDS.forEach((id) => $("#" + id).addEventListener("input", () => { updateInvoicePreview(); persistInvoiceDraft(); }));
  $("#builderShowLines").addEventListener("change", () => { updateInvoicePreview(); persistInvoiceDraft(); });
  ["#builderShowApproval", "#builderDocTitle"].forEach(id => $(id)?.addEventListener("change", () => { updateInvoicePreview(); persistInvoiceDraft(); }));
  // Extra concepts: add, type (kept in the hidden JSON field) and remove.
  $("#addInvoiceLineButton")?.addEventListener("click", () => {
    const list = readExtraLines();
    if (list.length >= 15) { showToast("Máximo 16 conceptos por invoice."); return; }
    writeExtraLines([...list, { description: "", qty: "1", price: "" }]);
    renderExtraLines();
    extraLinesChanged();
    $("#builderExtraList .builder-extra-row:last-child [data-key=\"description\"]")?.focus();
  });
  $("#builderExtraList")?.addEventListener("input", event => {
    const input = event.target.closest("[data-key]");
    const row = event.target.closest("[data-line]");
    if (!input || !row) return;
    const list = readExtraLines();
    const item = list[Number(row.dataset.line)];
    if (!item) return;
    item[input.dataset.key] = input.value;
    writeExtraLines(list);
    input.closest(".field")?.classList.remove("is-invalid");
    extraLinesChanged();
  });
  $("#builderExtraList")?.addEventListener("click", event => {
    const button = event.target.closest("[data-remove]");
    if (!button) return;
    const list = readExtraLines();
    list.splice(Number(button.dataset.remove), 1);
    writeExtraLines(list);
    renderExtraLines();
    extraLinesChanged();
  });
  // Typing in a field marked as missing clears its warning.
  INVOICE_DRAFT_FIELDS.forEach((id) => $("#" + id).addEventListener("input", () => $("#" + id).closest(".field")?.classList.remove("is-invalid")));
  $("#whatsappText").addEventListener("input", () => { $("#whatsappResult").classList.add("hidden"); persistInvoiceDraft(); });
  document.querySelectorAll("textarea.js-grow").forEach(el => el.addEventListener("input", () => growTextarea(el)));
  growAllTextareas();
  $("#builderDescription").addEventListener("blur", () => {
    const split = WhatsAppInvoiceParser.splitPrice($("#builderDescription").value);
    const priceEmpty = !(Number($("#builderPrice").value) > 0);
    if (split.text !== $("#builderDescription").value.trim() || (split.amount != null && priceEmpty)) {
      $("#builderDescription").value = split.text;
      if (split.amount != null && priceEmpty) {
        $("#builderPrice").value = split.amount;
        if (!(Number($("#builderQty").value) > 0)) $("#builderQty").value = 1;
      }
      updateInvoicePreview();
      persistInvoiceDraft(true);
    }
  });
  $("#builderLogo").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/i.test(file.type) || file.size > 4 * 1024 * 1024) { showToast("Usa un logo PNG, JPG o WebP de hasta 4 MB."); return; }
    const reader = new FileReader();
    reader.onload = () => {
      logoDataUrl = reader.result;
      $("#paperLogo").classList.add("has-image");
      $("#paperLogo").innerHTML = `<img src="${logoDataUrl}" alt="Logo" />`;
      persistInvoiceDraft(true);
    };
    reader.readAsDataURL(file);
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("#modalBackdrop").classList.contains("hidden")) closeModal(); });
  $("#stage")?.addEventListener("change", () => {
    const record = editingId ? records.find(item => item.id === editingId) : { stage: $("#stage").value, checkPhotos: [] };
    if (record) renderCheckPhotos({ ...record, stage: $("#stage").value });
  });
  $("#addCheckPhotoButton")?.addEventListener("click", () => $("#checkPhotoFile")?.click());
  $("#addCheckPhotoCameraButton")?.addEventListener("click", () => $("#checkPhotoCamera")?.click());
  async function onCheckPhotoFiles(event) {
    const files = Array.from(event.target.files || []);
    const record = records.find(item => item.id === editingId);
    if (!record) { showToast("Guarda primero la invoice y luego adjunta el cheque."); event.target.value = ""; return; }
    try {
      await uploadCheckFiles(record, files);
      await renderCheckPhotos(record);
      render();
      showToast("Foto del cheque guardada en la nube.");
    } catch (error) { $("#formError").textContent = error.message || "No se pudo subir la foto."; }
    event.target.value = "";
  }
  $("#checkPhotoFile")?.addEventListener("change", onCheckPhotoFiles);
  $("#checkPhotoCamera")?.addEventListener("change", onCheckPhotoFiles);
  $("#checkPhotoGrid")?.addEventListener("click", async event => {
    const button = event.target.closest("[data-check-id]");
    if (!button) return;
    const record = records.find(item => item.id === editingId);
    const photo = record?.checkPhotos?.find(item => item.id === button.dataset.checkId);
    if (!photo || !confirm("¿Quitar esta foto del cheque?")) return;
    await Cloud.removeCheckPhoto(photo);
    record.checkPhotos = record.checkPhotos.filter(item => item.id !== photo.id);
    replaceInMemory(record);
    await renderCheckPhotos(record);
    render();
  });
  $("#checkDeskInvoice")?.addEventListener("change", () => renderCheckDesk());
  $("#checkDeskGalleryButton")?.addEventListener("click", () => {
    const record = records.find(item => item.id === $("#checkDeskInvoice")?.value);
    if (!record) { showToast("Mueve una invoice a Esperando cheque o Pagado para adjuntar el cheque."); return; }
    openCheckPicker(record.id, false);
  });
  $("#checkDeskCameraButton")?.addEventListener("click", () => {
    const record = records.find(item => item.id === $("#checkDeskInvoice")?.value);
    if (!record) { showToast("Mueve una invoice a Esperando cheque o Pagado para adjuntar el cheque."); return; }
    openCheckPicker(record.id, true);
  });
  $("#checkDeskUploadButton")?.addEventListener("click", () => {
    const record = records.find(item => item.id === $("#checkDeskInvoice")?.value);
    if (!record) { showToast("Mueve una invoice a Esperando cheque o Pagado para adjuntar el cheque."); return; }
    openCheckPicker(record.id, false);
  });
  async function onCheckDeskFiles(event) {
    const invoiceId = event.target.dataset.invoiceId || $("#checkDeskInvoice")?.value;
    const record = records.find(item => item.id === invoiceId);
    try {
      await uploadCheckFiles(record, event.target.files);
      if (editingId === record?.id) await renderCheckPhotos(record);
      render();
      showToast("Foto del cheque guardada en la nube.");
    } catch (error) { showToast(error.message || "No se pudo subir la foto del cheque."); }
    event.target.value = "";
    delete event.target.dataset.invoiceId;
  }
  $("#checkDeskFile")?.addEventListener("change", onCheckDeskFiles);
  $("#checkDeskCamera")?.addEventListener("change", onCheckDeskFiles);
  $("#checkDeskGrid")?.addEventListener("click", async event => {
    const button = event.target.closest("[data-desk-check-id]");
    if (!button) return;
    const invoiceId = $("#checkDeskInvoice")?.value;
    const record = records.find(item => item.id === invoiceId);
    const photo = record?.checkPhotos?.find(item => item.id === button.dataset.deskCheckId);
    if (!photo || !confirm("¿Quitar esta foto del cheque?")) return;
    await Cloud.removeCheckPhoto(photo);
    record.checkPhotos = record.checkPhotos.filter(item => item.id !== photo.id);
    replaceInMemory(record);
    render();
  });

  document.addEventListener("visibilitychange", () => { if (document.hidden) persistInvoiceDraft(true); });
  window.addEventListener("pagehide", () => persistInvoiceDraft(true));
  window.TranslatorApp?.bindAll();
  // Translators start folded: only the title shows until someone opens them.
  document.querySelectorAll(".translator-panel").forEach(panel => {
    const heading = panel.querySelector(".translator-heading");
    if (!heading) return;
    panel.classList.add("is-collapsed");
    heading.setAttribute("role", "button");
    heading.setAttribute("tabindex", "0");
    heading.setAttribute("aria-expanded", "false");
    heading.insertAdjacentHTML("beforeend", '<span class="translator-toggle" aria-hidden="true"><span class="translator-toggle-text">Abrir</span><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z"/></svg></span>');
    const toggle = () => {
      const open = panel.classList.toggle("is-collapsed") === false;
      heading.setAttribute("aria-expanded", String(open));
      heading.querySelector(".translator-toggle-text").textContent = open ? "Cerrar" : "Abrir";
      if (open) panel.querySelector("[data-translator-source]")?.focus();
    };
    heading.addEventListener("click", toggle);
    heading.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); } });
  });

  async function boot() {
    try {
      await window.LocalCache.open();
      await loadRecords();
      await migrateLegacy();
      await resetInvoiceBuilder({ keepDraft: true });
      restoreInvoiceDraft();
      ensureBuilderBasics();
      updateSaved("En la nube y en este navegador");
      render();
      growAllTextareas();
      ready = true;
      recoverExistingPdfs().catch(error => console.warn(error));
      window.HoursApp?.boot?.().catch(error => console.warn(error));
      window.JobApp?.boot?.().catch(error => console.warn(error));
      window.CompanyApp?.paint?.();
    } catch (error) {
      console.error(error);
      restoreInvoiceDraft();
      ensureBuilderBasics();
      ready = true;
      updateSaved("Nube no disponible");
      render();
      showToast(error.message || "No se pudieron cargar los registros de Supabase.");
    }
  }

  window.AuthApp.start({
    onReady: boot,
    onLogout() {
      records = [];
      ready = false;
      window.HoursApp?.resetSession?.();
      window.JobApp?.resetSession?.();
      render();
    }
  });
})();
