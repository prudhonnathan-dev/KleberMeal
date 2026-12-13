(() => {
  "use strict";

  const MENU_URL = "./menu.json";
  const PARIS_TZ = "Europe/Paris";

  const state = {
    data: null,
    selectedWeekId: null,
    selectedDayKey: null,
    selectedService: "midi",
    viewMode: "structured", // "structured" | "original"
    zoomPercent: 160,
    zoomImageSrc: "",
    parisNow: null,
  };

  const els = {
    offlineBanner: document.getElementById("offline-banner"),
    weekStrip: document.getElementById("week-strip"),
    dayStrip: document.getElementById("day-strip"),
    selectedDayTitle: document.getElementById("selected-day-title"),
    weekContextTag: document.getElementById("week-context-tag"),
    serviceSwitch: document.getElementById("service-switch"),
    btnServiceMidi: document.getElementById("btn-service-midi"),
    btnServiceSoir: document.getElementById("btn-service-soir"),
    menuCard: document.getElementById("menu-card"),
    cafeteriaCard: document.getElementById("cafeteria-card"),
    serviceNotice: document.getElementById("service-notice"),
    structuredView: document.getElementById("structured-view"),
    originalView: document.getElementById("original-view"),
    btnViewStructured: document.getElementById("btn-view-structured"),
    btnViewOriginal: document.getElementById("btn-view-original"),
    sheetTitle: document.getElementById("sheet-title"),
    sheetSubtitle: document.getElementById("sheet-subtitle"),
    sheetPages: document.getElementById("sheet-pages"),
    btnOpenZoom: document.getElementById("btn-open-zoom"),
    quickLinks: document.getElementById("quick-links"),
    allergenDisclaimer: document.getElementById("allergen-disclaimer"),
    updatedAt: document.getElementById("updated-at"),
    zoomModal: document.getElementById("zoom-modal"),
    zoomViewport: document.getElementById("zoom-viewport"),
    zoomImage: document.getElementById("zoom-image"),
    zoomLevel: document.getElementById("zoom-level"),
    btnZoomIn: document.getElementById("btn-zoom-in"),
    btnZoomOut: document.getElementById("btn-zoom-out"),
    btnZoomReset: document.getElementById("btn-zoom-reset"),
    btnZoomClose: document.getElementById("btn-zoom-close"),
  };

  /* ------------------------------------------------------------------------
     Paris date / ISO week helpers
     ------------------------------------------------------------------------ */

  function getParisNow() {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: PARIS_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);

    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const year = Number(map.year);
    const month = Number(map.month);
    const day = Number(map.day);
    const hour = Number(map.hour === "24" ? "0" : map.hour);
    const minute = Number(map.minute);

    const utcDate = new Date(Date.UTC(year, month - 1, day));
    const jsDow = utcDate.getUTCDay(); // 0=Sun..6=Sat
    const weekday = jsDow === 0 ? 7 : jsDow; // 1=Mon..7=Sun

    const iso = getIsoWeekInfo(utcDate);
    const isoDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

    const nextDay = new Date(utcDate.getTime() + 86400000);
    const nextIsoDate = nextDay.toISOString().slice(0, 10);

    const defaultService = hour < 14 || (hour === 14 && minute < 30) ? "midi" : "soir";

    return {
      year,
      month,
      day,
      hour,
      minute,
      weekday,
      isoYear: iso.isoYear,
      isoWeek: iso.isoWeek,
      isoDate,
      nextIsoDate,
      defaultService,
    };
  }

  function getIsoWeekInfo(utcDate) {
    const tmp = new Date(
      Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate())
    );
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const isoWeek = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
    return { isoYear: tmp.getUTCFullYear(), isoWeek };
  }

  function parseIsoDateUtc(isoStr) {
    const [y, m, d] = isoStr.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function getCurrentWeek() {
    if (!state.data || !state.data.weeks.length) return null;
    return (
      state.data.weeks.find((w) => w.id === state.selectedWeekId) || state.data.weeks[0]
    );
  }

  function getCurrentDay(week) {
    if (!week || !week.days || !week.days.length) return null;
    return week.days.find((d) => d.key === state.selectedDayKey) || week.days[0];
  }

  function pickInitialSelection(weeks, parisNow) {
    if (!weeks.length) {
      return { weekId: null, dayKey: null, service: parisNow.defaultService };
    }

    let chosenWeek = null;
    let chosenDay = null;

    // 1. Sunday -> automatically switch to Monday of next week if available
    if (parisNow.weekday === 7) {
      const nextWeek = weeks.find((w) => w.start_date === parisNow.nextIsoDate);
      if (nextWeek && nextWeek.days.length) {
        chosenWeek = nextWeek;
        chosenDay = nextWeek.days[0];
      }
    }

    // 2. Weekday matching an exact date in available weeks
    if (!chosenWeek) {
      for (const week of weeks) {
        const matchDay = (week.days || []).find((d) => d.date === parisNow.isoDate);
        if (matchDay) {
          chosenWeek = week;
          chosenDay = matchDay;
          break;
        }
      }
    }

    // 3. Saturday when current week ends Friday -> next week's Monday if available
    if (!chosenWeek && parisNow.weekday === 6) {
      const currentWeek = weeks.find(
        (w) => w.iso_year === parisNow.isoYear && w.iso_week === parisNow.isoWeek
      );
      const upcomingWeek = weeks.find((w) => w.start_date > parisNow.isoDate);
      if (upcomingWeek && upcomingWeek.days.length) {
        chosenWeek = upcomingWeek;
        chosenDay = upcomingWeek.days[0];
      } else if (currentWeek && currentWeek.days.length) {
        chosenWeek = currentWeek;
        chosenDay = currentWeek.days[currentWeek.days.length - 1];
      }
    }

    // 4. Fallback: pick closest available week (backend already puts current/nearest first)
    if (!chosenWeek) {
      chosenWeek = weeks[0];
      const days = chosenWeek.days || [];
      if (parisNow.weekday === 7) {
        chosenDay = days[0] || null;
      } else {
        chosenDay =
          days.find((d) => d.weekday === parisNow.weekday) ||
          days[0] ||
          null;
      }
    }

    // Service selection: Midi before 14h30, Soir after 14h30 (respecting available services)
    let service = parisNow.defaultService;
    if (chosenWeek.has_midi && !chosenWeek.has_soir) {
      service = "midi";
    } else if (!chosenWeek.has_midi && chosenWeek.has_soir) {
      service = "soir";
    }

    return {
      weekId: chosenWeek.id,
      dayKey: chosenDay ? chosenDay.key : null,
      service,
    };
  }

  /* ------------------------------------------------------------------------
     Dietary badges (strictly factual, based on explicit labels)
     ------------------------------------------------------------------------ */

  function detectDietaryBadge(dishText) {
    if (/\bv[ée]gan(e|s)?\b/i.test(dishText)) return "Végan";
    if (/\bv[ée]g[ée]tarien(ne)?s?\b|\bv[ée]g[ée]\b/i.test(dishText)) return "Végé";
    if (/\bbio\b/i.test(dishText)) return "Bio";
    return null;
  }

  /* ------------------------------------------------------------------------
     DOM Rendering
     ------------------------------------------------------------------------ */

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function renderWeekStrip() {
    const weeks = state.data.weeks || [];
    els.weekStrip.innerHTML = "";

    for (const week of weeks) {
      const btn = createEl(
        "button",
        `week-pill${week.id === state.selectedWeekId ? " is-active" : ""}`
      );
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(week.id === state.selectedWeekId));
      btn.dataset.weekId = week.id;

      btn.appendChild(createEl("span", "week-pill-main", `Sem. ${week.iso_week}`));

      const compactRange = week.date_range.replace(/\s+\d{4}$/, "");
      btn.appendChild(createEl("span", "week-pill-dates", compactRange));

      if (week.modified) {
        btn.appendChild(createEl("span", "week-pill-badge", "Modifié"));
      }

      btn.addEventListener("click", () => selectWeek(week.id));
      els.weekStrip.appendChild(btn);
    }
  }

  function renderDayStrip(week) {
    const days = week.days || [];
    els.dayStrip.innerHTML = "";
    els.dayStrip.style.setProperty("--day-count", String(Math.max(days.length, 5)));

    for (const day of days) {
      const isSelected = day.key === state.selectedDayKey;
      const isToday = day.date === state.parisNow.isoDate;
      const dayNumber = day.date ? String(Number(day.date.slice(8, 10))) : "";

      const btn = createEl(
        "button",
        `day-pill${isSelected ? " is-active" : ""}${isToday ? " is-today" : ""}`
      );
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(isSelected));
      btn.setAttribute(
        "aria-label",
        `${day.label} ${day.date_short}${isToday ? " (aujourd'hui)" : ""}`
      );
      btn.dataset.dayKey = day.key;

      if (isToday) {
        btn.appendChild(createEl("span", "day-pill-today-dot"));
      }
      btn.appendChild(createEl("span", "day-pill-name", day.short_label));
      btn.appendChild(createEl("span", "day-pill-num", dayNumber));

      btn.addEventListener("click", () => selectDay(day.key));
      els.dayStrip.appendChild(btn);
    }
  }

  function computeWeekContextLabel(week, day) {
    const todayIso = state.parisNow.isoDate;
    if (day && day.date === todayIso) {
      return "Aujourd'hui";
    }
    if (
      week.iso_year === state.parisNow.isoYear &&
      week.iso_week === state.parisNow.isoWeek
    ) {
      return "Semaine en cours";
    }
    if (week.start_date > todayIso) {
      const diffDays = Math.round(
        (parseIsoDateUtc(week.start_date) - parseIsoDateUtc(todayIso)) / 86400000
      );
      if (diffDays <= 7) return "Semaine prochaine";
      return `Semaine ${week.iso_week}`;
    }
    if (week.end_date < todayIso) {
      return `Semaine ${week.iso_week} · archive récente`;
    }
    return "";
  }

  function renderServiceSwitch(week) {
    const bothServices = week.has_midi && week.has_soir;
    els.serviceSwitch.hidden = !bothServices;
    if (!bothServices) return;

    const isMidi = state.selectedService === "midi";
    els.btnServiceMidi.classList.toggle("is-active", isMidi);
    els.btnServiceMidi.setAttribute("aria-selected", String(isMidi));
    els.btnServiceSoir.classList.toggle("is-active", !isMidi);
    els.btnServiceSoir.setAttribute("aria-selected", String(!isMidi));
  }

  function renderMenuCard(week, day) {
    els.menuCard.innerHTML = "";

    if (!day) {
      els.menuCard.appendChild(
        createEl("div", "empty-state", "Aucun plat structuré pour cette semaine. Consultez la fiche originale HD.")
      );
      return;
    }

    const serviceData = day[state.selectedService] || {
      entrees: [],
      plats: [],
      desserts: [],
    };

    const courses = [
      { key: "entrees", label: "Entrées", isMain: false },
      { key: "plats", label: "Plats & accompagnements", isMain: true },
      { key: "desserts", label: "Dessert", isMain: false },
    ];

    const totalDishes = courses.reduce(
      (acc, c) => acc + ((serviceData[c.key] || []).length),
      0
    );

    if (totalDishes === 0) {
      els.menuCard.appendChild(
        createEl(
          "div",
          "empty-state",
          `Aucun plat indiqué pour le service du ${state.selectedService}.`
        )
      );
      return;
    }

    for (const course of courses) {
      const items = serviceData[course.key] || [];
      const block = createEl(
        "section",
        `course-block${course.isMain ? " course-block--main" : ""}`
      );
      block.appendChild(createEl("h3", "course-label", course.label));

      if (!items.length) {
        block.appendChild(createEl("p", "empty-course", "Non précisé"));
      } else {
        const ul = createEl("ul", "dish-list");
        for (const item of items) {
          const li = createEl("li", "dish-item");
          li.appendChild(createEl("span", "dish-text", item));
          const badge = detectDietaryBadge(item);
          if (badge) {
            li.appendChild(createEl("span", "diet-tag", badge));
          }
          ul.appendChild(li);
        }
        block.appendChild(ul);
      }

      els.menuCard.appendChild(block);
    }

    // Optional cafeteria section if present in this week's document
    if (week.cafeteria && week.cafeteria.length) {
      els.cafeteriaCard.hidden = false;
      els.cafeteriaCard.innerHTML = "";
      els.cafeteriaCard.appendChild(createEl("h3", "course-label", "Cafétéria"));
      const ul = createEl("ul", "dish-list");
      for (const item of week.cafeteria) {
        const li = createEl("li", "dish-item");
        li.appendChild(createEl("span", "dish-text", item));
        ul.appendChild(li);
      }
      els.cafeteriaCard.appendChild(ul);
    } else {
      els.cafeteriaCard.hidden = true;
    }
  }

  function renderOriginalView(week) {
    els.sheetTitle.textContent = `Semaine ${week.iso_week}`;
    els.sheetSubtitle.textContent = week.modified
      ? `${week.date_range} · Menu modifié`
      : week.date_range;

    els.sheetPages.innerHTML = "";
    const pages = week.pages || [];

    if (!pages.length) {
      els.btnOpenZoom.hidden = true;
      const box = createEl("div", "menu-card");
      box.appendChild(
        createEl(
          "div",
          "empty-state",
          "Aperçu image non disponible pour ce format. Utilisez le lien « Fichier original » en bas de page."
        )
      );
      els.sheetPages.appendChild(box);
      return;
    }

    els.btnOpenZoom.hidden = false;
    pages.forEach((src, index) => {
      const frameBtn = createEl("button", "sheet-frame");
      frameBtn.type = "button";
      frameBtn.setAttribute(
        "aria-label",
        `Agrandir la fiche originale de la semaine ${week.iso_week} (page ${index + 1})`
      );

      const img = document.createElement("img");
      img.src = `./${src}`;
      img.alt = `Fiche originale du menu semaine ${week.iso_week} — page ${index + 1}`;
      img.loading = "lazy";
      img.decoding = "async";

      frameBtn.appendChild(img);
      frameBtn.addEventListener("click", () => openZoomModal(`./${src}`));
      els.sheetPages.appendChild(frameBtn);
    });
  }

  function createQuickLink(label, href, isFullWidth = false) {
    const a = createEl("a", `quick-link${isFullWidth ? " quick-link--full" : ""}`);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";

    a.appendChild(createEl("span", "", label));

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "quick-link-arrow");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.innerHTML = '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>';
    a.appendChild(svg);

    return a;
  }

  function renderFooter(week) {
    const { school, allergens, updated_at_display } = state.data;
    els.quickLinks.innerHTML = "";

    if (allergens && allergens.midi && allergens.midi.url) {
      els.quickLinks.appendChild(createQuickLink("Allergènes Midi", allergens.midi.url));
    }
    if (allergens && allergens.soir && allergens.soir.url) {
      els.quickLinks.appendChild(createQuickLink("Allergènes Soir", allergens.soir.url));
    }
    if (week) {
      const origHref = week.original_asset ? `./${week.original_asset}` : week.source_url;
      if (origHref) {
        els.quickLinks.appendChild(
          createQuickLink(`Fichier original S${week.iso_week}`, origHref)
        );
      }
    }
    if (school && school.reservation_url) {
      els.quickLinks.appendChild(
        createQuickLink("Réserver / Recharger", school.reservation_url)
      );
    }
    if (school && school.source_url) {
      els.quickLinks.appendChild(
        createQuickLink("Page restauration du Lycée Kléber", school.source_url, true)
      );
    }

    if (allergens && allergens.disclaimer) {
      els.allergenDisclaimer.hidden = false;
      els.allergenDisclaimer.textContent = allergens.disclaimer;
    } else {
      els.allergenDisclaimer.hidden = true;
    }

    if (updated_at_display) {
      els.updatedAt.textContent = `Dernière mise à jour : ${updated_at_display} (heure de Paris)`;
    }
  }

  function renderAll() {
    if (!state.data) return;
    const week = getCurrentWeek();
    if (!week) {
      els.menuCard.innerHTML = "";
      els.menuCard.appendChild(
        createEl("div", "empty-state", "Aucun menu disponible actuellement.")
      );
      return;
    }

    const day = getCurrentDay(week);
    renderWeekStrip();

    // Update top view toggle
    const isStructured = state.viewMode === "structured";
    els.btnViewStructured.classList.toggle("is-active", isStructured);
    els.btnViewStructured.setAttribute("aria-selected", String(isStructured));
    els.btnViewOriginal.classList.toggle("is-active", !isStructured);
    els.btnViewOriginal.setAttribute("aria-selected", String(!isStructured));
    els.structuredView.hidden = !isStructured;
    els.originalView.hidden = isStructured;

    if (isStructured) {
      renderDayStrip(week);
      els.selectedDayTitle.textContent = day
        ? `${day.label} ${day.date_short}`
        : week.label;

      const ctxLabel = computeWeekContextLabel(week, day);
      els.weekContextTag.textContent = ctxLabel;
      els.weekContextTag.hidden = !ctxLabel;

      renderServiceSwitch(week);
      renderMenuCard(week, day);

      if (state.data.notices && state.data.notices.length) {
        els.serviceNotice.hidden = false;
        els.serviceNotice.textContent =
          "Rappel : réservation et carte obligatoires (sinon fin de service).";
      } else {
        els.serviceNotice.hidden = true;
      }
    } else {
      renderOriginalView(week);
    }

    renderFooter(week);
  }

  /* ------------------------------------------------------------------------
     State transitions
     ------------------------------------------------------------------------ */

  function selectWeek(weekId) {
    if (state.selectedWeekId === weekId) return;
    state.selectedWeekId = weekId;
    const week = getCurrentWeek();
    if (week) {
      const todayDay = (week.days || []).find(
        (d) => d.date === state.parisNow.isoDate
      );
      const sameWeekday = (week.days || []).find(
        (d) => d.key === state.selectedDayKey
      );
      const nextDay = todayDay || sameWeekday || (week.days && week.days[0]);
      state.selectedDayKey = nextDay ? nextDay.key : null;

      if (week.has_midi && !week.has_soir) state.selectedService = "midi";
      if (!week.has_midi && week.has_soir) state.selectedService = "soir";
    }
    renderAll();
  }

  function selectDay(dayKey) {
    if (state.selectedDayKey === dayKey) return;
    state.selectedDayKey = dayKey;
    renderAll();
  }

  function selectService(service) {
    if (state.selectedService === service) return;
    state.selectedService = service;
    renderAll();
  }

  function setViewMode(mode) {
    if (state.viewMode === mode) return;
    state.viewMode = mode;
    renderAll();
  }

  function shiftDay(delta) {
    const week = getCurrentWeek();
    if (!week || !week.days || week.days.length < 2) return;
    const idx = week.days.findIndex((d) => d.key === state.selectedDayKey);
    if (idx === -1) return;
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < week.days.length) {
      selectDay(week.days[nextIdx].key);
    }
  }

  /* ------------------------------------------------------------------------
     Zoom modal
     ------------------------------------------------------------------------ */

  function applyZoom() {
    els.zoomLevel.textContent = `${state.zoomPercent}%`;
    els.zoomImage.style.width = `${state.zoomPercent}%`;
  }

  function openZoomModal(src) {
    state.zoomImageSrc = src;
    state.zoomPercent = 165;
    els.zoomImage.src = src;
    applyZoom();
    els.zoomModal.hidden = false;
    document.body.style.overflow = "hidden";
    els.zoomViewport.scrollTo({ left: 0, top: 0 });
  }

  function closeZoomModal() {
    els.zoomModal.hidden = true;
    document.body.style.overflow = "";
  }

  /* ------------------------------------------------------------------------
     Events, swipe & offline listeners
     ------------------------------------------------------------------------ */

  function bindEvents() {
    els.btnViewStructured.addEventListener("click", () => setViewMode("structured"));
    els.btnViewOriginal.addEventListener("click", () => setViewMode("original"));
    els.btnServiceMidi.addEventListener("click", () => selectService("midi"));
    els.btnServiceSoir.addEventListener("click", () => selectService("soir"));

    els.btnOpenZoom.addEventListener("click", () => {
      const week = getCurrentWeek();
      if (week && week.pages && week.pages.length) {
        openZoomModal(`./${week.pages[0]}`);
      }
    });

    els.btnZoomIn.addEventListener("click", () => {
      state.zoomPercent = Math.min(280, state.zoomPercent + 30);
      applyZoom();
    });
    els.btnZoomOut.addEventListener("click", () => {
      state.zoomPercent = Math.max(100, state.zoomPercent - 30);
      applyZoom();
    });
    els.btnZoomReset.addEventListener("click", () => {
      state.zoomPercent = 100;
      applyZoom();
      els.zoomViewport.scrollTo({ left: 0, top: 0, behavior: "smooth" });
    });
    els.btnZoomClose.addEventListener("click", closeZoomModal);

    els.zoomImage.addEventListener("click", () => {
      state.zoomPercent = state.zoomPercent <= 110 ? 185 : 100;
      applyZoom();
    });

    document.addEventListener("keydown", (e) => {
      if (!els.zoomModal.hidden) {
        if (e.key === "Escape") closeZoomModal();
        return;
      }
      if (state.viewMode === "structured") {
        if (e.key === "ArrowLeft") shiftDay(-1);
        if (e.key === "ArrowRight") shiftDay(1);
      }
    });

    // Lightweight horizontal swipe on the menu card to jump between days
    let touchStartX = 0;
    let touchStartY = 0;
    els.menuCard.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      },
      { passive: true }
    );
    els.menuCard.addEventListener(
      "touchend",
      (e) => {
        if (e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          shiftDay(dx < 0 ? 1 : -1);
        }
      },
      { passive: true }
    );

    const updateOnlineStatus = () => {
      els.offlineBanner.hidden = navigator.onLine;
    };
    window.addEventListener("online", updateOnlineStatus);
    window.addEventListener("offline", updateOnlineStatus);
    updateOnlineStatus();
  }

  function registerServiceWorker() {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js").catch(() => {
          // Non-blocking if SW cannot be registered in private/non-HTTPS preview
        });
      });
    }
  }

  async function init() {
    const themeParam = new URLSearchParams(window.location.search).get("theme");
    if (themeParam === "dark" || themeParam === "light") {
      document.documentElement.dataset.theme = themeParam;
    }

    bindEvents();
    registerServiceWorker();
    state.parisNow = getParisNow();

    try {
      const response = await fetch(MENU_URL, { cache: "no-cache" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      state.data = data;

      const initial = pickInitialSelection(data.weeks || [], state.parisNow);
      state.selectedWeekId = initial.weekId;
      state.selectedDayKey = initial.dayKey;
      state.selectedService = initial.service;

      renderAll();
    } catch (_err) {
      els.menuCard.innerHTML = "";
      const box = createEl("div", "empty-state");
      box.appendChild(
        createEl("p", "", "Impossible de charger le menu pour le moment.")
      );
      const retry = createEl("button", "zoom-trigger-btn", "Réessayer");
      retry.type = "button";
      retry.addEventListener("click", () => window.location.reload());
      box.appendChild(retry);
      els.menuCard.appendChild(box);
    }
  }

  init();
})();
