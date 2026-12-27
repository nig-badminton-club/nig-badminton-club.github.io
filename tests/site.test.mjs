import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import axe from "axe-core";
import { JSDOM, VirtualConsole } from "jsdom";

const docsUrl = new URL("../docs/", import.meta.url);
const openWindows = new Set();
test.afterEach(() => {
  openWindows.forEach(window => window.close());
  openWindows.clear();
});

function read(path) {
  return fs.readFileSync(new URL(path, docsUrl), "utf8");
}

function close(dom) {
  dom.window.close();
  openWindows.delete(dom.window);
}

function setTime(window, timestamp) {
  const instant = Date.parse(timestamp);
  window.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return instant; }
  };
}

function controlClock(window, start, timers = new Map()) {
  setTime(window, start);
  let id = 0;
  window.setTimeout = (callback, delay) => {
    timers.set(++id, { callback, at: window.Date.now() + delay });
    return id;
  };
  window.clearTimeout = key => timers.delete(key);
  return (timestamp, resumeEvent) => {
    setTime(window, timestamp);
    if (resumeEvent) {
      const target = resumeEvent === "pageshow" ? window : window.document;
      target.dispatchEvent(new window.Event(resumeEvent));
      return;
    }
    for (const [key, timer] of [...timers]) {
      if (timer.at <= window.Date.now() && timers.delete(key)) timer.callback();
    }
  };
}

async function renderPage(htmlPath, scriptPath, data, configure = () => {}, virtualConsole) {
  const dom = new JSDOM(read(htmlPath), {
    virtualConsole,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: `https://nig-badminton-club.github.io/${htmlPath}`,
  });
  openWindows.add(dom.window);
  dom.window.NIG_BADMINTON_PUBLIC_JSONP_URL = "";
  dom.window.fetch = async () => ({ ok: true, json: async () => structuredClone(data) });
  configure(dom.window);
  if (!scriptPath) {
    await new Promise((resolve) => dom.window.document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    return dom;
  }
  // These scripts render synchronously when their data promise settles. Wait
  // for that DOM update, including error rendering and JSONP fallback.
  const rendered = new Promise((resolve, reject) => {
    const observer = new dom.window.MutationObserver(() => {
      observer.disconnect();
      clearTimeout(timeout);
      resolve();
    });
    const timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`${htmlPath} did not render`));
    }, 1000);
    observer.observe(dom.window.document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  });
  if (dom.window.document.querySelector('script[src^="assets/public-data.js"]')) {
    dom.window.eval(read("assets/public-data.js"));
  }
  dom.window.eval(read(scriptPath));
  await rendered;
  return dom;
}

const baseData = {
  sessions: [], noPracticeWeeks: [], policy: {}, venue: {},
  membership: { formUrl: "https://docs.google.com/forms/d/e/fixture/viewform" },
};

function publicDataDom() {
  const dom = new JSDOM(read("join.html"), { runScripts: "outside-only", url: "https://example.test/" });
  openWindows.add(dom.window);
  dom.window.eval(read("assets/public-data.js"));
  return dom;
}

test("shared loader isolates concurrent JSONP callbacks and validates without a silent fallback", async () => {
  const { window } = publicDataDom();
  window.NIG_BADMINTON_PUBLIC_JSONP_URL = "https://example.test/live?callback=old#section";
  window.Date.now = () => 123;
  let fetches = 0;
  window.fetch = async () => { fetches++; return { ok: true, json: async () => baseData }; };
  const api = window.NigBadmintonPublic;
  const pending = [api.loadData(), api.loadData()];
  const scripts = [...window.document.querySelectorAll('script[src^="https://example.test/live"]')];
  const callbacks = scripts.map(script => new URL(script.src).searchParams.get("callback"));
  assert.notEqual(callbacks[0], callbacks[1]);
  assert.ok(scripts.every(script => new URL(script.src).searchParams.getAll("callback").length === 1));
  window[callbacks[1]]({ sessions: [] });
  window[callbacks[0]]({ sessions: null });
  const results = await Promise.all(pending);
  assert.throws(() => api.validateData(results[0]), /invalid sessions/);
  assert.equal(api.validateData(results[1]).sessions.length, 0);
  assert.equal(fetches, 0);
  for (const name of callbacks) assert.equal(window[name], undefined);
  assert.ok(scripts.every(script => !script.isConnected));
});

test("shared loader rejects HTTP errors even when their bodies are valid JSON", async () => {
  const { window } = publicDataDom();
  const timers = new Map();
  controlClock(window, "2026-12-26T00:00:00Z", timers);
  const response = Response.json(baseData, { status: 503 });
  window.fetch = async () => response;
  await assert.rejects(window.NigBadmintonPublic.loadData(), /HTTP 503/);
  assert.equal(response.bodyUsed, false);
  assert.equal(timers.size, 0);
});

test("static data uses one revalidated request and clears its deadline on success and errors", async () => {
  const { window } = publicDataDom();
  const timers = new Map();
  controlClock(window, "2026-12-26T00:00:00Z", timers);
  for (const failure of [null, "network", "json"]) {
    const requests = [];
    window.fetch = async (url, options) => {
      requests.push({ url, ...options });
      if (failure === "network") throw new Error("offline");
      return failure === "json" ? new Response("{") : Response.json(baseData);
    };
    const load = window.NigBadmintonPublic.loadData();
    if (failure) await assert.rejects(load, failure === "network" ? /offline/ : SyntaxError);
    else assert.deepEqual(await load, baseData);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "data/public.json");
    assert.equal(requests[0].cache, "no-cache");
    assert.equal(requests[0].signal.aborted, false);
    assert.equal(timers.size, 0);
  }
});

test("shared loader tries configured JSONP first and falls back only on transport failure", async () => {
  for (const failure of [null, "error", "timeout"]) {
    const dom = publicDataDom();
    const { window } = dom;
    let fetches = 0;
    let callback;
    window.console.warn = () => {};
    window.NIG_BADMINTON_PUBLIC_JSONP_URL = "https://example.test/public";
    const setTimeout = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay) => setTimeout(fn, delay === 5000 ? 0 : delay);
    window.fetch = async () => {
      fetches++;
      if (!failure) throw new Error("Static data unavailable");
      return { ok: true, json: async () => structuredClone(baseData) };
    };
    const appendChild = window.document.head.appendChild.bind(window.document.head);
    window.document.head.appendChild = element => {
      const result = appendChild(element);
      callback = new URL(element.src).searchParams.get("callback");
      if (failure !== "timeout") {
        window.queueMicrotask(() => failure ? element.onerror() : window[callback](structuredClone(baseData)));
      }
      return result;
    };
    const api = window.NigBadmintonPublic;
    assert.deepEqual(api.validateData(await api.loadData()), baseData);
    assert.ok(callback);
    assert.equal(fetches, failure ? 1 : 0);
    assert.equal(window[callback], undefined);
    assert.equal(window.document.querySelector('script[src^="https://example.test/public"]'), null);
    close(dom);
  }
});

test("next practice skips finished, cancelled and invalid dates and never reopens a stale form", async () => {
  const formUrl = "https://docs.google.com/forms/d/e/example/viewform";
  const data = { ...baseData, sessions: [
    { sessionId: "2026-10-09", date: "2026-10-09", time: "19:00-21:00", status: "scheduled", responseStatus: "changes-open", formUrl },
    { sessionId: "2026-10-10", date: "2026-10-10", status: "scheduled", responseStatus: "cancelled", formUrl },
    { sessionId: "2026-10-11", date: "2026-10-11", status: "cancelled", responseStatus: "open", formUrl },
    { sessionId: "2026-10-12", date: "2026-10-12", status: "scheduled", responseStatus: "upcoming", formUrl },
    { sessionId: "2099-02-30", date: "2099-02-30", status: "scheduled", responseStatus: "open", formUrl },
  ] };
  const dom = await renderPage("index.html", "assets/app.js", data, window => {
    setTime(window, "2026-10-09T13:00:00Z");
  });
  const document = dom.window.document;
  assert.match(document.getElementById("next-session-title").textContent, /2026\/10\/12/);
  assert.equal(document.getElementById("next-session-form").hasAttribute("href"), false);
  assert.equal(document.querySelectorAll(".session-card").length, 4);
  assert.equal(document.querySelectorAll(".session-form-link[href]").length, 0);
  for (const card of [...document.querySelectorAll(".session-card")].slice(1, 3)) {
    assert.match(card.querySelector(".status").textContent, /Cancelled/);
    assert.equal(card.querySelector(".counts"), null);
  }
});

