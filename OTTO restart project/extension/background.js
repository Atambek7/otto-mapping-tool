const PORTAL_TAB_PATTERNS = [
  "https://portal.otto.market/*",
  "https://*.otto.market/*",
];

const OTTORESTART_TAB_PATTERNS = [
  "https://omt.automatonsoft.de/restart*",
  "http://localhost:3002/restart*",
];

const sleepBg = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sleepCancellable(ms, isCancelled) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (isCancelled && isCancelled()) return false;
    await sleepBg(Math.min(400, Math.max(50, deadline - Date.now())));
  }
  return !(isCancelled && isCancelled());
}

function withTimeout(promise, ms, errorCode) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(errorCode)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

// LRU-bounded cache of Partner Connect productUuid -> variations[] (kept in service worker, 5 min TTL).
const PORTAL_PRODUCT_CACHE = new Map();
const PORTAL_CACHE_TTL_MS = 5 * 60 * 1000;
const PORTAL_CACHE_MAX = 150;

function getCachedVariations(uuid) {
  const entry = PORTAL_PRODUCT_CACHE.get(uuid);
  if (!entry) return null;
  if (Date.now() - entry.at > PORTAL_CACHE_TTL_MS) {
    PORTAL_PRODUCT_CACHE.delete(uuid);
    return null;
  }
  return entry.variations;
}

function setCachedVariations(uuid, variations) {
  if (!uuid || !Array.isArray(variations)) return;
  if (PORTAL_PRODUCT_CACHE.size >= PORTAL_CACHE_MAX) {
    const oldestKey = PORTAL_PRODUCT_CACHE.keys().next().value;
    if (oldestKey) PORTAL_PRODUCT_CACHE.delete(oldestKey);
  }
  PORTAL_PRODUCT_CACHE.set(uuid, { at: Date.now(), variations });
}

function getRecentCacheSnapshot(maxEntries = 30) {
  const snapshot = {};
  const entries = Array.from(PORTAL_PRODUCT_CACHE.entries()).slice(-maxEntries);
  const now = Date.now();
  for (const [uuid, entry] of entries) {
    if (now - entry.at <= PORTAL_CACHE_TTL_MS) {
      snapshot[uuid] = entry.variations;
    }
  }
  return snapshot;
}

async function findPortalTabs(preferredTabId = null) {
  const portalTabs = await chrome.tabs.query({ url: PORTAL_TAB_PATTERNS });
  if (!portalTabs.length) return [];
  return [...portalTabs].sort((a, b) => {
    if (preferredTabId !== null) {
      const aPref = a.id === preferredTabId ? 1 : 0;
      const bPref = b.id === preferredTabId ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
    }
    const aDiscarded = a.discarded ? 1 : 0;
    const bDiscarded = b.discarded ? 1 : 0;
    if (aDiscarded !== bDiscarded) return aDiscarded - bDiscarded;
    const aPortal = String(a.url || "").includes("portal.otto.market") ? 1 : 0;
    const bPortal = String(b.url || "").includes("portal.otto.market") ? 1 : 0;
    if (aPortal !== bPortal) return bPortal - aPortal;
    if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
    return Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0);
  });
}

async function findBestPortalTab() {
  const tabs = await findPortalTabs();
  return tabs[0] || null;
}

async function findOttoRestartTab() {
  const tabs = await chrome.tabs.query({ url: OTTORESTART_TAB_PATTERNS });
  if (!tabs.length) return null;
  return tabs.find((t) => t.active) || tabs[0];
}

/**
 * Executed in the OTTO Partner Connect tab (`portal.otto.market`) for ONE item.
 * Intentionally contains ZERO setTimeout/sleep waits so Chrome background-tab timer throttling
 * can never stall execution. All retries and pacing happen in the service worker.
 */
