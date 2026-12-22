/* Tapping a check photo (in any edit window or check desk) opens it big, with the
   job's details next to it: zoom, drag, rotate, download, and the other photos. */
(function () {
  "use strict";
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ico = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const I = {
    close: "M6 6l12 12M18 6L6 18", prev: "M15 18l-6-6 6-6", next: "M9 6l6 6-6 6",
    minus: "M5 12h14", plus: "M12 5v14M5 12h14", rotate: "M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7",
    download: "M12 4v11M7 10l5 5 5-5M5 20h14", fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"
  };
  let box, list = [], at = 0, zoom = 1, rot = 0, pan = [0, 0], ctx = {};

  function fmtDate(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString(window.I18n?.get?.() === "en" ? "en-US" : "es-US", { day: "numeric", month: "long", year: "numeric" }) + " · " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  // Details of the job that owns the photos, read from the window they were opened in.
  function contextOf(img) {
    const host = img.closest(".modal") || img.closest(".view, form, section") || document.body;
    const val = re => [...host.querySelectorAll("input, select")].find(i => re.test(i.id) && i.type !== "file" && i.value)?.value || "";
    const deskSel = host.querySelector("select[id*=CheckDesk], select[id*=checkDesk]");
    const what = deskSel ? deskSel.selectedOptions[0]?.textContent.trim() : [val(/invoiceNumber/i), val(/address/i)].filter(Boolean).join(" · ");
    const title = what || host.querySelector(".modal-header h2, h2, h3")?.textContent.trim() || "Cheque";
    const stageSel = [...host.querySelectorAll("select")].find(s => /stage|Stage/.test(s.id)) || host.querySelector("select");
    const stage = stageSel ? stageSel.selectedOptions[0]?.textContent.trim() : "";
    const balance = host.querySelector(".balance-live")?.textContent.trim() || "";
    const money = {};
    balance.replace(/(Total|recibido|received|se debe|owed)\s*\$([\d,.]+)/gi, (m, k, v) => { money[/total/i.test(k) ? "total" : /recib|receiv/i.test(k) ? "got" : "owe"] = v; });
    return { title, stage: stage && !/^Elegir/.test(stage) ? stage : "", money };
  }
  function mount() {
    if (box) return;
    box = document.createElement("div");
    box.className = "cz-modal";
    box.innerHTML = `<div class="cz-stage"><img class="cz-img" alt="Foto del cheque" draggable="false"><button type="button" class="cz-nav is-prev" data-cz="prev" aria-label="Anterior">${ico(I.prev)}</button><button type="button" class="cz-nav is-next" data-cz="next" aria-label="Siguiente">${ico(I.next)}</button>
        <div class="cz-tools"><button type="button" data-cz="out" aria-label="Alejar">${ico(I.minus)}</button><span class="cz-zoom">100%</span><button type="button" data-cz="in" aria-label="Acercar">${ico(I.plus)}</button><i></i><button type="button" data-cz="fit" aria-label="Ajustar">${ico(I.fit)}</button><button type="button" data-cz="rot" aria-label="Girar">${ico(I.rotate)}</button><button type="button" data-cz="dl" aria-label="Descargar">${ico(I.download)}</button></div></div>
      <aside class="cz-info"><button type="button" class="cz-x" data-cz="close" aria-label="Cerrar">${ico(I.close)}</button><div class="cz-info-in"></div></aside>`;
    document.body.append(box);
    box.addEventListener("click", e => {
      const a = e.target.closest("[data-cz]")?.dataset.cz;
      if (!a && e.target.classList.contains("cz-stage")) return close();
      if (a === "close") close();
      if (a === "prev") go(-1);
      if (a === "next") go(1);
      if (a === "in") setZoom(zoom * 1.4);
      if (a === "out") setZoom(zoom / 1.4);
      if (a === "fit") { pan = [0, 0]; setZoom(1); }
      if (a === "rot") { rot = (rot + 90) % 360; apply(); }
      if (a === "dl") download();
      const th = e.target.closest("[data-cz-i]");
      if (th) show(Number(th.dataset.czI));
    });
    const stage = box.querySelector(".cz-stage"), img = box.querySelector(".cz-img");
    stage.addEventListener("wheel", e => { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); }, { passive: false });
    img.addEventListener("dblclick", () => { if (zoom > 1.05) { pan = [0, 0]; setZoom(1); } else setZoom(2.5); });
    // Drag to move when zoomed; two fingers pinch to zoom.
    const pts = new Map();
    let start = null;
    img.addEventListener("pointerdown", e => { img.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); start = { pan: [...pan], zoom, pts: new Map(pts) }; });
    img.addEventListener("pointermove", e => {
      if (!pts.has(e.pointerId) || !start) return;
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      const now = [...pts.values()], was = [...start.pts.values()];
      if (now.length >= 2 && was.length >= 2) {
        const d = (p) => Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
        setZoom(start.zoom * d(now) / Math.max(1, d(was)));
      } else if (zoom > 1.01 && was.length) {
        pan = [start.pan[0] + now[0][0] - was[0][0], start.pan[1] + now[0][1] - was[0][1]];
        apply();
      }
    });
    const end = e => { pts.delete(e.pointerId); start = pts.size ? { pan: [...pan], zoom, pts: new Map(pts) } : null; };
    img.addEventListener("pointerup", end); img.addEventListener("pointercancel", end);
    document.addEventListener("keydown", e => {
      if (!box.classList.contains("is-open")) return;
      if (e.key === "Escape") { e.stopPropagation(); close(); }
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
      if (e.key === "+" || e.key === "=") setZoom(zoom * 1.4);
      if (e.key === "-") setZoom(zoom / 1.4);
    }, true);
  }
  function setZoom(z) { zoom = Math.min(6, Math.max(1, z)); if (zoom === 1) pan = [0, 0]; apply(); }
  function apply() {
    const img = box.querySelector(".cz-img");
    // Turned sideways, the photo is shrunk so it still fits whole.
    let fit = 1;
    if (rot % 180 && img.naturalWidth) {
      const W = img.clientWidth, H = img.clientHeight, k = Math.min(W / img.naturalWidth, H / img.naturalHeight);
      const w = img.naturalWidth * k, h = img.naturalHeight * k;
      fit = Math.min(1, W / h, H / w);
    }
    img.style.transform = `translate(${pan[0]}px, ${pan[1]}px) scale(${zoom * fit}) rotate(${rot}deg)`;
    img.classList.toggle("is-zoomed", zoom > 1.01);
    box.querySelector(".cz-zoom").textContent = `${Math.round(zoom * 100)}%`;
  }
  function go(step) { if (list.length > 1) show((at + step + list.length) % list.length); }
  function show(i) {
    at = i; zoom = 1; rot = 0; pan = [0, 0];
    const p = list[at], img = box.querySelector(".cz-img");
    img.src = p.src; apply();
    box.querySelectorAll(".cz-nav").forEach(b => { b.hidden = list.length < 2; });
    const m = ctx.money, row = (k, v, cls = "") => v ? `<div class="cz-row${cls}"><span>${k}</span><strong>${esc(v)}</strong></div>` : "";
    box.querySelector(".cz-info-in").innerHTML = `
      <p class="cz-kicker">Foto del cheque${list.length > 1 ? ` · ${at + 1} de ${list.length}` : ""}</p>
      <h3>${esc(ctx.title)}</h3>
      ${ctx.stage ? `<span class="cz-stage-pill">${esc(ctx.stage)}</span>` : ""}
      ${m.total || m.got || m.owe ? `<div class="cz-money">${row("Total", m.total && `$${m.total}`)}${row("Recibido", m.got && `$${m.got}`, " is-got")}${row("Se debe", m.owe && `$${m.owe}`, m.owe && Number(m.owe.replace(/,/g, "")) > 0 ? " is-owe" : " is-ok")}</div>` : ""}
      <div class="cz-meta">${row("Subida", fmtDate(p.when))}${row("Archivo", p.name)}</div>
      ${list.length > 1 ? `<div class="cz-thumbs">${list.map((q, j) => `<button type="button" class="${j === at ? "is-on" : ""}" data-cz-i="${j}" aria-label="Foto ${j + 1}"><img src="${q.src}" alt=""></button>`).join("")}</div>` : ""}
      <button type="button" class="cz-dl" data-cz="dl">${ico(I.download)} Descargar foto</button>
      <p class="cz-hint">Doble toque o la rueda del mouse para acercar. Arrastra para mover.</p>`;
  }
  function download() {
    const p = list[at];
    if (!p) return;
    fetch(p.src).then(r => r.blob()).then(b => {
      const name = p.name || "cheque.jpg";
      if (window.TrentonControl?.download) return window.TrentonControl.download(b, name);
      const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = name; a.click();
    });
  }
  function open(img) {
    mount();
    const grid = img.closest(".check-photo-grid") || img.parentElement;
    const imgs = [...grid.querySelectorAll(".check-thumb img")];
    list = imgs.map(x => ({ src: x.currentSrc || x.src, name: x.alt && x.alt !== "Cheque" ? x.alt : "", when: x.dataset.when || "" }));
    ctx = contextOf(img);
    box.classList.add("is-open");
    document.documentElement.classList.add("cz-lock");
    show(Math.max(0, imgs.indexOf(img)));
  }
  // Used by the boards' "Cheque ×N" panel: photos and details already known.
  function openList(items, index, details) {
    mount();
    list = items; ctx = { title: details.title || "Cheque", stage: details.stage || "", money: details.money || {} };
    box.classList.add("is-open");
    document.documentElement.classList.add("cz-lock");
    show(Math.max(0, Math.min(index, items.length - 1)));
  }
  function close() {
    box.classList.remove("is-open");
    document.documentElement.classList.remove("cz-lock");
  }
  document.addEventListener("click", e => {
    const img = e.target.closest(".check-thumb img");
    if (!img || e.target.closest("button")) return;
    e.preventDefault();
    open(img);
  });
  window.CheckZoom = { open, openList, close };
})();