test("About and the schedule load the same versioned public data and app scripts", () => {
  const scripts = page => {
    const document = JSDOM.fragment(read(page));
    return ["public-data.js", "app.js"].map(file => document.querySelector(`script[defer][src^="assets/${file}?v="]`).src);
  };
  assert.deepEqual(scripts("about.html"), scripts("index.html"));
});

for (const [page, script, target, errorText, successText] of [
  ["index.html", "assets/app.js", "next-session-title", /schedule unavailable/i, /No upcoming practices/],
  ["about.html", "assets/app.js", "member-stats-detail", /Member counts are unavailable/, /Member counts are pending/],
  ["attendance.html", "assets/attendance.js", "attendance-empty", /could not be loaded/i, /No completed attendance/],
  ["join.html", "assets/join.js", "membership-status", /currently unavailable/i, /Google sign-in/],
]) {
  test(`${page} displays a public-data validation failure`, async () => {
    const dom = await renderPage(page, script, { ...baseData, sessions: [null] }, window => {
      window.console.error = () => {};
    });
    const { document } = dom.window;
    assert.match(document.getElementById(target).textContent, errorText);
    assert.equal(document.querySelectorAll('[role="status"] button').length, 1);
    if (page === "index.html") assert.match(document.getElementById("policy-content").textContent, /could not be loaded/);
    if (page === "attendance.html") {
      assert.match(document.getElementById("cancelled-records-body").textContent, /could not be loaded/);
      assert.match(document.getElementById("attendance-records-body").textContent, /could not be loaded/);
      assert.doesNotMatch(document.querySelector(".trend-summary").textContent, /—/);
      assert.equal(document.getElementById("attendance-records-toggle").hidden, true);
    }
  });

  test(`${page} cancels stalled headers and bodies and offers one manual reload`, async () => {
    for (const stage of ["headers", "body"]) {
      const timers = new Map();
      const errors = [];
      const virtualConsole = new VirtualConsole().on("jsdomError", error => errors.push(error));
      let advance, signal, waiting;
      let requests = 0;
      const pending = renderPage(page, script, baseData, window => {
        advance = controlClock(window, "2026-12-26T00:00:00Z", timers);
        const stall = phase => new Promise((_, reject) => {
          waiting = phase;
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        window.fetch = async (url, options) => {
          requests++;
          signal = options.signal;
          return stage === "headers" ? stall("headers") : { ok: true, json: () => stall("body") };
        };
      }, virtualConsole);
      await new Promise(setImmediate);
      assert.equal(waiting, stage);
      assert.equal(timers.size, 1);
      assert.equal(signal.aborted, false);
      advance("2026-12-26T00:00:10Z");
      const dom = await pending;
      const { document } = dom.window;
      assert.equal(signal.aborted, true);
      assert.equal(timers.size, 0);
      assert.equal(requests, 1);
      assert.match(document.getElementById(target).textContent, errorText);
      assert.doesNotMatch(document.body.textContent, /Loading|読み込み中|読み込んでいます/);
      assert.equal(document.querySelector("#next-session-form[href], #attendance-download[href], #membership-form-link[href]"), null);
      const buttons = document.querySelectorAll('[role="status"] button');
      assert.equal(buttons.length, 1);
      const [retry] = buttons;
      assert.equal(retry.closest("[hidden]"), null);
      assert.match(retry.textContent, /Retry.*再試行/);
      retry.focus();
      assert.equal(document.activeElement, retry);
      retry.click();
      // jsdom reports navigation attempts instead of loading the next document.
      assert.equal(errors.length, 1);
      assert.match(errors[0].message, /navigation/);
      close(dom);
    }
    const recovered = await renderPage(page, script, baseData);
    const { document } = recovered.window;
    assert.match(document.getElementById(target).textContent, successText);
    assert.equal(document.querySelector('[role="status"] button'), null);
  });
}

test("About distinguishes pending, failed, current and previous member counts", async () => {
  const snapshot = { lastSuccessAt: "2026-12-25T15:30:00Z", totalCount: 7, nigCount: 7, externalCount: 0 };
  for (const [memberStats, message] of [
    [{ status: "pending" }, /pending.*未集計/],
    [{ status: "unavailable", totalCount: null }, /update failed.*更新に失敗/i],
    [{ status: "ok", ...snapshot }, /Last updated.*最終更新/],
    [{ status: "unavailable", ...snapshot }, /update failed.*previous counts.*更新に失敗.*前回/i],
  ]) {
    const dom = await renderPage("about.html", "assets/app.js", { ...baseData, memberStats });
    const { document } = dom.window;
    const detail = document.getElementById("member-stats-detail").textContent;
    assert.match(detail, message);
    if (memberStats.lastSuccessAt) assert.match(detail, /Dec 26.*JST.*12月26日 00:30/);
    const counts = [...document.querySelectorAll("#member-stats-counts strong")].map(node => node.textContent);
    assert.deepEqual(counts, memberStats.lastSuccessAt ? ["7", "7", "0"] : ["—", "—", "—"]);
    assert.equal(document.querySelector("#data-health button"), null);
    close(dom);
  }
});

test("both attendance actions switch at Thursday 17:00 JST for a New Year's Day practice", async () => {
  const session = { sessionId: "2027-01-01", date: "2027-01-01", time: "19:00-21:00", status: "scheduled",
    responseStatus: "open", formUrl: "https://example.test/form", attendingCount: 3, guestCount: 2 };
  let advance;
  const dom = await renderPage("index.html", "assets/app.js", { ...baseData, sessions: [session] }, window => {
    advance = controlClock(window, "2026-12-31T16:59:59.999+09:00");
  });
  const document = dom.window.document;
  function checkActions(label) {
    for (const selector of ["#next-session-form", ".is-next .session-form-link"]) {
      const link = document.querySelector(selector);
      assert.equal(link.href, session.formUrl);
      assert.match(link.textContent, label);
    }
  }
  checkActions(/Attendance form.*出欠フォーム/i);
  const note = document.getElementById("next-session-changes");
  assert.equal(note.hidden, true);
  assert.doesNotMatch(document.body.textContent, /New signups/);
  advance("2026-12-31T08:00:00Z");
  checkActions(/Update attendance.*出欠を変更/i);
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /If practice goes ahead.*before 2027\/01\/01 18:30 JST/);
  assert.match(note.textContent, /開催する場合.*2027\/01\/01 18:30（日本時間）より前に/);
  assert.doesNotMatch(note.textContent, /New signups|four-member|automatic role|4名|自動担当選出/);
  const details = document.querySelector(".is-next .response-state:not([hidden])").textContent;
  assert.match(details, /30 minutes before practice.*four-member minimum.*automatic role selection/);
  assert.match(details, /木曜17:00以降.*4名.*自動担当選出/);
  assert.match(document.querySelector(".is-next .status").textContent, /Scheduled/);
  assert.deepEqual([...document.querySelectorAll(".counts strong")].map(node => node.textContent), ["3", "—", "—", "2"]);
  advance("2027-01-01T18:30:00+09:00", "pageshow");
  assert.equal(document.querySelector("#next-session-form[href], .session-form-link"), null);
  assert.equal(note.hidden, true);
  assert.doesNotMatch(document.body.textContent, /New signups/);
});

test("a Thursday practice catches up on resume or stale load", async () => {
  const session = { sessionId: "2026-12-31", date: "2026-12-31", time: "18:15-20:15",
    responseStatus: "open", formUrl: "https://example.test/form" };
  const after = "2026-12-31T17:00:00.001+09:00";
  for (const resume of [true, false]) {
    let advance;
    const dom = await renderPage("index.html", "assets/app.js", { ...baseData, sessions: [session] }, window => {
      advance = controlClock(window, resume ? "2026-12-31T16:59:00+09:00" : after);
    });
    const document = dom.window.document;
    if (resume) {
      assert.match(document.getElementById("next-session-form").textContent, /Attendance Form/);
      advance(after, "visibilitychange");
    }
    assert.match(document.getElementById("next-session-form").textContent, /Update Attendance/);
    assert.match(document.querySelector(".session-form-link").textContent, /Update attendance/);
    assert.match(document.getElementById("next-session-changes").textContent, /2026\/12\/31 17:45 JST/);
    assert.match(document.querySelector(".is-next .response-state").textContent, /four-member minimum.*automatic role selection/);
  }
});

test("Next Practice gives a relative change cutoff when the start time is unknown", async () => {
  const session = { sessionId: "2027-01-01", date: "2027-01-01", time: "TBD",
    responseStatus: "changes-open", formUrl: "https://example.test/form" };
  const dom = await renderPage("index.html", "assets/app.js", { ...baseData, sessions: [session] }, window => {
    setTime(window, "2026-12-31T17:00:00+09:00");
  });
  const note = dom.window.document.querySelector("#next-session-changes:not([hidden])").textContent;
  assert.match(note, /If practice goes ahead.*30 minutes.*開催する場合.*30分前/);
  assert.doesNotMatch(note, /Invalid Date|NaN|JST|New signups/);
});

test("closure takes precedence at Thursday 17:00 and a missing form stays unavailable", async () => {
  const sessions = [
    { sessionId: "2026-12-31", date: "2026-12-31", time: "17:30-19:00", responseStatus: "open", formUrl: "https://example.test/form" },
    { sessionId: "2027-01-01", date: "2027-01-01", time: "19:00-21:00", responseStatus: "open", formUrl: "" },
  ];
  let advance;
  const dom = await renderPage("index.html", "assets/app.js", { ...baseData, sessions }, window => {
    advance = controlClock(window, "2026-12-31T17:00:00+09:00");
  });
  const document = dom.window.document;
  assert.match(document.getElementById("next-session-form").textContent, /closed/);
  assert.equal(document.querySelector("#next-session-form[href], .session-form-link"), null);
  assert.match(document.querySelector(".is-next").textContent, /has closed/);
  advance("2026-12-31T19:00:00+09:00");
  assert.match(document.getElementById("next-session-form").textContent, /unavailable/);
  assert.equal(document.querySelector("#next-session-form[href], .session-form-link"), null);
  assert.equal(document.getElementById("next-session-changes").hidden, true);
});

test("the schedule closes a stale form link at the advertised Tokyo cutoff", async () => {
  const session = { sessionId: "2026-10-09", date: "2026-10-09", time: "19:00-21:00", status: "scheduled",
    responseStatus: "changes-open", formUrl: "https://example.test/attendance" };
  for (const [time, open] of [["18:29:59", true], ["18:30:00", false]]) {
    const dom = await renderPage("index.html", "assets/app.js", { ...baseData, sessions: [session] }, window => {
      setTime(window, `2026-10-09T${time}+09:00`);
    });
    const document = dom.window.document;
    const form = document.querySelector("#next-session-form");
    assert.equal(form.hasAttribute("href"), open);
    assert.equal(form.getAttribute("role"), open ? null : "link");
    assert.equal(form.getAttribute("aria-disabled"), open ? null : "true");
    assert.equal(Boolean(document.querySelector(".session-form-link")), open);
  }
});

test("an open schedule closes both links, advances Next Practice at the end and keeps today's card until JST midnight", async () => {
  const sessions = [
    { sessionId: "2027-12-31", date: "2027-12-31", time: "19:00-21:00", responseStatus: "changes-open", formUrl: "https://example.test/form" },
    { sessionId: "2028-01-07", date: "2028-01-07", time: "19:00-21:00", responseStatus: "cancelled" },
    { sessionId: "2028-01-14", date: "2028-01-14", time: "19:00-21:00", responseStatus: "upcoming" },
  ];
  let advance;
  const dom = await renderPage("index.html", "assets/app.js", { ...baseData, sessions }, window => {
    advance = controlClock(window, "2027-12-31T18:29:59+09:00");
  });
  const document = dom.window.document;
  const links = () => document.querySelectorAll("#next-session-form[href], .session-form-link[href]");
  const title = document.getElementById("next-session-title");
  assert.equal(links().length, 2);
  advance("2027-12-31T18:30:00+09:00");
  assert.equal(links().length, 0);
  assert.match(document.getElementById("next-session-form").textContent, /closed.*受付終了/);
  advance("2027-12-31T20:59:59+09:00");
  assert.match(title.textContent, /2027\/12\/31/);
  advance("2027-12-31T21:00:00+09:00");
  assert.match(title.textContent, /2028\/1\/14/);
  assert.match(document.querySelector(".is-next .session-date").textContent, /2028\/1\/14/);
  assert.equal(document.querySelectorAll(".session-card").length, 3);
  advance("2027-12-31T15:00:00Z", "pageshow");
  assert.equal(document.querySelectorAll(".session-card").length, 2);
  assert.match(document.querySelector(".session-date").textContent, /2028\/1\/7/);
});

test("an additional practice directs members to the group without offering the weekly Form", async () => {
  const session = { sessionId: "2099-07-18", date: "2099-07-18", time: "19:00-21:00", status: "scheduled",
    responseStatus: "manual", formUrl: "https://example.test/stale", keyPickupStatus: "pending" };
  const groupUrl = "https://groups.google.com/g/fixture";
  const cancelled = { ...session, sessionId: "2099-07-17", date: "2099-07-17", status: "cancelled", responseStatus: "open" };
  const dom = await renderPage("index.html", "assets/app.js", { ...baseData, groupUrl, sessions: [cancelled, session] }, window => {
    setTime(window, "2099-07-16T17:00:00+09:00");
  });
  const document = dom.window.document;
  assert.equal(document.getElementById("next-session-form").href, groupUrl);
  assert.equal(document.getElementById("next-session-form").hasAttribute("data-analytics-event"), false);
  assert.match(document.getElementById("next-session-form").textContent, /Google Group/);
  assert.match(document.querySelector(".session-card").textContent, /Cancelled/);
  assert.equal(document.querySelector(".session-form-link"), null);
  assert.doesNotMatch(document.body.textContent, /New signups/);
  const card = document.querySelector(".is-next");
  assert.match(card.textContent, /追加練習の出欠/);
  assert.equal(card.querySelector(".counts, .session-form-link, .key-pickup-status"), null);
});

test("schedule cards preserve response states, reservation times, privacy and the four-card boundary", async () => {
  const formUrl = "https://docs.google.com/forms/d/e/example/viewform";
  const data = { ...baseData, generatedAt: new Date().toISOString(), sessions:
    ["07-17", "07-24", "07-31", "08-07", "08-21", "08-28"].map((monthDay, index) => ({
      sessionId: `2099-${monthDay}`, date: `2099-${monthDay}`, time: "19:00-21:00",
      reservationTime: "18:00-21:30", reservationStatus: "provisional", reservationReference: "PRIVATE-TEST-REFERENCE",
      location: "Gym / 体育館", status: "scheduled",
      responseStatus: ["upcoming", "closed", "changes-open", "unavailable"][index] || "upcoming",
      attendingCount: index === 1 || index === 2 ? 12 : null,
      absentCount: index === 1 || index === 2 ? 3 : null,
      unansweredCount: index === 1 || index === 2 ? 2 : null,
      guestCount: index === 1 || index === 2 ? 1 : null,
      keyPickupStatus: ["awaiting-assignment", "confirmed", "pending", "awaiting-assignment"][index],
      roles: "Setup: private.person", formUrl: index === 2 ? formUrl : "",
    })) };
  const dom = await renderPage("index.html", "assets/app.js", data);
  const document = dom.window.document;
  const cards = document.querySelectorAll(".session-card");
  assert.equal(cards.length, 4);
  assert.equal(cards[0].querySelector(".session-date").textContent, "2099/7/17(金)");
  assert.match(cards[0].textContent, /Practice \/ 練習: 19:00-21:00/);
  assert.match(cards[0].textContent, /Reserved time \/ 施設予約時間: 18:00-21:30/);
  assert.match(cards[0].textContent, /Provisional \/ 仮予約/);
  assert.match(cards[0].textContent, /attendance form opens during the week of the practice/i);
  assert.doesNotMatch(cards[0].textContent, /no response \/ 未回答/);
  assert.equal(cards[0].querySelector(".counts"), null);
  assert.match(cards[0].querySelector(".key-pickup-status").textContent, /準備担当の確定前/);
  assert.equal(document.getElementById("next-session-title").textContent, "2099/7/17(金) 19:00-21:00");
  assert.equal(document.getElementById("next-session-reservation").hidden, false);
  assert.match(document.getElementById("next-session-reservation").textContent, /18:00-21:30/);
  assert.match(cards[1].textContent, /12/);
  assert.match(cards[1].textContent, /attendance change window in the form has closed/i);
  assert.match(cards[1].querySelector(".key-pickup-confirmed").textContent, /受け取り済み/);
  assert.equal(cards[1].querySelector(".session-form-link"), null);
  assert.equal(cards[2].querySelector(".session-form-link").href, formUrl);
  assert.match(cards[2].textContent, /update attendance/i);
  assert.match(cards[2].querySelector(".key-pickup-status").textContent, /Not yet confirmed/);
  assert.match(cards[2].textContent, /30 minutes before practice/i);
  assert.match(cards[2].textContent, /not included in automatic role selection/i);
  assert.match(cards[2].textContent, /回答者本人へ、次回以降はできるだけ締切前に回答していただくよう、ご案内メールを送ります/);
  assert.doesNotMatch(cards[2].textContent, /注意メール/);
  assert.match(cards[3].textContent, /Attendance status is unavailable/);
  assert.equal(cards[3].querySelector(".counts"), null);
  assert.doesNotMatch(document.body.textContent, /PRIVATE-TEST-REFERENCE|private\.person/);
  const later = document.querySelectorAll(".session-date-item");
  assert.equal(later.length, 2);
  assert.equal(later[0].textContent, "2099/8/21(金)");
  assert.equal(later[1].textContent, "2099/8/28(金)");
  assert.doesNotMatch(document.querySelector(".session-date-list").textContent, /19:00|18:00|仮予約|体育館/);
});

test("cancelled and tentative states remain visible on both sides of the compact-list boundary", async () => {
  for (const status of ["cancelled", "tentative"]) {
    const data = structuredClone(baseData);
    data.generatedAt = new Date().toISOString();
    data.sessions = ["07-03", "07-10", "07-17", "07-24", "07-31"].map((date, i) => ({
      sessionId: `2099-${date}`, date: `2099-${date}`, time: "19:00-21:00",
      status: i >= 3 ? status : "scheduled", responseStatus: status === "cancelled" && i >= 3 ? "cancelled" : "upcoming",
    }));
    const dom = await renderPage("index.html", "assets/app.js", data);
    const label = status === "cancelled" ? /Cancelled \/ 中止/ : /Tentative \/ 仮予定/;
    const card = dom.window.document.querySelectorAll(".session-card")[3];
    assert.match(card.textContent, label);
    if (status === "cancelled") assert.match(card.querySelector(".key-pickup-not-required").textContent, /不要/);
    const compact = dom.window.document.querySelector(".session-date-item");
    assert.match(compact.textContent, label);
    assert.equal(compact.getAttribute("aria-hidden"), null);
    assert.doesNotMatch(compact.textContent, /19:00|21:00/);
  }
});

test("an older summary shows the four-member rule without changing other requirements", async () => {
  const requirements = [
    "Indoor shoes / 体育館シューズ",
    "If 3 or fewer people, including guests, have registered by Thursday 17:00, the regular practice is cancelled. / 木曜17:00の締切時点で参加表明がゲスト込みで3人以下の場合、通常練習は中止です。",
  ];
  const dom = await renderPage("index.html", "assets/app.js", { ...baseData, policy: { requirements } });
  const policy = dom.window.document.getElementById("policy-content").textContent;
  assert.match(policy, /Indoor shoes/);
  assert.match(policy, /at least 4 club members.*Guests do not count/);
  assert.match(policy, /部員が4名以上.*ゲストはこの人数に含めません/);
  assert.doesNotMatch(policy, /including guests|ゲスト込み/);
});

test("invalid dates are excluded and public notices and policy render as text, not markup", async () => {
  const data = structuredClone(baseData);
  data.generatedAt = new Date().toISOString();
  data.policy.fees = "Fee / 参加費: <img src=x onerror=alert(1)>";
  data.sessions = [{
    sessionId: "2099-07-10",
    date: "2099-07-10",
    time: "19:00-21:00",
    location: "Gym / 体育館",
    status: "scheduled",
    responseStatus: "open",
    attendingCount: 0,
    absentCount: 0,
    unansweredCount: 0,
    guestCount: 0,
    publicNote: "<img src=x onerror=alert(1)>",
    formUrl: "javascript:alert(1)",
  }, { date: "zz<img src=x onerror=alert(1)>" }, { date: "2099-02-30" }];
  const dom = await renderPage("index.html", "assets/app.js", data);
  assert.equal(dom.window.document.querySelectorAll(".session-card").length, 1);
  const note = dom.window.document.querySelector(".session-note");
  assert.equal(note.querySelector("img"), null);
  assert.match(note.textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(dom.window.document.querySelector(".session-form-link"), null);
  const policy = dom.window.document.getElementById("policy-content");
  assert.equal(policy.querySelector("img"), null);
  assert.match(policy.textContent, /Fee \/ 参加費: <img src=x onerror=alert\(1\)>/);
});

test("stale public data produces a visible warning", async () => {
  const data = structuredClone(baseData);
  data.generatedAt = "2020-01-01T00:00:00+09:00";
  data.sessions = [];
  const dom = await renderPage("index.html", "assets/app.js", data);
  const banner = dom.window.document.getElementById("data-health");
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /may not have the latest data/);
});

test("attendance trends combine attending members and guests across yearly series", async () => {
  const data = structuredClone(baseData);
  data.generatedAt = new Date().toISOString();
  data.sessions = [
    {
      sessionId: "2025-07-11",
      date: "2025-07-11",
      status: "scheduled",
      attendingCount: 8,
      guestCount: 1,
    },
    {
      sessionId: "2026-07-17",
      date: "2026-07-17",
      status: "scheduled",
      attendingCount: 10,
      guestCount: 3,
    },
    {
      sessionId: "2099-07-24",
      date: "2099-07-24",
      status: "scheduled",
      attendingCount: 4,
      guestCount: 1,
    },
  ];
  const dom = await renderPage("attendance.html", "assets/attendance.js", data);
  const document = dom.window.document;
  assert.equal(document.getElementById("recorded-session-count").textContent, "2");
  assert.equal(document.getElementById("recorded-year-range").textContent, "2025–2026");
  assert.equal(document.getElementById("latest-attendance-total"), null);
  assert.match(document.getElementById("attendance-legend").textContent, /2025/);
  assert.match(document.getElementById("attendance-legend").textContent, /2026/);
  const rows = Array.from(document.querySelectorAll("#attendance-records-body tr"));
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /13/);
  assert.match(rows[0].textContent, /2026\/7\/17/);
  assert.doesNotMatch(rows[0].textContent, /Jul 17, 2026/);
  assert.match(rows[1].textContent, /9/);
  const download = document.getElementById("attendance-download");
  assert.equal(download.getAttribute("download"), "nig-badminton-attendance.tsv");
  assert.equal(download.hasAttribute("role"), false);
  assert.equal(download.hasAttribute("aria-disabled"), false);
  const tsv = decodeURIComponent(download.href.split(",")[1]);
  assert.match(tsv, /date\tattending_count\tguest_count\ttotal_participants/);
  assert.match(tsv, /2025-07-11\t8\t1\t9/);
  assert.match(tsv, /2026-07-17\t10\t3\t13/);
});

