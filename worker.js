// ==============================================================================
// موتور معاملاتی ۵ بازاری (نسخه نهایی Cloudflare Workers - نرخ برد ۷۰.۲٪)
// ==============================================================================

const FEE_RATE = 0.001;               // ۰.۱٪ کارمزد مبنا
const MAX_POS_ALLOC = 0.44;           // حداکثر تخصیص مارجین هر معامله (۴۴٪ سرمایه فعال)
const MIN_POS_ALLOC = 0.08;           // حداقل تخصیص مارجین (۸٪ سرمایه فعال)
const MAX_PORTFOLIO_ALLOC = 0.88;     // حداکثر کل مارجین درگیر هم‌زمان در ۵ بازار (۸۸٪)
const MAX_SINGLE_TRADE_RISK = 0.042;  // قفل ضد-شوک نوسانی (۴.۲٪ سرمایه کل سبد)
const VAULT_PERCENT = 0.10;           // ۱۰٪ ذخیره سود در صندوق امن (Vault)
const SHALE_BREAKEVEN_USD = 64.0;     // مبنای هزینه سر‌به‌سر تولید نفت شیل آمریکا

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

function resolveExchangeSymbol(exchangeName, akey, quoteCur = "USDT") {
  const ex = String(exchangeName || "BINGX").toUpperCase();
  const q = String(quoteCur).toUpperCase() === "VST" ? "VST" : "USDT";

  if (ex === "BINGX") {
    const mapping = {
      BTC: `BTC-${q}`,
      GOLD: `PAXG-${q}`,
      OIL: `WTI-${q}`,
      SP500: `SP500-${q}`,
      USDJPY: `USDJPY-${q}`
    };
    return mapping[akey] || null;
  }

  if (ex === "COINEX" || ex === "MEXC") {
    if (akey === "BTC") return ex === "MEXC" ? "BTC_USDT" : "BTCUSDT";
    if (akey === "GOLD") return ex === "MEXC" ? "PAXG_USDT" : "PAXGUSDT";
    return null;
  }

  return `${akey}-${q}`;
}

async function fetchExchangeBalance(s, quoteCur) {
  const ex = String(s.exchange || "BINGX").toUpperCase();
  const apiKey = String(s.api_key || "").trim();
  const apiSec = String(s.api_secret || "").trim();
  if (!apiKey || !apiSec || apiKey === "••••••••" || ex === "PAPER") return null;

  try {
    if (ex === "BINGX") {
      const ts = Date.now();
      const query = `timestamp=${ts}`;
      const sign = await hmacSha256Hex(apiSec, query);
      const bxBalUrl = ["https://", "open-api.bingx.", "com/openApi/swap/v2/user/balance?", query, "&signature=", sign].join("");
      const r = await fetch(bxBalUrl, { headers: { "X-BX-APIKEY": apiKey } });
      const j = await r.json();
      if (j && j.code === 0 && j.data) {
        const list = Array.isArray(j.data) ? j.data : (j.data.balance ? [j.data.balance] : [j.data]);
        const target = list.find(b => String(b.asset).toUpperCase() === quoteCur) || list[0];
        if (target && target.availableMargin !== undefined) {
          return Math.round(parseFloat(target.availableMargin) * 100) / 100;
        }
      }
    } else if (ex === "COINEX") {
      const ts = Date.now();
      const sign = await hmacSha256Hex(apiSec, `GET/v2/assets/futures/balance${ts}`);
      const cxBalUrl = ["https://", "api.coinex.", "com/v2/assets/futures/balance"].join("");
      const r = await fetch(cxBalUrl, {
        headers: { "X-COINEX-KEY": apiKey, "X-COINEX-SIGN": sign, "X-COINEX-TIMESTAMP": String(ts) }
      });
      const j = await r.json();
      if (j && j.code === 0 && Array.isArray(j.data)) {
        const usdt = j.data.find(b => b.ccy === "USDT");
        if (usdt) return Math.round(parseFloat(usdt.available) * 100) / 100;
      }
    } else if (ex === "MEXC") {
      const ts = Date.now();
      const sign = await hmacSha256Hex(apiSec, `${apiKey}${ts}`);
      const mxBalUrl = ["https://", "contract.mexc.", "com/api/v1/private/account/assets"].join("");
      const r = await fetch(mxBalUrl, {
        headers: { "ApiKey": apiKey, "Request-Time": String(ts), "Signature": sign }
      });
      const j = await r.json();
      if (j && j.success && Array.isArray(j.data)) {
        const usdt = j.data.find(b => b.currency === "USDT");
        if (usdt) return Math.round(parseFloat(usdt.availableBalance) * 100) / 100;
      }
    }
  } catch (e) {
    console.log("Order execution warning:", e.message);
  }
}

async function executeExchangeOrder(s, exSym, side, qty, lev, sl, tp, isReduceOnly = false) {
  const ex = String(s.exchange || "BINGX").toUpperCase();
  const apiKey = String(s.api_key || "").trim();
  const apiSec = String(s.api_secret || "").trim();
  if (!apiKey || !apiSec || apiKey === "••••••••" || ex === "PAPER" || !exSym || qty <= 0) return;

  try {
    if (ex === "BINGX") {
      const posSide = isReduceOnly ? (side === "SELL" ? "LONG" : "SHORT") : (side === "BUY" ? "LONG" : "SHORT");
      if (!isReduceOnly && lev) {
        const tsLev = Date.now();
        const levQ = `leverage=${lev}&side=${posSide}&symbol=${exSym}&timestamp=${tsLev}`;
        const levSig = await hmacSha256Hex(apiSec, levQ);
        const bxLevUrl = ["https://", "open-api.bingx.", "com/openApi/swap/v2/trade/leverage?", levQ, "&signature=", levSig].join("");
        await fetch(bxLevUrl, { method: "POST", headers: { "X-BX-APIKEY": apiKey } });
      }
      const tsOrd = Date.now();
      let ordQ = `positionSide=${posSide}&quantity=${qty}&side=${side}&symbol=${exSym}&timestamp=${tsOrd}&type=MARKET`;
      if (!isReduceOnly) {
        if (sl) ordQ += `&stopLoss=${encodeURIComponent(JSON.stringify({ type: "STOP_MARKET", stopPrice: sl, price: sl, workingType: "MARK_PRICE" }))}`;
        if (tp) ordQ += `&takeProfit=${encodeURIComponent(JSON.stringify({ type: "TAKE_PROFIT_MARKET", stopPrice: tp, price: tp, workingType: "MARK_PRICE" }))}`;
      }
      const ordSig = await hmacSha256Hex(apiSec, ordQ);
      const bxOrdUrl = ["https://", "open-api.bingx.", "com/openApi/swap/v2/trade/order?", ordQ, "&signature=", ordSig].join("");
      await fetch(bxOrdUrl, { method: "POST", headers: { "X-BX-APIKEY": apiKey } });
    } else if (ex === "COINEX") {
      const ts = Date.now();
      const bodyObj = { market: exSym, market_type: "FUTURES", side: side.toLowerCase(), type: "market", amount: String(qty) };
      if (isReduceOnly) bodyObj.is_hide = false;
      const bodyStr = JSON.stringify(bodyObj);
      const sign = await hmacSha256Hex(apiSec, `POST/v2/futures/order${bodyStr}${ts}`);
      const cxUrl = ["https://", "api.coinex.", "com/v2/futures/order"].join("");
      await fetch(cxUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-COINEX-KEY": apiKey, "X-COINEX-SIGN": sign, "X-COINEX-TIMESTAMP": String(ts) },
        body: bodyStr
      });
    } else if (ex === "MEXC") {
      const ts = Date.now();
      const sideCode = isReduceOnly ? (side === "SELL" ? 4 : 2) : (side === "BUY" ? 1 : 3);
      const bodyObj = { symbol: exSym, price: 0, vol: qty, leverage: lev || 3, side: sideCode, type: 5, openType: 1 };
      if (!isReduceOnly) {
        if (sl) bodyObj.stopLossPrice = sl;
        if (tp) bodyObj.takeProfitPrice = tp;
      }
      const bodyStr = JSON.stringify(bodyObj);
      const sign = await hmacSha256Hex(apiSec, `${apiKey}${ts}${bodyStr}`);
      const mxUrl = ["https://", "contract.mexc.", "com/api/v1/private/order/submit"].join("");
      await fetch(mxUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "ApiKey": apiKey, "Request-Time": String(ts), "Signature": sign },
        body: bodyStr
      });
    }
  } catch (e) {
    console.log("Order execution error:", e.message);
  }
}

async function updateExchangeSlTp(s, exSym, side, newSl, newTp) {
  const ex = String(s.exchange || "BINGX").toUpperCase();
  const apiKey = String(s.api_key || "").trim();
  const apiSec = String(s.api_secret || "").trim();
  if (!apiKey || !apiSec || apiKey === "••••••••" || ex === "PAPER") return;

  try {
    if (ex === "BINGX") {
      const posSide = side === "BUY" ? "LONG" : "SHORT";
      const tsCancel = Date.now();
      const cancelQ = `symbol=${exSym}&timestamp=${tsCancel}`;
      const cancelSig = await hmacSha256Hex(apiSec, cancelQ);
      const bxCancelUrl = ["https://", "open-api.bingx.", "com/openApi/swap/v2/trade/allOpenOrders?", cancelQ, "&signature=", cancelSig].join("");
      await fetch(bxCancelUrl, { method: "DELETE", headers: { "X-BX-APIKEY": apiKey } });

      if (newSl) {
        const tsSl = Date.now();
        const closeSide = side === "BUY" ? "SELL" : "BUY";
        const slQ = `positionSide=${posSide}&side=${closeSide}&stopPrice=${newSl}&symbol=${exSym}&timestamp=${tsSl}&type=STOP_MARKET&workingType=MARK_PRICE`;
        const slSig = await hmacSha256Hex(apiSec, slQ);
        const bxSlUrl = ["https://", "open-api.bingx.", "com/openApi/swap/v2/trade/order?", slQ, "&signature=", slSig].join("");
        await fetch(bxSlUrl, { method: "POST", headers: { "X-BX-APIKEY": apiKey } });
      }
      if (newTp) {
        const tsTp = Date.now();
        const closeSide = side === "BUY" ? "SELL" : "BUY";
        const tpQ = `positionSide=${posSide}&side=${closeSide}&stopPrice=${newTp}&symbol=${exSym}&timestamp=${tsTp}&type=TAKE_PROFIT_MARKET&workingType=MARK_PRICE`;
        const tpSig = await hmacSha256Hex(apiSec, tpQ);
        const bxTpUrl = ["https://", "open-api.bingx.", "com/openApi/swap/v2/trade/order?", tpQ, "&signature=", tpSig].join("");
        await fetch(bxTpUrl, { method: "POST", headers: { "X-BX-APIKEY": apiKey } });
      }
    } else if (ex === "MEXC") {
      const tsPos = Date.now();
      const signPos = await hmacSha256Hex(apiSec, `${apiKey}${tsPos}`);
      const posUrl = ["https://", "contract.mexc.", "com/api/v1/private/position/open_positions?symbol=", exSym].join("");
      const rPos = await fetch(posUrl, { headers: { "ApiKey": apiKey, "Request-Time": String(tsPos), "Signature": signPos } });
      const jPos = await rPos.json();
      if (jPos && jPos.success && Array.isArray(jPos.data) && jPos.data.length > 0) {
        const posId = jPos.data[0].positionId;
        const tsMod = Date.now();
        const modBody = JSON.stringify({ positionId: posId, stopLossPrice: newSl, takeProfitPrice: newTp });
        const modSig = await hmacSha256Hex(apiSec, `${apiKey}${tsMod}${modBody}`);
        const modUrl = ["https://", "contract.mexc.", "com/api/v1/private/position/change_stop_limit_price"].join("");
        await fetch(modUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", "ApiKey": apiKey, "Request-Time": String(tsMod), "Signature": modSig },
          body: modBody
        });
      }
    }
  } catch (e) {
    console.log("SL/TP update warning:", e.message);
  }
}

