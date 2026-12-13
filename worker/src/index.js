/**
 * KléberMeal Push Worker — Cloudflare Workers (plan gratuit)
 *
 * - Endpoints HTTP (CORS activé pour GitHub Pages) :
 *     GET  /vapid-public-key -> retourne la clé publique VAPID
 *     POST /subscribe        -> enregistre l'abonnement Push + horaires personnalisés
 *     POST /unsubscribe      -> supprime l'abonnement Push
 *     POST /test             -> envoie immédiatement une notification Push de test
 *
 * - Cron Trigger (* * * * *) :
 *     Vérifie l'heure courante en Europe/Paris (HH:MM, gestion auto été/hiver).
 *     Lit uniquement la clé KV "slot:HH:MM" (0 appel KV.list -> < 1,5 % du quota gratuit).
 *     Si des abonnés sont prévus à cette minute précise, charge menu.json et envoie
 *     le menu du jour (Midi+Soir, Midi seul ou Soir seul selon le choix de chacun).
 */

import { sendWebPush } from "./webpush.js";

const PARIS_TZ = "Europe/Paris";
const DEFAULT_MENU_URL = "https://prudhonnathan-dev.github.io/KleberMeal/menu.json";
const DEFAULT_APP_URL = "https://prudhonnathan-dev.github.io/KleberMeal/";
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function corsHeaders(env, request) {
  const allowed = env.ALLOWED_ORIGIN || "*";
  const reqOrigin = request?.headers?.get("Origin") || "";
  const origin =
    allowed === "*" ? "*" : allowed.split(",").map((s) => s.trim()).includes(reqOrigin) ? reqOrigin : allowed.split(",")[0].trim();
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}

function jsonResponse(data, status, env, request) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(env, request),
    },
  });
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function getParisNowParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: PARIS_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = map.hour === "24" ? "00" : map.hour;
  const minute = map.minute;
  const utc = new Date(Date.UTC(year, month - 1, day));
  const jsDow = utc.getUTCDay();
  const weekday = jsDow === 0 ? 7 : jsDow; // 1=Lun .. 7=Dim
  const isoDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { isoDate, weekday, hhmm: `${hour}:${minute}` };
}

function normalizeSchedule(raw = {}) {
  const mode = raw.mode === "split" ? "split" : "single";
  const singleTime = TIME_RE.test(raw.singleTime || "") ? raw.singleTime : "07:25";
  const midiTime = TIME_RE.test(raw.midiTime || "") ? raw.midiTime : "07:25";
  const soirTime = TIME_RE.test(raw.soirTime || "") ? raw.soirTime : "17:00";
  const rawDays = Array.isArray(raw.days) ? raw.days.map(Number).filter((d) => d >= 1 && d <= 6) : [1, 2, 3, 4, 5];
  const days = rawDays.length ? [...new Set(rawDays)].sort((a, b) => a - b) : [1, 2, 3, 4, 5];

  const slots = [];
  if (mode === "single") {
    slots.push({ time: singleTime, scope: "both" });
  } else {
    if (raw.enableMidi !== false) slots.push({ time: midiTime, scope: "midi" });
    if (raw.enableSoir !== false) slots.push({ time: soirTime, scope: "soir" });
  }
  return {
    mode,
    singleTime,
    midiTime,
    soirTime,
    enableMidi: raw.enableMidi !== false,
    enableSoir: raw.enableSoir !== false,
    days,
    slots,
  };
}

async function updateSlotIndex(kv, slotTime, subId, shouldInclude) {
  const key = `slot:${slotTime}`;
  const current = (await kv.get(key, "json")) || [];
  const set = new Set(Array.isArray(current) ? current : []);
  const had = set.has(subId);
  if (shouldInclude) {
    set.add(subId);
  } else {
    set.delete(subId);
  }
  if (set.size === 0) {
    if (had) await kv.delete(key);
  } else if (shouldInclude !== had) {
    await kv.put(key, JSON.stringify([...set]));
  }
}

async function removeSubscription(kv, subId) {
  const existing = await kv.get(`sub:${subId}`, "json");
  if (existing && existing.schedule && Array.isArray(existing.schedule.slots)) {
    const times = new Set(existing.schedule.slots.map((s) => s.time));
    for (const t of times) {
      await updateSlotIndex(kv, t, subId, false);
    }
  }
  await kv.delete(`sub:${subId}`);
}

function summarizeServiceLine(serviceObj) {
  if (!serviceObj) return "";
  const parts = [];
  if (serviceObj.plats?.length) parts.push(serviceObj.plats.join(", "));
  else if (serviceObj.entrees?.length) parts.push(serviceObj.entrees.join(", "));
  if (serviceObj.desserts?.length) parts.push(serviceObj.desserts.join(", "));
  return parts.join(" · ");
}