async function portalScrapeOneInTab(item, cachedByUuid) {
  const localCache = Object.assign({}, cachedByUuid && typeof cachedByUuid === "object" ? cachedByUuid : {});
  const fetchedCache = {};

  async function getJsonOnce(path) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
      response = await fetch(path, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      return {
        _retryable: true,
        error: err && err.name === "AbortError" ? "PORTAL_TIMEOUT" : "PORTAL_NETWORK_ERROR",
      };
    }
    clearTimeout(timeoutId);

    if (response.status === 401 || response.status === 403) {
      return { _fatal: "AUTH_REQUIRED" };
    }
    if (response.status === 429 || response.status === 503) {
      const retryHeader = Number(response.headers.get("retry-after") || "0");
      const retryAfterSec = Number.isFinite(retryHeader) && retryHeader > 0
        ? Math.min(30, Math.max(5, retryHeader))
        : 12;
      return { _rateLimited: true, status: response.status, retryAfterSec };
    }
    if (response.status === 500 || response.status === 502 || response.status === 504) {
      return { _retryable: true, error: `HTTP_${response.status}` };
    }
    const contentType = response.headers.get("content-type") || "";
    if (!response.ok) {
      return { _httpError: `HTTP_${response.status}` };
    }
    if (!contentType.includes("application/json")) {
      return { _fatal: "NOT_JSON_RESPONSE" };
    }
    try {
      return { ok: true, data: await response.json() };
    } catch {
      return { _fatal: "NOT_JSON_RESPONSE" };
    }
  }

  const searchKeys = [];
  if (item && item.ean) searchKeys.push(String(item.ean).trim());
  if (item && item.sku && String(item.sku).trim() !== String(item.ean || "").trim()) {
    searchKeys.push(String(item.sku).trim());
  }
  if (!searchKeys.length) {
    return {
      item: {
        sourceProductId: item?.sourceProductId,
        sku: item?.sku || undefined,
        ean: item?.ean || undefined,
        status: "NOT_FOUND",
        assets: [],
      },
      fetchedCache,
    };
  }

  let matchedVariation = null;
  let matchedProduct = null;
  let matchedProductUuid = "";
  let matchedProductBrandId = "";
  let wrongBrandMatch = null;
  const expectedBrandId = String(item.expectedBrandId || "").trim();

  for (const term of searchKeys) {
    const params = new URLSearchParams({
      currentPage: "1",
      pageSize: "10",
      searchFilter: "",
      searchTerm: term,
      searchedAttributesScope: "ALL",
    });

    const searchRes = await getJsonOnce(`/products/api/portal/products/paged/search?${params.toString()}`);
    if (!searchRes.ok) {
      return { control: searchRes, fetchedCache };
    }
    const products = Array.isArray(searchRes.data?.content) ? searchRes.data.content : [];

    for (const product of products) {
      const uuid = product?.productUuid;
      if (!uuid) continue;

      if (!Object.prototype.hasOwnProperty.call(localCache, uuid)) {
        const varRes = await getJsonOnce(`/products/api/portal/products/product/${encodeURIComponent(uuid)}`);
        if (!varRes.ok) {
          return { control: varRes, fetchedCache };
        }
        const variationsArr = Array.isArray(varRes.data) ? varRes.data : [];
        localCache[uuid] = variationsArr;
        fetchedCache[uuid] = variationsArr;
      }

      const variations = localCache[uuid] || [];
      const matchCandidates = variations.filter((v) => {
        const vSku = String(v?.sku ?? "").trim();
        const vEan = String(v?.ean ?? "").trim();
        return searchKeys.includes(vSku) || searchKeys.includes(vEan);
      });

      if (matchCandidates.length) {
        const brandExact = expectedBrandId
          ? matchCandidates.find(
              (v) => String(v?.brandId || product?.brandId || "").trim() === expectedBrandId,
            )
          : null;
        const brandlessCandidate = expectedBrandId
          ? matchCandidates.find((v) => !String(v?.brandId || product?.brandId || "").trim())
          : matchCandidates[0];
        const acceptedCandidate = brandExact || brandlessCandidate || null;
        if (acceptedCandidate) {
          matchedVariation = acceptedCandidate;
          matchedProduct = product;
          matchedProductUuid = String(uuid);
          matchedProductBrandId = String(
            acceptedCandidate?.brandId || product?.brandId || "",
          ).trim();
          break;
        }
        if (!wrongBrandMatch) {
          const firstWrong = matchCandidates[0];
          wrongBrandMatch = {
            brandId: String(firstWrong?.brandId || product?.brandId || "").trim(),
            productUuid: String(uuid),
          };
        }
      }
    }

    if (matchedVariation) break;
  }

  if (!matchedVariation) {
    if (wrongBrandMatch && expectedBrandId) {
      return {
        item: {
          sourceProductId: item.sourceProductId,
          sku: item.sku || undefined,
          ean: item.ean || undefined,
          productUuid: wrongBrandMatch.productUuid || undefined,
          brandId: wrongBrandMatch.brandId || undefined,
          status: "BRAND_MISMATCH",
          error: `BRAND_MISMATCH:${wrongBrandMatch.brandId}!=${expectedBrandId}`,
          assets: [],
        },
        fetchedCache,
      };
    }
    return {
      item: {
        sourceProductId: item.sourceProductId,
        sku: item.sku || undefined,
        ean: item.ean || undefined,
        status: "NOT_FOUND",
        assets: [],
      },
      fetchedCache,
    };
  }

  const rawAssets = Array.isArray(matchedVariation.mediaAssets) ? matchedVariation.mediaAssets : [];
  const siblingVariations = localCache[matchedProductUuid] || [];

  const extractCdnUrls = (node, acc) => {
    if (acc.size >= 6) return;
    if (typeof node === "string") {
      const matches = node.match(/https:\/\/i\.otto\.de\/i\/otto\/[A-Za-z0-9._-]+/g);
      if (matches) {
        for (const m of matches) {
          acc.add(m);
          if (acc.size >= 6) return;
        }
      }
      return;
    }
    if (Array.isArray(node)) {
      for (const el of node) {
        extractCdnUrls(el, acc);
        if (acc.size >= 6) return;
      }
      return;
    }
    if (node && typeof node === "object") {
      for (const val of Object.values(node)) {
        extractCdnUrls(val, acc);
        if (acc.size >= 6) return;
      }
    }
  };

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const filenameToStem = (name) => {
    const cleaned = String(name || "").trim();
    if (!cleaned) return "";
    const stem = cleaned.replace(/\.[A-Za-z0-9]{2,5}$/, "");
    return UUID_RE.test(stem) ? stem : "";
  };

  const addAssetCandidates = (assetObj, acc, limit = 4) => {
    if (!assetObj || typeof assetObj !== "object" || acc.size >= limit) return;
    const aid = String(assetObj?.assetId || "").trim();
    if (aid) acc.add(`https://i.otto.de/i/otto/${aid}`);
    const fname = String(assetObj?.fileName ?? assetObj?.filename ?? "").trim();
    const fstem = filenameToStem(fname);
    if (fstem && acc.size < limit) acc.add(`https://i.otto.de/i/otto/${fstem}`);
    if (acc.size < limit) extractCdnUrls(assetObj, acc);
    for (const [key, val] of Object.entries(assetObj)) {
      if (acc.size >= limit) break;
      if (typeof val !== "string") continue;
      if (/product|brand|variation|merchant|partner/i.test(key)) continue;
      const trimmed = val.trim();
      if (UUID_RE.test(trimmed)) {
        acc.add(`https://i.otto.de/i/otto/${trimmed}`);
      } else {
        const stem = filenameToStem(trimmed);
        if (stem) acc.add(`https://i.otto.de/i/otto/${stem}`);
      }
    }
  };

  const assets = rawAssets
    .filter((a) => String(a?.type || "").toUpperCase() === "IMAGE" && (a?.assetId || a?.fileName || a?.filename || a?.url || a?.location || a?.imageUrl || a?.previewUrl))
    .sort((a, b) => Number(a?.position ?? 0) - Number(b?.position ?? 0))
    .slice(0, 10)
    .map((a) => {
      const assetId = String(a?.assetId || "").trim();
      const filename = String(a?.fileName ?? a?.filename ?? "").trim();
      const position = Number(a?.position ?? 0);
      const cdnSet = new Set();
      addAssetCandidates(a, cdnSet, 4);

      // 1) Sibling variations with exact filename match (capped at 4 total candidates)
      for (const sibVar of siblingVariations) {
        if (cdnSet.size >= 4) break;
        const sibAssets = Array.isArray(sibVar?.mediaAssets) ? sibVar.mediaAssets : [];
        for (const sib of sibAssets) {
          if (cdnSet.size >= 4) break;
          if (String(sib?.type || "").toUpperCase() !== "IMAGE") continue;
          const sibName = String(sib?.fileName ?? sib?.filename ?? "").trim();
          if (filename && sibName === filename) {
            addAssetCandidates(sib, cdnSet, 4);
          }
        }
      }

      // 2) Sibling variations at the same position (capped at 4 total candidates)
      for (const sibVar of siblingVariations) {
        if (cdnSet.size >= 4) break;
        const sibAssets = Array.isArray(sibVar?.mediaAssets) ? sibVar.mediaAssets : [];
        for (const sib of sibAssets) {
          if (cdnSet.size >= 4) break;
          if (String(sib?.type || "").toUpperCase() !== "IMAGE") continue;
          const sibPos = Number(sib?.position ?? -1);
          if (sibPos === position) {
            addAssetCandidates(sib, cdnSet, 4);
          }
        }
      }

      // 3) For main image (position 0), include any live i.otto.de URL from the paged/search product entry.
      if (position === 0 && matchedProduct && cdnSet.size < 4) {
        extractCdnUrls(matchedProduct, cdnSet);
      }

      const cdnCandidates = Array.from(cdnSet).slice(0, 4);
      const rawUrl = String(a?.url || a?.location || a?.downloadUrl || a?.thumbnailUrl || a?.previewUrl || a?.href || "").trim();
      const url = cdnCandidates[0] || rawUrl;
      return {
        assetId,
        url,
        cdnCandidates,
        rawUrl,
        position,
        filename,
      };
    })
    .filter((a) => a.url || a.rawUrl);

  return {
    item: {
      sourceProductId: item.sourceProductId,
      sku: item.sku || undefined,
      ean: item.ean || undefined,
      productUuid: matchedProductUuid,
      brandId: matchedProductBrandId || expectedBrandId,
      status: assets.length > 0 ? "ASSET_FOUND" : "NO_IMAGES",
      assets,
    },
    fetchedCache,
  };
}