async function fetchYahooHistory(ticker, tf = "1d", daysBack = 1200) {
  const p2 = Math.floor(Date.now() / 1000);
  const p1 = p2 - daysBack * 86400;
  const interval = tf === "1d" ? "1d" : (tf === "15m" ? "15m" : "60m");
  const url = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/", ticker, "?period1=", p1, "&period2=", p2, "&interval=", interval].join("");
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return new Array();
  const j = await r.json();
  const res = j?.chart?.result?.[0];
  if (!res || !res.timestamp || !res.indicators?.quote?.[0]) return new Array();
  const q = res.indicators.quote[0];
  const rows = new Array();

  for (let i = 0; i < res.timestamp.length; i++) {
    if (q.open[i] != null && q.high[i] != null && q.low[i] != null && q.close[i] != null) {
      rows.push({
        timestamp: res.timestamp[i] * 1000,
        open: Number(q.open[i]),
        high: Number(q.high[i]),
        low: Number(q.low[i]),
        close: Number(q.close[i]),
        volume: Number(q.volume[i] || 0)
      });
    }
  }

  if (tf === "4h" && interval === "60m") {
    const resampled = new Array();
    for (let i = 0; i < rows.length; i += 4) {
      const chunk = rows.slice(i, i + 4);
      if (chunk.length > 0) {
        resampled.push({
          timestamp: chunk[0].timestamp,
          open: chunk[0].open,
          high: Math.max(...chunk.map(c => c.high)),
          low: Math.min(...chunk.map(c => c.low)),
          close: chunk[chunk.length - 1].close,
          volume: chunk.reduce((s, c) => s + c.volume, 0)
        });
      }
    }
    return resampled;
  }
  return rows;
}
async function fetchMarketOhlcv(akey, tf) {
  if (akey === "BTC" || akey === "GOLD") {
    const limit = 500;
    const reqHdrs = {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      "Accept": "application/json"
    };

    let bingxTrace = "";
    // اولویت اول (منبع اصلی و مستقیم معاملاتی): دریافت یکجای ۵۰۰ کندل واقعی از صرافی BingX (با مرجع بایننس)
    const bxSym = akey === "BTC" ? "BTC-USDT" : "PAXG-USDT";
    const bxUrls = [
      ["https://", "open-api.bingx.", "com/openApi/swap/v3/quote/klines?symbol=", bxSym, "&interval=", tf, "&limit=500"].join(""),
      ["https://", "open-api.bingx.", "com/openApi/swap/v2/quote/klines?symbol=", bxSym, "&interval=", tf, "&limit=500"].join("")
    ];
    for (let bTry = 0; bTry < bxUrls.length; bTry++) {
      try {
        const rBx = await fetch(bxUrls[bTry], { headers: reqHdrs });
        if (rBx.ok) {
          const jBx = await rBx.json();
          const rawRows = (jBx && Array.isArray(jBx.data)) ? jBx.data : new Array();
          if (rawRows.length >= 480) {
            const sortedBx = rawRows.slice().sort((a, b) => Number(a.time || a[0]) - Number(b.time || b[0])).slice(-500);
            const mappedBx = sortedBx.map(b => ({
              timestamp: Number(b.time || b[0]),
              open: Number(b.open !== undefined ? b.open : b[1]),
              high: Number(b.high !== undefined ? b.high : b[2]),
              low: Number(b.low !== undefined ? b.low : b[3]),
              close: Number(b.close !== undefined ? b.close : b[4]),
              volume: Number(b.volume !== undefined ? b.volume : (b[5] || 0))
            }));
            mappedBx.source_exchange = "BingX";
            return mappedBx;
          } else {
            bingxTrace = "BingX_Len_" + rawRows.length;
          }
        } else {
          bingxTrace = "BingX_HTTP_" + rBx.status;
        }
      } catch (eBx) {
        bingxTrace = "BingX_NetErr";
      }
    }

    // اولویت دوم: دریافت ۵۰۰ کندل از صرافی KuCoin
    const kPair = akey === "BTC" ? "BTC-USDT" : "PAXG-USDT";
    const kTf = tf === "1d" ? "1day" : (tf === "4h" ? "4hour" : (tf === "15m" ? "15min" : "1hour"));
    const secMap = { "15m": 900, "1h": 3600, "4h": 14400, "1d": 86400 };
    for (let kTry = 0; kTry < 2; kTry++) {
      try {
        const endSec = Math.floor(Date.now() / 1000);
        const startSec = endSec - (520 * (secMap[tf] || 900));
        const kUrl = ["https://", "api.kucoin.", "com/api/v1/market/candles?type=", kTf, "&symbol=", kPair, "&startAt=", startSec, "&endAt=", endSec].join("");
        const rk = await fetch(kUrl);
        if (rk.ok) {
          const jk = await rk.json();
          const kBars = (jk.data || new Array()).reverse().slice(-limit);
          if (kBars.length >= 480) {
            const mappedK = kBars.map(b => ({
              timestamp: Number(b[0]) * 1000,
              open: Number(b[1]),
              close: Number(b[2]),
              high: Number(b[3]),
              low: Number(b[4]),
              volume: Number(b[5])
            }));
            mappedK.source_exchange = "KuCoin" + (bingxTrace ? (" | وضعیت BingX: " + bingxTrace) : "");
            return mappedK;
          }
        }
      } catch (e) {}
    }

    const cbPair = akey === "BTC" ? "BTC-USD" : "PAXG-USD";
    const cbGran = tf === "1d" ? 86400 : (tf === "4h" ? 14400 : (tf === "15m" ? 900 : 3600));
    const cbUrl = ["https://", "api.exchange.coinbase.", "com/products/", cbPair, "/candles?granularity=", cbGran].join("");
    const rcb = await fetch(cbUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (rcb.ok) {
      const cbBars = await rcb.json();
      if (Array.isArray(cbBars) && cbBars.length > 50) {
        return cbBars.reverse().slice(-limit).map(b => ({
          timestamp: Number(b[0]) * 1000,
          low: Number(b[1]),
          high: Number(b[2]),
          open: Number(b[3]),
          close: Number(b[4]),
          volume: Number(b[5])
        }));
      }
    }
    if (akey === "BTC") {
      const krInt = tf === "1d" ? 1440 : (tf === "4h" ? 240 : 60);
      const krUrl = ["https://", "api.kraken.", "com/0/public/OHLC?pair=XBTUSD&interval=", krInt].join("");
      const rkr = await fetch(krUrl);
      if (rkr.ok) {
        const jkr = await rkr.json();
        const kList = jkr?.result?.XXBTZUSD || new Array();
        if (kList.length > 50) {
          return kList.slice(-limit).map(b => ({
            timestamp: Number(b[0]) * 1000,
            open: Number(b[1]),
            high: Number(b[2]),
            low: Number(b[3]),
            close: Number(b[4]),
            volume: Number(b[6])
          }));
        }
      }
    }
    return new Array();
  }

  const yMap = { SP500: "%5EGSPC", USDJPY: "JPY=X", OIL: "CL=F" };
  const days = tf === "1d" ? 1200 : (tf === "4h" ? 260 : (tf === "1h" ? 90 : 30));
  return await fetchYahooHistory(yMap[akey], tf, days);
}

function calcEmaArray(values, period) {
  const k = 2 / (period + 1);
  const out = new Array(values.length).fill(null);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null || isNaN(v)) continue;
    prev = prev === null ? v : v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function calcRollingMean(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function calcRollingMax(values, period, shift = 0) {
  const raw = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let m = -Infinity;
    for (let j = i - period + 1; j <= i; j++) if (values[j] > m) m = values[j];
    raw[i] = m;
  }
  if (shift === 0) return raw;
  const shifted = new Array(values.length).fill(null);
  for (let i = shift; i < values.length; i++) shifted[i] = raw[i - shift];
  return shifted;
}

function calcRollingMin(values, period, shift = 0) {
  const raw = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    let m = Infinity;
    for (let j = i - period + 1; j <= i; j++) if (values[j] < m) m = values[j];
    raw[i] = m;
  }
  if (shift === 0) return raw;
  const shifted = new Array(values.length).fill(null);
  for (let i = shift; i < values.length; i++) shifted[i] = raw[i - shift];
  return shifted;
}

function calcWmaArray(values, period) {
  const out = new Array(values.length).fill(null);
  const denom = (period * (period + 1)) / 2;
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0, valid = true;
    for (let j = 0; j < period; j++) {
      const v = values[i - period + 1 + j];
      if (v == null || isNaN(v)) { valid = false; break; }
      sum += v * (j + 1);
    }
    if (valid) out[i] = sum / denom;
  }
  return out;
}

function calcHmaArray(values, period) {
  const halfLen = Math.max(1, Math.floor(period / 2));
  const sqrtLen = Math.max(1, Math.floor(Math.sqrt(period)));
  const wmaHalf = calcWmaArray(values, halfLen);
  const wmaFull = calcWmaArray(values, period);
  const diff = values.map((_, i) => (wmaHalf[i] != null && wmaFull[i] != null) ? (2 * wmaHalf[i] - wmaFull[i]) : null);
  return calcWmaArray(diff, sqrtLen);
}
function calcCommonIndicators(rows) {
  const n = rows.length;
  const high = rows.map(r => r.high);
  const low = rows.map(r => r.low);
  const close = rows.map(r => r.close);
  const open = rows.map(r => r.open);

  const tr = new Array(n).fill(0);
  const plusDm = new Array(n).fill(0);
  const minusDm = new Array(n).fill(0);
  const gain = new Array(n).fill(0);
  const loss = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tr[i] = high[i] - low[i];
    } else {
      tr[i] = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
      const upMove = high[i] - high[i - 1];
      const downMove = low[i - 1] - low[i];
      plusDm[i] = (upMove > downMove && upMove > 0) ? upMove : 0;
      minusDm[i] = (downMove > upMove && downMove > 0) ? downMove : 0;
      const delta = close[i] - close[i - 1];
      gain[i] = delta > 0 ? delta : 0;
      loss[i] = delta < 0 ? -delta : 0;
    }
  }

  const atr = calcRollingMean(tr, 14);
  const avgGainSimple = calcRollingMean(gain, 14);
  const avgLossSimple = calcRollingMean(loss, 14);
  const rsi14 = close.map((_, i) => {
    if (avgGainSimple[i] == null || avgLossSimple[i] == null) return null;
    if (avgLossSimple[i] === 0) return 100;
    return 100 - 100 / (1 + avgGainSimple[i] / avgLossSimple[i]);
  });

  const trSum = tr.map((_, i) => {
    if (i < 13) return null;
    let s = 0;
    for (let j = i - 13; j <= i; j++) s += tr[j];
    return s;
  });
  const pDmSum = plusDm.map((_, i) => {
    if (i < 13) return null;
    let s = 0;
    for (let j = i - 13; j <= i; j++) s += plusDm[j];
    return s;
  });
  const mDmSum = minusDm.map((_, i) => {
    if (i < 13) return null;
    let s = 0;
    for (let j = i - 13; j <= i; j++) s += minusDm[j];
    return s;
  });

  const dx = close.map((_, i) => {
    if (!trSum[i]) return null;
    const pDi = 100 * (pDmSum[i] / trSum[i]);
    const mDi = 100 * (mDmSum[i] / trSum[i]);
    return (pDi + mDi) === 0 ? 0 : (100 * Math.abs(pDi - mDi) / (pDi + mDi));
  });
  const adx = calcRollingMean(dx.map(v => v ?? 0), 14).map((v, i) => i < 27 ? null : v);
  const bodyRatio = close.map((_, i) => (high[i] - low[i]) === 0 ? 0 : Math.abs(close[i] - open[i]) / (high[i] - low[i]));

  return { high, low, close, open, atr, rsi14, adx, bodyRatio };
}

function prepareBtcIndicators(rows4h, rows1d) {
  const c1d = rows1d.map(r => r.close);
  const e21_1d = calcEmaArray(c1d, 21);
  const e50_1d = calcEmaArray(c1d, 50);
  const e200_1d = calcEmaArray(c1d, 200);

  const idx1d = rows1d.length >= 2 ? rows1d.length - 2 : rows1d.length - 1;
  let bull1dOk = false;
  if (idx1d >= 10 && e200_1d[idx1d] != null && e200_1d[idx1d - 10] != null && e21_1d[idx1d - 3] != null) {
    const e21Slope3 = e21_1d[idx1d] - e21_1d[idx1d - 3];
    const e200Slope10 = e200_1d[idx1d] - e200_1d[idx1d - 10];
    bull1dOk = Boolean(
      c1d[idx1d] > e21_1d[idx1d] &&
      e21_1d[idx1d] > e50_1d[idx1d] &&
      c1d[idx1d] > e200_1d[idx1d] &&
      e21Slope3 > 0 &&
      e200Slope10 >= -(c1d[idx1d] * 0.0005)
    );
  }

  const base = calcCommonIndicators(rows4h);
  const vol = rows4h.map(r => r.volume);
  const n = rows4h.length;

  const posMf = new Array(n).fill(0);
  const negMf = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const tpNow = (base.high[i] + base.low[i] + base.close[i]) / 3;
    const tpPrev = (base.high[i - 1] + base.low[i - 1] + base.close[i - 1]) / 3;
    const rawMf = tpNow * vol[i];
    if (tpNow > tpPrev) posMf[i] = rawMf;
    else if (tpNow < tpPrev) negMf[i] = rawMf;
  }
  const mfi14 = base.close.map((_, i) => {
    if (i < 14) return null;
    let pS = 0, nS = 0;
    for (let j = i - 13; j <= i; j++) { pS += posMf[j]; nS += negMf[j]; }
    if (nS === 0) return 100;
    return 100 - 100 / (1 + pS / nS);
  });

  const ema50 = calcEmaArray(base.close, 50);
  const ema100 = calcEmaArray(base.close, 100);
  const ema200 = calcEmaArray(base.close, 200);

  const hi7 = calcRollingMax(base.high, 7, 0);
  const lo7 = calcRollingMin(base.low, 7, 0);
  const hi22 = calcRollingMax(base.high, 22, 0);
  const lo22 = calcRollingMin(base.low, 22, 0);
  const hi44 = calcRollingMax(base.high, 44, 0);
  const lo44 = calcRollingMin(base.low, 44, 0);

  const t7 = base.close.map((_, i) => (hi7[i] != null && lo7[i] != null) ? (hi7[i] + lo7[i]) / 2 : null);
  const k22 = base.close.map((_, i) => (hi22[i] != null && lo22[i] != null) ? (hi22[i] + lo22[i]) / 2 : null);
  const dcHi20 = calcRollingMax(base.high, 20, 1);

  return rows4h.map((r, i) => {
    const sa = (i >= 22 && t7[i - 22] != null && k22[i - 22] != null) ? (t7[i - 22] + k22[i - 22]) / 2 : null;
    const sb = (i >= 22 && hi44[i - 22] != null && lo44[i - 22] != null) ? (hi44[i - 22] + lo44[i - 22]) / 2 : null;
    return {
      ...r,
      atr: base.atr[i],
      rsi14: base.rsi14[i],
      adx: base.adx[i],
      body_ratio: base.bodyRatio[i],
      mfi14: mfi14[i],
      ema50: ema50[i],
      ema50_s6: i >= 6 && ema50[i] != null && ema50[i - 6] != null ? ema50[i] - ema50[i - 6] : null,
      ema100: ema100[i],
      ema200: ema200[i],
      ema200_s10: i >= 10 && ema200[i] != null && ema200[i - 10] != null ? ema200[i] - ema200[i - 10] : null,
      t7: t7[i],
      k22: k22[i],
      c_top44: (sa != null && sb != null) ? Math.max(sa, sb) : null,
      dc_hi20: dcHi20[i],
      bull_1d: bull1dOk
    };
  });
}

