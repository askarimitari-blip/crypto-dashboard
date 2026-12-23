let swDbUrl = "";
let swSoundOn = true;
let swDbNotifOn = true;
let lastSwMissedId = "";
let lastSwNotifId = "";
let prevSwDbConnected = null;

self.addEventListener("install", (e) => {
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SET_DB_URL") {
    swDbUrl = e.data.url || "";
    swSoundOn = e.data.sound !== false;
    swDbNotifOn = e.data.db_notif !== false;
    checkDbInBackground();
  }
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

self.addEventListener("push", (e) => {
  const data = e.data ? e.data.json() : {};
  e.waitUntil(wakeAndNotifyClients(data.title || "🚨 هشدار دستیار ترید", data.body || "تغییر جدید ثبت شد", "t5-push-" + Date.now()));
});

self.addEventListener("fetch", (e) => {
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});

setInterval(checkDbInBackground, 15000);
