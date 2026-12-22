let swDbUrl = "";
let swSoundOn = true;
let swDbNotifOn = true;
let lastSwMissedId = "";
let lastSwNotifId = "";
let prevSwDbConnected = null;
const SW_CFG_CACHE = "t5-sw-cfg-v1";

async function saveSwConfig(cfg) {
  try {
    const c = await caches.open(SW_CFG_CACHE);
    await c.put("/sw-cfg", new Response(JSON.stringify(cfg)));
  } catch (e) {}
}

async function loadSwConfig() {
  try {
    const c = await caches.open(SW_CFG_CACHE);
    const r = await c.match("/sw-cfg");
    if (r) {
      const cfg = await r.json();
      if (cfg.url) swDbUrl = cfg.url;
      if (cfg.sound !== undefined) swSoundOn = Boolean(cfg.sound);
      if (cfg.db_notif !== undefined) swDbNotifOn = Boolean(cfg.db_notif);
      if (cfg.lastMissedId) lastSwMissedId = String(cfg.lastMissedId);
      if (cfg.lastNotifId) lastSwNotifId = String(cfg.lastNotifId);
    }
  } catch (e) {}
}

self.addEventListener("install", (e) => {
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== SW_CFG_CACHE).map(k => caches.delete(k))))
      .then(() => loadSwConfig())
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (!e.data) return;
  if (e.data.type === "SET_DB_URL") {
    swDbUrl = e.data.url || "";
    swSoundOn = e.data.sound !== false;
    swDbNotifOn = e.data.db_notif !== false;
    saveSwConfig({ url: swDbUrl, sound: swSoundOn, db_notif: swDbNotifOn, lastMissedId: lastSwMissedId, lastNotifId: lastSwNotifId });
    checkDbInBackground();
  } else if (e.data.type === "PING_KEEP_ALIVE") {
    checkDbInBackground();
  }
});

self.addEventListener("push", (e) => {
  let payload = {};
  try { payload = e.data ? e.data.json() : {}; } catch (err) {
    try { payload = { body: e.data ? e.data.text() : "" }; } catch (e2) {}
  }
  const title = payload.title || "🚨 هشدار فوری دستیار ترید ۵ بازاری";
  const body = payload.body || "تغییر جدید در پوزیشن‌ها یا پیشنهاد معامله ثبت شد.";
  e.waitUntil(
    loadSwConfig().then(async () => {
      await wakeAndNotifyClients(title, body, "t5-push-" + Date.now());
      await checkDbInBackground();
    })
  );
});

async function wakeAndNotifyClients(title, body, tagKey) {
  const allClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  allClients.forEach(client => {
    try {
      client.postMessage({ type: "WAKE_AND_PLAY_ALARM", title, body });
    } catch (err) {}
  });

  await self.registration.showNotification(title, {
    body: body,
    vibrate: new Array(500, 180, 500, 180, 800),
    tag: tagKey,
    renotify: true,
    requireInteraction: true,
    silent: !swSoundOn
  });
}

async function checkDbInBackground() {
  if (!swDbUrl) await loadSwConfig();
  if (!swDbUrl) return;
  try {
    const sep = swDbUrl.includes("?") ? "&" : "?";
    const r = await fetch(swDbUrl + sep + "mask_secrets=1");
    if (!r.ok) {
      if (prevSwDbConnected === true && swDbNotifOn) {
        prevSwDbConnected = false;
        await wakeAndNotifyClients(
          "⚠️ قطع ارتباط با دیتابیس",
          "ارتباط با دیتابیس اختصاصی قطع شد؛ لطفاً اتصال اینترنت را بررسی کنید.",
          "t5-db-conn-status"
        );
      }
      return;
    }

    if (prevSwDbConnected === false && swDbNotifOn) {
      await wakeAndNotifyClients(
        "✅ اتصال دیتابیس مجدداً برقرار شد",
        "ارتباط با دیتابیس اختصاصی برقرار شد و پایش بازارها ادامه دارد.",
        "t5-db-conn-status"
      );
    }
    prevSwDbConnected = true;

    const all = await r.json();
    if (all.last_notif && all.last_notif.id && String(all.last_notif.id) !== lastSwNotifId) {
      const firstRun = !lastSwNotifId;
      lastSwNotifId = String(all.last_notif.id);
      saveSwConfig({ url: swDbUrl, sound: swSoundOn, db_notif: swDbNotifOn, lastMissedId: lastSwMissedId, lastNotifId: lastSwNotifId });
      if (!firstRun) {
        await wakeAndNotifyClients(
          all.last_notif.title || "نتیجه معامله",
          all.last_notif.body || "",
          "t5-notif-" + lastSwNotifId
        );
      }
    }

    const mArr = all.missed_signals ? Object.values(all.missed_signals) : new Array();
    if (mArr.length > 0) {
      const newest = mArr[mArr.length - 1];
      const nid = String(newest.id || newest.time || "");
      if (nid && nid !== lastSwMissedId && String(newest.outcome || "PENDING").toUpperCase() === "PENDING") {
        const firstM = !lastSwMissedId;
        lastSwMissedId = nid;
        if (!firstM) {
          await wakeAndNotifyClients(
            "🔔 پیشنهاد معامله جدید: " + newest.symbol + " (" + newest.side + ")",
            "تایم‌فریم: " + (newest.tf_used || "4h") + " | ورود: " + newest.entry + " | SL: " + newest.sl + " | TP: " + newest.tp,
            "t5-missed-" + nid
          );
        }
      } else if (nid && !lastSwMissedId) {
        lastSwMissedId = nid;
      }
    }
  } catch (err) {
    if (prevSwDbConnected === true && swDbNotifOn) {
      prevSwDbConnected = false;
      try {
        await wakeAndNotifyClients(
          "⚠️ قطع ارتباط با دیتابیس",
          "ارتباط با دیتابیس اختصاصی قطع شد؛ لطفاً اتصال اینترنت را بررسی کنید.",
          "t5-db-conn-status"
        );
      } catch (e2) {}
    }
  }
}

self.addEventListener("periodicsync", (e) => {
  if (e.tag === "trade-5m-bg-check") {
    e.waitUntil(checkDbInBackground());
  }
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow("./");
    })
  );
});

setInterval(checkDbInBackground, 15000);