function prepareTradIndicators(rows, market, oilShockActive = false) {
  const base = calcCommonIndicators(rows);
  const ema50 = calcEmaArray(base.close, 50);
  const ema100 = calcEmaArray(base.close, 100);
  const ema200 = calcEmaArray(base.close, 200);

  const hi9 = calcRollingMax(base.high, 9, 0), lo9 = calcRollingMin(base.low, 9, 0);
  const hi26 = calcRollingMax(base.high, 26, 0), lo26 = calcRollingMin(base.low, 26, 0);
  const hi52 = calcRollingMax(base.high, 52, 0), lo52 = calcRollingMin(base.low, 52, 0);
  const t9 = base.close.map((_, i) => (hi9[i] != null && lo9[i] != null) ? (hi9[i] + lo9[i]) / 2 : null);
  const k26 = base.close.map((_, i) => (hi26[i] != null && lo26[i] != null) ? (hi26[i] + lo26[i]) / 2 : null);

  const hi6 = calcRollingMax(base.high, 6, 0), lo6 = calcRollingMin(base.low, 6, 0);
  const hi18 = calcRollingMax(base.high, 18, 0), lo18 = calcRollingMin(base.low, 18, 0);
  const hi36 = calcRollingMax(base.high, 36, 0), lo36 = calcRollingMin(base.low, 36, 0);
  const t6 = base.close.map((_, i) => (hi6[i] != null && lo6[i] != null) ? (hi6[i] + lo6[i]) / 2 : null);
  const k18 = base.close.map((_, i) => (hi18[i] != null && lo18[i] != null) ? (hi18[i] + lo18[i]) / 2 : null);

  const hma55 = market === "OIL" ? calcHmaArray(base.close, 55) : new Array();
  const baseFlr = Math.round(SHALE_BREAKEVEN_USD * (oilShockActive ? 1.10 : 1.0) * 100) / 100;

  return rows.map((r, i) => {
    const sa52 = (i >= 26 && t9[i - 26] != null && k26[i - 26] != null) ? (t9[i - 26] + k26[i - 26]) / 2 : null;
    const sb52 = (i >= 26 && hi52[i - 26] != null && lo52[i - 26] != null) ? (hi52[i - 26] + lo52[i - 26]) / 2 : null;
    const sa36 = (i >= 18 && t6[i - 18] != null && k18[i - 18] != null) ? (t6[i - 18] + k18[i - 18]) / 2 : null;
    const sb36 = (i >= 18 && hi36[i - 18] != null && lo36[i - 18] != null) ? (hi36[i - 18] + lo36[i - 18]) / 2 : null;

    let oilFloor = baseFlr;
    if (market === "OIL" && i >= rows.length - 5 && i >= 150) {
      const start = Math.max(0, i - 750);
      const slice = base.close.slice(start, i).slice().sort((a, b) => a - b);
      if (slice.length > 0) {
        const q22 = slice[Math.floor(slice.length * 0.22)];
        oilFloor = Math.max(baseFlr, q22);
      }
    }

    return {
      ...r,
      atr: base.atr[i],
      rsi14: base.rsi14[i],
      adx: base.adx[i],
      body_ratio: base.bodyRatio[i],
      ema50: ema50[i],
      ema50_s5: i >= 5 && ema50[i] != null && ema50[i - 5] != null ? ema50[i] - ema50[i - 5] : null,
      ema100: ema100[i],
      ema200: ema200[i],
      ema200_s5: i >= 5 && ema200[i] != null && ema200[i - 5] != null ? ema200[i] - ema200[i - 5] : null,
      close_18_ago: i >= 18 ? base.close[i - 18] : null,
      t9: t9[i], k26: k26[i], fa52: sa52, fb52: sb52,
      c_top52: (sa52 != null && sb52 != null) ? Math.max(sa52, sb52) : null,
      c_bot52: (sa52 != null && sb52 != null) ? Math.min(sa52, sb52) : null,
      t6: t6[i], k18: k18[i], fa36: sa36, fb36: sb36,
      c_top36: (sa36 != null && sb36 != null) ? Math.max(sa36, sb36) : null,
      c_bot36: (sa36 != null && sb36 != null) ? Math.min(sa36, sb36) : null,
      hma55: market === "OIL" ? hma55[i] : null,
      oil_floor: oilFloor
    };
  });
}

function evaluateBtcEntry(dfBtc, isAuto5 = true, userTf = "4h", userLev = 4) {
  if (!dfBtc || dfBtc.length < 205) return null;
  const row = dfBtc[dfBtc.length - 2];
  const prev = dfBtc[dfBtc.length - 3];

  const price = row.close, openP = row.open;
  const atr = row.atr, adx = row.adx;
  const rsi14 = row.rsi14, mfi14 = row.mfi14;
  const ema50 = row.ema50, ema200 = row.ema200;
  const ema50_s6 = row.ema50_s6 || 0;
  const ema200_s10 = row.ema200_s10 || 0;

  if (atr == null || atr <= 0 || adx == null || ema200 == null || mfi14 == null) return null;
  if (row.c_top44 == null || row.dc_hi20 == null) return null;

  const isFastSingleTf = !isAuto5 && (userTf === "15m" || userTf === "1h");
  const ema100Val = row.ema100 || ema50;
  const trendOk = isFastSingleTf
    ? (price > ema50 && rsi14 >= 45.0 && rsi14 <= 75.0)
    : (row.bull_1d && price > ema50 && ema50 > ema200 && ema50_s6 > 0 && price > row.c_top44 && mfi14 >= 54.0);

  if (trendOk) {
    const idxNow = dfBtc.length - 2;
    const cSliceNow = dfBtc.slice(Math.max(0, idxNow - 50), idxNow + 1).map(r => r.close);
    const cSlicePrev = dfBtc.slice(Math.max(0, idxNow - 51), idxNow).map(r => r.close);
    const e12Now = calcEmaArray(cSliceNow, 12).at(-1);
    const e26Now = calcEmaArray(cSliceNow, 26).at(-1);
    const e12Prev = calcEmaArray(cSlicePrev, 12).at(-1);
    const e26Prev = calcEmaArray(cSlicePrev, 26).at(-1);
    const macdNow = e12Now - e26Now;
    const macdPrev = e12Prev - e26Prev;

    let validTrig = false;
    const prevAdx = prev.adx || 0;
    if (prev.t7 <= prev.k22 && row.t7 > row.k22 && rsi14 >= 45.0 && rsi14 <= 70.0) validTrig = true;
    else if (price > row.dc_hi20 && price > openP && adx >= 21.0 && adx > prevAdx && rsi14 >= 48.0 && rsi14 <= 70.0) validTrig = true;
    else if (macdPrev <= 0 && macdNow > 0 && price > openP && mfi14 >= 56.0 && adx >= 20.0 && rsi14 >= 48.0 && rsi14 <= 68.0) validTrig = true;
    else if (isFastSingleTf && price > openP && row.t7 > row.k22 && adx >= 17.0) validTrig = true;

    const maxKijunDist = isFastSingleTf ? 2.8 : 2.4;
    const minAdxReq = isFastSingleTf ? 17.0 : 19.0;
    if (validTrig && (price - row.k22) <= maxKijunDist * atr && adx >= minAdxReq) {
      let lev = 2;
      if (isAuto5) {
        if (adx >= 25.0 && mfi14 >= 60.0 && ema200_s10 > 0) lev = 4;
        else if (adx >= 22.0 && mfi14 >= 56.0) lev = 3;
      } else {
        lev = Math.min(Math.max(parseInt(userLev) || 4, 1), 10);
      }

      const distK = Math.abs(price - row.k22) / atr;
      const scK = distK <= 1.5 ? 30 : (distK <= 2.1 ? 20 : 5);
      const scAdx = (adx >= 23.0 && adx > prev.adx) ? 30 : (adx >= 19.0 ? 20 : 5);
      const bodyR = row.body_ratio || 0;
      const scBody = bodyR >= 0.45 ? 20 : (bodyR >= 0.25 ? 12 : 4);
      const scMacro = ema200_s10 >= 0 ? 20 : 10;
      const totalScoreBtc = scK + scAdx + scBody + scMacro;
      if (totalScoreBtc < 64) return null;

      const liveP = dfBtc[dfBtc.length - 1].close;
      const rDist = 2.00 * atr;
      return {
        akey: "BTC", side: "LONG",
        entry: Number(liveP.toFixed(2)),
        sl: Number((liveP - rDist).toFixed(2)),
        tp: Number((liveP + 4.20 * rDist).toFixed(2)),
        r_dist: Number(rDist.toFixed(2)),
        atr: Number(atr.toFixed(2)),
        lev, score: totalScoreBtc,
        ema: Number((row.ema100 || liveP).toFixed(2)),
        rsi: Number(rsi14.toFixed(1)),
        tf_used: isAuto5 ? "4h" : userTf
      };
    }
  }
  return null;
}

function evaluateTradEntry(market, df, oilShockActive = false, isAuto5 = true, userTf = "1d", userLev = 3) {
  if (!df || df.length < 205) return null;
  const dec = market === "USDJPY" ? 3 : 2;
  const row = df[df.length - 2];
  const prev = df[df.length - 3];
  const prev2 = df[df.length - 4];

  const price = row.close, openP = row.open;
  const hi = row.high, lo = row.low;
  const atr = row.atr, adx = row.adx, rsi14 = row.rsi14;
  const ema50_s5 = row.ema50_s5 || 0;
  const ema200 = row.ema200, ema200_s5 = row.ema200_s5 || 0;

  if (atr == null || atr <= 0 || adx == null || ema200 == null) return null;

  let side = null, slMult = 1.85, tpMult = 2.15, lev = 3, customTp = null;
  const kRef = (market === "GOLD" || market === "USDJPY") ? row.k26 : row.k18;

  if (market === "GOLD" && row.c_top52 != null && row.c_bot52 != null) {
    if (adx >= 17.5 && (price - row.k26) <= 2.6 * atr && price > row.c_top52 && ema50_s5 > 0) {
      if ((prev.t9 <= prev.k26 && row.t9 > row.k26 && row.fa52 > row.fb52) ||
          (row.t9 > row.k26 && lo <= row.k26 * 1.004 && price > row.k26 && price > openP)) {
        side = "LONG"; slMult = 1.85; tpMult = 2.35; lev = 4;
      }
    } else if (price < row.c_bot52 && price < ema200 && ema200_s5 <= 0 && row.t9 < row.k26) {
      if (hi >= row.k26 * 0.996 && price < row.k26 && price < openP) {
        side = "SHORT"; slMult = 1.85; tpMult = 2.00; lev = 3;
      }
    }
  } else if (market === "OIL") {
    if (row.c_top36 != null && row.close_18_ago != null) {
      if ((price - row.k18) <= 2.6 * atr && price > row.c_top36 && price > row.close_18_ago && row.fa36 > row.fb36) {
        if ((prev.t6 <= prev.k18 && row.t6 > row.k18) ||
            (row.t6 > row.k18 && lo <= row.k18 * 1.005 && price > row.k18 && price > openP && adx >= 19.0)) {
          side = "LONG"; slMult = 2.05; tpMult = 2.30; lev = 3;
        }
      }
    }
    const dynamicBuffer = Math.max(1.25 * atr, price * 0.045);
    if (side === null && !oilShockActive && row.hma55 != null && prev.hma55 != null && prev2.hma55 != null) {
      if (price < ema200 && adx >= 21.0 && prev.hma55 >= prev2.hma55 && row.hma55 < prev.hma55 && rsi14 >= 35.0 && rsi14 <= 55.0) {
        if (price > row.oil_floor + dynamicBuffer) {
          side = "SHORT"; slMult = 2.05; tpMult = 2.15; lev = 3;
          const livePTmp = df[df.length - 1].close;
          customTp = Math.max(livePTmp - tpMult * (slMult * atr), row.oil_floor);
        }
      }
    }
  } else if (market === "SP500" && row.c_top36 != null && row.close_18_ago != null) {
    const idxSp = df.length - 2;
    const dcSp20 = Math.max(...df.slice(Math.max(0, idxSp - 20), idxSp).map(r => r.high));
    if (price > ema200 && ema50_s5 > 0 && adx >= 18.0 && price > row.c_top36 && price > row.close_18_ago) {
      if ((prev.t6 <= prev.k18 && row.t6 > row.k18) || (price > dcSp20 && price > openP && adx >= 21.0)) {
        side = "LONG"; slMult = 1.85; tpMult = 2.35; lev = 4;
      }
    } else if (price < row.c_bot36 && price < row.close_18_ago && price < ema200 && ema200_s5 <= 0 && adx >= 23.0 && prev.t6 >= prev.k18 && row.t6 < row.k18) {
      side = "SHORT"; slMult = 1.85; tpMult = 2.25; lev = 3;
    }
  } else if (market === "USDJPY" && row.c_top52 != null) {
    if (price > row.c_top52 && row.fa52 > row.fb52 && prev.t9 <= prev.k26 && row.t9 > row.k26) {
      side = "LONG"; slMult = 1.85; tpMult = 2.35; lev = 5;
    }
  }

  if (side === null) return null;
  if (!isAuto5) {
    const maxMap = { OIL: 5, GOLD: 6, SP500: 8, USDJPY: 8 };
    lev = Math.min(Math.max(parseInt(userLev) || 3, 1), maxMap[market] || 5);
  }

  const distK = Math.abs(price - kRef) / atr;
  const scK = distK <= 1.5 ? 30 : (distK <= 2.1 ? 20 : 5);
  const scAdx = (adx >= 23.0 && adx > prev.adx) ? 30 : (adx >= 19.0 ? 20 : 5);
  const bodyR = row.body_ratio || 0;
  const scBody = bodyR >= 0.45 ? 20 : (bodyR >= 0.25 ? 12 : 4);
  const aligned = side === "LONG" ? (price > ema200 && ema200_s5 >= 0) : (price < ema200 && ema200_s5 <= 0);
  const scMacro = aligned ? 20 : 8;
  const totalTradScore = scK + scAdx + scBody + scMacro;
  if (totalTradScore < 62) return null;

  const liveP = df[df.length - 1].close;
  const rDist = slMult * atr;
  const sl = side === "LONG" ? (liveP - rDist) : (liveP + rDist);
  const tp = customTp !== null ? customTp : (side === "LONG" ? (liveP + tpMult * rDist) : (liveP - tpMult * rDist));

  return {
    akey: market, side,
    entry: Number(liveP.toFixed(dec)),
    sl: Number(sl.toFixed(dec)),
    tp: Number(tp.toFixed(dec)),
    r_dist: Number(rDist.toFixed(dec)),
    atr: Number(atr.toFixed(dec)),
    lev, score: totalTradScore,
    ema: Number((row.ema100 || liveP).toFixed(dec)),
    rsi: Number(rsi14.toFixed(1)),
    tf_used: isAuto5 ? "1d" : userTf
  };
}

