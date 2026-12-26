function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : new Object();

    // ۱. تست اتصال تلگرام از سرور گوگل (بدون نیاز به VPN در ایران)
    if (params.action === "test_telegram") {
      const cleanToken = String(params.tg_token || "").replace(/[^a-zA-Z0-9:_-]/g, "");
      const cleanChatId = String(params.tg_chat_id || "").replace(/[^0-9-]/g, "");
      const tgUrl = ["https://", "api.", "telegram.org/bot", cleanToken, "/sendMessage"].join("");
      const res = UrlFetchApp.fetch(tgUrl, {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify({
          chat_id: cleanChatId,
          text: "✅ اتصال مستقل ربات به تلگرام از طریق پل ابری گوگل (بدون فیلترشکن) با موفقیت تایید شد!"
        }),
        muteHttpExceptions: true
      });
      return ContentService.createTextOutput(res.getContentText()).setMimeType(ContentService.MimeType.JSON);
    }

    // ۲. دریافت کندل‌های زنده ۵ بازار برای نمودار گرافیکی بدون فیلترشکن (پشتیبانی از بسته‌های ۲۵۰ تایی 1-2 و 2-2)
    if (params.chart_asset && params.chart_tf) {
      const chunkMode = String(params.chunk || "all");
      const chartData = fetchChartFromGoogle(String(params.chart_asset), String(params.chart_tf), chunkMode);
      const cnt = (chartData && Array.isArray(chartData.closes)) ? chartData.closes.length : 0;
      const dbg = (chartData && chartData.debug_info) ? chartData.debug_info : (cnt > 0 ? "OK" : "EMPTY_RESPONSE");
      return ContentService.createTextOutput(JSON.stringify({ ok: cnt > 0, count: cnt, chunk: chunkMode, debug_info: dbg, chart_data: chartData })).setMimeType(ContentService.MimeType.JSON);
    }

    // ۳.۵ بررسی قوانین صرافی با متد GET (بدون خطای CORS)
    if (params.action === "check_exchange_rules") {
      const comp = checkExchangeComplianceAndNews(params.exchange);
      return ContentService.createTextOutput(JSON.stringify({ ok: true, compliance: comp })).setMimeType(ContentService.MimeType.JSON);
    }

    // ۳. دریافت زنده شاخص ترس (VIX) و اخبار ترجمه‌شده و تفکیک‌شده ۵ بازار
    if (params.action === "fetch_news_shield") {
      const shieldData = fetchLiveNewsShieldFromGoogle();
      return ContentService.createTextOutput(JSON.stringify({ ok: true, news_shield: shieldData })).setMimeType(ContentService.MimeType.JSON);
    }

    // ۴. خواندن وضعیت دیتابیس (با ماسک کردن کلیدهای محرمانه صرافی برای امنیت)
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName("State");
    if (!sh) {
      sh = ss.insertSheet("State");
      sh.getRange("A1").setValue("{}");
    }
    let raw = readStateJson(sh);
    try {
      const checkObj = JSON.parse(raw);
      if (!checkObj.live_market || !Number(checkObj.live_market.current_price)) {
        const yHost = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/"].join("");
        const p2 = Math.floor(Date.now() / 1000);
        const p1 = p2 - (5 * 86400);
        const qReqs = [
          { url: yHost + "BTC-USD?period1=" + p1 + "&period2=" + p2 + "&interval=1d", headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true },
          { url: yHost + "GC=F?period1=" + p1 + "&period2=" + p2 + "&interval=1d", headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true },
          { url: yHost + "%5EGSPC?period1=" + p1 + "&period2=" + p2 + "&interval=1d", headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true },
          { url: yHost + "JPY=X?period1=" + p1 + "&period2=" + p2 + "&interval=1d", headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true },
          { url: yHost + "CL=F?period1=" + p1 + "&period2=" + p2 + "&interval=1d", headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true }
        ];
        const qRes = UrlFetchApp.fetchAll(qReqs);
        const getP = (r) => {
          try {
            if (!r || r.getResponseCode() !== 200) return 0;
            const j = JSON.parse(r.getContentText());
            const r0 = j && j.chart && j.chart.result && j.chart.result[0];
            if (r0 && r0.meta && r0.meta.regularMarketPrice) return Number(r0.meta.regularMarketPrice);
            const cls = (r0 && r0.indicators && r0.indicators.quote && r0.indicators.quote[0] && r0.indicators.quote[0].close) || new Array();
            const v = cls.filter(x => x !== null && x !== undefined);
            return v.length > 0 ? Number(v[v.length - 1]) : 0;
          } catch (e) { return 0; }
        };
        const pBtc = getP(qRes[0]), pGold = getP(qRes[1]), pSp = getP(qRes[2]), pJpy = getP(qRes[3]), pOil = getP(qRes[4]);
        if (pBtc > 0 || pGold > 0) {
          checkObj.live_market = Object.assign(checkObj.live_market || new Object(), {
            current_price: pBtc,
            gold_price: pGold,
            sp500_price: pSp,
            usdjpy_price: pJpy,
            oil_price: pOil,
            wallet_balance: Number(checkObj.paper_balance !== undefined ? checkObj.paper_balance : 100),
            vault_balance: Number(checkObj.vault_balance || 0)
          });
          raw = JSON.stringify(checkObj);
          writeStateJson(sh, raw);
        }
      }
    } catch (eBootstrap) {}
    if (params.mask_secrets === "1") {
      const obj = JSON.parse(raw);
      if (obj.settings) {
        obj.settings.has_api_key = Boolean(obj.settings.api_key);
        obj.settings.has_api_secret = Boolean(obj.settings.api_secret);
        obj.settings.has_tg_token = Boolean(obj.settings.tg_token);
        obj.settings.api_key = obj.settings.api_key ? "••••••••" : "";
        obj.settings.api_secret = obj.settings.api_secret ? "••••••••" : "";
        obj.settings.tg_token = obj.settings.tg_token ? "••••••••" : "";
      }
      return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
    }
    return ContentService.createTextOutput(raw).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) })).setMimeType(ContentService.MimeType.JSON);
  }
}

function readStateJson(sh) {
  if (!sh) return "{}";
  const lastR = Math.max(10, sh.getLastRow());
  const vals = sh.getRange(1, 1, 10, 1).getValues();
  const c1 = String(vals[0][0] || "").trim();
  const c2 = String(vals[1][0] || "").trim();

  if (c1 && !c1.endsWith("}") && c2) {
    const allVals = sh.getRange(1, 1, lastR, 1).getValues();
    return allVals.map(r => String(r[0] || "")).join("").trim() || "{}";
  }

  let root = new Object();
  try { root = c1 ? JSON.parse(c1) : new Object(); } catch (e1) { root = new Object(); }
  try { if (vals[1][0]) root.open_positions = JSON.parse(String(vals[1][0])); } catch (e2) {}
  try { if (vals[2][0]) root.missed_signals = JSON.parse(String(vals[2][0])); } catch (e3) {}
  try { if (vals[3][0]) root.trade_history = JSON.parse(String(vals[3][0])); } catch (e4) {}
  try { if (vals[4][0]) root.news_shield = JSON.parse(String(vals[4][0])); } catch (e5) {}

  root.charts_cache = root.charts_cache || new Object();
  const mktOrder = ["BTC", "GOLD", "OIL", "SP500", "USDJPY"];
  for (let m = 0; m < mktOrder.length; m++) {
    const cellTxt = String(vals[5 + m][0] || "").trim();
    if (!cellTxt) continue;
    try {
      const mPack = JSON.parse(cellTxt);
      if (mPack && mPack.key && mPack.data) {
        root.charts_cache[mPack.key] = mPack.data;
      }
      if (mPack && mPack.live_chart && root.live_market) {
        const chKeyMap = { BTC: "chart", GOLD: "gold_chart", OIL: "oil_chart", SP500: "sp500_chart", USDJPY: "usdjpy_chart" };
        root.live_market[chKeyMap[mktOrder[m]]] = mPack.live_chart;
      }
    } catch (eM) {}
  }
  return JSON.stringify(root);
}