function formatNotificationForDay(day, scope, appUrl) {
  const midiText = summarizeServiceLine(day.midi);
  const soirText = summarizeServiceLine(day.soir);
  const baseUrl = appUrl.endsWith("/") ? appUrl : `${appUrl}/`;

  if (scope === "midi") {
    if (!midiText) return null;
    const lines = [];
    if (day.midi?.entrees?.length) lines.push(`Entrée : ${day.midi.entrees.join(", ")}`);
    if (day.midi?.plats?.length) lines.push(`Plat : ${day.midi.plats.join(", ")}`);
    if (day.midi?.desserts?.length) lines.push(`Dessert : ${day.midi.desserts.join(", ")}`);
    return {
      title: `KléberMeal · Midi (${day.label} ${day.date_short})`,
      body: lines.join("\n"),
      tag: `klebermeal-${day.date}-midi`,
      url: `${baseUrl}?service=midi`,
    };
  }

  if (scope === "soir") {
    if (!soirText) return null;
    const lines = [];
    if (day.soir?.entrees?.length) lines.push(`Entrée : ${day.soir.entrees.join(", ")}`);
    if (day.soir?.plats?.length) lines.push(`Plat : ${day.soir.plats.join(", ")}`);
    if (day.soir?.desserts?.length) lines.push(`Dessert : ${day.soir.desserts.join(", ")}`);
    return {
      title: `KléberMeal · Soir (${day.label} ${day.date_short})`,
      body: lines.join("\n"),
      tag: `klebermeal-${day.date}-soir`,
      url: `${baseUrl}?service=soir`,
    };
  }

  // Combined "both" notification
  const lines = [];
  if (midiText) lines.push(`Midi : ${midiText}`);
  if (soirText) lines.push(`Soir : ${soirText}`);
  if (!lines.length) return null;

  return {
    title: `KléberMeal · ${day.label} ${day.date_short}`,
    body: lines.join("\n"),
    tag: `klebermeal-${day.date}-both`,
    url: baseUrl,
  };
}

function findDayInMenu(menuData, isoDate, fallbackLatest = false) {
  const weeks = menuData?.weeks || [];
  for (const w of weeks) {
    for (const d of w.days || []) {
      if (d.date === isoDate) return d;
    }
  }
  if (fallbackLatest && weeks.length && weeks[0].days?.length) {
    return weeks[0].days[0];
  }
  return null;
}

