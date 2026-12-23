/* "Enviar por WhatsApp": sends the invoice or hours PDF FILE (never a link).
   A web page cannot drop a file straight into one person's WhatsApp chat, so:
   - Phones (and computers with a share menu): the share menu opens with the PDF
     attached; pick WhatsApp and then the person.
   - Computers without a share menu: that person's WhatsApp chat opens and the PDF is
     downloaded, ready to drag into the chat.
   The PDF is loaded when the window opens, so the tap goes straight to the share menu
   (browsers only allow it right after a tap). */
window.SendPdf = (function () {
  "use strict";
  const CONTACTS = [
    { name: "Ruben Perla", phone: "+1 (469) 650-4958" },
    { name: "Lilian Perla", phone: "+503 7278 9400" }
  ];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = v => `$${Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const dmy = iso => /^\d{4}-\d{2}-\d{2}/.test(String(iso || "")) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "";
  const digits = phone => phone.replace(/\D/g, "");
  const toast = t => window.TrentonControl?.toast?.(t);
  const WA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.2A9.7 9.7 0 0 0 3.6 16.8L2.3 21.7l5-1.3A9.7 9.7 0 1 0 12 2.2zm0 17.7a8 8 0 0 1-4.1-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8 8 0 1 1 12 19.9zm4.4-6c-.2-.1-1.4-.7-1.7-.8-.2-.1-.4-.1-.5.1l-.8 1c-.1.2-.3.2-.5.1a6.6 6.6 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.5-.4h-.5a.9.9 0 0 0-.7.3 2.8 2.8 0 0 0-.9 2.1 4.9 4.9 0 0 0 1 2.6 11.2 11.2 0 0 0 4.3 3.8c1.6.7 2.2.7 3 .6a2.6 2.6 0 0 0 1.7-1.2 2.1 2.1 0 0 0 .1-1.2c0-.1-.2-.2-.6-.4z"/></svg>';
  let box, ctx = null;

  function describe(kind, record) {
    if (kind === "invoice") {
      const date = dmy(window.InvoiceCore?.issuedDate?.(record) || record.issuedDate);
      const doc = /estimate/i.test(record.invoiceData?.docTitle || "") ? "Estimate" : "Invoice";
      return { title: [`${doc} ${record.invoiceNumber || ""}`.trim(), record.address].filter(Boolean).join(" · "), meta: [date, record.amount ? money(record.amount) : ""].filter(Boolean).join(" · ") };
    }
    return { title: `${kind === "job" ? "Reporte" : "Reporte de horas"} · ${record.jobAddress || "Sin dirección"}`, meta: dmy(record.reportDate || record.startDate) };
  }
  function fileNameOf(kind, record) {
    const name = record.pdfName || (kind === "invoice" ? window.InvoiceCore?.fileName?.(record) : "") || `${describe(kind, record).title}.pdf`;
    return (/\.pdf$/i.test(name) ? name : `${name}.pdf`).replace(/[\\/:*?"<>|]+/g, "-");
  }
  function loader(kind, record) {
    const Cloud = window.CloudDB;
    if (kind === "invoice") return () => Cloud.ensureInvoicePdf(record);
    if (kind === "job") return () => (window.JobApp?.rebuildPdf ? window.JobApp.rebuildPdf({ ...record }) : Cloud.ensureJobPdf(record));
    return () => Cloud.ensureHoursPdf(record);
  }
  function caption(first) {
    const { title, meta } = describe(ctx.kind, ctx.record);
    return `${first ? `Hola ${first}, te envío ` : "Te envío "}${title}${meta ? ` (${meta})` : ""}.`;
  }
  const canShareFiles = () => {
    try { return Boolean(navigator.canShare?.({ files: [new File(["%PDF"], "a.pdf", { type: "application/pdf" })] })); } catch (_) { return false; }
  };

  // Rule: if this browser cannot attach files (or already failed once), offer to open the same
  // PDF in Chrome, where the share menu sends the file. Android only (intent link).
  const UA = navigator.userAgent || "";
  const isAndroid = /Android/i.test(UA);
  const isChrome = /Chrome\//.test(UA) && !/SamsungBrowser|EdgA|OPR|Firefox|; wv\)|FBAN|FBAV|Instagram/i.test(UA);
  const browserName = () => /SamsungBrowser/.test(UA) ? "Samsung Internet" : /; wv\)|FBAN|FBAV|Instagram/.test(UA) ? "navegador dentro de otra app" : /EdgA/.test(UA) ? "Edge" : /Firefox/.test(UA) ? "Firefox" : /OPR/.test(UA) ? "Opera" : isChrome ? "Chrome" : /Safari/.test(UA) ? "Safari" : "este navegador";
  const FAIL_KEY = "rp.share.failed";
  const failedBefore = () => { try { return localStorage.getItem(FAIL_KEY) === "1"; } catch (_) { return false; } };
  const markFailed = on => { try { on ? localStorage.setItem(FAIL_KEY, "1") : localStorage.removeItem(FAIL_KEY); } catch (_) { /* ignore */ } };
  function chromeLink(kind, record) {
    const url = new URL(location.href);
    url.search = `?enviar=${encodeURIComponent(kind)}:${encodeURIComponent(record.id)}`;
    url.hash = "";
    return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url.href)};end`;
  }
  function chromeButton(kind, record) {
    if (!isAndroid || isChrome) return "";
    return `<a class="sp-chat sp-chrome" href="${esc(chromeLink(kind, record))}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3.5" fill="currentColor"/></svg> Abrir en Chrome y enviar</a>`;
  }

  function mount() {
    if (box) return;
    box = document.createElement("dialog");
    box.className = "sp-dialog";
    box.innerHTML = `<div class="sp-card">
      <div class="sp-head"><span class="sp-ico">${WA}</span><div><h2>Enviar PDF</h2><p class="sp-what"></p></div><button type="button" class="sp-x" data-sp="close" aria-label="Cerrar">×</button></div>
      <div class="sp-filecard"><span class="sp-pdf">PDF</span><span><strong class="sp-fname"></strong><small class="sp-fsize"></small></span></div>
      <p class="sp-label">Mandar el archivo por WhatsApp a</p>
      <div class="sp-people"></div>
      <p class="sp-status" role="status"></p>
      <div class="sp-more">
        <button type="button" class="sp-btn" data-sp="other"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5 12.6 20a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6L15.2 7"/></svg><span><strong>Otra persona o correo</strong><small class="sp-other-sub"></small></span></button>
      </div>
    </div>`;
    document.body.append(box);
    box.addEventListener("click", e => {
      if (e.target === box) return box.close();
      const btn = e.target.closest("[data-sp]");
      const a = btn?.dataset.sp;
      if (a === "close") box.close();
      if (a === "wa") send(CONTACTS[Number(btn.dataset.i)]);
      if (a === "other") send(null);
    });
  }

  async function open(kind, record, blob) {
    if (!record) return toast("No se encontró el registro.");
    mount();
    ctx = { kind, record, blob: blob || null };
    const mine = ctx, share = canShareFiles();
    const { title, meta } = describe(kind, record);
    box.querySelector(".sp-what").textContent = [title, meta].filter(Boolean).join(" · ");
    box.querySelector(".sp-fname").textContent = fileNameOf(kind, record);
    box.querySelector(".sp-people").innerHTML = CONTACTS.map((p, i) => `<button type="button" class="sp-person" data-sp="wa" data-i="${i}">
        <b>${esc(p.name.split(" ").map(w => w[0]).join("").slice(0, 2))}</b><span><strong>${esc(p.name)}</strong><small>${esc(p.phone)}</small></span><i>${WA} Enviar PDF</i></button>`).join("");
    box.querySelector(".sp-other-sub").textContent = share || navigator.share ? "Eliges la app y a quién se lo mandas" : "Descarga el PDF para adjuntarlo";
    const status = box.querySelector(".sp-status");
    status.classList.remove("is-warn");
    const blocked = !navigator.share || (navigator.canShare && !share);
    if ((blocked || failedBefore()) && isAndroid && !isChrome) {
      status.classList.add("is-warn");
      status.innerHTML = `En ${esc(browserName())} WhatsApp no recibe el archivo. Ábrelo en Chrome y se manda en un toque: ${chromeButton(kind, record)}`;
    } else {
      status.textContent = share || navigator.share
        ? "Se abre el menú de compartir con el PDF adjunto: elige WhatsApp y luego el contacto."
        : "Este navegador no deja adjuntar archivos directo: se descarga el PDF y se abre el chat para que lo adjuntes.";
    }
    if (!box.open) box.showModal();
    box.classList.toggle("is-wait", !mine.blob);
    box.querySelector(".sp-fsize").textContent = mine.blob ? sizeOf(mine.blob) : "Preparando el PDF…";
    if (mine.blob) return;
    try {
      const got = await loader(kind, record)();
      if (ctx !== mine) return;
      if (!got) throw new Error("Este registro no tiene PDF.");
      mine.blob = got;
      box.querySelector(".sp-fsize").textContent = sizeOf(got);
    } catch (error) {
      if (ctx !== mine) return;
      box.querySelector(".sp-fsize").textContent = "No disponible";
      status.textContent = error.message || "No se pudo preparar el PDF.";
      status.classList.add("is-warn");
    }
    box.classList.remove("is-wait");
  }
  function sizeOf(blob) {
    const kb = blob.size / 1024;
    return kb > 1024 ? `${(kb / 1024).toFixed(1)} MB · listo para enviar` : `${Math.max(1, Math.round(kb))} KB · listo para enviar`;
  }

  // Share targets on Android are picky with names: keep letters, numbers, spaces, dots and dashes.
  const safeName = name => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.\- ]+/g, " ").replace(/\s+/g, " ").trim().replace(/^\.?pdf$/i, "documento.pdf") || "documento.pdf";

  async function send(person) {
    const mine = ctx;
    if (!mine?.blob) return toast("Un momento, preparando el PDF…");
    const name = fileNameOf(mine.kind, mine.record);
    const file = new File([mine.blob], safeName(name), { type: "application/pdf" });
    const first = person ? person.name.split(" ")[0] : "";
    const text = caption(first);
    const status = box.querySelector(".sp-status");
    // Only the file goes in the share: with text added, WhatsApp on Android often sends just
    // the text and drops the PDF. canShare is checked when the browser has it; when it does not
    // (Samsung Internet), the share menu is tried anyway.
    const data = { files: [file] };
    let supported = Boolean(navigator.share);
    try { if (supported && navigator.canShare) supported = navigator.canShare(data); } catch (_) { supported = false; }
    if (supported) {
      try {
        await navigator.share(data);
        markFailed(false);
        box.close();
        toast("PDF listo en WhatsApp.");
        return;
      } catch (error) {
        if (error?.name === "AbortError") return; // closed the menu on purpose
        // The browser allows the share menu only right after a tap. If it refused (it can take
        // a moment to read the file), one more tap opens it: never jump straight to a download.
        if (error?.name === "NotAllowedError" && !mine.retried) {
          mine.retried = true;
          status.classList.add("is-warn");
          status.innerHTML = `El teléfono pidió confirmar. <button type="button" class="sp-chat sp-retry">${WA} Toca aquí para enviar el PDF</button>`;
          status.querySelector(".sp-retry").addEventListener("click", () => send(person), { once: true });
          return;
        }
        console.warn("share", error);
        mine.error = `${error?.name || "Error"}${error?.message ? `: ${error.message}` : ""}`;
      }
    } else mine.error = navigator.share ? "canShare: no acepta archivos PDF" : "sin menú de compartir";
    markFailed(true);
    // No way to attach the file from this browser: download it and offer the chat.
    await download(mine.blob, name);
    status.classList.add("is-warn");
    const chat = person ? `https://wa.me/${digits(person.phone)}?text=${encodeURIComponent(text + " Te adjunto el PDF.")}` : "";
    const chrome = chromeButton(mine.kind, mine.record);
    status.innerHTML = `${esc(browserName())} no dejó adjuntar el archivo. ${chrome ? `La forma segura: ${chrome}<br>` : ""}El PDF ya se descargó: ${chat ? `también puedes tocar <a class="sp-chat" href="${chat}" target="_blank" rel="noopener">${WA} Abrir chat de ${esc(first)}</a> y adjuntarlo con 📎 → Documento → Descargas.` : "adjúntalo con 📎 → Documento → Descargas."}<small class="sp-diag">Detalle: ${esc(browserName())} · ${esc(mine.error || "")}</small>`;
  }
  async function download(blob, name) {
    if (window.TrentonControl?.download) return window.TrentonControl.download(blob, name);
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // The archives' PDF window (#pdfDialog) knows which record it shows.
  function recordFor(kind, id) {
    const lists = kind === "invoice" ? [window.TrentonControl?.records?.()] : [window.HoursApp?.reports?.(), window.JobApp?.reports?.()];
    for (const list of lists) { const found = (list || []).find(item => item.id === id); if (found) return found; }
    return null;
  }
  document.addEventListener("click", async e => {
    if (!e.target.closest?.("#pdfDialogSend")) return;
    const dialog = document.getElementById("pdfDialog");
    const kind = dialog?.dataset.kind || "invoice";
    let blob = null;
    const src = document.getElementById("pdfDialogFrame")?.getAttribute("src") || "";
    if (src.startsWith("blob:")) { try { blob = await (await fetch(src)).blob(); } catch (_) {} }
    open(kind, recordFor(kind, dialog?.dataset.recordId), blob);
  });

  // Opened from "Abrir en Chrome": wait for the records, then show the same window.
  (function fromLink() {
    const m = /^(invoice|hours|job):(.+)$/.exec(new URLSearchParams(location.search).get("enviar") || "");
    if (!m) return;
    const kind = m[1], id = m[2];
    let tries = 0;
    const timer = setInterval(() => {
      const record = recordFor(kind, id);
      if (record || ++tries > 240) {
        clearInterval(timer);
        try { history.replaceState(null, "", location.pathname); } catch (_) { /* ignore */ }
        if (record) open(kind, record);
      }
    }, 500);
  })();

  return { open, contacts: CONTACTS };
})();
