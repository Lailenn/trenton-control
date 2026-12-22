/* Phone bar: the blue center button opens the "create" shortcuts (invoice, hours,
   report, PDF editor). Tapping one, the dimmed page, the button again or Esc closes it. */
(function () {
  "use strict";
  function boot() {
    const dock = document.querySelector(".fab-dock");
    if (!dock) return;
    const fab = dock.querySelector(".fd-fab"), menu = dock.querySelector(".fd-menu");
    const setOpen = open => {
      dock.classList.toggle("is-fab-open", open);
      fab.setAttribute("aria-expanded", String(open));
      fab.setAttribute("aria-label", open ? "Cerrar" : "Crear algo nuevo");
      menu.setAttribute("aria-hidden", String(!open));
    };
    fab.addEventListener("click", () => setOpen(!dock.classList.contains("is-fab-open")));
    dock.querySelector(".fd-scrim").addEventListener("click", () => setOpen(false));
    menu.addEventListener("click", e => {
      const act = e.target.closest(".fd-act");
      if (!act) return;
      setOpen(false);
      // "Invoice" (#dockNewInvoice) is handled by app.js: it starts a clean invoice.
      if (act.dataset.fab) window.TrentonControl?.navClick?.(act.dataset.fab);
    });
    dock.querySelectorAll(".dock-item").forEach(b => b.addEventListener("click", () => setOpen(false)));
    document.addEventListener("keydown", e => { if (e.key === "Escape" && dock.classList.contains("is-fab-open")) setOpen(false); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