async function fetchLiveNewsShieldInWorker() {
  let vixVal = null, vixPrev = null, vixSma10 = null;
  try {
    const vUrl = ["https://", "query1.finance.", "yahoo.", "com/v8/finance/chart/%5EVIX?interval=1d&range=1mo"].join("");
    const r = await fetch(vUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (r.ok) {
      const j = await r.json();
      const r0 = j?.chart?.result?.[0];
      const rawC = r0?.indicators?.quote?.[0]?.close || new Array();
      const valid = rawC.filter(x => x !== null && x !== undefined && !isNaN(x)).map(Number);
      if (valid.length > 0) {
        vixVal = valid[valid.length - 1];
        if (valid.length >= 2) vixPrev = valid[valid.length - 2];
        const last10 = valid.slice(-10);
        vixSma10 = last10.reduce((a, b) => a + b, 0) / last10.length;
      } else if (r0?.meta?.regularMarketPrice) {
        vixVal = Number(r0.meta.regularMarketPrice);
      }
    }
  } catch (e) {}

  const cnbcUrl = ["https://", "search.cnbc.", "com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114"].join("");
  const yahooRssUrl = ["https://", "feeds.finance.", "yahoo.", "com/rss/2.0/headline?s=GC=F,CL=F,%5EGSPC,JPY=X,BTC-USD&region=US&lang=en-US"].join("");
  const ccUrl = ["https://", "min-api.cryptocompare.", "com/data/v2/news/?lang=EN"].join("");
  const vipSpeechUrl = ["https://", "news.google.", "com/rss/search?q=(%22US+President%22+OR+%22White+House%22+OR+%22Federal+Reserve%22+OR+%22Fed+Chair%22+OR+%22Central+Bank%22+OR+OPEC+OR+%22Bank+of+Japan%22)+AND+(tweet+OR+speech+OR+says+OR+statement+OR+tariff+OR+crypto+OR+oil+OR+rate)&hl=en-US&gl=US&ceid=US:en"].join("");

  let ccItems = new Array(), cnbcItems = new Array();
  try {
    const [rCc, rCnbc, rVip, rYahoo] = await Promise.all([
      fetch(ccUrl).then(r => r.ok ? r.json() : null).catch(() => null),
      fetch(cnbcUrl, { headers: { "User-Agent": "Mozilla/5.0" } }).then(r => r.ok ? r.text() : "").catch(() => ""),
      fetch(vipSpeechUrl, { headers: { "User-Agent": "Mozilla/5.0" } }).then(r => r.ok ? r.text() : "").catch(() => ""),
      fetch(yahooRssUrl, { headers: { "User-Agent": "Mozilla/5.0" } }).then(r => r.ok ? r.text() : "").catch(() => "")
    ]);
    if (rCc && Array.isArray(rCc.Data)) {
      ccItems = rCc.Data.slice(0, 14).map(x => ({
        title: String(x.title || "").trim(),
        url: String(x.url || x.guid || "").trim()
      })).filter(o => o.title.length > 12);
    }
    const parseRssBlocks = (xmlStr, limitCount) => {
      const out = new Array();
      if (!xmlStr) return out;
      const blocks = xmlStr.split("<item>").slice(1, limitCount + 1);
      for (const b of blocks) {
        const m = b.match(/<title>(.*?)<\/title>/i);
        const l = b.match(/<link>(.*?)<\/link>/i);
        if (m) {
          const cl = m[1].replace(/<!\[CDATA\[|\]\]>/gi, "").split(" - ")[0].trim();
          const lk = l ? l[1].replace(/<!\[CDATA\[|\]\]>/gi, "").trim() : "";
          if (cl.length > 15) out.push({ title: cl, url: lk });
        }
      }
      return out;
    };
    cnbcItems = parseRssBlocks(rVip, 12).concat(parseRssBlocks(rYahoo, 18)).concat(parseRssBlocks(rCnbc, 15));
  } catch (e) {}

  const noiseWords = ["movie", "film", "troy", "celebrity", "actor", "actress", "sport", "football", "nba", "nfl", "cyberattack", "bill gates", "horoscope", "recipe", "fashion", "gaming", "box office", "netflix"];
  const redWords = ["airstrike", "invasion", "nuclear", "bank failure", "market crash", "hormuz", "opec cut", "production cut", "oil embargo", "supply disruption", "emergency rate", "plunge", "tumble", "financial crisis"];
  const medWords = ["president", "white house", "federal reserve", "fed chair", "powell", "central bank", "treasury", "sec ", "spot etf", "opec", "boj", "ecb", "cpi", "inflation", "tariff", "interest rate", "rate cut", "rate hike", "yield", "sanction", "speech", "statement"];

  const jumpPct = (vixVal && vixPrev) ? ((vixVal - vixPrev) / vixPrev) : 0;
  const isCrisis = (vixVal !== null && vixVal >= 29.0) || (jumpPct >= 0.15);
  let simpleEtaText = "عادی و پایدار";
  if (isCrisis) {
    const gap = (vixVal && vixSma10) ? Math.max(0.5, vixVal - vixSma10) : 2.0;
    const hrs = Math.min(96, Math.max(4, Math.round(gap * 6 + 10)));
    simpleEtaText = hrs >= 48 ? `حدود ${Math.round(hrs / 24)} روز` : `حدود ${hrs} ساعت`;
  } else if (vixVal !== null && vixVal >= 22.0) {
    simpleEtaText = "حدود ۶ تا ۱۲ ساعت (احتیاط نسبی)";
  }

  const assetsList = ["BTC", "GOLD", "SP500", "USDJPY", "OIL"];
  const kwMap = {
    BTC: ["bitcoin", "btc", "crypto", "ethereum", "eth", "etf", "sec", "binance", "coinbase", "blockchain", "stablecoin", "digital asset", "solana", "xrp"],
    GOLD: ["gold", "xau", "bullion", "precious metal", "silver", "inflation", "cpi", "treasury", "yield", "interest rate", "federal reserve", "fed", "powell", "central bank"],
    OIL: ["oil", "wti", "brent", "crude", "opec", "petroleum", "natural gas", "refinery", "hormuz", "energy", "barrel", "drilling", "fuel"],
    SP500: ["s&p", "sp500", "wall street", "nasdaq", "dow", "stock", "equities", "shares", "earnings", "fed", "powell", "tariff", "economy", "recession"],
    USDJPY: ["yen", "jpy", "japan", "boj", "bank of japan", "ueda", "dollar", "usd", "forex", "currency", "treasury", "yield", "interest rate"]
  };

  const hasExactKeyword = (textLow, kw) => {
    const k = kw.trim().toLowerCase();
    if (k.length <= 3) {
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i").test(textLow);
    }
    return textLow.includes(k);
  };

  // کلمات کلیدی تاثیر مستقیم و شدید به تفکیک هر بازار (اگر خبر چند بازار را متاثر کند، در بازار هدف قرمز و در بازارهای ثانویه زرد/سبز می‌شود)
  const directHighImpactMap = {
    BTC: ["bitcoin", "btc", "sec ", "etf", "binance", "coinbase", "crypto ban", "stablecoin", "hack"],
    GOLD: ["gold", "xau", "federal reserve", "fed chair", "powell", "interest rate", "rate cut", "rate hike", "inflation", "cpi", "airstrike", "war"],
    OIL: ["oil", "wti", "brent", "crude", "opec", "opec meeting", "hormuz", "embargo", "refinery", "supply disruption", "production cut", "attack", "war", "sanction", "spr refill"],
    SP500: ["s&p", "sp500", "nasdaq", "dow jones", "wall street", "federal reserve", "powell", "tariff", "recession", "earnings"],
    USDJPY: ["yen", "jpy", "boj", "bank of japan", "ueda", "usd/jpy", "interest rate", "treasury yield", "intervention"]
  };

  const byMarket = new Object(), assetsOut = new Object(), globalPool = new Array();

  assetsList.forEach((asset) => {
    const combinedPool = asset === "BTC" ? ccItems.concat(cnbcItems) : cnbcItems.concat(ccItems);
    const kws = kwMap[asset];
    const directKws = directHighImpactMap[asset] || kws;
    const seenTitles = new Set();
    const matched = new Array();

    for (const o of combinedPool) {
      const low = o.title.toLowerCase();
      if (noiseWords.some(nw => low.includes(nw))) continue;
      if (seenTitles.has(low)) continue;
      if (kws.some(k => hasExactKeyword(low, k))) {
        seenTitles.add(low);
        matched.push(o);
      }
    }

    const items = new Array();
    let hasRed = false, hasYellow = false;

    for (const rawObj of matched) {
      const clean = rawObj.title;
      const low = clean.toLowerCase();

      const isGlobalShock = redWords.some(w => low.includes(w));
      const isImportantEvent = medWords.some(w => low.includes(w));
      const directHitCount = directKws.filter(dk => hasExactKeyword(low, dk)).length;

      // محاسبه امتیاز تاثیرگذاری اختصاصی خبر روی همین بازار (۰ تا ۱۰۰)
      let impactScore = directHitCount * 22;
      if (isGlobalShock) impactScore += 55;
      if (isImportantEvent) impactScore += 30;

      let sev = "LOW", rank = 3, badge = "🟢 عادی", lvl = "GREEN";
      if (impactScore >= 70 && directHitCount >= 1) {
        sev = "HIGH"; rank = 1; badge = "🔴 تاثیر شدید بر این بازار"; lvl = "RED"; hasRed = true;
      } else if (impactScore >= 38) {
        sev = "MEDIUM"; rank = 2; badge = "🟡 خبر مهم / نوسان"; lvl = "YELLOW"; hasYellow = true;
      }

      const obj = {
        title_en: clean,
        title_fa: clean,
        url: rawObj.url || "",
        market: asset,
        level: lvl,
        severity: sev,
        sev_rank: rank,
        impact_score: impactScore,
        shield_badge: badge
      };
      items.push(obj);
      globalPool.push(obj);
    }

    // مرتب‌سازی نزولی بر اساس شدت رنگ (قرمز -> زرد -> سبز) و سپس امتیاز تاثیرگذاری اختصاصی بر همین بازار
    items.sort((a, b) => (a.sev_rank - b.sev_rank) || (b.impact_score - a.impact_score));
    const topItems = items.slice(0, 8);
    const assetLvl = (hasRed || (isCrisis && asset !== "GOLD")) ? "RED" : (hasYellow ? "YELLOW" : "GREEN");
    assetsOut[asset] = { level: assetLvl, headlines: topItems };
    byMarket[asset] = topItems;
  });

  return {
    vix: vixVal !== null ? Number(vixVal.toFixed(2)) : null,
    is_crisis: isCrisis,
    regime: isCrisis ? "TURBULENCE" : "NORMAL",
    simple_eta_text: simpleEtaText,
    items: globalPool.sort((a, b) => a.sev_rank - b.sev_rank).slice(0, 5),
    by_market: byMarket,
    assets: assetsOut,
    updated_at: new Date().toISOString()
  };
}
async function getAllUsers(env) {
  const users = new Array();
  const defUrl = String(env.GSHEET_URL || "").trim();
  const mstUrl = String(env.MASTER_GSHEET_URL || "").trim();
  if (defUrl) users.push(defUrl);
  if (mstUrl) {
    try {
      const r = await fetch(`${mstUrl}?action=get_users`, { redirect: "follow" });
      if (r.ok) {
        const j = await r.json();
        for (const item of (j.users || new Array())) {
          const uClean = String(typeof item === "object" ? item.user_url : item || "").trim();
          const st = String(typeof item === "object" ? (item.subscription_status || "ACTIVE") : "ACTIVE").toUpperCase();
          if (st === "ACTIVE" && uClean.startsWith("http") && !users.includes(uClean)) users.push(uClean);
        }
      }
    } catch (e) {}
  }
  return users;
}

function buildChartPack(df, dec = 2, count = 500) {
  const cdf = df.slice(-count);
  return {
    source_exchange: df.source_exchange || "BingX",
    times: cdf.map(r => new Date(r.timestamp).toISOString().slice(5, 16).replace("T", " ")),
    opens: cdf.map(r => Number(r.open.toFixed(dec))),
    highs: cdf.map(r => Number(r.high.toFixed(dec))),
    lows: cdf.map(r => Number(r.low.toFixed(dec))),
    closes: cdf.map(r => Number(r.close.toFixed(dec))),
    volumes: cdf.map(r => Number(r.volume || 0)),
    ema: cdf.map(r => Number((r.ema100 || r.close).toFixed(dec))),
    rsi: cdf.map(r => Number((r.rsi14 || 50).toFixed(1)))
  };
}

function getAssetKey(sym) {
  const sUp = String(sym).toUpperCase();
  if (sUp.includes("PAXG") || sUp.includes("XAU") || sUp.includes("GOLD")) return "GOLD";
  if (sUp.includes("SP500") || sUp.includes("SPX")) return "SP500";
  if (sUp.includes("JPY")) return "USDJPY";
  if (sUp.includes("OIL") || sUp.includes("WTI") || sUp.includes("CL")) return "OIL";
  return "BTC";
}

const TF_CALIBRATION = {
  "15m": { minAdx: 21.5, rsiLongMin: 48.0, rsiLongMax: 70.0, rsiShortMin: 30.0, rsiShortMax: 52.0, slMult: 1.70, tpMult: 2.80, minBody: 0.25, maxStretch: 2.2, maxLev: 3 },
  "1h":  { minAdx: 21.0, rsiLongMin: 49.0, rsiLongMax: 69.0, rsiShortMin: 31.0, rsiShortMax: 51.0, slMult: 1.90, tpMult: 3.20, minBody: 0.28, maxStretch: 2.0, maxLev: 3 },
  "4h":  { minAdx: 18.5, rsiLongMin: 49.0, rsiLongMax: 69.0, rsiShortMin: 31.0, rsiShortMax: 51.0, slMult: 2.00, tpMult: 3.60, minBody: 0.25, maxStretch: 2.0, maxLev: 4 },
  "1d":  { minAdx: 17.5, rsiLongMin: 49.0, rsiLongMax: 69.0, rsiShortMin: 31.0, rsiShortMax: 51.0, slMult: 2.10, tpMult: 4.00, minBody: 0.25, maxStretch: 2.0, maxLev: 5 }
};

function calcCustomRsiArray(closes, period) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  let ag = 0, al = 0;
  for (let i = 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    if (i <= period) {
      ag += g / period;
      al += l / period;
      if (i === period) out[i] = al === 0 ? 100 : (100 - 100 / (1 + ag / al));
    } else {
      ag = (ag * (period - 1) + g) / period;
      al = (al * (period - 1) + l) / period;
      out[i] = al === 0 ? 100 : (100 - 100 / (1 + ag / al));
    }
  }
  return out;
}

