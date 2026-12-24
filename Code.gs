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
    const raw = readStateJson(sh);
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
    const matchingKey = Object.keys(cCache).find(k => k.startsWith(md.a + "_"));
    const nextPack = {
      asset: md.a,
      key: matchingKey || prevCellObj.key || (md.a + "_1d"),
      data: matchingKey ? cCache[matchingKey] : (prevCellObj.data || null),
      live_chart: lm[md.lKey] || prevCellObj.live_chart || null,
      updated_at: Date.now()
    };
    let strM = JSON.stringify(nextPack);
    if (strM.length > 47000) {
      nextPack.live_chart = null;
      strM = JSON.stringify(nextPack);
    }
    if (strM.length > 47000 && nextPack.data && Array.isArray(nextPack.data.closes)) {
      const cut = 350;
      ["times", "opens", "highs", "lows", "closes", "volumes", "ema", "rsi"].forEach(f => {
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
    [/فدرال رزرو|بانک مرکزی آمریکا/gi, "فدرال رزرو (بانک مرکزی آمریکا)"],
    [/صندوق قابل معامله در بورس|ETF نقطه ای|ETF اسپات/gi, "صندوق قابل معامله اسپات (Spot ETF)"],
    [/بازده خزانه داری|بازده اوراق خزانه/gi, "بازده اوراق خزانه آمریکا"],
    [/تجمع صعودی|تظاهرات صعودی/gi, "رالی صعودی"],
    [/گاوها|گاو نر/gi, "خریداران (گاوهای بازار)"],
    [/خرس ها|خرس بازار/gi, "فروشندگان (خرس‌های بازار)"],
    [/تنگه هرمز/gi, "تنگه هرمز (شریان حیاتی نفت)"]
  ];
  for (let i = 0; i < glossary.length; i++) {
    fa = fa.replace(glossary[i][0], glossary[i][1]);
  }
  return fa.trim();
}

function translateToPersianGoogle(enText) {
  const clean = String(enText || "").trim();
  if (!clean || _trCount >= 45) return clean;
  try {
    _trCount++;
    return polishPersianFinancialTerms(LanguageApp.translate(clean, "en", "fa"));
  } catch (e) {
    return clean;
  }
}

function batchTranslateTitlesToPersian(titlesArr, dictMap) {
  const toTranslate = titlesArr.filter(t => t && !dictMap[t]).slice(0, 32);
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

function fetchLiveNewsShieldFromGoogle() {
  _trCount = 0;
  let vixVal = null;
  let vixPrev = null;
  let vixSma10 = null;

  const p2 = Math.floor(Date.now() / 1000);
  const p1 = p2 - (20 * 86400);
  const vixHost = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/%5EVIX?period1=", p1, "&period2=", p2, "&interval=1d"].join("");

  const decodeEntities = (str) => String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  // دسته‌بندی ۱۲ منبع به صورت ترکیبی دامنه‌ای (در هر دسته دامنه‌های غیرتکراری با هم فراخوانی می‌شوند تا نرخ محدودیت نشکند)
  const batchGroup1 = [
    { tag: "VIP",    type: "rss", url: ["https://", "news.google.", "com/rss/search?q=(Trump+OR+%22Elon+Musk%22+OR+Powell+OR+%22Federal+Reserve%22+OR+%22White+House%22+OR+OPEC+OR+BOJ+OR+Ueda+OR+SEC)+AND+(tweet+OR+says+OR+rate+OR+tariff+OR+crypto+OR+oil+OR+gold+OR+yen)&hl=en-US&gl=US&ceid=US:en"].join("") },
    { tag: "GOLD",   type: "rss", url: ["https://", "feeds.finance.", "yahoo.", "com/rss/2.0/headline?s=GC=F&region=US&lang=en-US"].join("") },
    { tag: "VIP",    type: "rss", url: ["https://", "search.cnbc.", "com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664"].join("") },
    { tag: "BTC",    type: "cc",  url: ["https://", "min-api.cryptocompare.", "com/data/v2/news/?lang=EN"].join("") }
  ];

  const batchGroup2 = [
    { tag: "GOLD",   type: "rss", url: ["https://", "news.google.", "com/rss/search?q=gold+price+OR+XAU+OR+bullion+OR+%22Federal+Reserve%22+gold&hl=en-US&gl=US&ceid=US:en"].join("") },
    { tag: "OIL",    type: "rss", url: ["https://", "feeds.finance.", "yahoo.", "com/rss/2.0/headline?s=CL=F&region=US&lang=en-US"].join("") },
    { tag: "VIP",    type: "rss", url: ["https://", "search.cnbc.", "com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258"].join("") }
  ];

  const batchGroup3 = [
    { tag: "OIL",    type: "rss", url: ["https://", "news.google.", "com/rss/search?q=WTI+crude+oil+OR+OPEC+OR+%22Strait+of+Hormuz%22+oil&hl=en-US&gl=US&ceid=US:en"].join("") },
    { tag: "SP500",  type: "rss", url: ["https://", "feeds.finance.", "yahoo.", "com/rss/2.0/headline?s=%5EGSPC&region=US&lang=en-US"].join("") },
    { tag: "USDJPY", type: "rss", url: ["https://", "feeds.finance.", "yahoo.", "com/rss/2.0/headline?s=JPY=X&region=US&lang=en-US"].join("") }
  ];

  const batchGroup4 = [
    { tag: "SP500",  type: "rss", url: ["https://", "news.google.", "com/rss/search?q=%22S%26P+500%22+OR+Nasdaq+OR+%22Wall+Street%22+tariff+stocks&hl=en-US&gl=US&ceid=US:en"].join("") },
    { tag: "USDJPY", type: "rss", url: ["https://", "news.google.", "com/rss/search?q=USD+JPY+OR+%22Bank+of+Japan%22+yen+OR+Treasury+yield&hl=en-US&gl=US&ceid=US:en"].join("") },
    { tag: "BTC",    type: "rss", url: ["https://", "news.google.", "com/rss/search?q=Bitcoin+ETF+OR+BTC+price+OR+SEC+crypto&hl=en-US&gl=US&ceid=US:en"].join("") }
  ];

  let allHeadlines = new Array();
  const seenSet = new Object();

  const processFeedBatch = (batchList, includeVix) => {
    const reqs = batchList.map(f => ({
      url: f.url,
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
      muteHttpExceptions: true
    }));
    if (includeVix) {
      reqs.push({ url: vixHost, headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });
    }
    let resList = new Array();
    try { resList = UrlFetchApp.fetchAll(reqs); } catch (eF) { return; }

    if (includeVix && resList.length > batchList.length) {
      const rVix = resList[batchList.length];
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

    for (let i = 0; i < batchList.length; i++) {
      const cfg = batchList[i];
      const r = resList[i];
      if (!r || r.getResponseCode() !== 200) continue;
      try {
        if (cfg.type === "cc") {
          const jCc = JSON.parse(r.getContentText());
          if (jCc && Array.isArray(jCc.Data)) {
            jCc.Data.slice(0, 10).forEach(x => {
              const t = decodeEntities(String(x.title || "")).trim();
              const lowT = t.toLowerCase();
              if (t.length > 15 && !seenSet[lowT]) {
                seenSet[lowT] = true;
                allHeadlines.push({ title: t, url: String(x.url || x.guid || "").trim(), sourceTag: cfg.tag });
              }
            });
          }
        } else {
          const xml = r.getContentText();
          const blocks = xml.split("<item>").slice(1, 14);
          for (let m = 0; m < blocks.length; m++) {
            const tm = blocks[m].match(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/i);
            const lm = blocks[m].match(/<link>(.*?)<\/link>/i);
            if (!tm) continue;
            const rawTitle = decodeEntities(tm[1] || tm[2] || "").replace(/<\/?title>|<!\[CDATA\[|\]\]>/gi, "");
            const clean = rawTitle.split(" - ")[0].trim();
            const linkUrl = lm ? lm[1].replace(/<!\[CDATA\[|\]\]>/gi, "").trim() : "";
            const lowC = clean.toLowerCase();
            if (clean && clean.length > 18 && !seenSet[lowC] && lowC !== "yahoo finance" && lowC !== "google news") {
              seenSet[lowC] = true;
              allHeadlines.push({ title: clean, url: linkUrl, sourceTag: cfg.tag });
            }
          }
        }
      } catch (eParseB) {}
    }
  };

  processFeedBatch(batchGroup1, true);
  Utilities.sleep(2200);
  processFeedBatch(batchGroup2, false);
  Utilities.sleep(2200);
  processFeedBatch(batchGroup3, false);
  Utilities.sleep(2200);
  processFeedBatch(batchGroup4, false);

  const ignoreWords = ["appointed", "general counsel", "hires", "retires", "podcast", "webinar", "sponsored", "horoscope", "movie", "sport", "football"];
  const redWords = ["war ", "missile", "airstrike", "invasion", "nuclear", "military strike", "emergency rate", "bank failure", "bank collapse", "sovereign default", "market crash", "circuit breaker", "trading halted", "exchange hack", "strait of hormuz", "opec cut", "production cut", "embargo", "supply disruption", "plunge", "tumble"];
  const vipPeople = ["trump", "white house", "elon musk", "musk", "powell", "federal reserve", "fed chair", "sec ", "opec", "yellen", "boj", "bank of japan", "ueda", "tweet", "speech", "tariff"];

  const assetKeywords = {
    "BTC": ["bitcoin", "btc", "crypto", "ethereum", "sec ", "etf", "binance", "coinbase", "elon musk", "musk", "stablecoin", "blockchain", "digital asset"],
    "GOLD": ["gold", "xau", "bullion", "precious metal", "silver", "fed", "powell", "rate cut", "rate hike", "inflation", "cpi", "war ", "missile", "airstrike", "treasury", "recession"],
    "SP500": ["s&p", "s&amp;p", "sp500", "wall street", "stocks", "nasdaq", "dow", "fed", "powell", "interest rate", "inflation", "cpi", "tariff", "trump", "recession", "tech stocks", "earnings"],
    "USDJPY": ["yen", "jpy", "japan", "boj", "bank of japan", "ueda", "dollar", "usd", "fed", "powell", "interest rate", "currency", "treasury", "yield", "forex"],
    "OIL": ["oil", "wti", "brent", "crude", "opec", "energy", "natural gas", "hormuz", "pipeline", "sanction", "missile", "war ", "refinery", "spr", "barrel"]
  };

  const directHighMap = {
    "BTC": ["bitcoin", "btc", "sec ", "etf", "binance", "coinbase", "elon musk", "stablecoin", "hack"],
    "GOLD": ["gold", "xau", "federal reserve", "powell", "interest rate", "rate cut", "rate hike", "inflation", "cpi", "war ", "airstrike"],
    "SP500": ["s&p", "sp500", "nasdaq", "dow", "wall street", "federal reserve", "powell", "tariff", "recession", "earnings"],
    "USDJPY": ["yen", "jpy", "boj", "bank of japan", "ueda", "treasury yield", "interest rate", "intervention"],
    "OIL": ["oil", "wti", "brent", "crude", "opec", "hormuz", "embargo", "refinery", "production cut", "supply disruption", "sanction"]
  };

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName("State");
  if (!sh) sh = ss.insertSheet("State");
  const current = JSON.parse(readStateJson(sh));
  const prevShield = current.news_shield || new Object();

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
    if (stillHigh) {
      regime = "TURBULENCE";
    } else {
      inShock = false;
      regime = "NORMAL";
    }
  }

  if (regime === "TURBULENCE") {
    const gap = (vixVal !== null && vixSma10 !== null) ? Math.max(0.5, vixVal - vixSma10) : 2.0;
    const estHours = Math.min(96, Math.max(4, Math.round(gap * 6 + 10)));
    if (estHours >= 48) {
      const estDays = Math.round(estHours / 24);
      simpleEtaText = "حدود " + estDays + " روز";
    } else {
      simpleEtaText = "حدود " + estHours + " ساعت";
    }
  } else if (vixVal !== null && vixVal >= 22.0) {
    simpleEtaText = "حدود ۶ تا ۱۲ ساعت (احتیاط نسبی)";
  }

  const translatedCache = new Object();
  const prevByMktG = (prevShield && prevShield.by_market) ? prevShield.by_market : new Object();
  const nowNewsTs = Date.now();
  ["BTC", "GOLD", "SP500", "USDJPY", "OIL"].forEach(ak => {
    (prevByMktG[ak] || new Array()).forEach(oldIt => {
      if (oldIt && oldIt.title_en && oldIt.title_fa && /[\u0600-\u06FF]/.test(oldIt.title_fa)) {
        translatedCache[oldIt.title_en] = oldIt.title_fa;
      }
    });
  });

  const getFa = h => {
    if (!translatedCache[h]) translatedCache[h] = translateToPersianGoogle(h);
    return translatedCache[h];
  };

  // گام دوم: امتیازدهی (impact_score) و اولویت‌بندی اخبار هر بازار پیش از ترجمه تا سهمیه ترجمه صرف مهم‌ترین‌ها شود
  const byMarket = new Object();
  const assetsOut = new Object();
  const globalPool = new Array();

  ["BTC", "GOLD", "SP500", "USDJPY", "OIL"].forEach(asset => {
    const kws = assetKeywords[asset];
    const directKws = directHighMap[asset] || kws;
    const mergedByEn = new Object();

    (prevByMktG[asset] || new Array()).forEach(oldIt => {
      if (oldIt && oldIt.title_en && (!oldIt.expires_at || Number(oldIt.expires_at) > nowNewsTs)) {
        mergedByEn[oldIt.title_en] = oldIt;
      }
    });

    const scoredCandidates = new Array();
    allHeadlines.forEach(hObj => {
      const h = typeof hObj === "string" ? hObj : hObj.title;
      const hUrl = typeof hObj === "string" ? "" : (hObj.url || "");
      const sTag = typeof hObj === "string" ? "" : (hObj.sourceTag || "");
      const low = h.toLowerCase();
      if (ignoreWords.some(w => low.includes(w))) return;
      const isDirectFeedMatch = (sTag === asset);
      if (!isDirectFeedMatch && !kws.some(k => low.includes(k))) return;

      const isShockW = redWords.some(rw => low.includes(rw));
      const isVipW = vipPeople.some(vp => low.includes(vp));
      const directHits = directKws.filter(dk => low.includes(dk)).length;
      let impactScore = directHits * 22 + (isShockW ? 55 : 0) + (isVipW ? 30 : 0);

      let sev = "LOW", sevRank = 3, shieldBadge = "🟢 عادی", level = "GREEN";
      if (impactScore >= 70 && directHits >= 1) {
        sev = "HIGH"; sevRank = 1; shieldBadge = "🔴 خطر بالا / تاثیر شدید"; level = "RED";
      } else if (impactScore >= 38 || isVipW) {
        sev = "MEDIUM"; sevRank = 2; shieldBadge = "🟡 خبر مهم / شخصیت VIP"; level = "YELLOW";
      }

      scoredCandidates.push({ h, hUrl, sev, sevRank, shieldBadge, level, impactScore });
    });

    // مرتب‌سازی نزولی بر اساس اهمیت (قرمز -> زرد -> سبز و امتیاز تاثیرگذاری) قبل از ترجمه
    scoredCandidates.sort((a, b) => (a.sevRank - b.sevRank) || (b.impactScore - a.impactScore));

    const topCands = scoredCandidates.slice(0, 6);
    batchTranslateTitlesToPersian(topCands.map(c => c.h), translatedCache);

    topCands.forEach(cand => {
      if (!mergedByEn[cand.h]) {
        const faTitle = translatedCache[cand.h] || getFa(cand.h);
        if (faTitle && /[\u0600-\u06FF]/.test(faTitle)) {
          const ttlM = cand.level === "RED" ? 360 : (cand.level === "YELLOW" ? 240 : 180);
          mergedByEn[cand.h] = {
            title_en: cand.h,
            title_fa: faTitle,
            url: cand.hUrl,
            market: asset,
            level: cand.level,
            severity: cand.sev,
            sev_rank: cand.sevRank,
            impact_score: cand.impactScore,
            shield_badge: cand.shieldBadge,
            first_seen_ts: nowNewsTs,
            expires_at: nowNewsTs + (ttlM * 60000)
          };
        }
      }
    });

    const items = Object.values(mergedByEn).sort((a, b) => ((a.sev_rank || 3) - (b.sev_rank || 3)) || ((b.impact_score || 0) - (a.impact_score || 0))).slice(0, 6);
    items.forEach(it => globalPool.push(it));
    const hasRed = items.some(x => x.level === "RED" || x.severity === "HIGH");
    const hasYellow = items.some(x => x.level === "YELLOW" || x.severity === "MEDIUM");

    let assetLevel = "GREEN";
    if (hasRed || (regime === "TURBULENCE" && asset !== "GOLD")) assetLevel = "RED";
    else if (hasYellow || (vixVal !== null && vixVal >= 22.0)) assetLevel = "YELLOW";

    assetsOut[asset] = { level: assetLevel, headlines: items };
    byMarket[asset] = items;
  });

  const seenGlobal = new Object();
  const uniqueGlobal = globalPool.filter(it => {
    if (seenGlobal[it.title_en]) return false;
    seenGlobal[it.title_en] = true;
    return true;
  }).sort((a, b) => a.sev_rank - b.sev_rank).slice(0, 6);

  const resultObj = {
    vix: vixVal,
    vix_sma10: vixSma10 ? Number(vixSma10.toFixed(2)) : null,
    is_crisis: (regime === "TURBULENCE"),
    regime: regime,
    in_shock: inShock,
    shock_start_iso: shockStartIso,
    simple_eta_text: simpleEtaText,
    items: uniqueGlobal,
    raw_en: byMarket,
    by_market: byMarket,
    assets: assetsOut,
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
  const pad = n => String(n).padStart(2, "0");
  const formatTime = ms => {
    const dt = new Date(ms);
    return pad(dt.getUTCMonth() + 1) + "-" + pad(dt.getUTCDate()) + " " + pad(dt.getUTCHours()) + ":" + pad(dt.getUTCMinutes());
  };

  // بررسی وجود کش تازه (زیر ۱۰ دقیقه) دارای ۵۰۰ کندل کامل در دیتابیس تا در همه مرورگرها و دامنه‌ها نتیجه کاملاً یکسان باشد
  try {
    const ssChk = SpreadsheetApp.getActiveSpreadsheet();
    const shChk = ssChk.getSheetByName("State");
    if (shChk) {
      const stChk = JSON.parse(readStateJson(shChk));
      const cObj = stChk.charts_cache && stChk.charts_cache[String(asset) + "_" + String(tf)];
      if (cObj && Array.isArray(cObj.closes) && cObj.closes.length >= 480 && (Date.now() - Number(cObj.cached_at || 0) < 45000)) {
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

  let lastTrace = "GOOGLE_DIRECT";

  if (asset === "BTC" || asset === "GOLD") {
    const bxSym = asset === "BTC" ? "BTC-USDT" : "PAXG-USDT";
    const bxUrls = [
      ["https://", "open-api.bingx.", "com/openApi/swap/v3/quote/klines?symbol=", bxSym, "&interval=", tf, "&limit=500"].join(""),
      ["https://", "open-api.bingx.", "com/openApi/swap/v2/quote/klines?symbol=", bxSym, "&interval=", tf, "&limit=500"].join("")
    ];
    for (let bIdx = 0; bIdx < bxUrls.length; bIdx++) {
      try {
        const resBx = UrlFetchApp.fetch(bxUrls[bIdx], { headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });
        if (resBx.getResponseCode() === 200) {
          const jBx = JSON.parse(resBx.getContentText());
          const rawBx = (jBx && Array.isArray(jBx.data)) ? jBx.data : new Array();
          if (rawBx.length >= 480) {
            const sortedBx = rawBx.slice().sort((a, b) => Number(a.time || a[0]) - Number(b.time || b[0])).slice(-500);
            const times = new Array(), opens = new Array(), highs = new Array(), lows = new Array(), closes = new Array(), volumes = new Array();
            sortedBx.forEach(r => {
              times.push(formatTime(Number(r.time || r[0])));
              opens.push(parseFloat(r.open !== undefined ? r.open : r[1]));
              highs.push(parseFloat(r.high !== undefined ? r.high : r[2]));
              lows.push(parseFloat(r.low !== undefined ? r.low : r[3]));
              closes.push(parseFloat(r.close !== undefined ? r.close : r[4]));
              volumes.push(parseFloat(r.volume !== undefined ? r.volume : (r[5] || 0)));
            });
            const slBx = ch === "1" ? [0, 250] : (ch === "2" ? [-250] : [0]);
            return { source_exchange: "BingX", times: times.slice(...slBx), opens: opens.slice(...slBx), highs: highs.slice(...slBx), lows: lows.slice(...slBx), closes: closes.slice(...slBx), volumes: volumes.slice(...slBx) };
          }
        }
      } catch (e) {}
    }

    const kPair = asset === "BTC" ? "BTC-USDT" : "PAXG-USDT";
    const kTf = tf === "1d" ? "1day" : (tf === "4h" ? "4hour" : (tf === "15m" ? "15min" : "1hour"));
    const secMap = { "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
    for (let kTry = 0; kTry < 2; kTry++) {
      try {
        const endSec = Math.floor(Date.now() / 1000);
        const startSec = endSec - (520 * (secMap[tf] || 900));
        const kUrl = ["https://", "api.kucoin.", "com/api/v1/market/candles?type=", kTf, "&symbol=", kPair, "&startAt=", startSec, "&endAt=", endSec].join("");
        const rk = UrlFetchApp.fetch(kUrl, { muteHttpExceptions: true });
        if (rk.getResponseCode() === 200) {
          const jk = JSON.parse(rk.getContentText());
          const kRows = (jk && jk.data ? jk.data : new Array()).reverse().slice(-500);
          if (kRows.length >= 480) {
            const times = new Array(), opens = new Array(), highs = new Array(), lows = new Array(), closes = new Array(), volumes = new Array();
            kRows.forEach(r => {
              times.push(formatTime(Number(r[0]) * 1000));
              opens.push(parseFloat(r[1]));
              closes.push(parseFloat(r[2]));
              highs.push(parseFloat(r[3]));
              lows.push(parseFloat(r[4]));
              volumes.push(parseFloat(r[5] || 0));
            });
            const slK = ch === "1" ? [0, 250] : (ch === "2" ? [-250] : [0]);
            return { source_exchange: "KuCoin", times: times.slice(...slK), opens: opens.slice(...slK), highs: highs.slice(...slK), lows: lows.slice(...slK), closes: closes.slice(...slK), volumes: volumes.slice(...slK) };
          }
        }
      } catch (ek) {}
    }
    try {
      const cbPair = asset === "BTC" ? "BTC-USD" : "PAXG-USD";
      const cbGran = tf === "1d" ? 86400 : (tf === "4h" ? 14400 : (tf === "15m" ? 900 : 3600));
      const cbUrl = ["https://", "api.exchange.coinbase.", "com/products/", cbPair, "/candles?granularity=", cbGran].join("");
      const rcb = UrlFetchApp.fetch(cbUrl, { headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });
      if (rcb.getResponseCode() === 200) {
        const cbRows = JSON.parse(rcb.getContentText());
        if (Array.isArray(cbRows) && cbRows.length > 50) {
          const times = new Array(), opens = new Array(), highs = new Array(), lows = new Array(), closes = new Array(), volumes = new Array();
          cbRows.reverse().slice(-500).forEach(r => {
            times.push(formatTime(Number(r[0]) * 1000));
            lows.push(parseFloat(r[1]));
            highs.push(parseFloat(r[2]));
            opens.push(parseFloat(r[3]));
            closes.push(parseFloat(r[4]));
            volumes.push(parseFloat(r[5] || 0));
          });
          const slCb = ch === "1" ? [0, 250] : (ch === "2" ? [-250] : [0]);
          return { source_exchange: "Coinbase", times: times.slice(...slCb), opens: opens.slice(...slCb), highs: highs.slice(...slCb), lows: lows.slice(...slCb), closes: closes.slice(...slCb), volumes: volumes.slice(...slCb) };
        }
      }
    } catch (ecb) {}
  }

  const yahooMap = { "BTC": "BTC-USD", "GOLD": "GC%3DF", "SP500": "%5EGSPC", "USDJPY": "JPY%3DX", "OIL": "CL%3DF" };
  if (yahooMap[asset]) {
    let yInterval = "1d", yRange = "5y";
    if (tf === "15m") { yInterval = "15m"; yRange = "7d"; }
    else if (tf === "1h") { yInterval = "60m"; yRange = "3mo"; }
    else if (tf === "4h") { yInterval = "60m"; yRange = "3mo"; }
    const yUrl = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/", yahooMap[asset], "?interval=", yInterval, "&range=", yRange].join("");
    try {
      const res = UrlFetchApp.fetch(yUrl, { headers: { "User-Agent": "Mozilla/5.0" }, muteHttpExceptions: true });
      if (res.getResponseCode() === 200) {
        const json = JSON.parse(res.getContentText());
        const result = json && json.chart && json.chart.result && json.chart.result[0];
        if (result && result.timestamp && result.indicators && result.indicators.quote && result.indicators.quote[0]) {
          const tsList = result.timestamp;
          const q = result.indicators.quote[0];
          const times = new Array(), opens = new Array(), highs = new Array(), lows = new Array(), closes = new Array();
          if (tf === "4h") {
            for (let i = 0; i < tsList.length; i += 4) {
              const chunk = new Array();
              for (let k = i; k < Math.min(i + 4, tsList.length); k++) {
                if (q.close[k] !== null && q.open[k] !== null) chunk.push(k);
              }
              if (chunk.length > 0) {
                times.push(formatTime(tsList[chunk[0]] * 1000));
                opens.push(Number(q.open[chunk[0]]));
                closes.push(Number(q.close[chunk[chunk.length - 1]]));
                highs.push(Math.max.apply(null, chunk.map(idx => Number(q.high[idx]))));
                lows.push(Math.min.apply(null, chunk.map(idx => Number(q.low[idx]))));
              }
            }
          } else {
            for (let i = 0; i < tsList.length; i++) {
              if (q.close[i] === null || q.open[i] === null) continue;
              times.push(formatTime(tsList[i] * 1000));
              opens.push(Number(q.open[i]));
              highs.push(Number(q.high[i]));
              lows.push(Number(q.low[i]));
              closes.push(Number(q.close[i]));
            }
          }
          if (closes.length > 10) {
            const t5 = times.slice(-500), o5 = opens.slice(-500), h5 = highs.slice(-500), l5 = lows.slice(-500), c5 = closes.slice(-500);
            const slY = ch === "1" ? [0, 250] : (ch === "2" ? [-250] : [0]);
            return {
              source_exchange: "Yahoo Finance",
              times: t5.slice(...slY),
              opens: o5.slice(...slY),
              highs: h5.slice(...slY),
              lows: l5.slice(...slY),
              closes: c5.slice(...slY),
              volumes: new Array(c5.slice(...slY).length).fill(0)
            };
          }
        }
      }
    } catch (eY) { lastTrace += "_YH_ERR:" + String(eY); }
  }

  return { debug_info: lastTrace, closes: new Array() };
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
    if (cnt >= 50) {
      current.charts_cache = current.charts_cache || new Object();
      current.charts_cache[aReq + "_" + tReq] = cData;
      writeStateJson(sh, JSON.stringify(current));
    }
    return ContentService.createTextOutput(JSON.stringify({ ok: cnt >= 50, count: cnt, source_exchange: (cData && cData.source_exchange) || "", debug_info: (cData && cData.debug_info) || "OK" })).setMimeType(ContentService.MimeType.JSON);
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
    if (ep && !current.push_subs.some(ps => String(ps.endpoint || "") === ep)) {
      current.push_subs.push(incoming.subscription);
      if (current.push_subs.length > 5) current.push_subs.shift();
    }
  }

  writeStateJson(sh, JSON.stringify(current));
  return ContentService.createTextOutput(JSON.stringify({ ok: true, btc_price: (current.live_market && current.live_market.current_price) || 0 })).setMimeType(ContentService.MimeType.JSON);
  } catch (postErr) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(postErr) })).setMimeType(ContentService.MimeType.JSON);
  } finally {
    try { lock.releaseLock(); } catch (relErr) {}
  }
}