async function checkPublicCdnUrl(url) {
  if (!url || !url.startsWith("https://i.otto.de/i/otto/")) return "not_found";
  const maxAttempts = 2;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    let resp;
    try {
      resp = await fetch(url, { method: "HEAD", signal: controller.signal });
    } catch {
      clearTimeout(timeoutId);
      if (attempt < maxAttempts - 1) {
        await sleepBg(700);
        continue;
      }
      return "transient";
    }
    clearTimeout(timeoutId);

    if (resp.ok) {
      const ct = String(resp.headers.get("content-type") || "").toLowerCase();
      return !ct || ct.startsWith("image/") ? "ok" : "not_found";
    }
    if (resp.status === 405) {
      const getController = new AbortController();
      const getTimeoutId = setTimeout(() => getController.abort(), 5000);
      let getResp;
      try {
        getResp = await fetch(url, {
          method: "GET",
          headers: { Range: "bytes=0-0" },
          signal: getController.signal,
        });
      } catch {
        clearTimeout(getTimeoutId);
        if (attempt < maxAttempts - 1) {
          await sleepBg(700);
          continue;
        }
        return "transient";
      }
      clearTimeout(getTimeoutId);
      if (getResp.ok || getResp.status === 206) {
        const ct = String(getResp.headers.get("content-type") || "").toLowerCase();
        return !ct || ct.startsWith("image/") ? "ok" : "not_found";
      }
      if (getResp.status === 404 || getResp.status === 410) return "not_found";
      if (getResp.status === 429 || getResp.status >= 500) {
        if (attempt < maxAttempts - 1) {
          await sleepBg(1000);
          continue;
        }
        return "transient";
      }
      return "not_found";
    }
    if (resp.status === 404 || resp.status === 410) {
      return "not_found";
    }
    if (resp.status === 429 || resp.status >= 500) {
      if (attempt < maxAttempts - 1) {
        const retryHeader = Number(resp.headers.get("retry-after") || "0");
        const waitMs = Number.isFinite(retryHeader) && retryHeader > 0
          ? Math.min(5000, Math.max(700, retryHeader * 1000))
          : 1000;
        await sleepBg(waitMs);
        continue;
      }
      return "transient";
    }
    return "not_found";
  }
  return "transient";
}