function writeStateJson(sh, jsonStr) {
  let obj = new Object();
  try { obj = JSON.parse(String(jsonStr || "{}")); } catch (e) { obj = new Object(); }

  // A2: فقط پوزیشن‌های باز فعال (حذف خودکار پوزیشن‌های بسته‌شده)
  const openPosArr = Array.isArray(obj.open_positions) ? obj.open_positions.filter(p => p && p.status === "OPEN") : new Array();

  // A3: اعلان‌های از دست رفته (حفظ کامل بدون حذف تا مرز 40,000 کاراکتر + هشدار و جایگزینی قدیمی‌ترین در صورت عبور)
  let missedArr = Array.isArray(obj.missed_signals) ? obj.missed_signals : Object.values(obj.missed_signals || new Object());
  let warnA3 = false;
  let s3 = JSON.stringify(missedArr);
  if (s3.length >= 40000) {
    warnA3 = true;
    while (missedArr.length > 1 && JSON.stringify(missedArr).length >= 40000) {
      missedArr.shift();
    }
    s3 = JSON.stringify(missedArr);
  }

  // A4: تاریخچه معاملات (حفظ کامل بدون حذف تا مرز 40,000 کاراکتر + هشدار و جایگزینی قدیمی‌ترین در صورت عبور)
  let histArr = Array.isArray(obj.trade_history) ? obj.trade_history : new Array();
  let warnA4 = false;
  let s4 = JSON.stringify(histArr);
  if (s4.length >= 40000) {
    warnA4 = true;
    while (histArr.length > 1 && JSON.stringify(histArr).length >= 40000) {
      histArr.shift();
    }
    s4 = JSON.stringify(histArr);
  }

  // A5: پاک‌سازی هم‌زمان اخبار منقضی‌شده از هر دو مخزن انگلیسی (raw_en) و فارسی (by_market)
  const nsObj = obj.news_shield || null;
  if (nsObj) {
    const nowN = Date.now();
    ["by_market", "raw_en"].forEach(repoKey => {
      if (nsObj[repoKey] && typeof nsObj[repoKey] === "object") {
        Object.keys(nsObj[repoKey]).forEach(mk => {
          if (Array.isArray(nsObj[repoKey][mk])) {
            nsObj[repoKey][mk] = nsObj[repoKey][mk].filter(x => !x.expires_at || Number(x.expires_at) > nowN);
          }
        });
      }
    });
  }
  let s5 = JSON.stringify(nsObj || new Object());
  if (s5.length > 46000) s5 = "{}";

  // A6 تا A10: داده‌های اختصاصی هر بازار (BTC, GOLD, OIL, SP500, USDJPY) با جایگزینی کامل داده‌های قدیمی
  const oldVals = sh.getRange(6, 1, 5, 1).getValues();
  const cCache = obj.charts_cache || new Object();
  const lm = obj.live_market || new Object();
  const mktDefs = [
    { a: "BTC",    lKey: "chart",        oldTxt: String(oldVals[0][0] || "") },
    { a: "GOLD",   lKey: "gold_chart",   oldTxt: String(oldVals[1][0] || "") },
    { a: "OIL",    lKey: "oil_chart",    oldTxt: String(oldVals[2][0] || "") },
    { a: "SP500",  lKey: "sp500_chart",  oldTxt: String(oldVals[3][0] || "") },
    { a: "USDJPY", lKey: "usdjpy_chart", oldTxt: String(oldVals[4][0] || "") }
  ];

  const mktCells = mktDefs.map(md => {
    let prevCellObj = new Object();
    try { if (md.oldTxt) prevCellObj = JSON.parse(md.oldTxt); } catch (eP) {}
    const defaultTf = md.a === "BTC" ? "4h" : "1d";
    const matchingKey = Object.keys(cCache).find(k => k.startsWith(md.a + "_"));
    const freshLive = lm[md.lKey] || null;
    const resolvedData = matchingKey
      ? cCache[matchingKey]
      : ((freshLive && Array.isArray(freshLive.closes) && freshLive.closes.length >= 480) ? freshLive : (prevCellObj.data || freshLive || null));
    const nextPack = {
      asset: md.a,
      key: matchingKey || (md.a + "_" + defaultTf),
      data: resolvedData,
      updated_at: Date.now()
    };
    let strM = JSON.stringify(nextPack);
    if (strM.length > 47000 && nextPack.data && Array.isArray(nextPack.data.closes)) {
      const cut = 380;
      ["times", "opens", "highs", "lows", "closes", "volumes"].forEach(f => {
        if (Array.isArray(nextPack.data[f])) nextPack.data[f] = nextPack.data[f].slice(-cut);
      });
      strM = JSON.stringify(nextPack);
    }
    return [strM];
  });

  // A1: تنظیمات، کیف پول، صندوق امن، هشدارهای ظرفیت A3/A4 و قیمت‌های زنده بدون نمودارهای سنگین
  const coreObj = Object.assign(new Object(), obj);
  if (coreObj.live_market && typeof coreObj.live_market === "object") {
    const cleanLm = Object.assign(new Object(), coreObj.live_market);
    delete cleanLm.chart;
    delete cleanLm.gold_chart;
    delete cleanLm.sp500_chart;
    delete cleanLm.usdjpy_chart;
    delete cleanLm.oil_chart;
    delete cleanLm.news_shield;
    coreObj.live_market = cleanLm;
  }
  coreObj.storage_warnings = {
    a3_near_limit: warnA3,
    a3_chars: s3.length,
    a4_near_limit: warnA4,
    a4_chars: s4.length
  };
  delete coreObj.open_positions;
  delete coreObj.missed_signals;
  delete coreObj.trade_history;
  delete coreObj.news_shield;
  delete coreObj.charts_cache;

  const all10Rows = [
    [JSON.stringify(coreObj)],
    [JSON.stringify(openPosArr)],
    [s3],
    [s4],
    [s5],
    mktCells[0],
    mktCells[1],
    mktCells[2],
    mktCells[3],
    mktCells[4]
  ];
  const prevLastR = sh.getLastRow();
  if (prevLastR > 10) {
    sh.getRange(11, 1, prevLastR - 10, 1).clearContent();
  }
  sh.getRange(1, 1, 10, 1).setValues(all10Rows);
}

var _trCount = 0;
function polishPersianFinancialTerms(faRaw) {
  let fa = String(faRaw || "");
  const glossary = [
    [/فدرال رزرو|بانک مرکزی آمریکا/gi, "فدرال رزرو"],
    [/صندوق قابل معامله در بورس|ETF نقطه ای|ETF اسپات/gi, "صندوق ETF اسپات"],
    [/بازده خزانه داری|بازده اوراق خزانه/gi, "بازده اوراق خزانه آمریکا"],
    [/تجمع صعودی|تظاهرات صعودی/gi, "رالی صعودی"],
    [/گاوها|گاو نر/gi, "خریداران بازار"],
    [/خرس ها|خرس بازار/gi, "فروشندگان بازار"],
    [/تنگه هرمز/gi, "تنگه هرمز"],
    [/بانک مرکزی ژاپن|بانک ژاپن/gi, "بانک مرکزی ژاپن (BOJ)"]
  ];
  for (let i = 0; i < glossary.length; i++) {
    fa = fa.replace(glossary[i][0], glossary[i][1]);
  }
  return fa.trim();
}

function translateToPersianGoogle(enText) {
  const clean = String(enText || "").trim();
  if (!clean || _trCount >= 60) return clean;
  try {
    _trCount++;
    return polishPersianFinancialTerms(LanguageApp.translate(clean, "en", "fa"));
  } catch (e) {
    return clean;
  }
}

function batchTranslateTitlesToPersian(titlesArr, dictMap) {
  const toTranslate = titlesArr.filter(t => t && !dictMap[t]).slice(0, 30);
  if (toTranslate.length === 0) return;
  try {
    const sepToken = "\n|||\n";
    const joined = toTranslate.join(sepToken);
    const translatedJoined = LanguageApp.translate(joined, "en", "fa");
    const parts = String(translatedJoined || "").split(/\n*\|\|\|\n*/);
    if (parts.length === toTranslate.length) {
      for (let i = 0; i < toTranslate.length; i++) {
        const faOut = polishPersianFinancialTerms(parts[i]);
        if (faOut && /[\u0600-\u06FF]/.test(faOut)) dictMap[toTranslate[i]] = faOut;
      }
      return;
    }
  } catch (eBatch) {}
  for (let i = 0; i < toTranslate.length; i++) {
    const faOne = translateToPersianGoogle(toTranslate[i]);
    if (faOne && /[\u0600-\u06FF]/.test(faOne)) dictMap[toTranslate[i]] = faOne;
  }
}

