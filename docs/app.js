(() => {
  "use strict";

  const MENU_URL = "./menu.json";
  const PARIS_TZ = "Europe/Paris";
  const THEME_STORAGE_KEY = "klebermeal_theme";
  const DESKTOP_MQ = window.matchMedia("(min-width: 960px)");

  const state = {
    data: null,
    selectedWeekId: null,
    selectedDayKey: null,
    selectedService: "midi",
    viewMode: "day", // "day" | "week" | "original"
    weekFilter: DESKTOP_MQ.matches ? "both" : "midi", // "midi" | "soir" | "both"
    weekFilterTouched: false,
    zoomPercent: 100,
    parisNow: null,
  };

  const els = {
    offlineBanner: document.getElementById("offline-banner"),
    weekStrip: document.getElementById("week-strip"),
    updatedAtTop: document.getElementById("updated-at-top"),
    btnViewDay: document.getElementById("btn-view-day"),
    btnViewWeek: document.getElementById("btn-view-week"),
    btnViewOriginal: document.getElementById("btn-view-original"),
    btnThemeToggle: document.getElementById("btn-theme-toggle"),
    dayView: document.getElementById("day-view"),
    weekView: document.getElementById("week-view"),
    originalView: document.getElementById("original-view"),
    dayStrip: document.getElementById("day-strip"),
    selectedDayTitle: document.getElementById("selected-day-title"),
    selectedWeekSubtitle: document.getElementById("selected-week-subtitle"),
    weekContextTag: document.getElementById("week-context-tag"),
    serviceSwitch: document.getElementById("service-switch"),
    btnServiceMidi: document.getElementById("btn-service-midi"),
    btnServiceSoir: document.getElementById("btn-service-soir"),
    servicesContainer: document.getElementById("services-container"),
    cafeteriaCard: document.getElementById("cafeteria-card"),
    serviceNotice: document.getElementById("service-notice"),
    sidebarSheetCard: document.getElementById("sidebar-sheet-card"),
    sidebarSheetCaption: document.getElementById("sidebar-sheet-caption"),
    sidebarThumbImg: document.getElementById("sidebar-thumb-img"),
    btnSidebarThumb: document.getElementById("btn-sidebar-thumb"),
    btnSidebarZoom: document.getElementById("btn-sidebar-zoom"),
    sidebarQuickLinks: document.getElementById("sidebar-quick-links"),
    sidebarAllergenDisclaimer: document.getElementById("sidebar-allergen-disclaimer"),
    weekOverviewTitle: document.getElementById("week-overview-title"),
    weekOverviewSubtitle: document.getElementById("week-overview-subtitle"),
    weekServiceFilter: document.getElementById("week-service-filter"),
    weekGrid: document.getElementById("week-grid"),
    sheetTitle: document.getElementById("sheet-title"),
    sheetSubtitle: document.getElementById("sheet-subtitle"),
    sheetPages: document.getElementById("sheet-pages"),
    btnOpenZoom: document.getElementById("btn-open-zoom"),
    appFooter: document.getElementById("app-footer"),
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
     Theme management (defaults to bright crisp light mode, user toggleable)
     ------------------------------------------------------------------------ */

  function applyTheme(theme) {
    const normalized = theme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = normalized;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", normalized === "dark" ? "#111316" : "#FFFFFF");
    }
    if (els.btnThemeToggle) {
      const nextLabel =
        normalized === "dark" ? "Passer en thème clair" : "Passer en thème sombre";
      els.btnThemeToggle.setAttribute("aria-label", nextLabel);
      els.btnThemeToggle.setAttribute("title", nextLabel);
    }
  }

  function initTheme() {
    const queryTheme = new URLSearchParams(window.location.search).get("theme");
    if (queryTheme === "dark" || queryTheme === "light") {
      applyTheme(queryTheme);
      return;
    }
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "dark" || saved === "light") {
        applyTheme(saved);
        return;
      }
    } catch (_err) {
      // Storage unavailable
    }
    applyTheme("light");
  }

  function toggleTheme() {
    const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    const next = current === "dark" ? "light" : "dark";
    applyTheme(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch (_err) {
      // Ignore
    }
  }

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
    const jsDow = utcDate.getUTCDay();
    const weekday = jsDow === 0 ? 7 : jsDow;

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

    if (parisNow.weekday === 7) {
      const nextWeek = weeks.find((w) => w.start_date === parisNow.nextIsoDate);
      if (nextWeek && nextWeek.days.length) {
        chosenWeek = nextWeek;
        chosenDay = nextWeek.days[0];
      }
    }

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

    if (!chosenWeek) {
      chosenWeek = weeks[0];
      const days = chosenWeek.days || [];
      if (parisNow.weekday === 7) {
        chosenDay = days[0] || null;
      } else {
        chosenDay = days.find((d) => d.weekday === parisNow.weekday) || days[0] || null;
      }
    }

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
     Icons & Helpers
     ------------------------------------------------------------------------ */

  const COURSE_ICONS = {
    entrees:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z"/><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12"/></svg>',
    plats:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 18h20"/><path d="M4 18a8 8 0 0 1 16 0"/><path d="M12 10V7"/><path d="M10 7h4"/></svg>',
    desserts:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-8a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8"/><path d="M4 16s.5-1 2-1 2.5 2 4 2 2.5-2 4-2 2.5 2 4 2 2-1 2-1"/><path d="M2 21h20"/><path d="M12 7V4"/><circle cx="12" cy="9" r="1"/></svg>',
  };

  const SERVICE_ICONS = {
    midi:
      '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
    soir:
      '<svg class="icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  };

  function detectDietaryBadge(dishText) {
    if (/\bv[ée]gan(e|s)?\b/i.test(dishText)) return "Végan";
    if (/\bv[ée]g[ée]tarien(ne)?s?\b|\bv[ée]g[ée]\b/i.test(dishText)) return "Végé";
    if (/\bbio\b/i.test(dishText)) return "Bio";
    return null;
  }

  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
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
      return "Dernier menu publié";
    }
    return "";
  }

  /* ------------------------------------------------------------------------
     DOM Rendering
     ------------------------------------------------------------------------ */

  function renderWeekStrip() {
    const weeks = state.data.weeks || [];
    els.weekStrip.innerHTML = "";

    for (const week of weeks) {
      const isSelected = week.id === state.selectedWeekId;
      const btn = createEl("button", `week-pill${isSelected ? " is-active" : ""}`);
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(isSelected));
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

    if (state.data.updated_at_display) {
      els.updatedAtTop.textContent = `Mis à jour le ${state.data.updated_at_display}`;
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
      btn.appendChild(createEl("span", "day-pill-full", day.label));
      btn.appendChild(createEl("span", "day-pill-num", dayNumber));

      btn.addEventListener("click", () => selectDay(day.key));
      els.dayStrip.appendChild(btn);
    }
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

  function buildServiceMenuCard(day, serviceKey, isHighlighted) {
    const card = createEl(
      "article",
      `menu-card${isHighlighted ? " is-current-service" : ""}`
    );
    card.setAttribute("aria-label", `Menu ${serviceKey === "midi" ? "du midi" : "du soir"}`);

    // Service card header (visible on desktop side-by-side layout)
    const header = createEl("div", "service-card-header");
    const badge = createEl("div", `service-badge service-badge--${serviceKey}`);
    const iconBox = createEl("span", "service-badge-icon");
    iconBox.innerHTML = SERVICE_ICONS[serviceKey];
    badge.appendChild(iconBox);
    badge.appendChild(
      createEl("span", "", serviceKey === "midi" ? "Déjeuner · Midi" : "Dîner · Soir")
    );
    header.appendChild(badge);

    if (isHighlighted) {
      header.appendChild(createEl("span", "service-now-pill", "Service du moment"));
    }
    card.appendChild(header);

    const serviceData = day[serviceKey] || {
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
      (acc, c) => acc + (serviceData[c.key] || []).length,
      0
    );

    if (totalDishes === 0) {
      card.appendChild(
        createEl(
          "div",
          "empty-state",
          `Aucun plat indiqué pour le service du ${serviceKey}.`
        )
      );
      return card;
    }

    for (const course of courses) {
      const items = serviceData[course.key] || [];
      const block = createEl(
        "section",
        `course-block${course.isMain ? " course-block--main" : ""}`
      );

      const courseHead = createEl("div", "course-header");
      const chip = createEl("span", `course-chip course-chip--${course.key}`);
      chip.innerHTML = COURSE_ICONS[course.key];
      courseHead.appendChild(chip);
      courseHead.appendChild(createEl("h3", "course-label", course.label));
      block.appendChild(courseHead);

      if (!items.length) {
        block.appendChild(createEl("p", "empty-course", "Non précisé"));
      } else {
        const ul = createEl("ul", "dish-list");
        for (const item of items) {
          const li = createEl("li", "dish-item");
          li.appendChild(createEl("span", "dish-text", item));
          const dietBadge = detectDietaryBadge(item);
          if (dietBadge) {
            li.appendChild(createEl("span", "diet-tag", dietBadge));
          }
          ul.appendChild(li);
        }
        block.appendChild(ul);
      }

      card.appendChild(block);
    }

    return card;
  }

  function renderDayServices(week, day) {
    els.servicesContainer.innerHTML = "";
    const isDesktop = DESKTOP_MQ.matches;
    const bothServices = week.has_midi && week.has_soir;
    els.servicesContainer.classList.toggle("has-both-services", isDesktop && bothServices);

    if (!day) {
      const fallbackCard = createEl("div", "menu-card");
      fallbackCard.appendChild(
        createEl(
          "div",
          "empty-state",
          "Aucun plat structuré pour cette semaine. Consultez la fiche officielle HD."
        )
      );
      els.servicesContainer.appendChild(fallbackCard);
      return;
    }

    if (isDesktop && bothServices) {
      const defaultSvc = state.parisNow.defaultService;
      els.servicesContainer.appendChild(
        buildServiceMenuCard(day, "midi", defaultSvc === "midi")
      );
      els.servicesContainer.appendChild(
        buildServiceMenuCard(day, "soir", defaultSvc === "soir")
      );
    } else {
      els.servicesContainer.appendChild(
        buildServiceMenuCard(day, state.selectedService, false)
      );
    }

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

  function renderDesktopSidebar(week) {
    const pages = week.pages || [];
    if (pages.length) {
      els.sidebarSheetCard.hidden = false;
      els.sidebarSheetCaption.textContent = `Semaine ${week.iso_week} · ${week.date_range}`;
      const src = `./${pages[0]}`;
      if (els.sidebarThumbImg.getAttribute("src") !== src) {
        els.sidebarThumbImg.src = src;
      }
      els.sidebarThumbImg.alt = `Aperçu de la fiche du menu semaine ${week.iso_week}`;
    } else {
      els.sidebarSheetCard.hidden = true;
    }

    populateQuickLinks(els.sidebarQuickLinks, week, true);

    const disclaimer = state.data.allergens && state.data.allergens.disclaimer;
    if (disclaimer) {
      els.sidebarAllergenDisclaimer.hidden = false;
      els.sidebarAllergenDisclaimer.textContent = disclaimer;
    } else {
      els.sidebarAllergenDisclaimer.hidden = true;
    }
  }

  function renderWeekOverview(week) {
    els.weekOverviewTitle.textContent = `Semaine ${week.iso_week}`;
    els.weekOverviewSubtitle.textContent = week.modified
      ? `${week.date_range} · Menu modifié`
      : week.date_range;

    const bothServices = week.has_midi && week.has_soir;
    els.weekServiceFilter.hidden = !bothServices;

    let activeFilter = state.weekFilter;
    if (!bothServices) {
      activeFilter = week.has_midi ? "midi" : "soir";
    }

    els.weekServiceFilter.querySelectorAll("[data-week-filter]").forEach((btn) => {
      const match = btn.dataset.weekFilter === activeFilter;
      btn.classList.toggle("is-active", match);
      btn.setAttribute("aria-selected", String(match));
    });

    els.weekGrid.innerHTML = "";
    const days = week.days || [];
    if (!days.length) {
      const empty = createEl("div", "menu-card");
      empty.appendChild(
        createEl("div", "empty-state", "Aucun plat structuré pour cette semaine.")
      );
      els.weekGrid.appendChild(empty);
      return;
    }

    const servicesToShow =
      activeFilter === "both" ? ["midi", "soir"] : [activeFilter];

    for (const day of days) {
      const isToday = day.date === state.parisNow.isoDate;
      const card = createEl("article", `week-day-card${isToday ? " is-today" : ""}`);

      const head = createEl("div", "week-day-head");
      const dayBtn = createEl("button", "week-day-head-btn");
      dayBtn.type = "button";
      dayBtn.appendChild(createEl("span", "", day.label));
      dayBtn.appendChild(createEl("span", "week-day-date", day.date_short));
      dayBtn.addEventListener("click", () => {
        state.selectedDayKey = day.key;
        setViewMode("day");
      });
      head.appendChild(dayBtn);

      if (isToday) {
        head.appendChild(createEl("span", "context-pill", "Aujourd'hui"));
      }
      card.appendChild(head);

      const servicesWrap = createEl("div", "week-day-services");
      for (const svcKey of servicesToShow) {
        const svcData = day[svcKey] || { entrees: [], plats: [], desserts: [] };
        const section = createEl("div", "week-service-section");

        if (servicesToShow.length > 1) {
          section.appendChild(
            createEl(
              "span",
              `week-service-kicker week-service-kicker--${svcKey}`,
              svcKey === "midi" ? "Midi" : "Soir"
            )
          );
        }

        const courses = [
          { key: "entrees", label: "Entrées", isMain: false },
          { key: "plats", label: "Plats", isMain: true },
          { key: "desserts", label: "Dessert", isMain: false },
        ];

        for (const course of courses) {
          const items = svcData[course.key] || [];
          if (!items.length) continue;
          const row = createEl("div", "week-course-row");
          row.appendChild(createEl("span", "week-course-name", course.label));
          const listWrap = createEl(
            "div",
            `week-course-items${course.isMain ? " week-course-items--main" : ""}`
          );
          listWrap.textContent = items.join(" · ");
          row.appendChild(listWrap);
          section.appendChild(row);
        }

        servicesWrap.appendChild(section);
      }

      card.appendChild(servicesWrap);
      els.weekGrid.appendChild(card);
    }
  }

  function renderOriginalView(week) {
    els.sheetTitle.textContent = `Fiche officielle · Semaine ${week.iso_week}`;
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
          "Aperçu image non disponible pour ce format. Utilisez le lien « Fichier original »."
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

  function createQuickLink(label, href, options = {}) {
    const classes = ["quick-link"];
    if (options.isFullWidth) classes.push("quick-link--full");
    if (options.isAccent) classes.push("quick-link--accent");

    const a = createEl("a", classes.join(" "));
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

  function populateQuickLinks(container, week, isSidebar) {
    const { school, allergens } = state.data;
    container.innerHTML = "";

    if (school && school.reservation_url) {
      container.appendChild(
        createQuickLink("Réserver / Recharger (Alise)", school.reservation_url, {
          isAccent: true,
          isFullWidth: !isSidebar,
        })
      );
    }
    if (allergens && allergens.midi && allergens.midi.url) {
      container.appendChild(createQuickLink("Allergènes Midi", allergens.midi.url));
    }
    if (allergens && allergens.soir && allergens.soir.url) {
      container.appendChild(createQuickLink("Allergènes Soir", allergens.soir.url));
    }
    if (week) {
      const origHref = week.original_asset ? `./${week.original_asset}` : week.source_url;
      if (origHref) {
        container.appendChild(
          createQuickLink(`Fichier original S${week.iso_week}`, origHref)
        );
      }
    }
    if (school && school.source_url) {
      container.appendChild(
        createQuickLink("Site du Lycée Kléber", school.source_url)
      );
    }
  }

  function renderFooter(week) {
    const { allergens, updated_at_display } = state.data;
    populateQuickLinks(els.quickLinks, week, false);

    if (allergens && allergens.disclaimer) {
      els.allergenDisclaimer.hidden = false;
      els.allergenDisclaimer.textContent = allergens.disclaimer;
    } else {
      els.allergenDisclaimer.hidden = true;
    }

    if (updated_at_display) {
      els.updatedAt.textContent = `Dernière mise à jour : ${updated_at_display} (heure de Paris)`;
    }

    els.appFooter.classList.toggle("is-hidden-on-desktop", state.viewMode === "day");
  }

  function renderAll() {
    if (!state.data) return;
    const week = getCurrentWeek();
    if (!week) {
      els.servicesContainer.innerHTML = "";
      const box = createEl("div", "menu-card");
      box.appendChild(
        createEl("div", "empty-state", "Aucun menu disponible actuellement.")
      );
      els.servicesContainer.appendChild(box);
      return;
    }

    const day = getCurrentDay(week);
    renderWeekStrip();

    const modes = [
      { mode: "day", btn: els.btnViewDay, panel: els.dayView },
      { mode: "week", btn: els.btnViewWeek, panel: els.weekView },
      { mode: "original", btn: els.btnViewOriginal, panel: els.originalView },
    ];
    for (const item of modes) {
      const active = state.viewMode === item.mode;
      item.btn.classList.toggle("is-active", active);
      item.btn.setAttribute("aria-selected", String(active));
      item.panel.hidden = !active;
    }

    if (state.viewMode === "day") {
      renderDayStrip(week);
      els.selectedDayTitle.textContent = day
        ? `${day.label} ${day.date_short}`
        : week.label;
      els.selectedWeekSubtitle.textContent = `Semaine ${week.iso_week} · ${week.date_range}`;

      const ctxLabel = computeWeekContextLabel(week, day);
      els.weekContextTag.textContent = ctxLabel;
      els.weekContextTag.hidden = !ctxLabel;

      renderServiceSwitch(week);
      renderDayServices(week, day);
      renderDesktopSidebar(week);

      if (state.data.notices && state.data.notices.length) {
        els.serviceNotice.hidden = false;
        els.serviceNotice.textContent =
          "Rappel : réservation et carte obligatoires au restaurant scolaire (sinon fin de service).";
      } else {
        els.serviceNotice.hidden = true;
      }
    } else if (state.viewMode === "week") {
      renderWeekOverview(week);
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
    state.zoomPercent = DESKTOP_MQ.matches ? 100 : 165;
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
    els.btnViewDay.addEventListener("click", () => setViewMode("day"));
    els.btnViewWeek.addEventListener("click", () => setViewMode("week"));
    els.btnViewOriginal.addEventListener("click", () => setViewMode("original"));
    els.btnThemeToggle.addEventListener("click", toggleTheme);

    els.btnServiceMidi.addEventListener("click", () => selectService("midi"));
    els.btnServiceSoir.addEventListener("click", () => selectService("soir"));

    els.weekServiceFilter.querySelectorAll("[data-week-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.weekFilter = btn.dataset.weekFilter;
        state.weekFilterTouched = true;
        renderAll();
      });
    });

    const openActiveSheetZoom = () => {
      const week = getCurrentWeek();
      if (week && week.pages && week.pages.length) {
        openZoomModal(`./${week.pages[0]}`);
      }
    };
    els.btnOpenZoom.addEventListener("click", openActiveSheetZoom);
    els.btnSidebarThumb.addEventListener("click", openActiveSheetZoom);
    els.btnSidebarZoom.addEventListener("click", openActiveSheetZoom);

    els.btnZoomIn.addEventListener("click", () => {
      state.zoomPercent = Math.min(260, state.zoomPercent + 30);
      applyZoom();
    });
    els.btnZoomOut.addEventListener("click", () => {
      state.zoomPercent = Math.max(80, state.zoomPercent - 30);
      applyZoom();
    });
    els.btnZoomReset.addEventListener("click", () => {
      state.zoomPercent = 100;
      applyZoom();
      els.zoomViewport.scrollTo({ left: 0, top: 0, behavior: "smooth" });
    });
    els.btnZoomClose.addEventListener("click", closeZoomModal);

    els.zoomImage.addEventListener("click", () => {
      state.zoomPercent = state.zoomPercent <= 110 ? 175 : 100;
      applyZoom();
    });

    document.addEventListener("keydown", (e) => {
      if (!els.zoomModal.hidden) {
        if (e.key === "Escape") closeZoomModal();
        return;
      }
      if (state.viewMode === "day") {
        if (e.key === "ArrowLeft") shiftDay(-1);
        if (e.key === "ArrowRight") shiftDay(1);
      }
    });

    let touchStartX = 0;
    let touchStartY = 0;
    els.servicesContainer.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      },
      { passive: true }
    );
    els.servicesContainer.addEventListener(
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

    DESKTOP_MQ.addEventListener("change", (ev) => {
      if (!state.weekFilterTouched) {
        state.weekFilter = ev.matches ? "both" : state.selectedService;
      }
      renderAll();
    });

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
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      });
    }
  }

  async function init() {
    initTheme();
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
      state.weekFilter = DESKTOP_MQ.matches ? "both" : initial.service;

      renderAll();
    } catch (_err) {
      els.servicesContainer.innerHTML = "";
      const box = createEl("div", "menu-card");
      const inner = createEl("div", "empty-state");
      inner.appendChild(
        createEl("p", "", "Impossible de charger le menu pour le moment.")
      );
      const retry = createEl("button", "primary-pill-btn", "Réessayer");
      retry.type = "button";
      retry.addEventListener("click", () => window.location.reload());
      inner.appendChild(retry);
      box.appendChild(inner);
      els.servicesContainer.appendChild(box);
    }
  }

  init();
})();
