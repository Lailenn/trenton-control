/* Workspace picker: Trenton stays primary; "Otra empresa" is a separate empty copy. */
(function (root) {
  "use strict";
  const STORAGE_KEY = "trenton.active-company";
  const SESSION_KEY = "trenton.company.session";
  const COMPANIES = {
    trenton: {
      id: "trenton",
      title: "Trenton",
      crumb: "Trenton Builders LLC",
      hero: "Todo el trabajo de <span>Ruben Perla</span>,<br class='hero-br'> en un solo lugar.",
      hint: "Invoices, horas, cheques y PDFs de siempre."
    },
    otras: {
      id: "otras",
      title: "Otra empresa",
      crumb: "Otra empresa",
      hero: "Registra trabajos de <span>diferentes clientes y empresas</span>, controla invoices, horas, pagos y documentos desde un solo lugar.",
      hint: "Invoices, horas, otro formato y el tablero de horas en Inicio. No se mezcla con Trenton."
    }
  };

  const $ = selector => document.querySelector(selector);
  const listeners = [];
  let chooseWaiter = null;

  function isValid(id) {
    return id === "trenton" || id === "otras";
  }
  function id() {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isValid(stored) ? stored : "trenton";
  }
  function info() {
    return COMPANIES[id()] || COMPANIES.trenton;
  }
  function isOtras() {
    return id() === "otras";
  }
  function toClient() {
    return isOtras() ? "al cliente" : "a Trenton";
  }
  function draftKey(kind) {
    return isOtras() ? `trenton.draft.${kind}.otras` : `trenton.draft.${kind}`;
  }
  function hasSessionPick() {
    return sessionStorage.getItem(SESSION_KEY) === id();
  }
  function paint() {
    const current = info();
    document.body.dataset.company = current.id;
    document.body.classList.toggle("workspace-otras", current.id === "otras");
    if ($("#topbarCompanyName")) $("#topbarCompanyName").textContent = current.crumb;
    if ($("#heroWorkspaceTitle")) $("#heroWorkspaceTitle").innerHTML = current.hero;
    $("#hoursKanban")?.classList.add("hidden");
    document.querySelectorAll("[data-otras]").forEach(el => {
      if (!("trenton" in el.dataset)) el.dataset.trenton = el.textContent;
      el.textContent = current.id === "otras" ? el.dataset.otras : el.dataset.trenton;
    });
    document.querySelectorAll("[data-company-choice]").forEach(button => {
      button.classList.toggle("is-selected", button.dataset.companyChoice === current.id);
    });
  }
  function setId(next) {
    const value = isValid(next) ? next : "trenton";
    const changed = value !== id();
    localStorage.setItem(STORAGE_KEY, value);
    sessionStorage.setItem(SESSION_KEY, value);
    paint();
    if (changed) listeners.forEach(fn => { try { fn(value); } catch (error) { console.warn(error); } });
    return value;
  }
  function onChange(fn) {
    if (typeof fn === "function") listeners.push(fn);
  }
  // Numbers on the Trenton card come from the last time its board was open (saved by app.js).
  function paintChooserStats() {
    let stats = null;
    try { stats = JSON.parse(localStorage.getItem("rp.companyStats.trenton") || "null"); } catch (_) { /* ignore */ }
    document.querySelectorAll("[data-cg-stat]").forEach(el => {
      const value = stats ? stats[el.dataset.cgStat] : null;
      el.textContent = Number.isFinite(value) ? String(value) : "–";
    });
  }
  function showChooser() {
    paintChooserStats();
    $("#authConfigPanel")?.classList.add("hidden");
    $("#authLoginPanel")?.classList.add("hidden");
    const gate = $("#companyGate");
    if (gate) {
      gate.classList.remove("hidden");
      gate.hidden = false;
    }
    $("#authGate")?.classList.remove("hidden");
    $("#authGate")?.setAttribute("data-mode", "company");
    paint();
    // The login screen is taller on phones: start the chooser from the top, not where the login was scrolled.
    const authGate = $("#authGate");
    if (authGate) authGate.scrollTop = 0;
    window.scrollTo(0, 0);
  }
  function hideChooser() {
    const gate = $("#companyGate");
    if (gate) {
      gate.classList.add("hidden");
      gate.hidden = true;
    }
  }
  function choose() {
    if (hasSessionPick()) {
      paint();
      hideChooser();
      return Promise.resolve(id());
    }
    showChooser();
    return new Promise(resolve => {
      chooseWaiter = resolve;
    });
  }
  function clearSession() {
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* ignore */ }
  }
  let lockedY = 0;
  function setModalOpen(open) {
    if (open) {
      lockedY = window.scrollY || window.pageYOffset || 0;
      document.body.classList.add("modal-open");
      document.body.style.top = `-${lockedY}px`;
    } else {
      document.body.classList.remove("modal-open");
      document.body.style.top = "";
      window.scrollTo(0, lockedY);
    }
  }
  function bind() {
    $("#companyGate")?.addEventListener("click", event => {
      const button = event.target.closest("[data-company-choice]");
      const gate = $("#companyGate");
      if (!button || gate.classList.contains("is-choosing")) return;
      // The picked card is marked and the other fades for a moment before entering the space.
      const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      gate.classList.add("is-choosing");
      gate.querySelectorAll("[data-company-choice]").forEach(b => b.classList.toggle("is-picked", b === button));
      setTimeout(() => {
        gate.classList.remove("is-choosing");
        gate.querySelectorAll("[data-company-choice]").forEach(b => b.classList.remove("is-picked"));
        const value = setId(button.dataset.companyChoice);
        hideChooser();
        if (chooseWaiter) {
          const done = chooseWaiter;
          chooseWaiter = null;
          done(value);
        }
      }, calm ? 0 : 420);
    });
    $("#switchCompanyButton")?.addEventListener("click", () => {
      clearSession();
      root.AuthApp?.switchCompany?.();
    });
    paint();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();

  root.setModalOpen = setModalOpen;
  root.CompanyApp = { id, info, isOtras, toClient, draftKey, choose, clearSession, paint, onChange, setId, hasSessionPick, paintChooserStats };
})(typeof globalThis !== "undefined" ? globalThis : this);
