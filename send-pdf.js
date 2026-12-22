/* "Enviar por WhatsApp": a small window to send an invoice or hours PDF.
   - Each contact opens that person's WhatsApp chat with the message written and a
     30-day link to see and download the PDF (WhatsApp links cannot carry a file).
   - "Enviar el archivo PDF" attaches the real file through the phone's share menu
     (WhatsApp, correo, etc.); where that does not exist it downloads the PDF.
   - "Por correo" opens the mail app with the same message and link. */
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
    return /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  }
  function loader(kind, record) {
    const Cloud = window.CloudDB;
    if (kind === "invoice") return () => Cloud.ensureInvoicePdf(record);
    if (kind === "job") return () => (window.JobApp?.rebuildPdf ? window.JobApp.rebuildPdf({ ...record }) : Cloud.ensureJobPdf(record));
    return () => Cloud.ensureHoursPdf(record);
  }
  function message(first, link) {
    const { title, meta } = describe(ctx.kind, ctx.record);
    const hi = first ? `Hola ${first}, te envío ` : "Te envío ";
    return `${hi}${title}${meta ? ` (${meta})` : ""}.` + (link ? `\nVer y descargar el PDF: ${link}` : "");
  }

  function mount() {
    if (box) return;
    box = document.createElement("dialog");
    box.className = "sp-dialog";
    box.innerHTML = `<div class="sp-card">
      <div class="sp-head"><span class="sp-ico">${WA}</span><div><h2>Enviar PDF</h2><p class="sp-what"></p></div><button type="button" class="sp-x" data-sp="close" aria-label="Cerrar">×</button></div>
      <p class="sp-label">Mandar por WhatsApp a</p>
      <div class="sp-people"></div>
      <p class="sp-status" role="status"></p>
      <div class="sp-more">
        <button type="button" class="sp-btn sp-file" data-sp="file"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 11.5 12.6 20a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6L15.2 7"/></svg><span><strong>Enviar el archivo PDF</strong><small class="sp-file-sub">Lo adjunta: eliges WhatsApp, correo u otra app</small></span></button>
        <a class="sp-btn sp-mail" data-sp="mail" href="#"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/></svg><span><strong>Por correo</strong><small>Con el link para ver y descargar</small></span></a>
      </div>
    </div>`;
    document.body.append(box);
    box.addEventListener("click", e => {
      if (e.target === box) return box.close();
      const a = e.target.closest("[data-sp]")?.dataset.sp;
      if (a === "close") box.close();
      if (a === "file") sendFile();
      if ((a === "wa" || a === "mail") && !ctx?.ready) { e.preventDefault(); toast("Un momento, preparando el link…"); }
      if (a === "wa" || a === "mail") setTimeout(() => box.close(), 300);
    });
  }
  function paintLinks() {
    const link = ctx.link;
    box.querySelectorAll("[data-sp=wa]").forEach(a => {
      const p = CONTACTS[Number(a.dataset.i)];
      a.href = `https://wa.me/${digits(p.phone)}?text=${encodeURIComponent(message(p.name.split(" ")[0], link))}`;
    });
    const { title } = describe(ctx.kind, ctx.record);
    box.querySelector(".sp-mail").href = `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(message("", link))}`;
  }

  async function open(kind, record, blob) {
    if (!record) return toast("No se encontró el registro.");
    mount();
    ctx = { kind, record, blob: blob || null, link: "", ready: false };
    const { title, meta } = describe(kind, record);
    box.querySelector(".sp-what").textContent = [title, meta].filter(Boolean).join(" · ");
    box.querySelector(".sp-people").innerHTML = CONTACTS.map((p, i) => `<a class="sp-person" data-sp="wa" data-i="${i}" href="#" target="_blank" rel="noopener">
        <b>${esc(p.name.split(" ").map(w => w[0]).join("").slice(0, 2))}</b><span><strong>${esc(p.name)}</strong><small>${esc(p.phone)}</small></span><i>${WA} Enviar</i></a>`).join("");
    const canFiles = Boolean(navigator.canShare?.({ files: [new File([""], "a.pdf", { type: "application/pdf" })] }));
    box.querySelector(".sp-file-sub").textContent = canFiles ? "Lo adjunta: eliges WhatsApp, correo u otra app" : "En esta computadora se descarga para que lo adjuntes";
    const status = box.querySelector(".sp-status");
    status.textContent = "Preparando el link del PDF…";
    status.classList.remove("is-warn");
    box.classList.add("is-wait");
    paintLinks();
    if (!box.open) box.showModal();
    const mine = ctx;
    try {
      if (!window.ShareLink) throw new Error("");
      mine.link = await window.ShareLink.link(kind, record);
      if (ctx !== mine) return;
      status.textContent = "El link sirve 30 días para ver y descargar el PDF.";
    } catch (error) {
      if (ctx !== mine) return;
      status.textContent = (error.message || "No se pudo crear el link.") + " Puedes usar “Enviar el archivo PDF”.";
      status.classList.add("is-warn");
    }
    mine.ready = true;
    box.classList.remove("is-wait");
    paintLinks();
  }

  async function sendFile() {
    const mine = ctx;
    try {
      toast("Preparando el PDF…");
      const blob = mine.blob || await loader(mine.kind, mine.record)();
      if (!blob) throw new Error("Este registro no tiene PDF.");
      mine.blob = blob;
      const name = fileNameOf(mine.kind, mine.record);
      const file = new File([blob], name, { type: "application/pdf" });
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: describe(mine.kind, mine.record).title, text: message("", "") }); box.close(); }
        catch (error) { if (error?.name !== "AbortError") throw error; }
        return;
      }
      if (window.TrentonControl?.download) await window.TrentonControl.download(blob, name);
      else { const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name }); a.click(); }
      toast("PDF descargado. Adjúntalo en WhatsApp o en el correo.");
    } catch (error) {
      toast(error.message || "No se pudo preparar el PDF.");
    }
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

  return { open, contacts: CONTACTS };
})();