function getNewsTokensGS(title) {
  const synonyms = {
    btc: "bitcoin", xau: "gold", xauusd: "gold", wti: "oil", crude: "oil", brent: "oil",
    jpy: "yen", boj: "japan", fed: "federalreserve", powell: "federalreserve",
    sp500: "stocks", equities: "stocks", emirati: "uae", sheikh: "uae", royal: "uae",
    venture: "firm", company: "firm", bank: "firm", pulls: "exit", exits: "exit",
    divest: "exit", gives: "exit", tokyo: "japan", capital: "japan", exceeds: "high", hits: "high"
  };
  const stop = new Set(["the", "a", "an", "to", "for", "of", "in", "on", "at", "as", "and", "or", "is", "are", "with", "after", "says", "report", "today", "price", "prices", "market", "markets", "news", "update"]);
  const words = String(title || "").toLowerCase().replace(/s&p/g, "sp500").match(/[a-z0-9]+/g) || new Array();
  const out = new Set();
  words.forEach(w => {
    if (w.length > 2 && !stop.has(w)) out.add(synonyms[w] || w);
  });
  return out;
}

function isDuplicateHeadlineGS(toksNew, existingTokenSets) {
  if (!toksNew || toksNew.size === 0) return false;
  for (let i = 0; i < existingTokenSets.length; i++) {
    const oldT = existingTokenSets[i];
    let inter = 0;
    toksNew.forEach(t => { if (oldT.has(t)) inter++; });
    const union = toksNew.size + oldT.size - inter;
    const minLen = Math.min(toksNew.size, oldT.size);
    if ((union > 0 && (inter / union) >= 0.34) || (minLen >= 4 && (inter / minLen) >= 0.50)) return true;
  }
  return false;
}

function getSmartMarketCalendarStateGS() {
  const now = new Date();
  const utcDay = now.getUTCDay();
  const utcHour = now.getUTCHours();

  // تشخیص آخر هفته استاندارد بازارهای سنتی (جمعه 22:00 UTC تا یکشنبه 22:00 UTC)
  const isWeekendClosed = (utcDay === 6) || (utcDay === 5 && utcHour >= 22) || (utcDay === 0 && utcHour < 22);

  let isUsHoliday = false;
  let isJpHoliday = false;
  try {
    const cache = CacheService.getScriptCache();
    const dateKey = "cal_hol_" + now.toISOString().slice(0, 10);
    const cached = cache.get(dateKey);
    if (cached) {
      const parsed = JSON.parse(cached);
      isUsHoliday = Boolean(parsed.us);
      isJpHoliday = Boolean(parsed.jp);
    } else {
      const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
      const endOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59));
      const calDomain = ["group.v.calendar.", "google.", "com"].join("");
      try {
        const usCal = CalendarApp.getCalendarById("en.usa#holiday@" + calDomain);
        if (usCal && usCal.getEvents(startOfDay, endOfDay).length > 0) isUsHoliday = true;
      } catch (eUs) {}
      try {
        const jpCal = CalendarApp.getCalendarById("en.japanese#holiday@" + calDomain);
        if (jpCal && jpCal.getEvents(startOfDay, endOfDay).length > 0) isJpHoliday = true;
      } catch (eJp) {}
      cache.put(dateKey, JSON.stringify({ us: isUsHoliday, jp: isJpHoliday }), 21600);
    }
  } catch (eCal) {}

  let holidayDaysCount = 0;
  if (isWeekendClosed || isUsHoliday || isJpHoliday) {
    holidayDaysCount = 1;
    for (let dOff = 1; dOff <= 4; dOff++) {
      const checkDt = new Date(now.getTime() + dOff * 86400000);
      const cDay = checkDt.getUTCDay();
      const cWeekend = (cDay === 6 || cDay === 0);
      let cHol = false;
      try {
        const sDay = new Date(Date.UTC(checkDt.getUTCFullYear(), checkDt.getUTCMonth(), checkDt.getUTCDate(), 0, 0, 0));
        const eDay = new Date(Date.UTC(checkDt.getUTCFullYear(), checkDt.getUTCMonth(), checkDt.getUTCDate(), 23, 59, 59));
        const usCal = CalendarApp.getCalendarById("en.usa#holiday@" + ["group.v.calendar.", "google.", "com"].join(""));
        if (usCal && usCal.getEvents(sDay, eDay).length > 0) cHol = true;
      } catch (eC) {}
      if (cWeekend || cHol) holidayDaysCount++;
      else break;
    }
  }

  return {
    isWeekendClosed: isWeekendClosed,
    isUsHoliday: isUsHoliday,
    isJpHoliday: isJpHoliday,
    tradClosed: isWeekendClosed || isUsHoliday,
    jpyClosed: isWeekendClosed || isUsHoliday || isJpHoliday,
    holidayDaysCount: holidayDaysCount
  };
}

