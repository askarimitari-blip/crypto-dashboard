let swDbUrl = "";
let lastSwMissedId = "";
let lastSwNotifId = "";

self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SET_DB_URL") {
    swDbUrl = e.data.url || "";
  }
});

async function checkDbInBackground() {
  if (!swDbUrl) return;
  try {
    const sep = swDbUrl.includes("?") ? "&" : "?";
    const r = await fetch(swDbUrl + sep + "mask_secrets=1");
    if (!r.ok) return;
    const all = await r.json();
    if (all.last_notif && all.last_notif.id && String(all.last_notif.id) !== lastSwNotifId) {
      const firstRun = !lastSwNotifId;
      lastSwNotifId = String(all.last_notif.id);
      if (!firstRun) {
        await self.registration.showNotification(all.last_notif.title || "نتیجه معامله", {
          body: all.last_notif.body || "",
          vibrate:[400, 180, 400, 180, 650],
          tag: "t5-notif-" + lastSwNotifId,
          renotify: true,
          requireInteraction: true
        });
      }
    }
    const mArr = all.missed_signals ? Object.values(all.missed_signals) : [];
    if (mArr.length > 0) {
      const newest = mArr[mArr.length - 1];
      const nid = String(newest.id || newest.time || "");
      if (nid && nid !== lastSwMissedId && String(newest.outcome || "PENDING").toUpperCase() === "PENDING") {
        const firstM = !lastSwMissedId;
        lastSwMissedId = nid;
        if (!firstM) {
          await self.registration.showNotification("🔔 پیشنهاد معامله: " + newest.symbol + " (" + newest.side + ")", {
            body: "تایم‌فریم: " + (newest.tf_used || "4h") + " | ورود: " + newest.entry + " | SL: " + newest.sl + " | TP: " + newest.tp,
            vibrate:[400, 180, 400, 180, 650],
            tag: "t5-missed-" + nid,
            renotify: true,
            requireInteraction: true
          });
        }
      }
    }
  } catch (err) {}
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