async function fetchPortalImageAsDataUrlInTab(candidateUrls, assetId, filename) {
  const urls = Array.isArray(candidateUrls) ? [...candidateUrls] : [];
  try {
    const imgs = Array.from(document.querySelectorAll("img"));
    for (const img of imgs) {
      const src = String(img?.currentSrc || img?.src || "").trim();
      if (!src) continue;
      if ((assetId && src.includes(assetId)) || (filename && src.includes(filename))) {
        urls.unshift(src);
      }
    }
  } catch {
    // ignore DOM scan errors
  }

  const seen = new Set();
  for (const raw of urls) {
    const u = String(raw || "").trim();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 4000);
    try {
      const resp = await fetch(u, { credentials: "same-origin", signal: controller.signal });
      clearTimeout(tid);
      if (!resp.ok) continue;
      const contentType = String(resp.headers.get("content-type") || "").toLowerCase();
      if (!contentType.startsWith("image/")) continue;
      const blob = await resp.blob();
      if (!blob || blob.size === 0 || blob.size > 10 * 1024 * 1024) continue;
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(new Error("FILE_READER_FAILED"));
        reader.readAsDataURL(blob);
      });
      if (dataUrl && dataUrl.startsWith("data:image/")) {
        return dataUrl;
      }
    } catch {
      clearTimeout(tid);
      // try next candidate
    }
  }
  return "";
}