function fetchLiveNewsShieldFromGoogle() {
  _trCount = 0;
  let vixVal = null, vixPrev = null, vixSma10 = null;
  const nowTs = Date.now();
  const p2 = Math.floor(nowTs / 1000);
  const p1 = p2 - (20 * 86400);
  const vixHost = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/%5EVIX?period1=", p1, "&period2=", p2, "&interval=1d"].join("");

  const decodeEntities = (str) => String(str || "")
    .replace(/<!\[CDATA\[|\]\]>/gi, "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  const tier1Macro = "(site:reuters.com OR site:bloomberg.com OR site:cnbc.com OR site:forexlive.com OR site:fxstreet.com OR site:marketwatch.com OR site:investing.com)";
  const tier1Crypto = "(site:coindesk.com OR site:cointelegraph.com OR site:decrypt.co OR site:reuters.com OR site:bloomberg.com OR site:cnbc.com)";
  const tier1Comm = "(site:reuters.com OR site:kitco.com OR site:oilprice.com OR site:bloomberg.com OR site:cnbc.com OR site:forexlive.com OR site:fxstreet.com)";
  const calState = getSmartMarketCalendarStateGS();
  const tradMaxH = calState.isWeekendClosed ? 54 : (calState.isUsHoliday ? 36 : 18);
  const jpyMaxH = calState.isWeekendClosed ? 54 : (calState.jpyClosed ? 36 : 16);
  const vipMaxH = calState.tradClosed ? 36 : 12;
  const maxAgeByTag = { VIP: vipMaxH, BTC: 6, GOLD: tradMaxH, SP500: tradMaxH, USDJPY: jpyMaxH, OIL: tradMaxH };
  const gnBuild = (q, sites, hrs) => ["https://", "news.google.", "com/rss/search?q=", encodeURIComponent(`(${q}) ${sites} when:${hrs}h`), "&hl=en-US&gl=US&ceid=US:en"].join("");

  const feeds = [
    { tag: "VIP",    url: gnBuild('Trump OR "Elon Musk" OR Powell OR "Federal Reserve" OR FOMC OR CPI OR NFP OR OPEC OR BOJ OR Ueda OR SEC OR "NYSE closed"', tier1Macro, vipMaxH) },
    { tag: "BTC",    url: gnBuild('Bitcoin OR BTC OR crypto OR Ethereum OR SEC OR ETF', tier1Crypto, 6) },
    { tag: "GOLD",   url: gnBuild('gold OR XAU OR XAUUSD OR bullion', tier1Comm, tradMaxH) },
    { tag: "SP500",  url: gnBuild('"S&P 500" OR Nasdaq OR "Wall Street" OR "US stocks"', tier1Macro, tradMaxH) },
    { tag: "USDJPY", url: gnBuild('USDJPY OR "USD/JPY" OR yen OR BOJ OR "Bank of Japan" OR Ueda', tier1Macro, jpyMaxH) },
    { tag: "OIL",    url: gnBuild('oil OR WTI OR Brent OR crude OR OPEC OR Hormuz', tier1Comm, tradMaxH) }
  ];

  const reqs = feeds.map(f => ({
    url: f.url,
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", "Accept": "application/rss+xml, application/xml, text/xml" },
    muteHttpExceptions: true
  }));
  reqs.push({ url: vixHost, headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });

  let resList = new Array();
  try { resList = UrlFetchApp.fetchAll(reqs); } catch (eAll) {}

  if (resList.length > feeds.length) {
    const rVix = resList[feeds.length];
    try {
      if (rVix && rVix.getResponseCode() === 200) {
        const json = JSON.parse(rVix.getContentText());
        const r0 = json && json.chart && json.chart.result && json.chart.result[0];
        const closesRaw = r0 && r0.indicators && r0.indicators.quote && r0.indicators.quote[0] && r0.indicators.quote[0].close;
        const validCloses = Array.isArray(closesRaw) ? closesRaw.filter(x => x !== null && x !== undefined).map(Number) : new Array();
        if (r0 && r0.meta && r0.meta.regularMarketPrice) vixVal = Number(r0.meta.regularMarketPrice);
        else if (validCloses.length > 0) vixVal = validCloses[validCloses.length - 1];
        if (validCloses.length >= 2) vixPrev = validCloses[validCloses.length - 2];
        if (validCloses.length >= 10) vixSma10 = validCloses.slice(-10).reduce((a, b) => a + b, 0) / 10.0;
        else if (validCloses.length > 0) vixSma10 = validCloses.reduce((a, b) => a + b, 0) / validCloses.length;
      }
    } catch (eV) {}
  }

  const allHeadlines = new Array();
  const seenExactGlobal = new Set();
  for (let i = 0; i < Math.min(feeds.length, resList.length); i++) {
    const cfg = feeds[i];
    const r = resList[i];
    if (!r || r.getResponseCode() !== 200) continue;
    const xml = r.getContentText();
    const blocks = xml.split(/<item\b|<entry\b/i).slice(1, 28);
    for (let b = 0; b < blocks.length; b++) {
      const blk = blocks[b];
      const mPub = blk.match(/<pubDate>(.*?)<\/pubDate>/i);
      const limitHrs = maxAgeByTag[cfg.tag] || 12.0;
      if (mPub) {
        const pubMs = Date.parse(mPub[1].trim());
        if (!isNaN(pubMs)) {
          const ageHrs = (nowTs - pubMs) / 3600000;
          if (ageHrs > limitHrs || ageHrs < -1.0) continue;
        }
      }
      const mTitle = blk.match(/<title>(.*?)<\/title>/i);
      const mLink = blk.match(/<link>(.*?)<\/link>/i);
      if (!mTitle) continue;
      const tClean = decodeEntities(mTitle[1]).split(" - ")[0].trim();
      const lClean = mLink ? decodeEntities(mLink[1]).trim() : "";
      const lowT = tClean.toLowerCase();
      if (tClean.length > 16 && !seenExactGlobal.has(lowT)) {
        seenExactGlobal.add(lowT);
        allHeadlines.push({ title: tClean, url: lClean, tag: cfg.tag });
      }
    }
  }

  const coreWords = {
    BTC: ["bitcoin", "btc", "crypto", "ethereum", "eth", "sec", "etf", "binance", "coinbase", "stablecoin", "blockchain", "altcoin"],
    GOLD: ["gold", "xau", "bullion", "precious metal", "silver", "xag"],
    SP500: ["s&p", "sp500", "wall street", "stocks", "nasdaq", "dow", "equities", "stock market", "earnings", "tech stocks"],
    USDJPY: ["yen", "jpy", "boj", "bank of japan", "ueda", "usdjpy", "usd/jpy", "forex", "treasury yield", "japan inflation", "japan cpi", "japan rate", "japan gdp", "japan central bank"],
    OIL: ["oil", "wti", "brent", "crude", "opec", "energy", "natural gas", "hormuz", "pipeline", "refinery", "barrel"]
  };
  const macroDrivers = [
    "fed", "powell", "federal reserve", "fomc", "rate cut", "rate hike", "interest rate",
    "inflation", "cpi", "ppi", "nfp", "payroll", "gdp", "recession", "tariff",
    "trump", "white house", "elon musk", "musk", "yellen", "treasury", "sanction",
    "boj", "ueda", "opec", "sec", "tweet", "post", "speech", "warns", "announces", "intervention"
  ];
  const redWords = [
    "war", "missile", "airstrike", "invasion", "nuclear", "emergency rate", "emergency",
    "bank failure", "market crash", "circuit breaker", "trading halted",
    "hormuz", "opec cut", "production cut", "embargo", "supply disruption", "blockade",
    "plunge", "tumble", "collapse", "surge", "soar", "skyrocket", "flash crash", "breaking"
  ];
  const noiseWords = [
    "horoscope", "movie", "sport", "football", "recipe", "fashion", "celebrity",
    "collectibles", "retiree", "cybersecurity", "children", "privacy", "watch",
    "jewelry", "necklace", "ring", "wedding", "lottery", "travel", "hotel", "podcast",
    "gold card", "visa", "charity", "nonprofits", "chatgpt", "prediction", "2027", "2030",
    "chart daily", "live price", "places to buy", "interrogation", "24k", "22k",
    "mumbai", "delhi", "kolkata", "current price", "dividend stock",
    "stock quote", "stock market news", "state of the blockchain",
    "home energy", "rebates", "back of the sofa",
    "forecast", "outlook", "weekly", "wrap", "analysis", "technical", "what to expect",
    "here's what happened", "morning minute", "top 10", "top 3", "year in",
    "stock price & latest news", "download", "ftp", "scored and screened", "eql wght", "prtctn"
  ];
  const greenImpact = ["etf", "rally", "drop", "fall", "rise", "gain", "loss", "jump", "slide", "dip", "high", "low", "record", "data", "report", "jobs", "yield", "dollar", "liquidity", "inflow", "outflow"];

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("State");
  if (!sh) sh = ss.insertSheet("State");
  const current = JSON.parse(readStateJson(sh));
  const prevShield = current.news_shield || new Object();
  const prevRawEn = prevShield.raw_en || new Object();
  const prevByMkt = prevShield.by_market || new Object();
  const lm = current.live_market || new Object();
  const priceMap = {
    BTC: Number(lm.current_price || 0),
    GOLD: Number(lm.gold_price || 0),
    SP500: Number(lm.sp500_price || 0),
    USDJPY: Number(lm.usdjpy_price || 0),
    OIL: Number(lm.oil_price || 0)
  };

  const jumpPct = (vixVal !== null && vixPrev !== null && vixPrev > 0) ? ((vixVal - vixPrev) / vixPrev) : 0;
  const isRawPanic = (vixVal !== null && vixVal >= 29.0) || (jumpPct >= 0.15);
  let inShock = Boolean(prevShield.in_shock);
  let shockStartIso = prevShield.shock_start_iso || null;
  let regime = "NORMAL";
  let simpleEtaText = "عادی و پایدار";

  if (isRawPanic) {
    if (!inShock) shockStartIso = new Date().toISOString();
    inShock = true;
    regime = "TURBULENCE";
  } else if (inShock) {
    const stillHigh = (vixVal !== null && vixSma10 !== null && vixVal > vixSma10) || (vixVal !== null && vixVal >= 28.0);
    if (stillHigh) regime = "TURBULENCE";
    else { inShock = false; regime = "NORMAL"; }
  }
  if (regime === "TURBULENCE") {
    const gap = (vixVal !== null && vixSma10 !== null) ? Math.max(0.5, vixVal - vixSma10) : 2.0;
    const estHours = Math.min(96, Math.max(4, Math.round(gap * 6 + 10)));
    simpleEtaText = estHours >= 48 ? ("حدود " + Math.round(estHours / 24) + " روز") : ("حدود " + estHours + " ساعت");
  } else if (vixVal !== null && vixVal >= 22.0) {
    simpleEtaText = "حدود ۶ تا ۱۲ ساعت (احتیاط نسبی)";
  }

  // مخزن ۲ (دیکشنری ترجمه‌های فارسی معتبر موجود برای جلوگیری از ترجمه تکراری)
  const translatedCache = new Object();
  ["BTC", "GOLD", "SP500", "USDJPY", "OIL"].forEach(ak => {
    (prevByMkt[ak] || new Array()).forEach(oldIt => {
      if (oldIt && oldIt.title_en && oldIt.title_fa && /[\u0600-\u06FF]/.test(oldIt.title_fa) && (!oldIt.expires_at || Number(oldIt.expires_at) > nowTs)) {
        translatedCache[oldIt.title_en] = oldIt.title_fa;
      }
    });
  });

  const rawEnOut = new Object();
  const byMarketOut = new Object();
  const assetsOut = new Object();
  const globalPool = new Array();

  ["BTC", "GOLD", "SP500", "USDJPY", "OIL"].forEach(asset => {
    const cWords = coreWords[asset];
    const mergedEnMap = new Object();

    // بازبینی اخبار قبلی مخزن ۱ با فیلترهای جدید؛ اخبار بی‌ارزش هم از مخزن ۱ و هم از مخزن ۲ پاک می‌شوند
    (prevRawEn[asset] || new Array()).forEach(oldEn => {
      if (oldEn && oldEn.title_en && (!oldEn.expires_at || Number(oldEn.expires_at) > nowTs)) {
        const lowOld = oldEn.title_en.toLowerCase();
        if (noiseWords.some(nw => lowOld.includes(nw))) return;
        const stillCore = cWords.some(cw => new RegExp("\\b" + cw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(lowOld));
        const stillMacro = macroDrivers.some(mw => new RegExp("\\b" + mw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(lowOld));
        const isVipSpill = (asset === "SP500" || asset === "GOLD") && stillMacro && /\b(tariff|rate|fed|powell|trump|war|sanction)\b/i.test(lowOld);
        if (!stillCore && !isVipSpill) return;
        if (asset !== "BTC" && /\b(hack|exploit|stolen|breach)\b/i.test(lowOld) && oldEn.level === "RED") {
          oldEn.level = "YELLOW";
          oldEn.severity = "MEDIUM";
          oldEn.sev_rank = 2;
        }
        mergedEnMap[oldEn.title_en] = oldEn;
      }
    });


    allHeadlines.forEach(item => {
      const low = item.title.toLowerCase();
      if (noiseWords.some(nw => low.includes(nw))) return;

      const hasCore = cWords.some(cw => new RegExp("\\b" + cw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(low));
      const matchedMacro = macroDrivers.filter(mw => new RegExp("\\b" + mw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(low));
      const isCryptoHack = (asset === "BTC" && /\b(hack|exploit|stolen|breach)\b/i.test(low));
      const isRedW = isCryptoHack || redWords.some(rw => new RegExp("\\b" + rw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(low));
      const hasGreen = greenImpact.some(gw => new RegExp("\\b" + gw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i").test(low));

      // اتصال هوشمند توییت/سخنرانی VIP کلان (تعرفه، نرخ بهره، جنگ) به طلا و بورس آمریکا حتی بدون ذکر نام مستقیم دارایی
      const isVipMacroSpillover = (item.tag === "VIP" && (asset === "SP500" || asset === "GOLD") && matchedMacro.length > 0 && (isRedW || low.includes("tariff") || low.includes("rate") || low.includes("fed") || low.includes("powell") || low.includes("trump")));
      if (!hasCore && !isVipMacroSpillover) return;

      const isEconCalendarShock = /\b(fomc rate|fed rate decision|cpi data|core cpi|nonfarm payrolls|nfp report|boj rate|interest rate decision)\b/i.test(low);
      const isUnscheduledClosure = /\b(nyse closed|nasdaq closed|us markets closed|trading suspended|market holiday)\b/i.test(low);
      const isDirect = (item.tag === asset);
      const score = (hasCore ? 25 : 15) + (matchedMacro.length * 25) + ((isRedW || isEconCalendarShock) ? 55 : 0) + (isDirect ? 5 : 0);

      const isAssetClosedNow = (asset !== "BTC") && (calState.tradClosed || isUnscheduledClosure || (asset === "USDJPY" && calState.jpyClosed));
      const holdMultiplier = isAssetClosedNow ? 3.5 : 1.0;

      let level = "GREEN", sev = "LOW", rank = 3, badge = "🟢 عادی", ttlMins = Math.round(120 * holdMultiplier);
      if (isRedW || isEconCalendarShock || score >= 80) {
        level = "RED"; sev = "HIGH"; rank = 1; badge = isAssetClosedNow ? "🔴 صف گپ بازگشایی / شوک" : "🔴 هشدار فوری / شوک بازار"; ttlMins = Math.round(240 * holdMultiplier);
      } else if (matchedMacro.length > 0) {
        level = "YELLOW"; sev = "MEDIUM"; rank = 2; badge = isAssetClosedNow ? "🟡 صف گپ بازگشایی / VIP" : "🟡 محرک کلان / VIP"; ttlMins = Math.round(180 * holdMultiplier);
      } else if (hasGreen) {
        level = "GREEN"; sev = "LOW"; rank = 3; badge = "🟢 نوسان / گزارش بازار"; ttlMins = Math.round(120 * holdMultiplier);
      } else {
        return;
      }

      if (!mergedEnMap[item.title]) {
        mergedEnMap[item.title] = {
          title_en: item.title,
          url: item.url || "",
          market: asset,
          level: level,
          severity: sev,
          sev_rank: rank,
          impact_score: score,
          shield_badge: badge,
          is_holiday_queue: isAssetClosedNow,
          first_seen_ts: nowTs,
          base_price: priceMap[asset] || 0,
          expires_at: nowTs + (ttlMins * 60000)
        };
      }
    });

    // حذف تکراری‌های مفهومی (Jaccard + هم‌معنی‌ها) و انتخاب حداکثر ۶ خبر برتر برای مخزن ۱
    const sortedEn = Object.values(mergedEnMap).sort((a, b) => (a.sev_rank - b.sev_rank) || (b.impact_score - a.impact_score));
    const uniqueEnList = new Array();
    const seenTokSets = new Array();
    for (let k = 0; k < sortedEn.length; k++) {
      const cand = sortedEn[k];
      const toks = getNewsTokensGS(cand.title_en);
      if (isDuplicateHeadlineGS(toks, seenTokSets)) continue;
      seenTokSets.push(toks);
      uniqueEnList.push(cand);
      if (uniqueEnList.length >= 6) break;
    }

    rawEnOut[asset] = uniqueEnList;

    // انتقال یک‌طرفه اخبار جدید مخزن ۱ به موتور ترجمه و ذخیره در مخزن ۲ (by_market)
    batchTranslateTitlesToPersian(uniqueEnList.map(x => x.title_en), translatedCache);

    const faList = new Array();
    uniqueEnList.forEach(enItem => {
      let faTxt = translatedCache[enItem.title_en] || translateToPersianGoogle(enItem.title_en) || enItem.title_en;
      if (enItem.is_holiday_queue && !String(faTxt).includes("بازگشایی بازار")) {
        faTxt = "[⏳ اثر در بازگشایی بازار] " + faTxt;
      }
      const faItem = Object.assign(new Object(), enItem, { title_fa: faTxt });
      faList.push(faItem);
      globalPool.push(faItem);
    });

    byMarketOut[asset] = faList;
    const hasRed = faList.some(x => x.level === "RED");
    const hasYel = faList.some(x => x.level === "YELLOW");
    assetsOut[asset] = {
      level: (hasRed || (regime === "TURBULENCE" && asset !== "GOLD")) ? "RED" : ((hasYel || (vixVal !== null && vixVal >= 22.0)) ? "YELLOW" : "GREEN"),
      headlines: faList
    };
  });

  const seenGlob = new Set();
  const uniqueGlobal = globalPool.filter(it => {
    if (seenGlob.has(it.title_en)) return false;
    seenGlob.add(it.title_en);
    return true;
  }).sort((a, b) => (a.sev_rank - b.sev_rank) || (b.impact_score - a.impact_score)).slice(0, 6);

  const resultObj = {
    vix: vixVal,
    vix_sma10: vixSma10 ? Number(vixSma10.toFixed(2)) : null,
    is_crisis: (regime === "TURBULENCE"),
    regime: regime,
    in_shock: inShock,
    shock_start_iso: shockStartIso,
    simple_eta_text: simpleEtaText,
    items: uniqueGlobal,
    raw_en: rawEnOut,
    by_market: byMarketOut,
    assets: assetsOut,
    calendar_state: calState,
    updated_at: new Date().toISOString()
  };

  try {
    current.news_shield = resultObj;
    if (current.live_market) {
      current.live_market.news_shield = resultObj;
      if (vixVal !== null) current.live_market.vix = vixVal;
    }
    writeStateJson(sh, JSON.stringify(current));
  } catch (e) {}

  return resultObj;
}

function checkExchangeComplianceAndNews(exchangeName) {
  const ex = String(exchangeName || "BINGX").toUpperCase();

  const baseRules = {
    "BINGX": {
      name: "BingX (بینگ‌ایکس)",
      supports_5_markets: true,
      missing_markets: new Array(),
      blocked_countries: ["IR", "US", "CA", "CN", "HK", "SG", "GB", "KP", "SY", "CU"],
      blocked_names_fa: "ایران (IR)، آمریکا (US)، کانادا (CA)، چین (CN)، هنگ‌کنگ (HK)، سنگاپور و انگلیس",
      kyc_policy_fa: "معاملات فیوچرز و برداشت تا سقف روزانه ۵۰,۰۰۰ تتر بدون احراز هویت (KYC) مجاز است؛ اما اتصال با IP کشورهای تحریمی (از جمله ایران، آمریکا، کانادا و چین) بلافاصله باعث مسدود شدن حساب و اجباری شدن KYC می‌شود.",
      requires_vpn_warning: true
    },
    "COINEX": {
      name: "CoinEx (کوین‌اکس)",
      supports_5_markets: false,
      missing_markets: ["OIL (نفت خام)", "SP500 (بورس آمریکا)", "USDJPY (دلار/ین)"],
      blocked_countries: ["US", "CA", "CN", "HK", "KP", "SY", "CU"],
      blocked_names_fa: "آمریکا (US)، کانادا (CA)، چین (CN) و هنگ‌کنگ (HK)",
      kyc_policy_fa: "حساسیت کمتر به IP کاربران ایرانی و برداشت روزانه تا ۱۰,۰۰۰ تتر بدون احراز هویت اجباری؛ اما توجه کنید که CoinEx صرافی کریپتو است و از ۳ بازار نفت، S&P500 و دلار/ین پشتیبانی نمی‌کند (نتایج با بک‌تست ۵ بازار متفاوت خواهد بود).",
      requires_vpn_warning: true
    },
    "MEXC": {
      name: "MEXC (مک‌سی)",
      supports_5_markets: false,
      missing_markets: ["OIL (نفت خام)", "SP500 (بورس آمریکا)", "USDJPY (دلار/ین)"],
      blocked_countries: ["IR", "US", "CA", "CN", "HK", "SG", "KP", "SY"],
      blocked_names_fa: "ایران (IR)، آمریکا (US)، کانادا (CA)، چین (CN)، هنگ‌کنگ و سنگاپور",
      kyc_policy_fa: "در حال حاضر MEXC برای بسیاری از کاربران بدون KYC محدودیت برداشت یا فریز امنیتی اعمال می‌کند و از بازارهای نفت، شاخص سهام و فارکس پشتیبانی نمی‌کند.",
      requires_vpn_warning: true
    },
    "PAPER": {
      name: "شبیه‌ساز داخلی ابری (بدون صرافی)",
      supports_5_markets: true,
      missing_markets: new Array(),
      blocked_countries: new Array(),
      blocked_names_fa: "هیچ کشوری (بدون نیاز به VPN و API)",
      kyc_policy_fa: "اجرای ۱۰۰٪ استراتژی ۵ بازار روی سرمایه مجازی ۱۰۰ دلاری در سرور ابری بدون هیچ‌گونه ریسک مالی یا محدودیت IP.",
      requires_vpn_warning: false
    }
  };

  const ruleObj = baseRules[ex] || baseRules["BINGX"];
  let liveAlerts = new Array();
  let restrictionChanged = false;

  if (ex !== "PAPER") {
    const query = encodeURIComponent(ex + " exchange withdrawal limit OR KYC mandatory OR restricted countries");
    const rssUrl = ["https://", "news.google.", "com/rss/search?q=", query, "&hl=en-US&gl=US&ceid=US:en"].join("");
    const alertKws = ["kyc", "mandatory", "withdraw", "suspend", "restrict", "ban", "freeze", "verification", "limit"];
    try {
      const resp = UrlFetchApp.fetch(rssUrl, { headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });
      if (resp.getResponseCode() === 200) {
        const xml = resp.getContentText();
        const matches = xml.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/gi) || new Array();
        for (let i = 1; i < Math.min(matches.length, 10); i++) {
          const titleEn = matches[i].replace(/<\/?title>|<!\[CDATA\[|\]\]>/gi, "").split(" - ")[0].trim();
          const low = titleEn.toLowerCase();
          if (titleEn.length > 15 && alertKws.some(k => low.includes(k))) {
            const titleFa = translateToPersianGoogle(titleEn);
            liveAlerts.push({ title_en: titleEn, title_fa: titleFa });
            if (low.includes("mandatory kyc") || low.includes("suspend withdraw") || low.includes("restrict")) {
              restrictionChanged = true;
            }
          }
          if (liveAlerts.length >= 3) break;
        }
      }
    } catch (e) {}
  }

  const finalCompliance = {
    exchange: ex,
    name: ruleObj.name,
    supports_5_markets: ruleObj.supports_5_markets,
    missing_markets: ruleObj.missing_markets,
    blocked_countries: ruleObj.blocked_countries,
    blocked_names_fa: ruleObj.blocked_names_fa,
    kyc_policy_fa: ruleObj.kyc_policy_fa,
    requires_vpn_warning: ruleObj.requires_vpn_warning,
    restriction_changed: restrictionChanged,
    live_alerts: liveAlerts,
    checked_at: new Date().toISOString()
  };

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName("State");
    if (!sh) sh = ss.insertSheet("State");
    const current = JSON.parse(readStateJson(sh));
    current.exchange_compliance = finalCompliance;
    writeStateJson(sh, JSON.stringify(current));
  } catch (e) {}

  return finalCompliance;
}

function fetchChartFromGoogle(asset, tf, chunkMode) {
  const ch = String(chunkMode || "all");
  try {
    const ssChk = SpreadsheetApp.getActiveSpreadsheet();
    const shChk = ssChk.getSheetByName("State");
    if (shChk) {
      const stChk = JSON.parse(readStateJson(shChk));
      const cObj = stChk.charts_cache && stChk.charts_cache[String(asset) + "_" + String(tf)];
      if (cObj && Array.isArray(cObj.closes) && cObj.closes.length > 10) {
        const slCache = ch === "1" ? [0, 250] : (ch === "2" ? [-250] : [0]);
        return {
          source_exchange: cObj.source_exchange || "BingX",
          times: cObj.times.slice(...slCache),
          opens: cObj.opens.slice(...slCache),
          highs: cObj.highs.slice(...slCache),
          lows: cObj.lows.slice(...slCache),
          closes: cObj.closes.slice(...slCache),
          volumes: Array.isArray(cObj.volumes) ? cObj.volumes.slice(...slCache) : new Array()
        };
      }
    }
  } catch (eChk) {}
  try {
    const symMapFb = { BTC: "BTC-USD", GOLD: "GC=F", OIL: "CL=F", SP500: "%5EGSPC", USDJPY: "JPY=X" };
    const intMapFb = { "15m": "15m", "1h": "60m", "4h": "60m", "1d": "1d" };
    const spanMapFb = { "15m": 7, "1h": 30, "4h": 60, "1d": 400 };
    const ySym = symMapFb[String(asset).toUpperCase()] || "BTC-USD";
    const yInt = intMapFb[String(tf)] || "1d";
    const p2 = Math.floor(Date.now() / 1000);
    const p1 = p2 - ((spanMapFb[String(tf)] || 60) * 86400);
    const yUrl = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/", ySym, "?period1=", p1, "&period2=", p2, "&interval=", yInt].join("");
    const rY = UrlFetchApp.fetch(yUrl, { headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });
    if (rY.getResponseCode() === 200) {
      const jY = JSON.parse(rY.getContentText());
      const r0 = jY && jY.chart && jY.chart.result && jY.chart.result[0];
      const ts = (r0 && r0.timestamp) || new Array();
      const q = (r0 && r0.indicators && r0.indicators.quote && r0.indicators.quote[0]) || new Object();
      const times = new Array(), opens = new Array(), highs = new Array(), lows = new Array(), closes = new Array(), volumes = new Array();
      for (let i = 0; i < ts.length; i++) {
        if (q.close && q.close[i] !== null && q.close[i] !== undefined) {
          times.push(new Date(ts[i] * 1000).toISOString().slice(5, 16).replace("T", " "));
          opens.push(Number(q.open[i] || q.close[i]));
          highs.push(Number(q.high[i] || q.close[i]));
          lows.push(Number(q.low[i] || q.close[i]));
          closes.push(Number(q.close[i]));
          volumes.push(Number((q.volume && q.volume[i]) || 0));
        }
      }
      if (closes.length > 10) {
        return { source_exchange: "YahooLive", times, opens, highs, lows, closes, volumes };
      }
    }
  } catch (eFbY) {}
  return { debug_info: "WAITING_CLOUDFLARE_SYNC", closes: new Array() };
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (lkErr) {}
  try {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("State");
  if (!sh) sh = ss.insertSheet("State");
  const incoming = JSON.parse(e.postData.contents);
  let current = new Object();
  try { current = JSON.parse(readStateJson(sh)); } catch (eParse) { current = new Object(); }

  if (incoming.action === "prepare_500_candles") {
    const aReq = String(incoming.asset || "BTC").toUpperCase();
    const tReq = String(incoming.tf || "4h");
    const cData = fetchChartFromGoogle(aReq, tReq, "all");
    const cnt = (cData && Array.isArray(cData.closes)) ? cData.closes.length : 0;
    if (cnt < 480) {
      try {
        const workerTrigger = ["https://", "trade-bot.askarimitari.", "workers.dev/?run=1"].join("");
        UrlFetchApp.fetch(workerTrigger, { muteHttpExceptions: true });
      } catch (err) {}
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: cnt >= 50, count: cnt, source_exchange: (cData && cData.source_exchange) || "BingX", debug_info: (cData && cData.debug_info) || "OK" })).setMimeType(ContentService.MimeType.JSON);
  } else if (incoming.action === "save_settings") {

    const oldSet = current.settings || new Object();
    const newSet = incoming.data || new Object();
    if (newSet.api_key === "••••••••") newSet.api_key = oldSet.api_key || "";
    if (newSet.api_secret === "••••••••") newSet.api_secret = oldSet.api_secret || "";
    if (newSet.tg_token === "••••••••") newSet.tg_token = oldSet.tg_token || "";
    const symStr = String(newSet.symbol || "");
    const wasAuto5 = (oldSet.auto_5_active !== undefined) ? Boolean(oldSet.auto_5_active) : true;
    newSet.auto_5_active = (newSet.auto_5_active !== undefined) ? Boolean(newSet.auto_5_active) : wasAuto5;
    newSet.single_auto_map = (newSet.single_auto_map && typeof newSet.single_auto_map === "object") ? newSet.single_auto_map : (oldSet.single_auto_map || new Object());
    if (newSet.auto_trade) {
      if (symStr.startsWith("AUTO_5") || symStr.startsWith("PAPER_5")) newSet.auto_5_active = true;
      else {
        const aKey = symStr.includes("WTI") ? "OIL" : (symStr.includes("XAUT") ? "GOLD" : (symStr.includes("SP500") ? "SP500" : (symStr.includes("JPY") ? "USDJPY" : "BTC")));
        newSet.single_auto_map[aKey] = true;
      }
    }
    current.settings = newSet;
    writeStateJson(sh, JSON.stringify(current));

    const isSingleManual = !symStr.startsWith("AUTO_5") && !symStr.startsWith("PAPER_5") && !newSet.auto_trade;
    if (isSingleManual) {
      try {
        const workerTrigger = ["https://", "trade-bot.askarimitari.", "workers.dev/?run=1"].join("");
        UrlFetchApp.fetch(workerTrigger, { muteHttpExceptions: true });
      } catch (err) {}
    }
    return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
  } else if (incoming.action === "check_exchange_rules") {
    const comp = checkExchangeComplianceAndNews(incoming.exchange);
    return ContentService.createTextOutput(JSON.stringify({ ok: true, compliance: comp })).setMimeType(ContentService.MimeType.JSON);
  } else if (incoming.action === "send_custom_tg") {
    const cleanToken = String(incoming.tg_token || (current.settings && current.settings.tg_token) || "").replace(/[^a-zA-Z0-9:_-]/g, "");
    const cleanChatId = String(incoming.tg_chat_id || (current.settings && current.settings.tg_chat_id) || "").replace(/[^0-9-]/g, "");
    const tgUrl = ["https://", "api.", "telegram.org/bot", cleanToken, "/sendMessage"].join("");
    UrlFetchApp.fetch(tgUrl, {
      method: "post",
      contentType: "application/json",
      payload: JSON.stringify({ chat_id: cleanChatId, text: incoming.text }),
      muteHttpExceptions: true
    });
    return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
  } else if (incoming.action === "simulate_signal") {
    const sim = incoming.sim_data;
    current.missed_signals = current.missed_signals || new Array();
    current.missed_signals.push(sim.missed);
    current.last_notif = sim.notif;
    const tk = String(sim.tg_token === "••••••••" ? (current.settings && current.settings.tg_token) : sim.tg_token || "").replace(/[^a-zA-Z0-9:_-]/g, "");
    const cid = String(sim.tg_chat_id || (current.settings && current.settings.tg_chat_id) || "").replace(/[^0-9-]/g, "");
    if (sim.tg_enabled && tk && cid) {
      try {
        const tgUrl = ["https://", "api.", "telegram.org/bot", tk, "/sendMessage"].join("");
        UrlFetchApp.fetch(tgUrl, {
          method: "post",
          contentType: "application/json",
          payload: JSON.stringify({ chat_id: cid, text: sim.notif.body }),
          muteHttpExceptions: true
        });
      } catch (err) {}
    }
  } else if (incoming.action === "delete_missed") {
    if (incoming.delete_all) current.missed_signals = new Array();
    else if (incoming.target_id) current.missed_signals = (current.missed_signals || new Array()).filter(m => String(m.id || m.time) !== String(incoming.target_id));
  } else if (incoming.action === "delete_trades") {
    if (incoming.delete_all) {
      current.trade_history = new Array();
      const tSh = ss.getSheetByName("Trades");
      if (tSh && tSh.getLastRow() > 1) tSh.deleteRows(2, tSh.getLastRow() - 1);
    } else if (Array.isArray(incoming.target_keys) && incoming.target_keys.length > 0) {
      const delSet = new Set(incoming.target_keys.map(String));
      current.trade_history = (current.trade_history || new Array()).filter(t => {
        const k = String(t.time || "") + "_" + String(t.symbol || "") + "_" + String(t.entry_price || "");
        return !delSet.has(k);
      });
    }
  } else if (incoming.action === "manual_close_batch" && Array.isArray(incoming.items)) {
    current.manual_close_requests = current.manual_close_requests || new Array();
    incoming.items.forEach(it => {
      current.manual_close_requests.push({ symbol: it.symbol, open_time: it.open_time || "", requested_at: new Date().toISOString() });
    });
    writeStateJson(sh, JSON.stringify(current));
    try {
      const workerClosePing = ["https://", "trade-bot.askarimitari.", "workers.dev/?run=1"].join("");
      UrlFetchApp.fetch(workerClosePing, { muteHttpExceptions: true });
    } catch (errPing) {}
    return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
  } else if (incoming.action === "stop_auto_scope") {
    current.settings = current.settings || new Object();
    if (incoming.scope === "AUTO_5") {
      current.settings.auto_5_active = false;
      const curSym = String(current.settings.symbol || "");
      if (curSym.startsWith("AUTO_5") || curSym.startsWith("PAPER_5")) {
        current.settings.auto_trade = false;
      }
      // فقط بازارهایی که در این لحظه پوزیشن باز دارند به بخش تک‌بازار منتقل می‌شوند
      current.settings.single_auto_map = new Object();
      (current.open_positions || new Array()).forEach(p => {
        if (p && p.status === "OPEN" && (p.source_type === "AUTO_5" || !p.source_type)) {
          const sUp = String(p.symbol || "").toUpperCase();
          const aKey = sUp.includes("WTI") || sUp.includes("OIL") ? "OIL" : (sUp.includes("XAUT") || sUp.includes("PAXG") || sUp.includes("GOLD") ? "GOLD" : (sUp.includes("SP500") ? "SP500" : (sUp.includes("JPY") ? "USDJPY" : "BTC")));
          p.source_type = "AUTO_SINGLE_" + aKey;
          current.settings.single_auto_map[aKey] = true;
        }
      });
    } else if (incoming.asset) {
      current.settings.single_auto_map = current.settings.single_auto_map || new Object();
      current.settings.single_auto_map[incoming.asset] = false;
      const curSym = String(current.settings.symbol || "");
      if (curSym.includes(incoming.asset) || (incoming.asset === "GOLD" && curSym.includes("XAUT")) || (incoming.asset === "OIL" && curSym.includes("WTI"))) {
        current.settings.auto_trade = false;
      }
    }
  } else if (incoming.action === "start_trade_command") {
    current.settings = current.settings || new Object();
    current.settings.auto_trade = true;
    const mStr = String(incoming.mode || current.settings.symbol || "AUTO_5");
    if (mStr.startsWith("AUTO_5") || mStr.startsWith("PAPER_5")) {
      current.settings.auto_5_active = true;
    } else {
      const aKey = mStr.includes("WTI") ? "OIL" : (mStr.includes("XAUT") ? "GOLD" : (mStr.includes("SP500") ? "SP500" : (mStr.includes("JPY") ? "USDJPY" : "BTC")));
      current.settings.single_auto_map = current.settings.single_auto_map || new Object();
      current.settings.single_auto_map[aKey] = true;
    }
    current.manual_close_requests = new Array();
  } else if (incoming.action === "execute_manual_orders" && Array.isArray(incoming.orders)) {
    current.open_positions = current.open_positions || new Array();
    const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
    let freeBal = Number(current.paper_balance !== undefined ? current.paper_balance : (current.settings && current.settings.base_capital) || 100);
    const openedMissedIds = new Set();
    incoming.orders.forEach(ord => {
      if (ord.missed_id) openedMissedIds.add(String(ord.missed_id));
      const ent = Number(ord.entry_price);
      const sl = Number(ord.sl);
      const lev = Number(ord.leverage || 4);
      const aMode = String(ord.alloc_mode || "percent");
      let mrg = 0;
      if (aMode === "fixed") mrg = Math.min(freeBal, Number(ord.alloc_value || 20));
      else if (aMode === "all") mrg = freeBal;
      else if (aMode === "smart_8_38") {
        const slPct = (Math.abs(ent - sl) / Math.max(ent, 1e-8)) + 0.001;
        const riskCap = (freeBal * 0.042) / Math.max(lev * slPct, 1e-6);
        mrg = Math.min(freeBal * 0.44, riskCap, freeBal);
      } else {
        mrg = freeBal * (Number(ord.alloc_value || 20) / 100);
      }
      mrg = Math.round(Math.max(0, mrg) * 100) / 100;
      if (mrg > 0) {
        freeBal = Math.round(Math.max(0, freeBal - mrg) * 100) / 100;
        current.open_positions.push({
          status: "OPEN", open_time: nowStr, symbol: ord.symbol, side: ord.side,
          leverage: lev, tf_used: ord.tf_used || "4h",
          ema_period: Number(ord.ema_period || 100),
          rsi_period: Number(ord.rsi_period || 14),
          atr_mult: Number(ord.atr_mult || 2.0),
          source_type: "MANUAL", source_strategy: String(ord.source_strategy || ""), exec_mode: "MANUAL",
          entry_price: ent, initial_sl: sl, sl: sl, tp: Number(ord.tp),
          r_dist: Math.abs(ent - sl), initial_margin: mrg, margin: mrg,
          partial_done: false, realized_partial: 0, partial_fee: 0, peak_hi: ent, unrealized_pnl: 0
        });
      }
    });
    current.paper_balance = freeBal;
    if (openedMissedIds.size > 0 && Array.isArray(current.missed_signals)) {
      current.missed_signals = current.missed_signals.filter(m => !openedMissedIds.has(String(m.id || m.time)));
    }
  } else if (incoming.action === "reset_simulator") {
    const bCap = Number(incoming.base_capital || 100);
    current.paper_balance = bCap;
    current.reserved_user_capital = 0;
    current.vault_balance = 0;
    current.peak_equity = bCap;
    current.open_positions = new Array();
    if (incoming.clear_history) {
      current.trade_history = new Array();
      const tSh = ss.getSheetByName("Trades");
      if (tSh && tSh.getLastRow() > 1) tSh.deleteRows(2, tSh.getLastRow() - 1);
    }
  } else if (incoming.action === "bot_sync") {
    current.live_market = incoming.live_market;
    if (incoming.live_market && incoming.live_market.news_shield) {
      current.news_shield = incoming.live_market.news_shield;
    }
    if (incoming.open_position && incoming.open_position.status !== "UNCHANGED") {
      current.open_position = incoming.open_position;
    }
    if (incoming.open_positions !== undefined) current.open_positions = incoming.open_positions;
    if (incoming.shadow_5m_audit !== undefined) current.shadow_5m_audit = incoming.shadow_5m_audit;
    if (incoming.reserved_user_capital !== undefined) current.reserved_user_capital = incoming.reserved_user_capital;
    if (incoming.vault_balance !== undefined) current.vault_balance = incoming.vault_balance;
    if (incoming.paper_balance !== undefined) current.paper_balance = incoming.paper_balance;
    if (incoming.peak_equity !== undefined) current.peak_equity = incoming.peak_equity;
    if (incoming.exchange_compliance !== undefined) current.exchange_compliance = incoming.exchange_compliance;
    current.manual_close_requests = new Array();
    if (incoming.new_trade) {
      current.trade_history = current.trade_history || new Array();
      current.trade_history.push(incoming.new_trade);
      let tSh = ss.getSheetByName("Trades");
      if (!tSh) {
        tSh = ss.insertSheet("Trades");
        tSh.appendRow(["Time", "Symbol", "Side", "Leverage", "EntryMargin($)", "NetPnL($)", "VaultAdded($)", "TotalVault($)", "Fee($)", "BalanceAfter($)"]);
      }
      const t = incoming.new_trade;
      tSh.appendRow([t.time, t.symbol, t.side, (t.leverage || 2) + "x", t.invested, t.pnl, t.vault_saved || 0, t.vault_total || 0, t.fee || 0, t.balance_after]);
    }
    if (incoming.updated_missed_map && typeof incoming.updated_missed_map === "object") {
      current.missed_signals = Object.values(incoming.updated_missed_map);
    }
    if (incoming.custom_chart_pack && incoming.custom_chart_pack.key && incoming.custom_chart_pack.data) {
      current.charts_cache = current.charts_cache || new Object();
      current.charts_cache[String(incoming.custom_chart_pack.key)] = incoming.custom_chart_pack.data;
    }
    if (incoming.new_missed) {
      current.missed_signals = Array.isArray(current.missed_signals) ? current.missed_signals : Object.values(current.missed_signals || new Object());
      current.missed_signals.push(incoming.new_missed);
      if (current.missed_signals.length > 100) current.missed_signals.shift();
    }
    if (incoming.last_notif) current.last_notif = incoming.last_notif;
  } else if (incoming.action === "save_push_sub" && incoming.subscription) {
    current.push_subs = Array.isArray(current.push_subs) ? current.push_subs : new Array();
    const ep = String(incoming.subscription.endpoint || "");
    if (ep) {
      current.push_subs = current.push_subs.filter(ps => String(ps.endpoint || "") !== ep);
      current.push_subs.push(incoming.subscription);
      if (current.push_subs.length > 5) current.push_subs.shift();
    }
  } else if (incoming.action === "test_wake_push") {
    if (incoming.subscription && incoming.subscription.endpoint) {
      current.push_subs = Array.isArray(current.push_subs) ? current.push_subs : new Array();
      const epT = String(incoming.subscription.endpoint);
      current.push_subs = current.push_subs.filter(ps => String(ps.endpoint || "") !== epT);
      current.push_subs.push(incoming.subscription);
    }
    writeStateJson(sh, JSON.stringify(current));
    try {
      const workerWakeUrl = ["https://", "trade-bot.askarimitari.", "workers.dev/?action=wake_test"].join("");
      UrlFetchApp.fetch(workerWakeUrl, { muteHttpExceptions: true });
    } catch (eWake) {}
    return ContentService.createTextOutput('{"ok":true}').setMimeType(ContentService.MimeType.JSON);
  }

  writeStateJson(sh, JSON.stringify(current));
  return ContentService.createTextOutput(JSON.stringify({ ok: true, btc_price: (current.live_market && current.live_market.current_price) || 0 })).setMimeType(ContentService.MimeType.JSON);
  } catch (postErr) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(postErr) })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    try { lock.releaseLock(); } catch (relErr) {}
  }
}