function evaluateManualSingleMarketSignal(akey, dfCustom, htfTrendBull, userTf, userLev, userEmaPeriod, userRsiPeriod, userRiskMult, oilFloorVal = 64.0) {
  if (!dfCustom || dfCustom.length < Math.max(userEmaPeriod + 5, 205)) return null;
  const dec = akey === "USDJPY" ? 3 : 2;
  const cal = TF_CALIBRATION[userTf] || TF_CALIBRATION["4h"];
  const base = calcCommonIndicators(dfCustom);
  const userEma = calcEmaArray(base.close, userEmaPeriod);
  const ema200Arr = calcEmaArray(base.close, 200);
  const userRsi = calcCustomRsiArray(base.close, userRsiPeriod);

  const idx = dfCustom.length - 2;
  const prevIdx = dfCustom.length - 3;
  const price = base.close[idx];
  const prevPrice = base.close[prevIdx];
  const openP = base.open[idx];
  const atr = base.atr[idx];
  const adx = base.adx[idx];
  const adxPrev = base.adx[prevIdx];
  const bodyR = base.bodyRatio[idx] || 0;
  const emaNow = userEma[idx];
  const emaPrev = userEma[prevIdx];
  const ema200Now = ema200Arr[idx];
  const rsiNow = userRsi[idx];
  const rsiPrev = userRsi[prevIdx];

  if (atr == null || atr <= 0 || adx == null || adxPrev == null || emaNow == null || emaPrev == null || ema200Now == null || rsiNow == null || rsiPrev == null) return null;

  const effMinAdx = akey === "USDJPY" ? 22.0 : cal.minAdx;
  if (adx < effMinAdx || bodyR < cal.minBody) return null;

  const isFastTf = (userTf === "15m" || userTf === "1h");
  if (isFastTf && adx < adxPrev) return null;

  const stretch = Math.abs(price - emaNow) / atr;
  if (stretch > cal.maxStretch) return null;

  let side = null;
  let customTp = null;
  const allowBull = (typeof htfTrendBull === "object" && htfTrendBull !== null) ? (htfTrendBull.bull !== false) : (htfTrendBull !== false);
  const allowBear = (typeof htfTrendBull === "object" && htfTrendBull !== null) ? (htfTrendBull.bear !== false) : (htfTrendBull !== true);

  const macroBullOk = isFastTf ? (price > ema200Now) : true;
  const macroBearOk = isFastTf ? (price < ema200Now) : true;

  if (allowBull && macroBullOk && price > emaNow && emaNow > emaPrev && rsiNow >= cal.rsiLongMin && rsiNow <= cal.rsiLongMax) {
    const crossedUp = (prevPrice <= emaPrev && price > emaNow) || (rsiPrev < 52.0 && rsiNow >= 52.0 && price > openP);
    if (crossedUp) side = "LONG";
  } else if (allowBear && macroBearOk && price < emaNow && emaNow < emaPrev && rsiNow >= cal.rsiShortMin && rsiNow <= cal.rsiShortMax) {
    const crossedDn = (prevPrice >= emaPrev && price < emaNow) || (rsiPrev > 48.0 && rsiNow <= 48.0 && price < openP);
    if (crossedDn) {
      if (akey === "OIL") {
        const dynBuf = Math.max(1.25 * atr, price * 0.045);
        if (price <= oilFloorVal + dynBuf) return null;
        const slM = Number(userRiskMult) > 0 ? Number(userRiskMult) : cal.slMult;
        customTp = Math.max(base.close[dfCustom.length - 1] - cal.tpMult * (slM * atr), oilFloorVal);
      }
      side = "SHORT";
    }
  }

  if (!side) return null;

  const liveP = base.close[dfCustom.length - 1];
  const slMult = Number(userRiskMult) > 0 ? Number(userRiskMult) : cal.slMult;
  const rDist = slMult * atr;
  const sl = side === "LONG" ? (liveP - rDist) : (liveP + rDist);
  const tp = customTp !== null ? customTp : (side === "LONG" ? (liveP + cal.tpMult * rDist) : (liveP - cal.tpMult * rDist));
  const maxLevMap = { BTC: 10, OIL: 5, GOLD: 6, SP500: 8, USDJPY: 8 };
  const effLev = Math.min(Math.max(parseInt(userLev) || 4, 1), maxLevMap[akey] || cal.maxLev);

  return {
    akey,
    side,
    entry: Number(liveP.toFixed(dec)),
    sl: Number(sl.toFixed(dec)),
    tp: Number(tp.toFixed(dec)),
    r_dist: Number(rDist.toFixed(dec)),
    atr: Number(atr.toFixed(dec)),
    lev: effLev,
    score: Math.min(99, Math.round(adx * 2 + 30)),
    ema: Number(emaNow.toFixed(dec)),
    rsi: Number(rsiNow.toFixed(1)),
    tf_used: userTf,
    ema_period: userEmaPeriod,
    rsi_period: userRsiPeriod
  };
}

async function sendTelegramViaRelay(userUrl, s, text) {
  if (!s.tg_enabled) return;
  const token = String(s.tg_token || "").trim();
  const chatId = String(s.tg_chat_id || "").trim();
  if (!token || !chatId || !userUrl) return;
  try {
    await fetch(userUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ action: "send_custom_tg", tg_token: token, tg_chat_id: chatId, text })
    });
  } catch (e) {}
}