async function enrichSingleItemAssets(tabId, item, isCancelled) {
  if (!item || !Array.isArray(item.assets) || !item.assets.length) return item;
  const workList = item.assets;

  let cursor = 0;
  const worker = async () => {
    while (cursor < workList.length) {
      if (isCancelled && isCancelled()) return;
      const asset = workList[cursor++];
      const cdnCandidates = Array.isArray(asset.cdnCandidates) ? asset.cdnCandidates : [];
      const cdnUrl = String(asset.url || "").trim();
      const rawUrl = String(asset.rawUrl || "").trim();
      const assetId = String(asset.assetId || "").trim();
      const filename = String(asset.filename || "").trim();
      delete asset.rawUrl;
      delete asset.cdnCandidates;

      const urlsToCheck = [...new Set([...cdnCandidates, ...(cdnUrl ? [cdnUrl] : [])])].slice(0, 4);
      let workingCdnUrl = "";
      let hadTransientCdnError = false;
      for (const candidate of urlsToCheck) {
        if (isCancelled && isCancelled()) return;
        const probe = await checkPublicCdnUrl(candidate);
        if (probe === "ok") {
          workingCdnUrl = candidate;
          break;
        }
        if (probe === "transient") {
          hadTransientCdnError = true;
        }
      }
      if (workingCdnUrl) {
        asset.url = workingCdnUrl;
        const m = workingCdnUrl.match(/\/i\/otto\/([A-Za-z0-9._-]+)$/);
        if (m) asset.assetId = m[1];
        continue;
      }

      // Only attempt portal binary/DOM fallback for main image (position 0) or explicit rawUrl
      // to avoid running dozens of 404 fetches for broken secondary gallery images.
      let resolvedBinary = false;
      if (asset.position === 0 || (rawUrl && !rawUrl.startsWith("https://i.otto.de/"))) {
        const candidates = [];
        if (rawUrl && rawUrl !== cdnUrl) candidates.push(rawUrl);
        if (cdnUrl) candidates.push(cdnUrl);
        try {
          const exec = await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId },
              func: fetchPortalImageAsDataUrlInTab,
              args: [candidates, assetId, filename],
            }),
            8000,
            "BINARY_FALLBACK_TIMEOUT",
          );
          const dataUrl = exec?.[0]?.result;
          if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
            asset.imageDataUrl = dataUrl;
            resolvedBinary = true;
          }
        } catch {
          // handled below
        }
      }

      if (!resolvedBinary) {
        asset._drop = true;
        if (hadTransientCdnError) {
          asset._transientCdnError = true;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, workList.length)) }, () => worker()));

  const hadTransient = item.assets.some((a) => Boolean(a?._transientCdnError));
  item.assets = item.assets.filter((a) => !a._drop);
  if (item.status === "ASSET_FOUND" && item.assets.length === 0) {
    if (hadTransient) {
      item.status = "ERROR";
      item.error = "CDN_TRANSIENT_ERROR";
    } else {
      item.status = "NO_IMAGES";
      item.error = "ALL_CDN_ASSETS_404";
    }
  }
  return item;
}

