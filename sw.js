let swDbUrl = "";
let swSoundOn = true;
let swDbNotifOn = true;
let lastSwMissedId = "";
let lastSwNotifId = "";
let prevSwDbConnected = null;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open("t5-pwa-shell-v3").then(cache => cache.addAll(["./", "./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png"]).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== "t5-pwa-shell-v3").map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (e) => {
  if (e.data && e.data.type === "SET_DB_URL") {
    swDbUrl = e.data.url || "";
    swSoundOn = e.data.sound !== false;
    swDbNotifOn = e.data.db_notif !== false;
    checkDbInBackground();
  } else if (e.data && e.data.type === "SCHEDULE_WAKE_TEST") {
    const delayMs = Number(e.data.delay || 10000);
    e.waitUntil(new Promise(resolve => {
      setTimeout(async () => {
        await wakeAndNotifyClients(
          "🚨 تست بیدارسازی دستیار ۵ بازار",
          "✅ گوشی شما با موفقیت از حالت خواب عمیق بیدار شد!",
          "t5-wake-test-" + Date.now()
        );
        resolve();
      }, delayMs);
    }));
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
    icon: "./icon-192.png",
    badge: "./icon-192.png",
    vibrate: new Array(600, 200, 600, 200, 900),
    tag: tagKey,
    renotify: true,
    requireInteraction: true,
    silent: false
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
      if (self.clients.openWindow) return self.clients.openWindow("./index.html?mode=standalone");
    })
  );
});

self.addEventListener("push", (e) => {
  let data = new Object();
  try {
    data = e.data ? e.data.json() : new Object();
  } catch (err) {
    data = { title: "🚨 هشدار دستیار 5 بازار", body: e.data ? e.data.text() : "تغییر جدید ثبت شد" };
  }
  e.waitUntil(wakeAndNotifyClients(data.title || "🚨 هشدار دستیار 5 بازار", data.body || "تغییر جدید ثبت شد", "t5-push-" + Date.now()));
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const isApi = e.request.url.includes("https://google.com") || e.request.url.includes("workers.dev");
  if (isApi) {
    e.respondWith(fetch(new Request(e.request, { cache: "no-store" })));
    return;
  }
  e.respondWith(
    fetch(e.request).then(res => {
      if (res && res.status === 200 && res.type === "basic") {
        const copy = res.clone();
        caches.open("t5-pwa-shell-v3").then(c => c.put(e.request, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(e.request).then(cached => cached || caches.match("./index.html")))
  );
});

setInterval(checkDbInBackground, 15000);