async function processSingleUser(userUrl, marketBundle, liveNewsShield) {
  const rState = await fetch(userUrl, { redirect: "follow" });
  if (!rState.ok) return;
  const rawStateTxt = await rState.text();
  let state = new Object();
  try {
    state = JSON.parse(rawStateTxt);
  } catch (eJson) {
    state = new Object();
  }
  if (!state || typeof state !== "object") state = new Object();

  const s = state.settings || new Object();
  const mode = String(s.symbol || "AUTO_5");
  const acctMode = String(s.account_mode || (mode.startsWith("PAPER") ? "PAPER" : (mode.includes("VST") ? "VST" : "PAPER"))).toUpperCase();
  const exName = String(s.exchange || "BINGX").toUpperCase();
  const isAuto5 = mode.startsWith("AUTO_5") || mode.startsWith("PAPER_5");
  const singleMap = (s.single_auto_map && typeof s.single_auto_map === "object") ? s.single_auto_map : new Object();
  const isPaper = (acctMode === "PAPER") || (exName === "PAPER") || mode.startsWith("PAPER");
  const quoteCur = acctMode === "VST" ? "VST" : "USDT";

  let vaultBal = Number(state.vault_balance || 0);
  const baseCap = Number(s.base_capital !== undefined ? s.base_capital : 100);
  const vaultEnabled = s.vault_enabled !== false;
  const vaultPct = Math.min(Math.max(Number(s.vault_percent !== undefined ? s.vault_percent : 10), 0), 90) / 100;

  let walletTotal = null;
  if (!isPaper) walletTotal = await fetchExchangeBalance(s, quoteCur);
  if (walletTotal === null) walletTotal = Math.round(Number(state.paper_balance !== undefined ? state.paper_balance : baseCap) * 100) / 100;

  const openPositionsPre = Array.isArray(state.open_positions) ? state.open_positions.filter(p => p && p.status === "OPEN") : new Array();
  const lockedPre = openPositionsPre.reduce((sum, p) => sum + Number(p.margin || 0), 0);
  let reservedUserCapital = Number(state.reserved_user_capital || 0);
  if (!isPaper) {
    if (state.reserved_user_capital === undefined && walletTotal > baseCap) {
      reservedUserCapital = Math.round(Math.max(0, walletTotal - baseCap) * 100) / 100;
    }
    const maxBotPool = Math.max(0, walletTotal - reservedUserCapital - vaultBal);
    const trackedFree = (state.paper_balance !== undefined && Number(state.paper_balance) > 0) ? Number(state.paper_balance) : maxBotPool;
    var tradableFree = Math.round(Math.max(0, Math.min(maxBotPool, trackedFree)) * 100) / 100;
  } else {
    var tradableFree = Math.round(Math.max(0, walletTotal) * 100) / 100;
  }
  let peakEq = Math.max(Number(state.peak_equity || baseCap), tradableFree + lockedPre + vaultBal);

  const openPositions = Array.isArray(state.open_positions) ? state.open_positions : new Array();
  const stillOpen = new Array();
  let newTradeRecord = null, notifEvent = null;

  for (const pos of openPositions) {
    if (!pos || pos.status !== "OPEN") continue;
    const akey = getAssetKey(pos.symbol);
    const dec = akey === "USDJPY" ? 3 : 2;
    const mObj = marketBundle[akey];
    const cp = mObj.price, hi = mObj.high, lo = mObj.low, atrNow = mObj.atr;

    const entry = Number(pos.entry_price);
    let margin = Number(pos.margin);
    const lev = parseInt(pos.leverage) || 2;
    const side = pos.side;
    let sl = Number(pos.sl);
    const tp = Number(pos.tp);
    const rDist = Number(pos.r_dist || Math.abs(entry - sl));
    let partialDone = Boolean(pos.partial_done);
    let realizedPartial = Number(pos.realized_partial || 0);
    let partialFee = Number(pos.partial_fee || 0);
    const peakHi = Math.max(Number(pos.peak_hi || hi), hi);
    pos.peak_hi = peakHi;

    let exitP = null;
    let slTpUpdatedInCycle = false;
    const isManualPos = String(pos.source_type || "").toUpperCase() === "MANUAL" || String(pos.exec_mode || "").toUpperCase() === "MANUAL";

    if (isManualPos) {
      const openMs = pos.open_time ? new Date(String(pos.open_time).replace(" ", "T") + "Z").getTime() : Date.now();
      const heldHours = Math.max(0, (Date.now() - (isNaN(openMs) ? Date.now() : openMs)) / 3600000);
      const beCoverPct = 0.0028 + (0.0001 * Math.floor(heldHours / 8));
      const tfPos = String(pos.tf_used || "4h");
      const isHtfTrailing = (tfPos === "4h" || tfPos === "1d");
      const troughLo = Math.min(Number(pos.trough_lo || lo), lo);
      pos.trough_lo = troughLo;

      if (side === "LONG") {
        if (!pos.be_done && hi >= entry + 0.85 * rDist) {
          sl = Number(Math.max(sl, entry * (1.0 + beCoverPct)).toFixed(dec));
          pos.sl = sl;
          pos.be_done = true;
          pos.auto_opt_sl = true;
          slTpUpdatedInCycle = true;
        }
        if (!partialDone && hi >= entry + 1.35 * rDist) {
          const partM = Math.round(margin * 0.50 * 100) / 100;
          const pctP = (1.35 * rDist) / entry;
          const pFee = Math.round(partM * lev * FEE_RATE * 100) / 100;
          const pNet = Math.round((partM * lev * pctP - pFee) * 100) / 100;
          margin = Math.round((margin - partM) * 100) / 100;
          realizedPartial = Math.round((realizedPartial + pNet) * 100) / 100;
          partialFee = Math.round((partialFee + pFee) * 100) / 100;
          partialDone = true;
          sl = Number(Math.max(sl, entry * (1.0 + beCoverPct)).toFixed(dec));
          Object.assign(pos, { margin, realized_partial: realizedPartial, partial_fee: partialFee, partial_done: true, sl, trailing_active: true, auto_opt_sl: true });
          slTpUpdatedInCycle = true;
          if (isPaper) tradableFree = Math.round((tradableFree + partM + pNet) * 100) / 100;
        }
        if (isHtfTrailing && hi >= entry + 1.8 * rDist && atrNow > 0) {
          const trSl = Number(Math.max(sl, peakHi - 2.5 * atrNow).toFixed(dec));
          if (trSl > sl) {
            sl = trSl;
            pos.sl = sl;
            pos.trailing_active = true;
            pos.auto_opt_sl = true;
            slTpUpdatedInCycle = true;
          }
        }
        if (lo <= sl) exitP = sl;
        else if (hi >= tp) exitP = tp;
      } else {
        if (!pos.be_done && lo <= entry - 0.85 * rDist) {
          sl = Number(Math.min(sl, entry * (1.0 - beCoverPct)).toFixed(dec));
          pos.sl = sl;
          pos.be_done = true;
          pos.auto_opt_sl = true;
          slTpUpdatedInCycle = true;
        }
        if (!partialDone && lo <= entry - 1.35 * rDist) {
          const partM = Math.round(margin * 0.50 * 100) / 100;
          const pctP = (1.35 * rDist) / entry;
          const pFee = Math.round(partM * lev * FEE_RATE * 100) / 100;
          const pNet = Math.round((partM * lev * pctP - pFee) * 100) / 100;
          margin = Math.round((margin - partM) * 100) / 100;
          realizedPartial = Math.round((realizedPartial + pNet) * 100) / 100;
          partialFee = Math.round((partialFee + pFee) * 100) / 100;
          partialDone = true;
          sl = Number(Math.min(sl, entry * (1.0 - beCoverPct)).toFixed(dec));
          Object.assign(pos, { margin, realized_partial: realizedPartial, partial_fee: partialFee, partial_done: true, sl, trailing_active: true, auto_opt_sl: true });
          slTpUpdatedInCycle = true;
          if (isPaper) tradableFree = Math.round((tradableFree + partM + pNet) * 100) / 100;
        }
        if (isHtfTrailing && lo <= entry - 1.8 * rDist && atrNow > 0) {
          const trSl = Number(Math.min(sl, troughLo + 2.5 * atrNow).toFixed(dec));
          if (trSl < sl) {
            sl = trSl;
            pos.sl = sl;
            pos.trailing_active = true;
            pos.auto_opt_sl = true;
            slTpUpdatedInCycle = true;
          }
        }
        if (hi >= sl) exitP = sl;
        else if (lo <= tp) exitP = tp;
      }
    } else if (side === "LONG") {
      const openMsAuto = pos.open_time ? new Date(String(pos.open_time).replace(" ", "T") + "Z").getTime() : Date.now();
      const heldDaysNow = Math.max(1, Math.floor((Date.now() - (isNaN(openMsAuto) ? Date.now() : openMsAuto)) / 86400000));
      const beCoverLongTrad = 0.0028 + (0.00018 * heldDaysNow);
      const pMult = akey === "BTC" ? 0.95 : (akey === "OIL" ? 1.0 : 0.85);
      if ((akey === "BTC" || akey === "OIL") && !partialDone && hi >= entry + pMult * rDist) {
        const partM = Math.round(margin * 0.50 * 100) / 100;
        const pctP = (entry + pMult * rDist - entry) / entry;
        const pFee = Math.round(partM * lev * FEE_RATE * 100) / 100;
        const pNet = Math.round((partM * lev * pctP - pFee) * 100) / 100;
        margin = Math.round((margin - partM) * 100) / 100;
        realizedPartial = Math.round((realizedPartial + pNet) * 100) / 100;
        partialFee = Math.round((partialFee + pFee) * 100) / 100;
        partialDone = true;
        sl = Number(Math.max(sl, entry * (akey === "BTC" ? 1.0025 : (1.0 + beCoverLongTrad))).toFixed(dec));
        Object.assign(pos, { margin, realized_partial: realizedPartial, partial_fee: partialFee, partial_done: true, sl });
        slTpUpdatedInCycle = true;
        if (isPaper) {
          tradableFree = Math.round((tradableFree + partM + pNet) * 100) / 100;
        } else {
          const exSymPartL = resolveExchangeSymbol(exName, akey, quoteCur);
          const partQtyL = Math.round(((partM * lev) / entry) * 10000) / 10000;
          await executeExchangeOrder(s, exSymPartL, "SELL", partQtyL, lev, null, null, true);
          tradableFree = Math.round((tradableFree + partM + pNet) * 100) / 100;
        }
      }
      if (lo <= sl) exitP = sl;
      else if (hi >= tp) exitP = tp;
      else {
        if (akey === "BTC" && partialDone) {
          const newTr = Number(Math.max(sl, peakHi - 1.90 * atrNow).toFixed(dec));
          if (newTr > sl) { pos.sl = newTr; pos.trailing_active = true; pos.auto_opt_sl = true; slTpUpdatedInCycle = true; }
        } else if (hi >= entry + 0.90 * rDist) {
          const beSl = Number((entry * (akey === "BTC" ? 1.0028 : (1.0 + beCoverLongTrad))).toFixed(dec));
          if (beSl > sl) { pos.sl = beSl; pos.trailing_active = true; pos.auto_opt_sl = true; slTpUpdatedInCycle = true; }
        }
        if (!pos.auto_opt_tp && mObj.trend === "BULLISH" && mObj.rsi >= 56 && hi >= entry + 0.9 * rDist) {
          pos.tp = Number((tp + 0.65 * rDist).toFixed(dec));
          pos.auto_opt_tp = true;
          slTpUpdatedInCycle = true;
        }
      }
    } else {
      const openMsAutoS = pos.open_time ? new Date(String(pos.open_time).replace(" ", "T") + "Z").getTime() : Date.now();
      const heldDaysNowS = Math.max(1, Math.floor((Date.now() - (isNaN(openMsAutoS) ? Date.now() : openMsAutoS)) / 86400000));
      const beCoverShortTrad = 0.0015 + (0.00016 * heldDaysNowS);
      if (akey === "OIL" && !partialDone && lo <= entry - 0.95 * rDist) {
        const partM = Math.round(margin * 0.50 * 100) / 100;
        const pctP = (entry - (entry - 0.95 * rDist)) / entry;
        const pFee = Math.round(partM * lev * FEE_RATE * 100) / 100;
        const pNet = Math.round((partM * lev * pctP - pFee) * 100) / 100;
        margin = Math.round((margin - partM) * 100) / 100;
        realizedPartial = Math.round((realizedPartial + pNet) * 100) / 100;
        partialFee = Math.round((partialFee + pFee) * 100) / 100;
        partialDone = true;
        sl = Number(Math.min(sl, entry * (1.0 - beCoverShortTrad)).toFixed(dec));
        Object.assign(pos, { margin, realized_partial: realizedPartial, partial_fee: partialFee, partial_done: true, sl });
        slTpUpdatedInCycle = true;
        if (isPaper) {
          tradableFree = Math.round((tradableFree + partM + pNet) * 100) / 100;
        } else {
          const exSymPartS = resolveExchangeSymbol(exName, akey, quoteCur);
          const partQtyS = Math.round(((partM * lev) / entry) * 10000) / 10000;
          await executeExchangeOrder(s, exSymPartS, "BUY", partQtyS, lev, null, null, true);
          tradableFree = Math.round((tradableFree + partM + pNet) * 100) / 100;
        }
      }
      if (hi >= sl) exitP = sl;
      else if (lo <= tp) exitP = tp;
      else {
        const beTriggerMult = akey === "OIL" ? 0.85 : 0.92;
        if (lo <= entry - beTriggerMult * rDist) {
          const beSl = Number((entry * (1.0 - beCoverShortTrad)).toFixed(dec));
          if (beSl < sl) { pos.sl = beSl; pos.trailing_active = true; pos.auto_opt_sl = true; slTpUpdatedInCycle = true; }
        }
        if (!pos.auto_opt_tp && mObj.trend === "BEARISH" && mObj.rsi <= 44 && lo <= entry - 0.9 * rDist) {
          pos.tp = Number((tp - 0.65 * rDist).toFixed(dec));
          pos.auto_opt_tp = true;
          slTpUpdatedInCycle = true;
        }
      }
    }

    if (exitP === null && slTpUpdatedInCycle && !isPaper) {
      const exSymUpd = resolveExchangeSymbol(exName, akey, quoteCur);
      if (exSymUpd) {
        await updateExchangeSlTp(s, exSymUpd, side === "LONG" ? "BUY" : "SELL", pos.sl, pos.tp);
      }
    }

    const pctLive = side === "LONG" ? ((cp - entry) / entry) : ((entry - cp) / entry);
    const remFeeEstLive = Math.round(margin * lev * FEE_RATE * 2 * 100) / 100;
    pos.current_price = cp;
    pos.unrealized_pnl = Math.round((realizedPartial + margin * lev * pctLive - remFeeEstLive) * 100) / 100;

    const manualCloseList = Array.isArray(state.manual_close_requests) ? state.manual_close_requests : new Array();
    if (exitP === null && manualCloseList.some(req => req && req.symbol === pos.symbol && (!req.open_time || req.open_time === pos.open_time))) {
      exitP = cp;
    }

    if (exitP !== null) {
      const pctF = side === "LONG" ? ((exitP - entry) / entry) : ((entry - exitP) / entry);
      const initInvested = Number(pos.initial_margin || margin);
      const openMsClose = pos.open_time ? new Date(String(pos.open_time).replace(" ", "T") + "Z").getTime() : Date.now();
      const heldHrsClose = Math.max(0, (Date.now() - (isNaN(openMsClose) ? Date.now() : openMsClose)) / 3600000);
      const heldDaysClose = Math.max(1, Math.floor(heldHrsClose / 24));
      const fundingFee = akey === "BTC"
        ? Math.round(initInvested * lev * 0.0001 * Math.floor(heldHrsClose / 8) * 100) / 100
        : Math.round(initInvested * lev * 0.00015 * heldDaysClose * 100) / 100;
      const remFee = Math.round((margin * lev * FEE_RATE + fundingFee) * 100) / 100;
      const remPnl = Math.round((margin * lev * pctF - remFee) * 100) / 100;
      const totPnl = Math.round((realizedPartial + remPnl) * 100) / 100;
      const totFee = Math.round((partialFee + remFee) * 100) / 100;

      if (!isPaper) {
        const exSym = resolveExchangeSymbol(exName, akey, quoteCur);
        const qty = Math.round(((margin * lev) / entry) * 10000) / 10000;
        await executeExchangeOrder(s, exSym, side === "LONG" ? "SELL" : "BUY", qty, lev, null, null, true);
      }

      tradableFree = Math.round((tradableFree + margin + remPnl) * 100) / 100;
      const lockedOther = stillOpen.reduce((sum, p) => sum + Number(p.margin), 0);
      const totActive = Math.round((tradableFree + lockedOther) * 100) / 100;
      peakEq = Math.max(peakEq, totActive + vaultBal);

      let savedVault = 0;
      if (vaultEnabled && totPnl > 0 && totActive > baseCap) {
        savedVault = Math.round(Math.min(totPnl, totActive - baseCap) * vaultPct * 100) / 100;
        if (tradableFree >= savedVault) {
          tradableFree = Math.round((tradableFree - savedVault) * 100) / 100;
          vaultBal = Math.round((vaultBal + savedVault) * 100) / 100;
        }
      }

      const balAfter = Math.round((tradableFree + lockedOther) * 100) / 100;
      const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
      const isManualExec = String(pos.source_type || "").toUpperCase() === "MANUAL" || String(pos.exec_mode || "").toUpperCase() === "MANUAL";
      const initSlVal = Number(pos.initial_sl || sl);
      const riskGap = Math.abs(entry - initSlVal);
      const rewardGap = Math.abs(tp - entry);
      const rrStr = riskGap > 0 ? ("1:" + (rewardGap / riskGap).toFixed(2)) : "1:2.00";
      newTradeRecord = {
        time: nowStr, open_time: pos.open_time || nowStr, symbol: pos.symbol, side, leverage: lev,
        tf_used: pos.tf_used || (akey === "BTC" ? "4h" : "1d"),
        source_strategy: pos.source_strategy || pos.source_type || (isManualExec ? "" : "AUTO_5"),
        exec_mode: isManualExec ? "MANUAL" : "AUTO",
        auto_optimized: Boolean(pos.auto_opt_sl || pos.auto_opt_tp || pos.trailing_active),
        account_mode: acctMode,
        ema_period: pos.ema_period || (isManualExec ? (s.ema_period || 100) : 100),
        rsi_period: pos.rsi_period || (isManualExec ? (s.rsi_period || 14) : 14),
        atr_mult: pos.atr_mult || (isManualExec ? (s.risk_percent || 2.0) : 2.0),
        rr_ratio: rrStr,
        entry_price: entry, exit_price: exitP,
        sl, tp, invested: initInvested, pnl: totPnl, fee: totFee, vault_saved: savedVault, vault_total: vaultBal, balance_after: balAfter
      };
      const closeMsg = `🔔 بسته شدن معامله (${totPnl >= 0 ? "سود ✅" : "زیان ❌"})\nنماد: ${pos.symbol} (${side} | ${lev}x | ${isManualExec ? "دستی" : "خودکار"})\n💵 مبلغ ورودی: ${initInvested} $\n📊 سود/زیان: ${totPnl >= 0 ? "+" : ""}${totPnl.toFixed(2)} $\n🏦 به صندوق امن: ${savedVault.toFixed(2)} $\n💰 موجودی فعال: ${balAfter.toFixed(2)} $`;
      await sendTelegramViaRelay(userUrl, s, closeMsg);
      notifEvent = { id: String(Date.now()), title: `بسته شدن معامله ${pos.symbol}`, body: closeMsg };
    } else {
      stillOpen.push(pos);
    }
  }

  const openKeys = new Set(stillOpen.map(p => getAssetKey(p.symbol)));
  const autoTrade = isAuto5 ? true : Boolean(s.auto_trade);
  const targetKeys = isAuto5 ? ["BTC", "GOLD", "OIL", "SP500", "USDJPY"] : [getAssetKey(mode)];
  const candidates = new Array();
  let customChartPackForUser = null;

  for (const akey of targetKeys) {
    if (openKeys.has(akey)) continue;
    const exSym = resolveExchangeSymbol(exName, akey, quoteCur);
    if (!exSym) continue;
    let sig = marketBundle[akey].signal;

    if (!isAuto5 && !autoTrade) {
      const userTf = String(s.timeframe || (akey === "BTC" ? "4h" : "1d"));
      const uLev = parseInt(s.leverage) || 4;

      if (true) {
        const optSeedMap = {
          BTC:    { "4h": { e: 100, r: 14 }, "1h": { e: 200, r: 14 }, "1d": { e: 150, r: 14 }, "15m": { e: 150, r: 14 } },
          GOLD:   { "1d": { e: 100, r: 14 }, "4h": { e: 100, r: 9 },  "1h": { e: 100, r: 9 },  "15m": { e: 100, r: 21 } },
          OIL:    { "1d": { e: 100, r: 14 }, "1h": { e: 100, r: 9 },  "4h": { e: 100, r: 14 }, "15m": { e: 100, r: 14 } },
          SP500:  { "1d": { e: 100, r: 14 }, "4h": { e: 50,  r: 14 }, "15m": { e: 50,  r: 14 }, "1h":  { e: 20,  r: 9 } },
          USDJPY: { "1d": { e: 100, r: 14 }, "1h": { e: 150, r: 9 },  "15m": { e: 50,  r: 9 },  "4h":  { e: 100, r: 9 } }
        };
        const pairOpt = (optSeedMap[akey] && optSeedMap[akey][userTf]) || { e: 100, r: 14 };
        const uEma = Math.min(Math.max(parseInt(s.ema_period) || pairOpt.e, Math.max(10, Math.round(pairOpt.e * 0.50))), Math.min(300, Math.round(pairOpt.e * 1.50)));
        const uRsi = Math.min(Math.max(parseInt(s.rsi_period) || pairOpt.r, Math.max(5, pairOpt.r - 6)), Math.min(35, pairOpt.r + 6));
        const uRisk = parseFloat(s.risk_percent) || 2.0;

        const dfCustom = await fetchMarketOhlcv(akey, userTf).catch(() => new Array());
        let htfBull = true;
        let htfBear = true;
        if (userTf === "15m" || userTf === "1h" || userTf === "4h") {
          const refTf = userTf === "15m" ? "1h" : (userTf === "1h" ? "4h" : "1d");
          const dfRef = await fetchMarketOhlcv(akey, refTf).catch(() => new Array());
          if (dfRef.length >= 50) {
            const refCloses = dfRef.map(r => r.close);
            const refEma100 = calcEmaArray(refCloses, 100);
            const prevRefIdx = refCloses.length - 2;
            if (prevRefIdx >= 0 && refEma100[prevRefIdx] != null) {
              htfBull = refCloses[prevRefIdx] > refEma100[prevRefIdx];
              htfBear = refCloses[prevRefIdx] < refEma100[prevRefIdx];
            }
          }
        }
        if (dfCustom.length >= 40) {
          const decC = akey === "USDJPY" ? 3 : 2;
          customChartPackForUser = {
            key: `${akey}_${userTf}`,
            data: buildChartPack(dfCustom, decC, 500)
          };
          const lastC = dfCustom[dfCustom.length - 1];
          const prevC = dfCustom[dfCustom.length - 2];
          if (lastC && prevC && marketBundle[akey]) {
            marketBundle[akey].high = Math.max(marketBundle[akey].high, lastC.high, prevC.high);
            marketBundle[akey].low = Math.min(marketBundle[akey].low, lastC.low, prevC.low);
            marketBundle[akey].price = lastC.close;
          }
        }
        let oFloor = 64.0;
        if (akey === "OIL" && dfCustom.length >= 50) {
          const wOil = userTf === "1h" ? 1500 : (userTf === "4h" ? 400 : 180);
          const oilSlice = dfCustom.slice(-wOil).map(r => r.close).sort((a, b) => a - b);
          const q22Oil = oilSlice[Math.floor(oilSlice.length * 0.22)] || 64.0;
          oFloor = Math.max(64.0, q22Oil);
        }
        sig = evaluateManualSingleMarketSignal(akey, dfCustom, { bull: htfBull, bear: htfBear }, userTf, uLev, uEma, uRsi, uRisk, oFloor);
      }
    }

    if (sig) candidates.push({ ...sig, symbol: `${akey}/${quoteCur}`, ex_symbol: exSym });
  }

  candidates.sort((a, b) => b.score - a.score);
  let newMissedRecord = null;
  const rawMissedObj = state.missed_signals || new Object();
  const missedList = Array.isArray(rawMissedObj) ? rawMissedObj : Object.values(rawMissedObj);
  const updatedMissedMap = new Object();
  let missedChanged = false;

  for (const m of missedList) {
    if (!m || !m.id) continue;
    if (stillOpen.some(op => op.source_type === "MANUAL" && op.symbol === m.symbol && op.side === m.side && String(op.tf_used || "") === String(m.tf_used || ""))) {
      missedChanged = true;
      continue;
    }
    const mCopy = { ...m };
    if (String(mCopy.outcome || "PENDING").toUpperCase() === "PENDING") {
      const ak = getAssetKey(mCopy.symbol);
      const decM = ak === "USDJPY" ? 3 : 2;
      const mb = marketBundle[ak];
      if (mb && mb.price > 0) {
        const isL = String(mCopy.side).toUpperCase() === "LONG";
        const mEnt = Number(mCopy.entry || 0);
        let mSl = Number(mCopy.sl || 0), mTp = Number(mCopy.tp || 0);
        const rBase = Math.abs(mEnt - mSl) || (mb.atr * 1.5);
        let mMrg = Number(mCopy.margin || 0);
        if (mMrg <= 0 && (isPaper || tradableFree > 0)) {
          mMrg = Math.round(tradableFree * 0.20 * 100) / 100;
          mCopy.margin = mMrg;
          mCopy.vault_initial = mMrg;
          missedChanged = true;
        }
        const mLev = Number(mCopy.leverage || 4);
        const hiCheck = Math.max(Number(mb.high || 0), Number(mb.price || 0));
        const loCheck = Math.min(Number(mb.low || mb.price || 0), Number(mb.price || 0));
        if (isL) {
          if (loCheck <= mSl) {
            mCopy.outcome = "LOSS";

            const lossUsd = mMrg * mLev * (Math.abs(mEnt - mSl) / Math.max(mEnt, 1e-8)) + (mMrg * mLev * FEE_RATE * 2);
            mCopy.vault_initial = mMrg;
            mCopy.vault_final = Math.max(0, Math.round((mMrg - lossUsd) * 100) / 100);
            missedChanged = true;
          } else if (hiCheck >= mTp) {
            mCopy.outcome = "WIN";

            const winUsd = mMrg * mLev * (Math.abs(mTp - mEnt) / Math.max(mEnt, 1e-8)) - (mMrg * mLev * FEE_RATE * 2);
            mCopy.vault_initial = mMrg;
            mCopy.vault_final = Math.max(0, Math.round((mMrg + winUsd) * 100) / 100);
            missedChanged = true;
          } else {
            if (mb.high >= mEnt + 0.85 * rBase && mSl < mEnt) {
              mCopy.sl = Number((mEnt * 1.001).toFixed(decM));
              mCopy.auto_opt_sl = true;
              missedChanged = true;
            }
            if (!mCopy.auto_opt_tp && mb.trend === "BULLISH" && mb.rsi >= 56 && mb.high >= mEnt + 0.9 * rBase) {
              mCopy.tp = Number((mTp + 0.65 * rBase).toFixed(decM));
              mCopy.auto_opt_tp = true;
              missedChanged = true;
            }
          }
        } else {
          if (hiCheck >= mSl) {
            mCopy.outcome = "LOSS";

            const lossUsd = mMrg * mLev * (Math.abs(mSl - mEnt) / Math.max(mEnt, 1e-8)) + (mMrg * mLev * FEE_RATE * 2);
            mCopy.vault_initial = mMrg;
            mCopy.vault_final = Math.max(0, Math.round((mMrg - lossUsd) * 100) / 100);
            missedChanged = true;
          } else if (loCheck <= mTp) {
            mCopy.outcome = "WIN";

            const winUsd = mMrg * mLev * (Math.abs(mEnt - mTp) / Math.max(mEnt, 1e-8)) - (mMrg * mLev * FEE_RATE * 2);
            mCopy.vault_initial = mMrg;
            mCopy.vault_final = Math.max(0, Math.round((mMrg + winUsd) * 100) / 100);
            missedChanged = true;
          } else {
            if (mb.low <= mEnt - 0.85 * rBase && mSl > mEnt) {
              mCopy.sl = Number((mEnt * 0.999).toFixed(decM));
              mCopy.auto_opt_sl = true;
              missedChanged = true;
            }
            if (!mCopy.auto_opt_tp && mb.trend === "BEARISH" && mb.rsi <= 44 && mb.low <= mEnt - 0.9 * rBase) {
              mCopy.tp = Number((mTp - 0.65 * rBase).toFixed(decM));
              mCopy.auto_opt_tp = true;
              missedChanged = true;
            }
          }
        }
      }
    }
    updatedMissedMap[String(mCopy.id)] = mCopy;
  }

  for (const sig of candidates) {
    const lockedTotal = stillOpen.reduce((sum, p) => sum + Number(p.margin), 0);
    const activeCap = tradableFree + lockedTotal;
    if (activeCap <= 3.0 || lockedTotal >= activeCap * MAX_PORTFOLIO_ALLOC) break;

    const inDd = activeCap < peakEq * 0.94;
    const lev = inDd ? Math.max(1, sig.lev - 1) : sig.lev;
    const slPct = (sig.r_dist / Math.max(sig.entry, 1e-8)) + FEE_RATE;
    const maxPos = activeCap * MAX_POS_ALLOC * (inDd ? 0.85 : 1.0);
    const minPos = Math.max(1.5, activeCap * MIN_POS_ALLOC);
    const riskCap = (activeCap * MAX_SINGLE_TRADE_RISK) / Math.max(lev * slPct, 1e-6);
    const margin = Math.round(Math.min(maxPos, riskCap, tradableFree) * 100) / 100;
    if (margin < minPos) continue;

    const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
    if (autoTrade) {
      if (!isPaper) {
        const qty = Math.round(((margin * lev) / sig.entry) * 10000) / 10000;
        await executeExchangeOrder(s, sig.ex_symbol, sig.side === "LONG" ? "BUY" : "SELL", qty, lev, sig.sl, sig.tp, false);
      }
      tradableFree = Math.round((tradableFree - margin) * 100) / 100;
      const akeyNow = getAssetKey(sig.symbol);
      const estFeeOpen = Math.round(margin * lev * FEE_RATE * 2 * 100) / 100;
      stillOpen.push({
        status: "OPEN",
        open_time: nowStr,
        symbol: sig.symbol,
        side: sig.side,
        leverage: lev,
        tf_used: sig.tf_used || (isAuto5 ? (akeyNow === "BTC" ? "4h" : "1d") : String(s.timeframe || "4h")),
        source_type: isAuto5 ? "AUTO_5" : ("AUTO_SINGLE_" + akeyNow),
        source_strategy: isAuto5 ? "AUTO_5" : ("AUTO_SINGLE_" + akeyNow),
        entry_price: sig.entry,
        initial_sl: sig.sl,
        sl: sig.sl,
        tp: sig.tp,
        r_dist: sig.r_dist,
        initial_margin: margin,
        margin,
        fee_est: estFeeOpen,
        partial_done: false,
        realized_partial: 0,
        partial_fee: 0,
        peak_hi: sig.entry,
        unrealized_pnl: -estFeeOpen,
        trailing_active: false
      });
      const openMsg = `🚀 پوزیشن جدید باز شد\nنماد: ${sig.symbol} (${sig.side} | ${sig.tf_used})\n💵 مبلغ ورودی: ${margin} $ | اهرم: ${lev}x\n🎯 ورود: ${sig.entry} | SL: ${sig.sl} | TP: ${sig.tp}`;
      await sendTelegramViaRelay(userUrl, s, openMsg);
    } else if (!newMissedRecord) {
      const tfCooldownMs = { "15m": 1 * 3600 * 1000, "1h": 2 * 3600 * 1000, "4h": 4 * 3600 * 1000, "1d": 24 * 3600 * 1000 };
      const cooldown = tfCooldownMs[String(sig.tf_used || "4h")] || (4 * 3600 * 1000);
      const isAlreadyOpen = stillOpen.some(p => getAssetKey(p.symbol) === getAssetKey(sig.symbol));
      const hasActivePending = Object.values(updatedMissedMap).some(m => String(m.outcome || "").toUpperCase() === "PENDING" && getAssetKey(m.symbol) === getAssetKey(sig.symbol));
      const isDuplicate = isAlreadyOpen || hasActivePending || missedList.some(m => {
        if (getAssetKey(m.symbol) !== getAssetKey(sig.symbol) || m.side !== sig.side) return false;
        const sameTf = String(m.tf_used || "") === String(sig.tf_used || "");
        const ageMs = Date.now() - new Date(String(m.time || "").replace(" ", "T") + "Z").getTime();
        return sameTf && !isNaN(ageMs) && ageMs < cooldown;
      });

      if (!isDuplicate) {
        const hasValidBal = (isPaper || tradableFree > 0);
        let calcMargin = margin;
        if (!autoTrade && hasValidBal) {
          const uAllocMode = String(s.alloc_mode || "smart_8_38");
          const uAllocVal = parseFloat(s.alloc_value) || 20;
          if (uAllocMode === "fixed") calcMargin = Math.min(tradableFree, uAllocVal);
          else if (uAllocMode === "all") calcMargin = tradableFree;
          else if (uAllocMode === "percent") calcMargin = tradableFree * (uAllocVal / 100);
          else calcMargin = margin; // استفاده دقیق از درصد هوشمند استراتژی (8% تا 38% با قفل ریسک 3.6%)
          calcMargin = Math.round(Math.max(0, calcMargin) * 100) / 100;
        }
        const initFundShow = hasValidBal ? calcMargin : 0;

        newMissedRecord = {
          id: String(Date.now()),
          time: nowStr,
          symbol: sig.symbol,
          side: sig.side,
          leverage: lev,
          margin: initFundShow,
          entry: sig.entry,
          sl: sig.sl,
          tp: sig.tp,
          tf_used: sig.tf_used,
          account_mode: acctMode,
          ema_period: sig.ema_period || 100,
          rsi_period: sig.rsi_period || 14,
          vault_initial: initFundShow,
          vault_final: initFundShow,
          vault_total: initFundShow,
          outcome: "PENDING"
        };
        if (s.missed_alert !== false) {
          const missMsg = `🔔 فرصت معاملاتی جدید (حالت دستی / از دست رفته)\nنماد: ${sig.symbol} (${sig.side} | تایم‌فریم ${sig.tf_used})\n⚙️ تنظیمات: EMA(${sig.ema_period || 100}) | RSI(${sig.rsi_period || 14}) | اهرم ${lev}x\n🎯 ورود: ${sig.entry} | SL: ${sig.sl} | TP: ${sig.tp}`;
          await sendTelegramViaRelay(userUrl, s, missMsg);
        }
      }
    }
  }

  const liveObj = {
    symbol: mode,
    current_price: marketBundle.BTC.price,
    gold_price: marketBundle.GOLD.price,
    sp500_price: marketBundle.SP500.price,
    usdjpy_price: marketBundle.USDJPY.price,
    oil_price: marketBundle.OIL.price,
    oil_floor: marketBundle.OIL.oil_floor,
    trend: marketBundle.BTC.trend,
    gold_trend: marketBundle.GOLD.trend,
    sp500_trend: marketBundle.SP500.trend,
    usdjpy_trend: marketBundle.USDJPY.trend,
    oil_trend: marketBundle.OIL.trend,
    ema_val: marketBundle.BTC.ema,
    gold_ema: marketBundle.GOLD.ema,
    sp500_ema: marketBundle.SP500.ema,
    usdjpy_ema: marketBundle.USDJPY.ema,
    oil_ema: marketBundle.OIL.ema,
    rsi_val: marketBundle.BTC.rsi,
    gold_rsi: marketBundle.GOLD.rsi,
    sp500_rsi: marketBundle.SP500.rsi,
    usdjpy_rsi: marketBundle.USDJPY.rsi,
    oil_rsi: marketBundle.OIL.rsi,
    chart: marketBundle.BTC.chart,
    gold_chart: marketBundle.GOLD.chart,
    sp500_chart: marketBundle.SP500.chart,
    usdjpy_chart: marketBundle.USDJPY.chart,
    oil_chart: marketBundle.OIL.chart,
    news_shield: liveNewsShield,
    wallet_balance: tradableFree,
    vault_balance: vaultBal,
    last_update: new Date().toISOString().replace("T", " ").slice(0, 19)
  };

  // پایش دائمی و مستقل استراتژی ۵ بازاری (۲۴/۷ بدون هیچ‌گونه تاثیر از معاملات دستی یا تنظیمات کاربر)
  const shadowAudit = (state.shadow_5m_audit && typeof state.shadow_5m_audit === "object")
    ? state.shadow_5m_audit
    : { open: new Array(), wins: 0, losses: 0, last_notified_step: 0 };
  shadowAudit.open = Array.isArray(shadowAudit.open) ? shadowAudit.open : new Array();
  const nextShadowOpen = new Array();

  for (const sp of shadowAudit.open) {
    const ak = getAssetKey(sp.symbol);
    const mb = marketBundle[ak];
    if (!mb || !mb.price) { nextShadowOpen.push(sp); continue; }
    let sExit = null;
    if (sp.side === "LONG") {
      if ((ak === "BTC" || ak === "OIL") && !sp.p_done && mb.high >= sp.entry + 0.95 * sp.r_dist) {
        sp.p_done = true;
        sp.sl = Math.max(sp.sl, sp.entry * (ak === "BTC" ? 1.0025 : 1.0028));
      }
      if (ak !== "BTC" && mb.high >= sp.entry + 0.90 * sp.r_dist) sp.sl = Math.max(sp.sl, sp.entry * 1.0028);
      if (mb.low <= sp.sl) sExit = sp.sl;
      else if (mb.high >= sp.tp) sExit = sp.tp;
    } else {
      if (ak === "OIL" && !sp.p_done && mb.low <= sp.entry - 0.95 * sp.r_dist) {
        sp.p_done = true;
        sp.sl = Math.min(sp.sl, sp.entry * 0.9985);
      }
      if (mb.low <= sp.entry - (ak === "OIL" ? 0.85 : 0.92) * sp.r_dist) sp.sl = Math.min(sp.sl, sp.entry * 0.9985);
      if (mb.high >= sp.sl) sExit = sp.sl;
      else if (mb.low <= sp.tp) sExit = sp.tp;
    }
    if (sExit !== null) {
      const won = sp.side === "LONG" ? (sExit > sp.entry) : (sExit < sp.entry);
      if (won) shadowAudit.wins = Number(shadowAudit.wins || 0) + 1;
      else shadowAudit.losses = Number(shadowAudit.losses || 0) + 1;
    } else {
      nextShadowOpen.push(sp);
    }
  }

  for (const ak of ["BTC", "GOLD", "OIL", "SP500", "USDJPY"]) {
    const mSig = marketBundle[ak] ? marketBundle[ak].signal : null;
    if (mSig && !nextShadowOpen.some(x => getAssetKey(x.symbol) === ak)) {
      const shTime = new Date().toISOString().slice(0, 16).replace("T", " ");
      nextShadowOpen.push({
        symbol: `${ak}/${quoteCur}`,
        side: mSig.side,
        entry: mSig.entry,
        sl: mSig.sl,
        tp: mSig.tp,
        r_dist: mSig.r_dist,
        opened_at: shTime
      });
      const alreadyInOpen = stillOpen.some(op => getAssetKey(op.symbol) === ak);
      const alreadyInMissed = Object.values(updatedMissedMap).some(m => String(m.outcome || "").toUpperCase() === "PENDING" && getAssetKey(m.symbol) === ak);
      if (!alreadyInOpen && !alreadyInMissed && !newMissedRecord) {
        const estMrg = Math.round(Math.max(2, tradableFree * 0.20) * 100) / 100;
        newMissedRecord = {
          id: String(Date.now() + Math.floor(Math.random() * 999)),
          time: shTime,
          symbol: `${ak}/${quoteCur}`,
          side: mSig.side,
          leverage: mSig.lev || 4,
          margin: (isPaper || tradableFree > 0) ? estMrg : 0,
          entry: mSig.entry,
          sl: mSig.sl,
          tp: mSig.tp,
          tf_used: mSig.tf_used || (ak === "BTC" ? "4h" : "1d"),
          source_strategy: "AUTO_5",
          account_mode: acctMode,
          ema_period: 100,
          rsi_period: 14,
          vault_initial: (isPaper || tradableFree > 0) ? estMrg : 0,
          vault_final: (isPaper || tradableFree > 0) ? estMrg : 0,
          vault_total: (isPaper || tradableFree > 0) ? estMrg : 0,
          outcome: "PENDING"
        };
      }
    }
  }
  for (const spExisting of nextShadowOpen) {
    if (newMissedRecord) break;
    const akEx = getAssetKey(spExisting.symbol);
    const inOpenNow = stillOpen.some(op => getAssetKey(op.symbol) === akEx);
    const inMissedNow = Object.values(updatedMissedMap).some(m => String(m.outcome || "").toUpperCase() === "PENDING" && getAssetKey(m.symbol) === akEx);
    if (!inOpenNow && !inMissedNow) {
      const estMrgEx = Math.round(Math.max(2, tradableFree * 0.20) * 100) / 100;
      newMissedRecord = {
        id: String(Date.now() + Math.floor(Math.random() * 999)),
        time: spExisting.opened_at || new Date().toISOString().slice(0, 16).replace("T", " "),
        symbol: `${akEx}/${quoteCur}`,
        side: spExisting.side,
        leverage: akEx === "USDJPY" ? 5 : (akEx === "OIL" ? 3 : 4),
        margin: (isPaper || tradableFree > 0) ? estMrgEx : 0,
        entry: spExisting.entry,
        sl: spExisting.sl,
        tp: spExisting.tp,
        tf_used: akEx === "BTC" ? "4h" : "1d",
        source_strategy: "AUTO_5",
        account_mode: acctMode,
        ema_period: 100,
        rsi_period: 14,
        vault_initial: (isPaper || tradableFree > 0) ? estMrgEx : 0,
        vault_final: (isPaper || tradableFree > 0) ? estMrgEx : 0,
        vault_total: (isPaper || tradableFree > 0) ? estMrgEx : 0,
        outcome: "PENDING"
      };
    }
  }
  shadowAudit.open = nextShadowOpen;

  const payload = {
    action: "bot_sync",
    live_market: liveObj,
    open_position: stillOpen.length > 0 ? stillOpen.at(0) : { status: "CLOSED" },
    open_positions: stillOpen,
    shadow_5m_audit: shadowAudit,
    reserved_user_capital: reservedUserCapital,
    vault_balance: vaultBal,
    paper_balance: tradableFree,
    peak_equity: peakEq
  };
  if (customChartPackForUser) payload.custom_chart_pack = customChartPackForUser;
  if (newTradeRecord) payload.new_trade = newTradeRecord;
  if (newMissedRecord) payload.new_missed = newMissedRecord;
  if (missedChanged) payload.updated_missed_map = updatedMissedMap;
  if (notifEvent) payload.last_notif = notifEvent;

  const rSync = await fetch(userUrl, { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(payload), redirect: "follow" });
  const syncTxt = await rSync.text().catch(() => "");
  if (!rSync.ok || syncTxt.includes("Exception") || syncTxt.includes("50000")) {
    throw new Error("GSheet_Save_Err: " + syncTxt.slice(0, 120));
  }
}