async function scrapeSingleItemFromPortal(item, { onProgress, isCancelled, preferredTabId = null } = {}) {
  const portalTabs = await findPortalTabs(preferredTabId);
  if (!portalTabs.length) {
    throw new Error(
      "Откройте и авторизуйтесь во вкладке OTTO Partner Connect (https://portal.otto.market), затем повторите синхронизацию.",
    );
  }

  const skuLabel = String(item?.ean || item?.sku || "").trim();
  const cacheSnapshot = getRecentCacheSnapshot(30);
  let lastError = null;
  let brandMismatchError = null;
  let fallbackResult = null;

  for (const portalTab of portalTabs) {
    if (isCancelled && isCancelled()) {
      throw new Error("CANCELLED");
    }
    if (typeof portalTab.id !== "number") continue;

    // If Chrome discarded a background tab via Memory Saver, executeScript would fail or hang.
    if (portalTab.discarded) {
      lastError = new Error(
        "Вкладка OTTO Partner Connect была выгружена Chrome (Memory Saver). Откройте вкладку portal.otto.market, нажмите F5 и повторите.",
      );
      continue;
    }

    let rateLimitRetries = 0;
    let transientRetries = 0;

    while (true) {
      if (isCancelled && isCancelled()) {
        throw new Error("CANCELLED");
      }
      if (onProgress) {
        onProgress(`поиск ${skuLabel} в OTTO Portal…`);
      }

      let execResults;
      try {
        execResults = await withTimeout(
          chrome.scripting.executeScript({
            target: { tabId: portalTab.id },
            func: portalScrapeOneInTab,
            args: [item, cacheSnapshot],
          }),
          20000,
          "PORTAL_TAB_TIMEOUT",
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === "PORTAL_TAB_TIMEOUT") {
          lastError = new Error(
            "Вкладка OTTO Partner Connect не отвечает более 20 сек (возможно, Chrome заморозил её в фоне или идёт редирект). Кликните на вкладку portal.otto.market, нажмите F5 и повторите.",
          );
        } else {
          lastError = err instanceof Error ? err : new Error(msg);
        }
        break;
      }

      const payload = execResults?.[0]?.result;
      if (!payload || typeof payload !== "object") {
        lastError = new Error("Не удалось прочитать ответ OTTO Partner Connect со страницы портала.");
        break;
      }

      if (payload.fetchedCache && typeof payload.fetchedCache === "object") {
        for (const [uuid, vars] of Object.entries(payload.fetchedCache)) {
          setCachedVariations(uuid, vars);
          cacheSnapshot[uuid] = vars;
        }
      }

      const ctrl = payload.control;
      if (ctrl) {
        if (ctrl._fatal) {
          lastError = new Error(
            "Вкладка OTTO Partner Connect не авторизована или открыт другой раздел. Перейдите на https://portal.otto.market и войдите в аккаунт.",
          );
          break;
        }
        if (ctrl._rateLimited) {
          if (rateLimitRetries < 2) {
            rateLimitRetries += 1;
            const waitSec = Math.min(25, Math.max(5, Number(ctrl.retryAfterSec) || 12));
            if (onProgress) {
              onProgress(`лимит OTTO (${ctrl.status}), пауза ${waitSec}с (попытка ${rateLimitRetries}/2)…`);
            }
            const ok = await sleepCancellable(waitSec * 1000, isCancelled);
            if (!ok) throw new Error("CANCELLED");
            continue;
          }
          return {
            item: {
              sourceProductId: item.sourceProductId,
              sku: item.sku || undefined,
              ean: item.ean || undefined,
              status: "ERROR",
              error: `HTTP_${ctrl.status || 429}`,
              assets: [],
            },
            tabId: portalTab.id,
          };
        }
        if (ctrl._retryable) {
          if (transientRetries < 1) {
            transientRetries += 1;
            if (onProgress) {
              onProgress(`временный сбой портала (${ctrl.error}), повтор через 2с…`);
            }
            const ok = await sleepCancellable(2000, isCancelled);
            if (!ok) throw new Error("CANCELLED");
            continue;
          }
          return {
            item: {
              sourceProductId: item.sourceProductId,
              sku: item.sku || undefined,
              ean: item.ean || undefined,
              status: "ERROR",
              error: String(ctrl.error || "PORTAL_ERROR").slice(0, 200),
              assets: [],
            },
            tabId: portalTab.id,
          };
        }
        if (ctrl._httpError) {
          if (ctrl._httpError === "HTTP_404") {
            lastError = new Error(
              "Вкладка OTTO Partner Connect не авторизована или открыт другой раздел. Перейдите на https://portal.otto.market и войдите в аккаунт.",
            );
            break;
          }
          return {
            item: {
              sourceProductId: item.sourceProductId,
              sku: item.sku || undefined,
              ean: item.ean || undefined,
              status: "ERROR",
              error: ctrl._httpError,
              assets: [],
            },
            tabId: portalTab.id,
          };
        }
      }

      const entry = payload.item;
      if (!entry) {
        lastError = new Error("Пустой ответ от вкладки OTTO Partner Connect.");
        break;
      }

      if (entry.status === "ASSET_FOUND") {
        if (onProgress) {
          onProgress(`проверка фото CDN для ${skuLabel} (${entry.assets?.length || 0} шт.)…`);
        }
        const enriched = await enrichSingleItemAssets(portalTab.id, entry, isCancelled);
        return { item: enriched, tabId: portalTab.id };
      }

      if (entry.status === "NO_IMAGES") {
        return { item: entry, tabId: portalTab.id };
      }

      if (entry.status === "BRAND_MISMATCH") {
        brandMismatchError = new Error(
          "В открытой вкладке OTTO Partner Connect выбран другой аккаунт. Переключите аккаунт в portal.otto.market и повторите синхронизацию.",
        );
        break;
      }

      // NOT_FOUND — remember first tab's result, try another tab if more portal tabs are open.
      if (!fallbackResult) {
        fallbackResult = { item: entry, tabId: portalTab.id };
      }
      break;
    }
  }

  if (fallbackResult) return fallbackResult;
  if (brandMismatchError) throw brandMismatchError;
  if (lastError) throw lastError;
  return {
    item: {
      sourceProductId: item.sourceProductId,
      sku: item.sku || undefined,
      ean: item.ean || undefined,
      status: "NOT_FOUND",
      assets: [],
    },
    tabId: null,
  };
}