function recordAttendanceDots(window, width, dots) {
  window.CanvasRenderingContext2D = function () {};
  const canvas = window.document.getElementById("attendance-chart");
  Object.defineProperty(canvas.parentElement, "clientWidth", { value: width, writable: true });
  canvas.getContext = () => new Proxy({
    clearRect: () => { dots.length = 0; },
    arc: (x, y) => dots.push({ clientX: x, clientY: y }),
  }, { get: (target, key) => target[key] || (() => {}) });
}

test("hover and tap compare overlapping attendance dots without grouping distinct marks", async () => {
  const sessions = [
    { date: "2023-01-01", status: "cancelled", publicNote: "Closed" },
    { date: "2024-01-01", attendingCount: 8, guestCount: 2 },
    { date: "2025-01-01", attendingCount: 7, guestCount: 3 },
    { date: "2025-01-07", attendingCount: 10, guestCount: 0 },
  ];
  // At 660px the January 7 dot overlaps only the larger, topmost January 1 dot.
  for (const width of [900, 660, 264]) {
    const dots = [];
    const { window } = await renderPage("attendance.html", "assets/attendance.js", { ...baseData, sessions },
      window => recordAttendanceDots(window, width, dots));
    const canvas = window.document.getElementById("attendance-chart");
    const tooltip = window.document.getElementById("attendance-tooltip");
    assert.equal(dots.length, 3);
    assert.deepEqual(dots[0], dots[1]);
    assert.ok(dots[2].clientX > dots[1].clientX && dots[2].clientX - dots[1].clientX < 22);
    for (const type of ["pointermove", "pointerdown"]) {
      canvas.dispatchEvent(new window.MouseEvent(type, dots[1]));
      if (type === "pointermove") await new Promise(resolve => window.requestAnimationFrame(resolve));
      assert.equal(tooltip.hidden, false);
      assert.match(tooltip.textContent, /Attending.*Guests.*Total.*参加回答者.*ゲスト.*合計/s);
      assert.match(tooltip.textContent, /2025\/1\/1\s+7 \+ 3 = 10/);
      assert.match(tooltip.textContent, /2024\/1\/1\s+8 \+ 2 = 10/);
      assert.doesNotMatch(tooltip.textContent, /2023|Closed/);
      assert.equal(tooltip.textContent.includes("2025/1/7"), width !== 900);
      window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
      assert.equal(tooltip.hidden, true);
    }
    canvas.dispatchEvent(new window.MouseEvent("pointermove", dots[0]));
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    assert.equal(tooltip.hidden, true, "Escape cancels a queued hover");
    if (width === 900) {
      canvas.dispatchEvent(new window.MouseEvent("pointerdown", dots[2]));
      assert.match(tooltip.textContent, /2025\/1\/7.*Total \/ 合計: 10.*Attending \/ 参加回答者: 10.*Guests \/ ゲスト: 0/);
      assert.doesNotMatch(tooltip.textContent, /202[45]\/1\/1/);
    }
  }
});

