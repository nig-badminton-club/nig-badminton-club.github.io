(function () {
  // Allow 15 minutes for the weekly refresh to reach the site.
  const publicDataFreshMs = (7 * 24 * 60 + 15) * 60 * 1000;
  let requestId = 0;

  function loadJsonp(url) {
    return new Promise((resolve, reject) => {
      const callbackName = `nigBadmintonCallback_${Date.now()}_${++requestId}`;
      const script = document.createElement("script");
      const endpoint = new URL(url, document.baseURI);
      endpoint.searchParams.set("callback", callbackName);
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error("JSONP load timed out"));
      }, 5000);
      function cleanup() {
        window.clearTimeout(timeout);
        delete window[callbackName];
        script.remove();
      }
      window[callbackName] = payload => { cleanup(); resolve(payload); };
      script.onerror = () => { cleanup(); reject(new Error("JSONP load failed")); };
      script.async = true;
      script.src = endpoint.href;
      document.head.appendChild(script);
    });
  }

  async function loadData() {
    const jsonpUrl = window.NIG_BADMINTON_PUBLIC_JSONP_URL || "";
    if (jsonpUrl) {
      try { return await loadJsonp(jsonpUrl); }
      catch (error) { console.warn(error); }
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch("data/public.json", { cache: "no-cache", signal: controller.signal });
      if (!response.ok) throw new Error(`Public data request failed: HTTP ${response.status}`);
      // Keep the deadline active while the response body is still arriving.
      return await response.json();
    } finally {
      window.clearTimeout(timeout);
    }
  }

  function renderLoadError(status, message) {
    if (!status) return;
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "primary-action";
    retry.innerHTML = '<span lang="en">Retry</span>&nbsp;/ 再試行';
    retry.addEventListener("click", () => window.location.reload());
    status.hidden = false;
    status.replaceChildren(message, " ", retry);
  }

  function validateData(data) {
    if (!data || !Array.isArray(data.sessions) || data.sessions.some(session => !session || typeof session !== "object" || Array.isArray(session))) {
      throw new Error("Public data has an invalid sessions list.");
    }
    return data;
  }

  function safeHref(value) {
    const raw = String(value || "").trim();
    if (!raw) return "";
    try {
      const url = new URL(raw, window.location.href);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch (error) { return ""; }
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      "\"": "&quot;",
      "'": "&#39;",
    }[character]));
  }

  function getTodayKey(now = Date.now()) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
  }

  // Wake at the earliest boundary that can change this view. A suspended
  // tab may miss several boundaries, so always render from the current time.
  function watchTime(render) {
    let timer, next;
    function update() {
      const now = Date.now();
      next = Infinity;
      render(now, time => {
        if (time > now && time < next) next = time;
      });
      if (next < Infinity) {
        timer = window.setTimeout(update, Math.min(0x7fffffff, Math.max(0, next - Date.now())));
      }
    }
    function resume() {
      if (Date.now() < next) return;
      window.clearTimeout(timer);
      update();
    }
    update();
    if (next === Infinity) return;
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
  }

  function watchTokyoDay(render) {
    watchTime((now, checkAt) => {
      const today = getTodayKey(now);
      checkAt(Date.parse(`${today}T24:00:00+09:00`));
      render({ today, now, checkAt });
    });
  }

  function isCancelled(session) {
    return session.status === "cancelled" || session.responseStatus === "cancelled";
  }

  function formatDateTimeParts(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      const fallback = String(value || "");
      return { en: fallback, ja: fallback };
    }
    const options = {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    };
    const english = new Intl.DateTimeFormat("en-US", options).format(date);
    const japanese = new Intl.DateTimeFormat("ja-JP", options).format(date);
    return { en: `${english} JST`, ja: japanese };
  }

  function formatDateTime(value) {
    const parts = formatDateTimeParts(value);
    return `${parts.en} / ${parts.ja}`;
  }

  function renderDataHealth(data, now, checkAt) {
    const banner = document.getElementById("data-health");
    if (!banner) return;
    const generatedAt = new Date(data.generatedAt || "").getTime();
    if (now >= generatedAt && now <= generatedAt + publicDataFreshMs) {
      checkAt(generatedAt + publicDataFreshMs + 1);
      banner.hidden = true;
      banner.textContent = "";
      return;
    }
    checkAt(generatedAt);
    banner.hidden = false;
    const english = document.createElement("span");
    const japanese = document.createElement("span");
    english.lang = "en";
    japanese.lang = "ja";
    if (data.generatedAt) {
      const updated = formatDateTimeParts(data.generatedAt);
      english.textContent = `The website may not have the latest data (last updated: ${updated.en}). Members can check the Google Calendar for the current schedule.`;
      japanese.textContent = `サイトの情報が最新でない可能性があります（最終更新: ${updated.ja}）。最新の予定は部員用Googleカレンダーで確認できます。`;
    } else {
      english.textContent = "The website's last update time is unavailable.";
      japanese.textContent = "サイトの最終更新時刻を確認できません。";
    }
    banner.replaceChildren(english, japanese);
  }

  function renderUpdateInfo(data) {
    const generatedAt = document.getElementById("generated-at");
    if (generatedAt) {
      generatedAt.textContent = data.generatedAt
        ? `Website data updated / サイトデータ更新: ${formatDateTime(data.generatedAt)}`
        : "";
    }
    watchTime((now, checkAt) => renderDataHealth(data, now, checkAt));
  }

  window.NigBadmintonPublic = { loadData, renderLoadError, validateData, safeHref, escapeHtml, getTodayKey, watchTokyoDay, isCancelled, formatDateTime, renderUpdateInfo };
})();