async function scrapePortalForItems(items) {
  const results = [];
  let preferredTabId = null;
  for (let i = 0; i < items.length; i += 1) {
    if (i > 0) await sleepBg(120);
    const res = await scrapeSingleItemFromPortal(items[i], { preferredTabId });
    if (res.tabId !== null) preferredTabId = res.tabId;
    if (res.item) results.push(res.item);
  }
  return results;
}

async function handlePopupSync(account, includeResolved = false) {
  const ottoTab = await findOttoRestartTab();
  if (!ottoTab || typeof ottoTab.id !== "number") {
    throw new Error(
      "Откройте вкладку OttoRestart (omt.automatonsoft.de/restart или localhost:3002/restart) в этом браузере.",
    );
  }

  let missingResp;
  try {
    missingResp = await chrome.tabs.sendMessage(ottoTab.id, {
      type: "BRIDGE_GET_MISSING",
      account,
      includeResolved,
    });
  } catch {
    throw new Error("Обновите вкладку OttoRestart (F5), чтобы активировать мост расширения.");
  }

  if (!missingResp?.ok) {
    throw new Error(missingResp?.error || "Не удалось получить список товаров без фото из OttoRestart.");
  }

  const missingItems = Array.isArray(missingResp.data?.items) ? missingResp.data.items : [];
  if (!missingItems.length) {
    return {
      account,
      totalMissing: 0,
      matchedCount: 0,
      updatedCount: 0,
      savedAssetsCount: 0,
    };
  }

  const scrapedItems = await scrapePortalForItems(missingItems);
  const saveResp = await chrome.tabs.sendMessage(ottoTab.id, {
    type: "BRIDGE_SAVE_PORTAL_MEDIA",
    account,
    items: scrapedItems,
    overwrite: includeResolved,
    totalMissing: missingItems.length,
    requestId: `popup-${Date.now()}`,
  });

  if (!saveResp?.ok) {
    throw new Error(saveResp?.error || "Не удалось сохранить изображения в OttoRestart.");
  }

  const summary = {
    account,
    totalMissing: missingItems.length,
    matchedCount: scrapedItems.length,
    updatedCount: Number(saveResp.data?.updatedCount ?? 0),
    savedAssetsCount: Number(saveResp.data?.savedAssetsCount ?? 0),
  };
  await chrome.storage.local.set({ lastSyncSummary: { ...summary, at: new Date().toISOString() } });
  return summary;
}