test("a crowded attendance tooltip keeps the selected date and points to the full records", async () => {
  const sessions = [
    { date: "2010-12-25", attendingCount: 49, guestCount: 0 },
    ...Array.from({ length: 11 }, (_, i) => ({ date: `${2011 + i}-12-31`, attendingCount: 47, guestCount: 3 })),
  ];
  const dots = [];
  const { window } = await renderPage("attendance.html", "assets/attendance.js", { ...baseData, sessions },
    window => recordAttendanceDots(window, 264, dots));
  const { document } = window;
  const canvas = document.getElementById("attendance-chart");
  const tooltip = document.getElementById("attendance-tooltip");
  Object.defineProperty(tooltip, "offsetHeight", { value: 728 });
  canvas.dispatchEvent(new window.MouseEvent("pointerdown", dots[0]));
  assert.ok(tooltip.classList.contains("is-expanded"));
  assert.match(tooltip.textContent, /2010\/12\/25\s+49 \+ 0 = 49/);
  assert.match(tooltip.textContent, /2021\/12\/31\s+47 \+ 3 = 50/);
  assert.equal(tooltip.textContent.match(/\d{4}\/12\/\d+/g).length, 4);
  assert.match(tooltip.textContent, /8 more.*Recorded practices.*ほか8件.*集計済みの練習/s);
  assert.equal(document.querySelectorAll("#attendance-records-body tr").length, sessions.length);
  canvas.dispatchEvent(new window.MouseEvent("pointerleave", { relatedTarget: tooltip }));
  const touch = type => new window.PointerEvent(type, { pointerType: "touch", bubbles: true });
  for (const type of ["pointerdown", "pointermove", "pointercancel"]) canvas.dispatchEvent(touch(type));
  await new Promise(resolve => window.requestAnimationFrame(resolve));
  assert.equal(tooltip.hidden, false, "Scrolling from the chart keeps expanded details open");
  document.body.dispatchEvent(touch("click"));
  assert.equal(tooltip.hidden, true);
  canvas.dispatchEvent(new window.MouseEvent("pointerdown", dots[0]));
  canvas.parentElement.dispatchEvent(new window.MouseEvent("pointerleave"));
  assert.equal(tooltip.hidden, true);
});

