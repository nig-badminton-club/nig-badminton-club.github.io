(function () {
  const publicDataFreshHours = 7 * 24;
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
    const response = await fetch("data/public.json", { cache: "no-store" });
    if (!response.ok) throw new Error(`Public data request failed: HTTP ${response.status}`);
    return response.json();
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

  function getTodayKey() {
    const today = new Date();
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Tokyo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(today);
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return `${values.year}-${values.month}-${values.day}`;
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

  function renderDataHealth(data) {
    const banner = document.getElementById("data-health");
    if (!banner) return;
    const generatedAt = new Date(data.generatedAt || "");
    const ageHours = (Date.now() - generatedAt.getTime()) / (60 * 60 * 1000);
    // The backend refreshes unchanged public data every week. Allow one
    // trigger interval plus deployment propagation before warning visitors.
    if (Number.isFinite(ageHours) && ageHours >= 0 && ageHours <= publicDataFreshHours + 0.25) {
      banner.hidden = true;
      banner.textContent = "";
      return;
    }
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
    renderDataHealth(data);
  }

  window.NigBadmintonPublic = { loadData, validateData, safeHref, escapeHtml, getTodayKey, isCancelled, formatDateTime, renderUpdateInfo };
})();