chrome.runtime.onConnect.addListener((port) => {
  if (!port || port.name !== "ottorestart-portal-scrape") return;
  let disconnected = false;
  port.onDisconnect.addListener(() => {
    disconnected = true;
  });

  const safePost = (payload) => {
    if (disconnected) return;
    try {
      port.postMessage(payload);
    } catch {
      disconnected = true;
    }
  };

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "PING") {
      safePost({ type: "PONG", ts: Date.now() });
      return;
    }
    if (msg.type === "SCRAPE_ONE_ITEM") {
      const jobId = String(msg.jobId || "");
      const item = msg.item;
      const preferredTabId = typeof msg.preferredTabId === "number" ? msg.preferredTabId : null;
      scrapeSingleItemFromPortal(item, {
        preferredTabId,
        isCancelled: () => disconnected,
        onProgress: (detail) => safePost({ type: "PROGRESS", jobId, detail }),
      })
        .then((res) =>
          safePost({
            type: "SCRAPE_ONE_RESULT",
            jobId,
            ok: true,
            item: res.item,
            tabId: res.tabId,
          }),
        )
        .catch((err) =>
          safePost({
            type: "SCRAPE_ONE_RESULT",
            jobId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      return;
    }
    if (msg.type === "SCRAPE_PORTAL_MEDIA") {
      const jobId = String(msg.jobId || "");
      const items = Array.isArray(msg.items) ? msg.items : [];
      scrapePortalForItems(items)
        .then((scraped) => safePost({ type: "SCRAPE_RESULT", jobId, ok: true, items: scraped }))
        .catch((err) =>
          safePost({
            type: "SCRAPE_RESULT",
            jobId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
    }
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;

  if (msg.type === "SCRAPE_PORTAL_MEDIA") {
    const items = Array.isArray(msg.items) ? msg.items : [];
    scrapePortalForItems(items)
      .then((scraped) => sendResponse({ ok: true, items: scraped }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (msg.type === "RUN_SYNC_FROM_POPUP") {
    const account = String(msg.account || "JV").toUpperCase();
    handlePopupSync(account, Boolean(msg.includeResolved))
      .then((summary) => sendResponse({ ok: true, summary }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  if (msg.type === "CHECK_TABS_STATUS") {
    Promise.all([findOttoRestartTab(), findBestPortalTab()])
      .then(([restartTab, portalTab]) => {
        sendResponse({
          ok: true,
          hasRestartTab: Boolean(restartTab),
          restartUrl: restartTab?.url || "",
          hasPortalTab: Boolean(portalTab),
          portalUrl: portalTab?.url || "",
        });
      })
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    return true;
  }

  return false;
});