test("attendance catches up on return at Tokyo New Year and redraws the chart and TSV at the next midnight", async () => {
  const sessions = [
    { date: "2026-12-25", attendingCount: null },
    { date: "2026-12-31", status: "cancelled", attendingCount: null },
    { date: "2027-01-01", attendingCount: 6, guestCount: 2 },
  ];
  let advance;
  const dots = [];
  const dom = await renderPage("attendance.html", "assets/attendance.js", { ...baseData, sessions }, window => {
    advance = controlClock(window, "2026-12-31T14:59:59Z");
    recordAttendanceDots(window, 900, dots);
  });
  const document = dom.window.document;
  const download = document.getElementById("attendance-download");
  const range = document.getElementById("recorded-year-range");
  assert.equal(document.getElementById("attendance-figure").hidden, true);
  advance("2026-12-31T15:00:00Z", "visibilitychange");
  assert.equal(range.textContent, "2026");
  assert.equal(document.getElementById("attendance-figure").hidden, false);
  assert.match(document.getElementById("cancelled-records-body").textContent, /2026\/12\/31/);
  assert.equal(download.hasAttribute("href"), false);
  assert.equal(dots.length, 0);
  advance("2027-01-01T15:00:00Z");
  assert.equal(range.textContent, "2026–2027");
  assert.equal(document.getElementById("recorded-session-count").textContent, "1");
  assert.match(document.getElementById("attendance-records-body").textContent, /2027\/1\/1/);
  assert.equal(dots.length, 1);
  assert.equal(decodeURIComponent(download.href.split(",")[1]), "\uFEFFdate\tattending_count\tguest_count\ttotal_participants\r\n2027-01-01\t6\t2\t8\r\n");

  const canvas = document.getElementById("attendance-chart");
  canvas.parentElement.clientWidth = 264;
  dom.window.dispatchEvent(new dom.window.Event("resize"));
  await new Promise(resolve => dom.window.requestAnimationFrame(resolve));
  assert.equal(canvas.style.width, "264px");
  assert.equal(dots.length, 1);
  canvas.dispatchEvent(new dom.window.MouseEvent("pointerdown", dots[0]));
  assert.match(document.getElementById("attendance-tooltip").textContent, /2027\/1\/1.*合計: 8/);
});