async function fetchMenuJson(env) {
  const menuUrl = env.MENU_URL || DEFAULT_MENU_URL;
  const resp = await fetch(menuUrl, { cf: { cacheTtl: 60 } });
  if (!resp.ok) throw new Error(`Unable to fetch menu.json (${resp.status})`);
  return resp.json();
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && (path === "/" || path === "/health")) {
      return jsonResponse({ ok: true, service: "klebermeal-push" }, 200, env, request);
    }

    if (request.method === "GET" && path === "/vapid-public-key") {
      if (!env.VAPID_PUBLIC_KEY) {
        return jsonResponse({ error: "VAPID_PUBLIC_KEY non configurée" }, 500, env, request);
      }
      return jsonResponse({ publicKey: env.VAPID_PUBLIC_KEY }, 200, env, request);
    }

    if (request.method === "POST" && path === "/subscribe") {
      try {
        const body = await request.json();
        const subscription = body?.subscription;
        if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
          return jsonResponse({ error: "Abonnement Push invalide." }, 400, env, request);
        }

        const schedule = normalizeSchedule(body.schedule);
        const subId = await sha256Hex(subscription.endpoint);

        // Clean up any previously registered time slots for this subscription
        const existing = await env.SUBSCRIPTIONS.get(`sub:${subId}`, "json");
        const oldTimes = new Set(existing?.schedule?.slots?.map((s) => s.time) || []);
        const newTimes = new Set(schedule.slots.map((s) => s.time));

        for (const t of oldTimes) {
          if (!newTimes.has(t)) {
            await updateSlotIndex(env.SUBSCRIPTIONS, t, subId, false);
          }
        }
        for (const t of newTimes) {
          await updateSlotIndex(env.SUBSCRIPTIONS, t, subId, true);
        }

        await env.SUBSCRIPTIONS.put(
          `sub:${subId}`,
          JSON.stringify({
            id: subId,
            subscription,
            schedule,
            lastSent: existing?.lastSent || {},
            updatedAt: new Date().toISOString(),
          })
        );

        return jsonResponse({ ok: true, id: subId, schedule }, 200, env, request);
      } catch (err) {
        return jsonResponse({ error: String(err.message || err) }, 500, env, request);
      }
    }

    if (request.method === "POST" && path === "/unsubscribe") {
      try {
        const body = await request.json();
        const endpoint = body?.endpoint || body?.subscription?.endpoint;
        if (!endpoint) {
          return jsonResponse({ error: "Endpoint manquant." }, 400, env, request);
        }
        const subId = await sha256Hex(endpoint);
        await removeSubscription(env.SUBSCRIPTIONS, subId);
        return jsonResponse({ ok: true }, 200, env, request);
      } catch (err) {
        return jsonResponse({ error: String(err.message || err) }, 500, env, request);
      }
    }

    if (request.method === "POST" && path === "/test") {
      try {
        const body = await request.json();
        const subscription = body?.subscription;
        if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
          return jsonResponse({ error: "Abonnement Push invalide." }, 400, env, request);
        }
        const scope = ["midi", "soir", "both"].includes(body?.scope) ? body.scope : "both";
        const paris = getParisNowParts();
        const menuData = await fetchMenuJson(env);
        const day = findDayInMenu(menuData, paris.isoDate, true);
        const appUrl = env.APP_URL || DEFAULT_APP_URL;

        const payload = day
          ? formatNotificationForDay(day, scope, appUrl)
          : {
              title: "KléberMeal · Notification active",
              body: "Les rappels quotidiens du menu du Lycée Kléber sont bien configurés.",
              tag: "klebermeal-test",
              url: appUrl,
            };

        const res = await sendWebPush({
          subscription,
          payload,
          vapidPublicKey: env.VAPID_PUBLIC_KEY,
          vapidPrivateKey: env.VAPID_PRIVATE_KEY,
          subject: env.VAPID_SUBJECT || "mailto:klebermeal@example.com",
          urgency: "high",
        });

        if (res.expired) {
          const subId = await sha256Hex(subscription.endpoint);
          await removeSubscription(env.SUBSCRIPTIONS, subId);
        }
        return jsonResponse({ ok: res.ok, status: res.status }, res.ok ? 200 : 502, env, request);
      } catch (err) {
        return jsonResponse({ error: String(err.message || err) }, 500, env, request);
      }
    }

    return jsonResponse({ error: "Route introuvable" }, 404, env, request);
  },

  async scheduled(_event, env) {
    const paris = getParisNowParts();
    // Skip Sunday (no canteen service)
    if (paris.weekday === 7) return;

    const slotKey = `slot:${paris.hhmm}`;
    const subIds = await env.SUBSCRIPTIONS.get(slotKey, "json");
    if (!Array.isArray(subIds) || subIds.length === 0) {
      return;
    }

    let menuData;
    try {
      menuData = await fetchMenuJson(env);
    } catch (err) {
      console.error("Failed to fetch menu.json during scheduled run:", err);
      return;
    }

    const todayDay = findDayInMenu(menuData, paris.isoDate, false);
    if (!todayDay) {
      // School holiday or menu not published for today
      return;
    }

    const appUrl = env.APP_URL || DEFAULT_APP_URL;

    for (const subId of subIds) {
      const record = await env.SUBSCRIPTIONS.get(`sub:${subId}`, "json");
      if (!record || !record.subscription || !record.schedule) continue;

      if (!record.schedule.days.includes(paris.weekday)) continue;

      const matchingSlots = (record.schedule.slots || []).filter(
        (s) => s.time === paris.hhmm
      );
      if (!matchingSlots.length) continue;

      const lastSent = record.lastSent || {};
      let modifiedRecord = false;

      for (const slot of matchingSlots) {
        const sentKey = `${slot.time}:${slot.scope}`;
        if (lastSent[sentKey] === paris.isoDate) continue;

        const payload = formatNotificationForDay(todayDay, slot.scope, appUrl);
        if (!payload) continue;

        try {
          const res = await sendWebPush({
            subscription: record.subscription,
            payload,
            vapidPublicKey: env.VAPID_PUBLIC_KEY,
            vapidPrivateKey: env.VAPID_PRIVATE_KEY,
            subject: env.VAPID_SUBJECT || "mailto:klebermeal@example.com",
          });

          if (res.expired) {
            await removeSubscription(env.SUBSCRIPTIONS, subId);
            modifiedRecord = false;
            break;
          }
          if (res.ok) {
            lastSent[sentKey] = paris.isoDate;
            modifiedRecord = true;
          }
        } catch (err) {
          console.error(`Web Push failed for ${subId}:`, err);
        }
      }

      if (modifiedRecord) {
        record.lastSent = lastSent;
        await env.SUBSCRIPTIONS.put(`sub:${subId}`, JSON.stringify(record));
      }
    }
  },
};
