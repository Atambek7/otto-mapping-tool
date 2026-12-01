(() => {
  const UI_SOURCE = "ottorestart-ui";
  const EXT_SOURCE = "ottorestart-extension";
  const EXT_VERSION = "1.3.5";
  const EXT_CAPABILITIES = [
    "targeted-selection",
    "chunked",
    "binary-fallback",
    "resumable-waves",
    "skip-existing-multi",
    "port-keepalive",
    "per-item-stream",
  ];

  let stopRequestedForRequestId = null;
  let activeCancelCurrentItem = null;

  function postToPage(payload) {
    window.postMessage(
      {
        source: EXT_SOURCE,
        ...payload,
      },
      window.location.origin,
    );
  }

  async function fetchJsonSameOrigin(path, options = {}) {
    const headers = {
      Accept: "application/json",
      ...(options.headers || {}),
    };
    const response = await fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
      ...options,
      headers,
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      const msg =
        (parsed && typeof parsed.message === "string" && parsed.message) ||
        `HTTP ${response.status} (${path})`;
      const err = new Error(msg);
      err.status = response.status;
      throw err;
    }
    return parsed;
  }

  let cachedCsrfToken = "";
  let cachedCsrfAt = 0;

  async function getCsrfToken(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && cachedCsrfToken && now - cachedCsrfAt < 5 * 60 * 1000) {
      return cachedCsrfToken;
    }
    const data = await fetchJsonSameOrigin("/restart/api/auth/csrf");
    if (!data || typeof data.token !== "string" || !data.token) {
      throw new Error("Не удалось получить CSRF-токен сессии OttoRestart.");
    }
    cachedCsrfToken = data.token;
    cachedCsrfAt = now;
    return cachedCsrfToken;
  }

  async function fetchMissingItems(
    account,
    includeResolved = false,
    { selectedCandidateIds = [], selectedEans = [], limit = 200 } = {},
  ) {
    const hasTargets = selectedCandidateIds.length > 0 || selectedEans.length > 0;
    if (hasTargets) {
      const doPost = async (csrfToken) =>
        fetchJsonSameOrigin("/restart/api/backend/media/missing", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
          },
          body: JSON.stringify({
            account: account || "JV",
            sourceType: "OTTO_DIRECT",
            includeResolved: Boolean(includeResolved),
            limit: Math.max(1, Math.min(500, Number(limit) || 200)),
            candidateIds: selectedCandidateIds.slice(0, 500),
            eans: selectedEans.slice(0, 500),
          }),
        });
      try {
        return await doPost(await getCsrfToken());
      } catch (err) {
        if (err && err.status === 403) {
          return await doPost(await getCsrfToken(true));
        }
        throw err;
      }
    }

    const params = new URLSearchParams({
      account: account || "JV",
      sourceType: "OTTO_DIRECT",
      limit: String(Math.max(1, Math.min(500, Number(limit) || 200))),
    });
    if (includeResolved) params.set("includeResolved", "true");
    return fetchJsonSameOrigin(`/restart/api/backend/media/missing?${params.toString()}`);
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function savePortalAssets(account, items, overwrite = false) {
    const idempotencyKey = `ext-pm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const doSave = async (csrfToken) =>
      fetchJsonSameOrigin(
        `/restart/api/backend/media/portal-assets?account=${encodeURIComponent(account || "JV")}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrfToken,
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            account: account || "JV",
            overwrite: Boolean(overwrite),
            items,
          }),
        },
      );

    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await doSave(await getCsrfToken(attempt > 0 && lastErr?.status === 403));
      } catch (err) {
        lastErr = err;
        if (err && err.status === 403 && attempt === 0) {
          continue;
        }
        const retryable = !err?.status || err.status === 429 || err.status >= 500;
        if (retryable && attempt < 2) {
          await sleep(1500 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  function isFatalPortalError(errMsg) {
    return (
      errMsg.includes("AUTH_REQUIRED") ||
      errMsg.includes("не авторизована") ||
      errMsg.includes("другой аккаунт") ||
      errMsg.includes("Откройте и авторизуйтесь") ||
      errMsg.includes("Memory Saver") ||
      errMsg.includes("не отвечает более")
    );
  }

  function scrapeOneItemViaPort(item, { preferredTabId = null, onProgress } = {}) {
    return new Promise((resolve, reject) => {
      const jobId = `item-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      let settled = false;
      let port = null;
      let keepAliveTimer = null;
      let watchdogTimer = null;

      const cleanup = () => {
        if (activeCancelCurrentItem === cancelSelf) {
          activeCancelCurrentItem = null;
        }
        if (keepAliveTimer !== null) {
          window.clearInterval(keepAliveTimer);
          keepAliveTimer = null;
        }
        if (watchdogTimer !== null) {
          window.clearTimeout(watchdogTimer);
          watchdogTimer = null;
        }
        if (port) {
          try {
            port.disconnect();
          } catch {
            // ignore disconnect errors
          }
          port = null;
        }
      };

      const finish = (err, resp) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve(resp);
      };

      const resetWatchdog = (ms = 45000) => {
        if (watchdogTimer !== null) window.clearTimeout(watchdogTimer);
        watchdogTimer = window.setTimeout(() => {
          finish(
            new Error(
              "Вкладка OTTO Partner Connect не отвечает более 45 сек. Откройте portal.otto.market, нажмите F5 и повторите.",
            ),
          );
        }, ms);
      };

      const cancelSelf = () => {
        finish(new Error("CANCELLED"));
      };
      activeCancelCurrentItem = cancelSelf;

      try {
        port = chrome.runtime.connect({ name: "ottorestart-portal-scrape" });
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      resetWatchdog(45000);

      port.onMessage.addListener((msg) => {
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "PONG") return;
        if (msg.type === "PROGRESS" && String(msg.jobId || "") === jobId) {
          resetWatchdog(45000);
          if (onProgress && typeof msg.detail === "string") {
            onProgress(msg.detail);
          }
          return;
        }
        if (msg.type === "SCRAPE_ONE_RESULT" && String(msg.jobId || "") === jobId) {
          finish(null, msg);
        }
      });

      port.onDisconnect.addListener(() => {
        const lastErrorMsg = chrome.runtime?.lastError?.message || "";
        finish(new Error(lastErrorMsg || "PORT_DISCONNECTED_BEFORE_RESULT"));
      });

      keepAliveTimer = window.setInterval(() => {
        if (!port || settled) return;
        try {
          port.postMessage({ type: "PING", jobId });
        } catch {
          // disconnect listener will handle retry
        }
      }, 10000);

      try {
        port.postMessage({
          type: "SCRAPE_ONE_ITEM",
          jobId,
          item,
          preferredTabId,
        });
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async function scrapeOneItemWithRetry(requestId, item, { preferredTabId = null, onProgress } = {}) {
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (stopRequestedForRequestId === requestId) {
        throw new Error("CANCELLED");
      }
      try {
        const resp = await scrapeOneItemViaPort(item, { preferredTabId, onProgress });
        if (resp && resp.ok && resp.item) {
          return resp;
        }
        const errMsg = resp?.error || "Фоновый скрипт расширения не смог опросить OTTO Portal.";
        if (errMsg === "CANCELLED" || isFatalPortalError(errMsg)) {
          throw new Error(errMsg);
        }
        lastErr = new Error(errMsg);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg === "CANCELLED" || isFatalPortalError(errMsg)) {
          throw err;
        }
        lastErr = err instanceof Error ? err : new Error(errMsg);
      }
      if (attempt === 0) {
        await sleep(1000);
      }
    }
    throw lastErr || new Error("Фоновый скрипт расширения не смог опросить OTTO Portal.");
  }

  async function flushPendingSaves(account, pending, overwrite, totals) {
    if (!pending.length) return;
    const batch = pending.splice(0, pending.length);
    const hasBinaryFallback = batch.some(
      (entry) => Array.isArray(entry?.assets) && entry.assets.some((a) => Boolean(a?.imageDataUrl)),
    );
    const batchesToSave = hasBinaryFallback ? batch.map((entry) => [entry]) : [batch];
    for (const saveChunk of batchesToSave) {
      const saved = await savePortalAssets(account, saveChunk, Boolean(overwrite));
      totals.updated += Number(saved?.updatedCount ?? 0);
      totals.savedAssets += Number(saved?.savedAssetsCount ?? 0);
      if (Array.isArray(saved?.results) && totals.results.length < 500) {
        totals.results.push(...saved.results);
      }
    }
  }

  async function processWaveItems({
    requestId,
    account,
    waveItems,
    overwrite,
    waveNumber,
    remainingTotal,
    totals,
    state,
  }) {
    const SAVE_BATCH_SIZE = 5;
    const pendingToSave = [];

    const emitProgress = (idx, detail) => {
      const remainingDisplay = Math.max(0, remainingTotal - totals.processed);
      const errSuffix = totals.errors > 0 ? ` · Ошибок: ${totals.errors}` : "";
      const detailSuffix = detail ? ` (${detail})` : "";
      postToPage({
        type: "OTTO_RESTART_PORTAL_MEDIA_PROGRESS",
        requestId,
        message: waveNumber > 0
          ? `Волна ${waveNumber} · Товар ${idx + 1}/${waveItems.length}${detailSuffix} · Обновлено: ${totals.updated} · Нет фото: ${totals.notFound}${errSuffix} · Осталось: ~${remainingDisplay}`
          : `Поиск фото в OTTO Partner Connect: ${idx + 1}/${waveItems.length}${detailSuffix} · Обновлено: ${totals.updated}`,
      });
    };

    try {
      for (let idx = 0; idx < waveItems.length; idx += 1) {
        if (stopRequestedForRequestId === requestId) {
          break;
        }
        if (idx > 0) {
          await sleep(120);
        }
        if (stopRequestedForRequestId === requestId) {
          break;
        }

        const item = waveItems[idx];
        const skuLabel = String(item?.ean || item?.sku || "").trim();
        emitProgress(idx, `поиск ${skuLabel}…`);

        let resp;
        try {
          resp = await scrapeOneItemWithRetry(requestId, item, {
            preferredTabId: state.preferredTabId,
            onProgress: (detail) => emitProgress(idx, detail),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg === "CANCELLED" || stopRequestedForRequestId === requestId) {
            break;
          }
          throw err;
        }

        if (typeof resp.tabId === "number") {
          state.preferredTabId = resp.tabId;
        }

        const entry = resp.item;
        totals.processed += 1;
        if (entry) {
          if (entry.status === "NOT_FOUND" || entry.status === "NO_IMAGES") {
            totals.notFound += 1;
          } else if (entry.status === "ERROR") {
            totals.errors += 1;
          }
          pendingToSave.push(entry);
        }

        const hasBinary = Boolean(
          entry && Array.isArray(entry.assets) && entry.assets.some((a) => Boolean(a?.imageDataUrl)),
        );
        if (pendingToSave.length >= SAVE_BATCH_SIZE || hasBinary) {
          emitProgress(idx, `сохранение ${pendingToSave.length} шт. в БД…`);
          await flushPendingSaves(account, pendingToSave, overwrite, totals);
        }
      }
    } finally {
      if (pendingToSave.length > 0) {
        try {
          await flushPendingSaves(account, pendingToSave, overwrite, totals);
        } catch {
          // best-effort flush on stop/error
        }
      }
    }

    return stopRequestedForRequestId === requestId;
  }

  async function runPageTriggeredSync({
    requestId,
    account,
    selectedCandidateIds = [],
    selectedEans = [],
    includeResolved = false,
    overwrite = false,
    mode = "auto",
  }) {
    stopRequestedForRequestId = null;
    const hasFilter = selectedCandidateIds.length > 0 || selectedEans.length > 0;
    const isWaveMode = mode === "waves" || !hasFilter || selectedCandidateIds.length > 200;

    postToPage({
      type: "OTTO_RESTART_PORTAL_MEDIA_ACK",
      requestId,
      message: hasFilter && !isWaveMode
        ? `Получение выбранных товаров (${selectedCandidateIds.length || selectedEans.length}, ${account})...`
        : `Запуск волновой загрузки фото (только товары без фото, ${account})...`,
    });

    const totals = { processed: 0, updated: 0, savedAssets: 0, notFound: 0, errors: 0, results: [] };
    const state = { preferredTabId: null };
    let stopped = false;

    if (!isWaveMode) {
      const missing = await fetchMissingItems(account, Boolean(includeResolved), {
        selectedCandidateIds,
        selectedEans,
        limit: 200,
      });
      const missingItems = Array.isArray(missing?.items) ? missing.items : [];
      if (missingItems.length === 0) {
        postToPage({
          type: "OTTO_RESTART_PORTAL_MEDIA_RESULT",
          requestId,
          ok: true,
          updatedCount: 0,
          savedAssetsCount: 0,
          totalMissing: 0,
          notFoundCount: 0,
          errorCount: 0,
        });
        return;
      }
      stopped = await processWaveItems({
        requestId,
        account,
        waveItems: missingItems,
        overwrite: Boolean(overwrite),
        waveNumber: 0,
        remainingTotal: missingItems.length,
        totals,
        state,
      });
    } else if (hasFilter && selectedCandidateIds.length <= 5000) {
      const WAVE_SIZE = 200;
      let waveNumber = 0;
      for (let i = 0; i < selectedCandidateIds.length; i += WAVE_SIZE) {
        if (stopRequestedForRequestId === requestId) {
          stopped = true;
          break;
        }
        waveNumber += 1;
        const sliceIds = selectedCandidateIds.slice(i, i + WAVE_SIZE);
        const missing = await fetchMissingItems(account, false, {
          selectedCandidateIds: sliceIds,
          limit: WAVE_SIZE,
        });
        const waveItems = Array.isArray(missing?.items) ? missing.items : [];
        if (!waveItems.length) continue;
        stopped = await processWaveItems({
          requestId,
          account,
          waveItems,
          overwrite: false,
          waveNumber,
          remainingTotal: selectedCandidateIds.length - i,
          totals,
          state,
        });
        if (stopped) break;
      }
    } else {
      const seenProductIds = new Set();
      let waveNumber = 0;
      while (true) {
        if (stopRequestedForRequestId === requestId) {
          stopped = true;
          break;
        }
        waveNumber += 1;
        const missing = await fetchMissingItems(account, false, { limit: 200 });
        const rawItems = Array.isArray(missing?.items) ? missing.items : [];
        const remainingCount = Number(missing?.remainingCount ?? rawItems.length);
        const waveItems = rawItems.filter((item) => {
          const id = String(item?.sourceProductId || item?.sku || item?.ean || "");
          if (!id || seenProductIds.has(id)) return false;
          seenProductIds.add(id);
          return true;
        });
        if (!waveItems.length) {
          break;
        }
        stopped = await processWaveItems({
          requestId,
          account,
          waveItems,
          overwrite: false,
          waveNumber,
          remainingTotal: remainingCount + totals.processed,
          totals,
          state,
        });
        if (stopped) break;
      }
    }

    postToPage({
      type: "OTTO_RESTART_PORTAL_MEDIA_RESULT",
      requestId,
      ok: true,
      stopped,
      totalMissing: totals.processed,
      updatedCount: totals.updated,
      savedAssetsCount: totals.savedAssets,
      notFoundCount: totals.notFound,
      errorCount: totals.errors,
      results: totals.results,
    });
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== UI_SOURCE) return;

    if (data.type === "OTTO_RESTART_EXTENSION_PING") {
      postToPage({
        type: "OTTO_RESTART_EXTENSION_PONG",
        version: EXT_VERSION,
        capabilities: EXT_CAPABILITIES,
      });
      return;
    }

    if (data.type === "OTTO_RESTART_STOP_PORTAL_MEDIA") {
      stopRequestedForRequestId = String(data.requestId || "");
      postToPage({
        type: "OTTO_RESTART_PORTAL_MEDIA_PROGRESS",
        requestId: stopRequestedForRequestId,
        message: "Остановка и сохранение уже найденных фото…",
      });
      if (typeof activeCancelCurrentItem === "function") {
        try {
          activeCancelCurrentItem();
        } catch {
          // ignore
        }
      }
      return;
    }

    if (data.type === "OTTO_RESTART_FETCH_PORTAL_MEDIA") {
      const requestId = String(data.requestId || "");
      const account = String(data.account || "JV").toUpperCase();
      const selectedCandidateIds = Array.isArray(data.selectedCandidateIds) ? data.selectedCandidateIds : [];
      const selectedEans = Array.isArray(data.selectedEans) ? data.selectedEans : [];
      const defaultForceSingle =
        selectedCandidateIds.length === 1 || (!selectedCandidateIds.length && selectedEans.length === 1);
      runPageTriggeredSync({
        requestId,
        account,
        selectedCandidateIds,
        selectedEans,
        includeResolved: typeof data.includeResolved === "boolean" ? data.includeResolved : defaultForceSingle,
        overwrite: typeof data.overwrite === "boolean" ? data.overwrite : defaultForceSingle,
        mode: typeof data.mode === "string" ? data.mode : "auto",
      }).catch((err) => {
        postToPage({
          type: "OTTO_RESTART_PORTAL_MEDIA_RESULT",
          requestId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "BRIDGE_GET_MISSING") {
      fetchMissingItems(String(msg.account || "JV").toUpperCase(), Boolean(msg.includeResolved))
        .then((data) => sendResponse({ ok: true, data }))
        .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      return true;
    }

    if (msg.type === "BRIDGE_SAVE_PORTAL_MEDIA") {
      const account = String(msg.account || "JV").toUpperCase();
      savePortalAssets(account, Array.isArray(msg.items) ? msg.items : [], Boolean(msg.overwrite))
        .then((data) => {
          postToPage({
            type: "OTTO_RESTART_PORTAL_MEDIA_RESULT",
            requestId: String(msg.requestId || ""),
            ok: true,
            totalMissing: Number(msg.totalMissing ?? 0),
            updatedCount: Number(data?.updatedCount ?? 0),
            savedAssetsCount: Number(data?.savedAssetsCount ?? 0),
          });
          sendResponse({ ok: true, data });
        })
        .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
      return true;
    }

    return false;
  });

  postToPage({ type: "OTTO_RESTART_EXTENSION_READY", version: EXT_VERSION, capabilities: EXT_CAPABILITIES });
})();