test("the records button switches between the latest 20 and all practices without changing focus or TSV bytes", async () => {
  const data = structuredClone(baseData);
  data.generatedAt = new Date().toISOString();
  data.sessions = Array.from({ length: 21 }, (_, index) => ({
    sessionId: `2026-01-${String(index + 1).padStart(2, "0")}`,
    date: `2026-01-${String(index + 1).padStart(2, "0")}`,
    status: "scheduled",
    attendingCount: index + 1,
    guestCount: 0,
  }));
  const dom = await renderPage("attendance.html", "assets/attendance.js", data, window => {
    setTime(window, "2026-01-22T00:00:00+09:00");
    assert.equal(window.document.getElementById("attendance-records-toggle").hidden, true);
  });
  const document = dom.window.document;
  const heading = document.getElementById("records-title");
  assert.ok(document.querySelector(`#chart-caption a[href="#${heading.id}"]`));
  heading.focus();
  assert.equal(document.activeElement, heading);
  const toggle = document.querySelector("button#attendance-records-toggle");
  const body = document.getElementById("attendance-records-body");
  assert.equal(toggle.hidden, false);
  assert.equal(toggle.getAttribute("aria-controls"), body.id);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  const dates = () => Array.from(body.rows, row => row.cells[0].textContent);
  const newestFirst = Array.from({ length: 21 }, (_, index) => `2026/1/${21 - index}`);
  assert.deepEqual(dates(), newestFirst.slice(0, 20));
  const download = document.getElementById("attendance-download");
  const fullTsv = "\uFEFFdate\tattending_count\tguest_count\ttotal_participants\r\n" +
    data.sessions.map(({ date, attendingCount }) => `${date}\t${attendingCount}\t0\t${attendingCount}\r\n`).join("");
  const tsv = () => decodeURIComponent(download.href.split(",")[1]);
  assert.equal(tsv(), fullTsv);

  toggle.focus();
  toggle.click();
  assert.equal(document.activeElement, toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.deepEqual(dates(), newestFirst);
  assert.equal(tsv(), fullTsv);
  toggle.click();
  assert.equal(document.activeElement, toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.deepEqual(dates(), newestFirst.slice(0, 20));
  assert.equal(tsv(), fullTsv);
});

test("only completed practices unlock older rows and the chosen view survives Tokyo midnight", async () => {
  const sessions = Array.from({ length: 23 }, (_, week) => ({
    date: new Date(Date.UTC(2026, 6, 3 + week * 7)).toISOString().slice(0, 10),
    attendingCount: 8, guestCount: week === 0 ? null : 2,
  }));
  sessions.push(
    { date: "2026-06-26", attendingCount: null },
    { date: "2026-06-19", responseStatus: "cancelled", attendingCount: 9 },
  );
  const noPracticeWeeks = [{ weekStart: "2026-06-08", weekEnd: "2026-06-14", reason: "no-reservation" }];
  let advance;
  const dom = await renderPage("attendance.html", "assets/attendance.js", { ...baseData, sessions, noPracticeWeeks }, window => {
    advance = controlClock(window, "2026-11-20T14:59:59Z");
  });
  const document = dom.window.document;
  const toggle = document.getElementById("attendance-records-toggle");
  const rows = document.getElementById("attendance-records-body").rows;
  assert.equal(rows.length, 20);
  assert.equal(toggle.hidden, true);
  advance("2026-11-20T15:00:00Z");
  assert.equal(toggle.hidden, false);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].cells[0].textContent, "2026/11/20");
  toggle.focus();
  toggle.click();
  assert.equal(rows.length, 21);
  advance("2026-11-27T15:00:00Z", "pageshow");
  assert.equal(document.activeElement, toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(rows.length, 22);
  assert.equal(rows[0].cells[0].textContent, "2026/11/27");
  assert.deepEqual(Array.from(rows[21].cells, cell => cell.textContent), ["2026/7/3", "8", "0", "8"]);
  toggle.click();
  advance("2026-12-04T15:00:00Z", "visibilitychange");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(rows.length, 20);
  assert.equal(rows[0].cells[0].textContent, "2026/12/4");
  toggle.click();
  assert.equal(rows.length, 23);
});

test("cancellation marks show reasons on hover and tap without entering attendance totals or TSV", async () => {
  const reason = "Gym unavailable / 体育館が利用できないため\n<img src=x onerror=alert(1)>";
  const data = { ...baseData, sessions: [
    { date: "2024-02-29", status: "cancelled", attendingCount: null, guestCount: null, publicNote: reason },
    { date: "2025-01-03", status: "cancelled", attendingCount: 99, guestCount: 99, publicNote: " " },
    { date: "2025-01-10", status: "scheduled", attendingCount: 0, guestCount: 0 },
    { date: "2025-02-29", status: "cancelled", publicNote: "Invalid date" },
    { date: "2099-01-03", status: "cancelled", publicNote: "Future" },
  ] };
  for (const width of [900, 264]) {
    const marks = [];
    let path = [];
    const dom = await renderPage("attendance.html", "assets/attendance.js", data, window => {
      window.CanvasRenderingContext2D = function () {};
      const canvas = window.document.getElementById("attendance-chart");
      Object.defineProperty(canvas.parentElement, "clientWidth", { value: width });
      canvas.getContext = () => new Proxy({
        beginPath: () => { path = []; },
        moveTo: (x, y) => path.push([x, y]),
        lineTo: (x, y) => path.push([x, y]),
        stroke: () => {
          if (path.length === 4) marks.push({ x: path[0][0] + 4, y: path[0][1] + 4 });
        },
      }, { get: (target, key) => target[key] || (() => {}) });
    });
    const document = dom.window.document;
    assert.equal(document.getElementById("recorded-session-count").textContent, "1");
    assert.equal(document.getElementById("recorded-year-range").textContent, "2024–2025");
    const rows = document.querySelectorAll("#cancelled-records-body tr");
    assert.equal(rows.length, 2);
    assert.match(rows[0].textContent, /Reason not recorded/);
    assert.equal(rows[1].querySelector("td").textContent, reason);
    assert.equal(document.querySelector("#cancelled-records-body img"), null);
    const tsv = decodeURIComponent(document.getElementById("attendance-download").href.split(",")[1]);
    assert.equal(tsv, "\uFEFFdate\tattending_count\tguest_count\ttotal_participants\r\n2025-01-10\t0\t0\t0\r\n");
    assert.equal(marks.length, 2);
    const canvas = document.getElementById("attendance-chart");
    const tooltip = document.getElementById("attendance-tooltip");
    assert.equal(canvas.style.width, `${width}px`);
    Object.defineProperty(tooltip, "offsetHeight", { value: 800, writable: true });
    let tooltipUpdates = 0;
    const observer = new dom.window.MutationObserver(records => { tooltipUpdates += records.filter(row => row.type === "childList").length; });
    observer.observe(tooltip, { childList: true });
    for (let i = 0; i < 100; i++) {
      const point = marks[i === 99 ? 0 : 1];
      canvas.dispatchEvent(new dom.window.MouseEvent("pointermove", { clientX: point.x, clientY: point.y }));
    }
    assert.equal(tooltip.hidden, true);
    await new Promise(resolve => dom.window.requestAnimationFrame(resolve));
    assert.match(tooltip.textContent, /2024\/2\/29/);
    assert.equal(tooltipUpdates, 1);
    for (const event of ["pointermove", "pointerdown"]) {
      canvas.dispatchEvent(new dom.window.MouseEvent(event, { clientX: marks[0].x, clientY: marks[0].y }));
      if (event === "pointermove") await new Promise(resolve => dom.window.requestAnimationFrame(resolve));
      assert.equal(tooltip.hidden, false);
      assert.match(tooltip.textContent, /2024\/2\/29/);
      assert.match(tooltip.textContent, /体育館が利用できないため/);
      assert.equal(tooltip.querySelector("img"), null);
      assert.doesNotMatch(tooltip.textContent, /Total \/ 合計/);
    }
    assert.equal(tooltipUpdates, 1, "Repeated hover/tap on the same point keeps the DOM");
    observer.disconnect();
    assert.ok(tooltip.classList.contains("is-expanded"));
    tooltip.offsetHeight = 90;
    canvas.dispatchEvent(new dom.window.MouseEvent("pointerdown", { clientX: marks[1].x, clientY: marks[1].y }));
    assert.ok(!tooltip.classList.contains("is-expanded"));
    assert.match(tooltip.textContent, /理由未記録/);
    const touchLeave = new dom.window.Event("pointerleave");
    Object.defineProperty(touchLeave, "pointerType", { value: "touch" });
    canvas.dispatchEvent(touchLeave);
    assert.equal(tooltip.hidden, false, "A tap keeps its details visible after the finger leaves");
    document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
    assert.equal(tooltip.hidden, true);
    canvas.dispatchEvent(new dom.window.MouseEvent("pointermove", { clientX: marks[0].x, clientY: marks[0].y }));
    canvas.dispatchEvent(new dom.window.MouseEvent("pointerleave"));
    await new Promise(resolve => dom.window.requestAnimationFrame(resolve));
    assert.equal(tooltip.hidden, true);
  }
});

test("breaks share one bar per year while retaining reasons, date ranges and attendance exports", async () => {
  const data = { ...baseData, sessions: [
    { date: "2025-11-14", status: "cancelled", publicNote: "Gym closed / 休館" },
    { date: "2026-10-09", status: "scheduled", attendingCount: 3, guestCount: 1 },
    { date: "2026-10-16", status: "cancelled", publicNote: "Low attendance / 人数不足" },
  ], noPracticeWeeks: [
    { weekStart: "2025-11-03", weekEnd: "2025-11-09", reason: "no-reservation" },
    { weekStart: "2026-09-28", weekEnd: "2026-10-04", reason: "no-reservation" },
    { weekStart: "2026-10-12", weekEnd: "2026-10-18", reason: "no-reservation" },
    { weekStart: "2026-10-19", weekEnd: "2026-10-25", reason: "no-reservation" },
    { weekStart: "2026-10-26", weekEnd: "2026-11-01", reason: "no-reservation" },
  ] };
  for (const width of [900, 264]) {
    const squares = [];
    const crosses = [];
    const bars = [];
    const years = [];
    let path = [];
    const dom = await renderPage("attendance.html", "assets/attendance.js", data, window => {
      setTime(window, "2026-10-21T12:00:00+09:00");
      window.CanvasRenderingContext2D = function () {};
      const canvas = window.document.getElementById("attendance-chart");
      Object.defineProperty(canvas.parentElement, "clientWidth", { value: width });
      canvas.getContext = () => new Proxy({
        strokeRect: (x, y) => squares.push({ x: x + 4, y: y + 4 }),
        fillRect: (x, y) => bars.push({ x, y }),
        fillText: (text, x, y) => { if (/^202[56]$/.test(text)) years.push({ text, x, y }); },
        beginPath: () => { path = []; },
        moveTo: (x, y) => path.push([x, y]),
        lineTo: (x, y) => path.push([x, y]),
        stroke: () => { if (path.length === 4) crosses.push({ x: path[0][0] + 4, y: path[0][1] + 4 }); },
      },
        { get: (target, key) => target[key] || (() => {}) });
    });
    const document = dom.window.document;
    assert.equal(document.getElementById("recorded-session-count").textContent, "1");
    assert.equal(document.querySelectorAll("#cancelled-records-body tr").length, 5);
    assert.equal(document.querySelectorAll(".no-practice-week-end").length, 3);
    assert.match(document.getElementById("cancelled-records-body").textContent, /2026\/10\/19.*2026\/10\/25.*体育館の予約なし/s);
    assert.doesNotMatch(document.getElementById("cancelled-records-body").textContent, /2026\/10\/26|2026\/10\/12/);
    const tsv = decodeURIComponent(document.getElementById("attendance-download").href.split(",")[1]);
    assert.equal(tsv, "\uFEFFdate\tattending_count\tguest_count\ttotal_participants\r\n2026-10-09\t3\t1\t4\r\n");
    assert.equal(squares.length, 3);
    assert.equal(crosses.length, 2);
    assert.equal(bars.length, 2);
    assert.deepEqual(years.map(item => item.text), ["2025", "2026"]);
    assert.equal(squares[0].y, crosses[0].y);
    assert.equal(squares[1].y, crosses[1].y);
    assert.equal(squares[2].y, crosses[1].y);
    assert.notEqual(crosses[0].y, crosses[1].y);
    document.getElementById("attendance-chart").dispatchEvent(new dom.window.MouseEvent("pointerdown", {
      clientX: squares[2].x, clientY: squares[2].y,
    }));
    const tooltip = document.getElementById("attendance-tooltip");
    assert.equal(tooltip.hidden, false);
    assert.match(tooltip.textContent, /2026\/10\/19–2026\/10\/25.*練習なし.*体育館の予約なし/);
    assert.match(tooltip.textContent, /2026\/10\/16.*人数不足/);
    assert.doesNotMatch(tooltip.textContent, /2025\/11/);
    assert.doesNotMatch(tooltip.textContent, /Total \/ 合計/);
  }
});

test("a later booking this week takes priority over a break through Sunday, even across a year boundary", async () => {
  const week = { weekStart: "2026-12-28", weekEnd: "2027-01-03", reason: "no-reservation" };
  const dom = await renderPage("attendance.html", "assets/attendance.js", {
    ...baseData, sessions: [{ date: week.weekEnd, status: "scheduled" }], noPracticeWeeks: [week],
  }, window => {
    setTime(window, "2026-12-30T12:00:00+09:00");
  });
  assert.match(dom.window.document.getElementById("cancelled-records-body").textContent, /No recorded cancellations/);
});

test("a confirmed no-practice week can stand alone across a year boundary, and invalid history fails visibly", async () => {
  const week = { weekStart: "2026-12-28", weekEnd: "2027-01-03", reason: "no-reservation" };
  const configure = window => {
    setTime(window, "2027-01-01T00:00:00+09:00");
    window.console.error = () => {};
  };
  const dom = await renderPage("attendance.html", "assets/attendance.js", { ...baseData, sessions: [], noPracticeWeeks: [week] }, configure);
  assert.equal(dom.window.document.getElementById("attendance-figure").hidden, false);
  assert.equal(dom.window.document.getElementById("recorded-session-count").textContent, "0");
  assert.equal(dom.window.document.getElementById("attendance-download").getAttribute("role"), "link");
  assert.equal(dom.window.document.getElementById("attendance-download").getAttribute("aria-disabled"), "true");
  assert.match(dom.window.document.getElementById("cancelled-records-body").textContent, /2026\/12\/28.*2027\/1\/3/s);
  for (const invalid of [null, {}, [week, week], [{ ...week, weekEnd: "2027-01-04" }], [{ ...week, reason: "<img src=x>" }]]) {
    const broken = await renderPage("attendance.html", "assets/attendance.js", { ...baseData, sessions: [], noPracticeWeeks: invalid }, configure);
    assert.match(broken.window.document.getElementById("attendance-empty").textContent, /could not be loaded/);
    assert.equal(broken.window.document.querySelector("#cancelled-records-body img"), null);
  }
});

test("cancellation-only history remains visible and excludes today in Japan", async () => {
  const data = { ...baseData, sessions: [
    { date: "2026-10-12", responseStatus: "cancelled", publicNote: "休館" },
    { date: "2026-10-13", status: "cancelled", publicNote: "Today" },
    { date: "2026-10-14", status: "cancelled", publicNote: "Future" },
    { date: "2026-10-11", status: "scheduled", attendingCount: null },
  ] };
  const dom = await renderPage("attendance.html", "assets/attendance.js", data, window => {
    setTime(window, "2026-10-12T15:00:00Z");
  });
  const document = dom.window.document;
  assert.equal(document.querySelectorAll("#cancelled-records-body tr").length, 1);
  assert.match(document.getElementById("cancelled-records-body").textContent, /2026\/10\/12.*休館/s);
  assert.equal(document.getElementById("attendance-figure").hidden, false);
  assert.equal(document.getElementById("attendance-empty").hidden, false);
  assert.equal(document.getElementById("attendance-download").getAttribute("aria-disabled"), "true");
  assert.equal(document.getElementById("recorded-session-count").textContent, "0");
});

test("an open page warns just after the weekly refresh and 15-minute grace period", async () => {
  let advance;
  const data = { ...baseData, generatedAt: "2026-12-25T06:00:00+09:00" };
  const dom = await renderPage("attendance.html", "assets/attendance.js", data, window => {
    advance = controlClock(window, "2027-01-01T06:14:59+09:00");
  });
  const banner = dom.window.document.getElementById("data-health");
  advance("2027-01-01T06:15:00+09:00");
  assert.equal(banner.hidden, true);
  advance("2027-01-01T06:15:00.001+09:00");
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /latest data.*JST.*最新でない/);
});