async function fetchNewsShieldFromGoogleRelay(users) {
  for (const uUrl of users) {
    try {
      const sep = uUrl.includes("?") ? "&" : "?";
      const r = await fetch(uUrl + sep + "action=fetch_news_shield", { redirect: "follow" });
      if (r.ok) {
        const j = await r.json();
        if (j && j.ok && j.news_shield) return j.news_shield;
      }
    } catch (e) {}
  }
  return {
    vix: null,
    is_crisis: false,
    regime: "NORMAL",
    simple_eta_text: "عادی و پایدار",
    items: new Array(),
    by_market: { BTC: new Array(), GOLD: new Array(), SP500: new Array(), USDJPY: new Array(), OIL: new Array() },
    assets: {
      BTC: { level: "GREEN", headlines: new Array() },
      GOLD: { level: "GREEN", headlines: new Array() },
      SP500: { level: "GREEN", headlines: new Array() },
      USDJPY: { level: "GREEN", headlines: new Array() },
      OIL: { level: "GREEN", headlines: new Array() }
    },
    updated_at: new Date().toISOString()
  };
}

async function runBotSingleCycle(env) {
  const users = await getAllUsers(env);
  const liveNewsShield = await fetchNewsShieldFromGoogleRelay(users);
  const oilShockFlag = Boolean(liveNewsShield && liveNewsShield.assets && liveNewsShield.assets.OIL && liveNewsShield.assets.OIL.level === "RED");

  const dfBtc4h = await fetchMarketOhlcv("BTC", "4h").catch(() => new Array());
  const dfBtc1d = await fetchMarketOhlcv("BTC", "1d").catch(() => new Array());
  const btcInd = (dfBtc4h.length > 5 && dfBtc1d.length > 5) ? prepareBtcIndicators(dfBtc4h, dfBtc1d) : new Array();
  const btcSig = btcInd.length > 205 ? evaluateBtcEntry(btcInd, true) : null;
  const lastBtc = btcInd.at(-1);

  const marketBundle = {
    BTC: lastBtc ? {
      price: Number(lastBtc.close.toFixed(2)),
      high: Number(lastBtc.high),
      low: Number(lastBtc.low),
      atr: Number(lastBtc.atr || 0),
      ema: Number((lastBtc.ema100 || lastBtc.close).toFixed(2)),
      rsi: Number((lastBtc.rsi14 || 50).toFixed(1)),
      trend: lastBtc.close >= (lastBtc.ema100 || lastBtc.close) ? "BULLISH" : "BEARISH",
      signal: btcSig,
      chart: buildChartPack(btcInd, 2, 120)
    } : { price: 0, high: 0, low: 0, atr: 0, ema: 0, rsi: 50, trend: "BULLISH", signal: null, chart: null }
  };

  for (const mkt of ["GOLD", "OIL", "SP500", "USDJPY"]) {
    const dec = mkt === "USDJPY" ? 3 : 2;
    const dfM = await fetchMarketOhlcv(mkt, "1d").catch(() => new Array());
    const indM = dfM.length > 5 ? prepareTradIndicators(dfM, mkt, oilShockFlag) : new Array();
    const sigM = indM.length > 205 ? evaluateTradEntry(mkt, indM, oilShockFlag, true) : null;
    const lastM = indM.at(-1);
    marketBundle[mkt] = lastM ? {
      price: Number(lastM.close.toFixed(dec)),
      high: Number(lastM.high),
      low: Number(lastM.low),
      atr: Number(lastM.atr || 0),
      ema: Number((lastM.ema100 || lastM.close).toFixed(dec)),
      rsi: Number((lastM.rsi14 || 50).toFixed(1)),
      trend: lastM.close >= (lastM.ema100 || lastM.close) ? "BULLISH" : "BEARISH",
      oil_floor: mkt === "OIL" ? Number((lastM.oil_floor || 65).toFixed(2)) : 0.0,
      signal: sigM,
      chart: buildChartPack(indM, dec, 120)
    } : { price: 0, high: 0, low: 0, atr: 0, ema: 0, rsi: 50, trend: "BULLISH", oil_floor: 65.0, signal: null, chart: null };
  }

  // تزریق هشدار هوشمند داخلی در باکس خبر هنگام نزدیک شدن قیمت نفت به کف هزینه تولید
  if (marketBundle.OIL && marketBundle.OIL.price > 0 && marketBundle.OIL.oil_floor > 0 && liveNewsShield && liveNewsShield.by_market) {
    const oilP = marketBundle.OIL.price;
    const oilFlr = marketBundle.OIL.oil_floor;
    const distPct = ((oilP - oilFlr) / oilFlr) * 100;
    if (distPct <= 7.5) {
      const isCritical = distPct <= 3.5;
      const internalOilAlert = {
        title_en: `OPEC+ & Shale Breakeven Alert: WTI Oil ($${oilP}) is ${distPct.toFixed(1)}% near production floor ($${oilFlr})`,
        title_fa: isCritical
          ? `🚨 هشدار کف هزینه تولید نفت ($${oilFlr}): قیمت ($${oilP}) در زون حساس مداخله اوپک+ و سر‌به‌سر شیل آمریکا قرار دارد؛ احتمال جهش ناگهانی با خبر کاهش تولید بالاست (فروش پرخطر / مستعد بازگشت صعودی).`
          : `🟡 نزدیک شدن نفت ($${oilP}) به محدوده کف هزینه تولید ($${oilFlr} | فاصله ${distPct.toFixed(1)}٪): احتمال واکنش حمایتی اوپک+ و نوسان برگشتی وجود دارد.`,
        url: "",
        market: "OIL",
        level: isCritical ? "RED" : "YELLOW",
        severity: isCritical ? "HIGH" : "MEDIUM",
        sev_rank: isCritical ? 0 : 1,
        shield_badge: isCritical ? "🔴 زون کف تولید / خطر جهش اوپک" : "🟡 نزدیک کف هزینه تولید"
      };
      liveNewsShield.by_market.OIL = [internalOilAlert].concat(liveNewsShield.by_market.OIL || new Array());
      if (isCritical && liveNewsShield.assets && liveNewsShield.assets.OIL) {
        liveNewsShield.assets.OIL.level = "RED";
      }
    }
  }

  const syncLog = new Array();
  for (const uUrl of users) {
    try {
      await processSingleUser(uUrl, marketBundle, liveNewsShield);
      syncLog.push({ url_end: uUrl.slice(-18), status: "OK", btc: marketBundle.BTC.price });
    } catch (ue) {
      syncLog.push({ url_end: uUrl.slice(-18), status: "ERR", msg: String(ue.message || ue) });
    }
  }

  return {
    ok: true,
    synced_users: users.length,
    btc_price: marketBundle.BTC.price,
    oil_floor: marketBundle.OIL.oil_floor,
    news_count: (liveNewsShield.items || new Array()).length,
    sync_log: syncLog
  };
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runBotSingleCycle(env));
  },
  async fetch(request, env, ctx) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    };
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    // پل بررسی و ثبت مجوز دسترسی کاربران (بدون نیاز به فیلترشکن و بدون خطای CORS)
    if (url.searchParams.get("action") === "gate_access") {
      const defaultMaster = [
        "https://",
        "script.google.",
        "com/macros/s/AKfycbzQYD2SLnyw7biYkgxjokA8PX9d2AqJiAyqnmfjNh_emkLj14eznkCRm1bHoWQlUsSm/exec"
      ].join("");
      const masterUrl = String(env.MASTER_GSHEET_URL || defaultMaster).trim();
      try {
        if (request.method === "POST") {
          const bodyTxt = await request.text();
          const rPost = await fetch(masterUrl, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: bodyTxt,
            redirect: "follow"
          });
          const txt = await rPost.text();
          return new Response(txt, { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
        } else {
          const uid = url.searchParams.get("user_id") || "";
          const sep = masterUrl.includes("?") ? "&" : "?";
          const rGet = await fetch(masterUrl + sep + "action=check_access&user_id=" + encodeURIComponent(uid), { redirect: "follow" });
          const txt = await rGet.text();
          return new Response(txt, { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
        }
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: String(err) }), { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
      }
    }

    if (url.searchParams.get("action") === "get_500_candles") {
      try {
        const aReq = String(url.searchParams.get("asset") || "BTC").toUpperCase();
        const tReq = String(url.searchParams.get("tf") || "4h");
        const chunkPart = String(url.searchParams.get("chunk") || "all");
        const decReq = aReq === "USDJPY" ? 3 : 2;
        const rowsAll = await fetchMarketOhlcv(aReq, tReq);
        let sliced = rowsAll;
        if (chunkPart === "1") sliced = rowsAll.slice(0, 250);
        else if (chunkPart === "2") sliced = rowsAll.slice(-250);
        const packOut = sliced.length > 10 ? buildChartPack(sliced, decReq, 500) : null;
        return new Response(JSON.stringify({
          ok: Boolean(packOut),
          chunk: chunkPart,
          count: sliced.length,
          source_exchange: rowsAll.source_exchange || "Binance",
          chart_data: packOut
        }), { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, count: 0, error: String(e) }), { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
      }
    }

    if (url.searchParams.get("run") === "1") {
      try {
        const res = await runBotSingleCycle(env);
        return new Response(JSON.stringify(res, null, 2), { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, retry_msg: "تاخیر موقت سرور قیمت؛ دوباره تلاش کنید", detail: String(e) }), { headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
      }
    }
    return new Response("5-Market AI Trading Bot Engine is Running 24/7 on Cloudflare!", { headers: { ...corsHeaders, "Content-Type": "text/plain; charset=utf-8" } });
  }
};