test("public data freshness warning follows the weekly heartbeat", async () => {
  const freshData = structuredClone(baseData);
  freshData.generatedAt = new Date(Date.now() - (7 * 24 * 60 - 1) * 60 * 1000).toISOString();
  const freshDom = await renderPage("attendance.html", "assets/attendance.js", freshData);
  assert.equal(freshDom.window.document.getElementById("data-health").hidden, true);

  const staleData = structuredClone(baseData);
  staleData.generatedAt = new Date(Date.now() - (7 * 24 * 60 + 20) * 60 * 1000).toISOString();
  const staleDom = await renderPage("attendance.html", "assets/attendance.js", staleData);
  assert.equal(staleDom.window.document.getElementById("data-health").hidden, false);
});

test("membership form opens as a separate signed-in Google flow", async () => {
  const data = structuredClone(baseData);
  const dom = await renderPage("join.html", "assets/join.js", data);
  const link = dom.window.document.getElementById("membership-form-link");
  assert.equal(link.hasAttribute("role"), false);
  assert.equal(link.hasAttribute("aria-disabled"), false);
  assert.equal(link.target, "_blank");
  assert.match(link.href, /^https:\/\/docs\.google\.com\/forms\//);
  assert.equal(dom.window.document.querySelector(".embedded-form-wrap"), null);
  assert.match(dom.window.document.getElementById("membership-status").textContent, /Google sign-in is required/);
});

test("both languages show two renewal steps, the same deadline in Japan time and the public rejoin link", () => {
  const page = JSDOM.fragment(read("join.html"));
  const renewal = page.querySelector("#annual-renewal-title").closest("section");
  const list = renewal.querySelector("ol");
  assert.ok(list);
  assert.equal(list.children.length, 2);
  assert.equal(list.querySelector("a"), null);
  const [choice, verification] = list.children;

  function checkText(root, selector, ...patterns) {
    const text = Array.from(root.querySelectorAll(selector), node => node.textContent).join(" ").replace(/\s+/g, " ");
    for (const pattern of patterns) assert.match(text, pattern);
  }

  checkText(renewal, "strong:lang(en)", /\b(both|twice|two|2)\b/i, /March 19\b.*23:59:59.*(Japan time|JST)/i);
  checkText(renewal, "strong:lang(ja)", /[2２二]回/, /3月19日.*23:59:59.*日本時間/);
  checkText(choice, '[lang="en"]', /March 1\b/i, /registered email/i, /Continue.*Do not continue/i, /submit/i);
  checkText(choice, '[lang="ja"]', /3月1日/, /登録.*アドレス/, /継続する.*継続しない/, /送信/);
  checkText(verification, '[lang="en"]', /verification email/i, /link/i, /pre-?filled/i, /submit/i);
  checkText(verification, '[lang="ja"]', /本人確認メール/, /リンク/, /自動入力/, /送信/);

  for (const lang of ["en", "ja"]) {
    const links = renewal.querySelectorAll(`a:lang(${lang})`);
    assert.deepEqual(Array.from(links, link => link.getAttribute("href")), ["#join-request-title"]);
  }
});

test("admin link uses native semantics once a destination is configured", async () => {
  const admin = await renderPage("admin.html", "assets/admin.js", baseData, window => {
    window.NIG_BADMINTON_ADMIN_URL = "https://example.test/console";
  });
  const link = admin.window.document.getElementById("admin-console-link");
  assert.equal(link.href, "https://example.test/console?page=admin");
  assert.equal(link.hasAttribute("role"), false);
  assert.equal(link.hasAttribute("aria-disabled"), false);
});

test("admin and membership links reject unsafe URLs and remain unavailable without a valid destination", async () => {
  for (const url of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", ""]) {
    const admin = await renderPage("admin.html", "assets/admin.js", baseData, window => {
      window.NIG_BADMINTON_ADMIN_URL = url;
    });
    const join = await renderPage("join.html", "assets/join.js", { ...baseData, membership: { formUrl: url } });
    for (const link of [
      admin.window.document.getElementById("admin-console-link"),
      join.window.document.getElementById("membership-form-link"),
    ]) {
      assert.equal(link.hasAttribute("href"), false);
      assert.equal(link.getAttribute("role"), "link");
      assert.equal(link.getAttribute("aria-disabled"), "true");
      assert.equal(link.tabIndex, -1);
    }
    assert.match(join.window.document.getElementById("membership-status").textContent, /being prepared/);
    assert.equal(join.window.document.querySelector("#membership-status button"), null);
  }
});

test("public HTML does not expose administrator account IDs", () => {
  const html = fs.readdirSync(docsUrl)
    .filter((name) => name.endsWith(".html"))
    .map((name) => read(name))
    .join("\n");
  assert.doesNotMatch(html, /kenji\.fukushima|nyamatan/);
});

test("rendered public pages can skip navigation and have no detectable structural accessibility violations", async () => {
  const data = structuredClone(baseData);
  data.generatedAt = new Date().toISOString();
  const attendanceData = { ...data, sessions: [
    { date: "2025-01-03", status: "cancelled" },
    { date: "2025-01-10", status: "scheduled", attendingCount: 3, guestCount: 1 },
  ] };
  const pages = [
    ["index.html", "assets/app.js"],
    ["attendance.html", "assets/attendance.js"],
    ["attendance.html", "assets/attendance.js", ["cancelled-title", "records-title"], attendanceData],
    ["about.html", "assets/app.js", ["officers-title"]],
    ["join.html", "assets/join.js"],
    ["admin.html", "assets/admin.js"],
    ["workflow.html", null],
    ["role-assignment.html", null],
    ["privacy.html", null],
  ];
  for (const [htmlPath, scriptPath, tableTitles = [], pageData = data] of pages) {
    const dom = await renderPage(htmlPath, scriptPath, pageData);
    try {
      const { document } = dom.window;
      dom.window.eval(axe.source);
      const results = await dom.window.axe.run(document, {
        resultTypes: ["violations"],
        rules: { "color-contrast": { enabled: false } },
      });
      assert.equal(results.violations.length, 0,
        `${htmlPath}: ${results.violations.map(v => `${v.id} (${v.nodes.length})`).join(", ")}`);

      const firstLink = document.links[0];
      const main = document.querySelector("main");
      assert.ok(main?.id, htmlPath);
      assert.equal(firstLink.tabIndex, 0, htmlPath);
      assert.equal(firstLink.getAttribute("href"), `#${main.id}`, htmlPath);
      assert.equal(main.tabIndex, -1, htmlPath);
      main.focus();
      assert.equal(document.activeElement, main, htmlPath);

      for (const title of tableTitles) {
        const section = document.querySelector(`h2#${title}`).closest("section");
        const wrap = section.querySelector(`.table-wrap[role="group"][aria-labelledby="${title}"]`);
        assert.equal(wrap?.tabIndex, 0, title);
        wrap.focus();
        assert.equal(document.activeElement, wrap, title);
        const table = wrap.querySelector("table");
        for (const cell of table.tHead.rows[0].cells) assert.ok(cell.matches('th[scope="col"]'), title);
        for (const row of table.tBodies[0].rows) assert.ok(row.cells[0].matches('th[scope="row"]'), title);
      }
    } finally { close(dom); }
  }
});
