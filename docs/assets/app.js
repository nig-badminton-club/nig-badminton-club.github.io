(function () {
  const { loadData, renderLoadError, validateData, safeHref, escapeHtml, watchTokyoDay, isCancelled, formatDateTime, renderUpdateInfo } = window.NigBadmintonPublic;
  let practiceDateFormatter;

  function formatDate(dateString) {
    const date = new Date(`${dateString}T00:00:00+09:00`);
    if (Number.isNaN(date.getTime())) return String(dateString || "");
    if (!practiceDateFormatter) practiceDateFormatter = new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo", year: "numeric", weekday: "short", month: "numeric", day: "numeric",
    });
    return practiceDateFormatter.format(date);
  }

  function findNextSession(sessions, { now, checkAt }) {
    return sessions.find((session) => {
      if (isCancelled(session)) return false;
      const end = /^\d{2}:\d{2}-(\d{2}:\d{2})$/.exec(String(session.time || ""));
      const endedAt = end ? new Date(`${session.date}T${end[1]}:00+09:00`).getTime() : NaN;
      checkAt(endedAt);
      return !Number.isFinite(endedAt) || endedAt > now;
    }) || null;
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function sessionFormUrl(session) {
    return !isCancelled(session) && ["open", "changes-open"].includes(session.responseStatus)
      ? safeHref(session.formUrl) : "";
  }

  function initialDeadline(date) {
    // At 17:00 JST (08:00 UTC) both calendars have the same weekday.
    const deadline = new Date(`${date}T17:00:00+09:00`);
    const daysSinceThursday = (deadline.getUTCDay() - 4 + 7) % 7;
    return deadline.setUTCDate(deadline.getUTCDate() - daysSinceThursday);
  }

  function changeCutoff(session) {
    const start = String(session.time || "").split("-")[0];
    return Date.parse(`${session.date}T${start}:00+09:00`) - 30 * 60 * 1000;
  }

  function upcomingSessions(sessions, { today, now, checkAt }) {
    return sessions
      .filter((session) => session.date >= today && validDate(session.date))
      .map(session => {
        if (isCancelled(session) || !["open", "changes-open"].includes(session.responseStatus)) return session;
        const cutoff = changeCutoff(session);
        checkAt(cutoff);
        if (now >= cutoff) return { ...session, responseStatus: "closed" };
        if (session.responseStatus === "open") {
          const deadline = initialDeadline(session.date);
          checkAt(deadline);
          if (now >= deadline) return { ...session, responseStatus: "changes-open" };
        }
        return session;
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  function formatCount(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : "—";
  }

  function formatStatus(value) {
    const status = String(value || "");
    if (status === "scheduled") return "Scheduled / 予定";
    if (status === "cancelled") return "Cancelled / 中止";
    if (status === "tentative") return "Tentative / 仮予定";
    return status;
  }

  function formatReservationStatus(value) {
    const status = String(value || "");
    if (status === "confirmed") return "Confirmed / 本予約";
    if (status === "provisional") return "Provisional / 仮予約";
    return status;
  }

  function reservationDetailsText(session) {
    const parts = [];
    if (session && session.reservationTime) {
      parts.push(`Reserved time / 施設予約時間: ${session.reservationTime}`);
    }
    const status = formatReservationStatus(session && session.reservationStatus);
    if (status) parts.push(`Reservation status / 予約状況: ${status}`);
    return parts.join(" · ");
  }

  function nextChangeNote(session) {
    const cutoff = changeCutoff(session);
    if (!Number.isFinite(cutoff)) {
      return "If practice goes ahead, the form closes 30 minutes before practice. / 開催する場合、出欠フォームは練習開始30分前に閉じます。";
    }
    const time = new Date(cutoff).toLocaleString("ja-JP", {
      timeZone: "Asia/Tokyo", dateStyle: "medium", timeStyle: "short",
    });
    return `If practice goes ahead, submit changes before ${time} JST. / 開催する場合は、${time}（日本時間）より前に出欠を変更してください。`;
  }

  function renderNextSession(session, groupUrl) {
    const title = document.getElementById("next-session-title");
    const location = document.getElementById("next-session-location");
    const reservation = document.getElementById("next-session-reservation");
    const changes = document.getElementById("next-session-changes");
    const form = document.getElementById("next-session-form");
    if (!title || !location || !form) return;
    const formUrl = session && sessionFormUrl(session);
    if (changes) {
      changes.textContent = formUrl && session.responseStatus === "changes-open" ? nextChangeNote(session) : "";
      changes.hidden = !changes.textContent;
    }
    if (!session) {
      title.textContent = "No upcoming practices scheduled / 今後の練習予定はありません";
      location.textContent = "";
      if (reservation) {
        reservation.textContent = "";
        reservation.hidden = true;
      }
      form.removeAttribute("href");
      form.setAttribute("role", "link");
      form.setAttribute("aria-disabled", "true");
      form.tabIndex = -1;
      form.textContent = "Attendance Form / 出欠フォーム";
      return;
    }
    title.textContent = `${formatDate(session.date)} ${session.time}`;
    location.textContent = session.location;
    if (reservation) {
      reservation.textContent = reservationDetailsText(session);
      reservation.hidden = !reservation.textContent;
    }
    const manual = session.responseStatus === "manual";
    const href = manual ? safeHref(groupUrl) : formUrl;
    if (href) {
      form.href = href;
      form.removeAttribute("role");
      form.removeAttribute("aria-disabled");
      form.removeAttribute("tabindex");
      if (manual) {
        form.removeAttribute("data-analytics-event");
        form.textContent = "Open the Google Group / Google Groupの案内を開く";
        return;
      }
      form.dataset.analyticsEvent = "attendance_form_click";
      form.textContent = session.responseStatus === "changes-open"
        ? "Update Attendance / 出欠を変更"
        : "Attendance Form / 出欠フォーム";
    } else {
      form.removeAttribute("href");
      form.setAttribute("role", "link");
      form.setAttribute("aria-disabled", "true");
      form.tabIndex = -1;
      const labels = {
        manual: "Organized via the Google Group / Google Groupで個別案内",
        upcoming: "Opens during the practice week / 練習週に受付開始",
        closed: "Attendance form closed / 出欠フォーム受付終了",
      };
      form.textContent = labels[session.responseStatus] || "Attendance form unavailable / 出欠フォームを利用できません";
    }
  }

  function countBlock(number, label) {
    return `<div class="count"><strong>${escapeHtml(formatCount(number))}</strong><span>${escapeHtml(label)}</span></div>`;
  }

  function keyPickupStatusBlock(session) {
    const requestedStatus = String(session.keyPickupStatus || "");
    const fallbackStatus = session.responseStatus === "upcoming" ? "awaiting-assignment" : "pending";
    const status = isCancelled(session) ? "not-required" : ["confirmed", "pending", "awaiting-assignment", "unassigned", "not-required"].includes(requestedStatus)
      ? requestedStatus
      : fallbackStatus;
    const labels = {
      confirmed: "Confirmed / 受け取り済み",
      pending: "Not yet confirmed / 未確認",
      "awaiting-assignment": "Awaiting setup assignment / 準備担当の確定前",
      unassigned: "Setup unassigned / 準備担当未割当",
      "not-required": "Not required / 不要",
    };
    return `<div class="key-pickup-status key-pickup-${status}">
      <span>Key pickup / 鍵受け取り</span>
      <strong>${escapeHtml(labels[status])}</strong>
    </div>`;
  }

  function renderMemberStats(stats) {
    const counts = document.getElementById("member-stats-counts");
    const detail = document.getElementById("member-stats-detail");
    if (!counts || !detail) return;

    counts.innerHTML = [
      countBlock(stats && stats.totalCount, "Total / 合計"),
      countBlock(stats && stats.nigCount, "NIG members / 遺伝研内メンバー"),
      countBlock(stats && stats.externalCount, "External members / 遺伝研外メンバー"),
    ].join("");

    if (stats.status === "unavailable") {
      detail.textContent = stats.lastSuccessAt
        ? `The latest update failed. Showing previous counts. / 更新に失敗したため、前回の部員数を表示しています。 Last successful update / 最後に更新できた日時: ${formatDateTime(stats.lastSuccessAt)}`
        : "The member count update failed. / 部員数の更新に失敗しました。";
      return;
    }
    detail.textContent = stats.lastSuccessAt
      ? `Last updated / 最終更新: ${formatDateTime(stats.lastSuccessAt)}`
      : "Member counts are pending. / 部員数は未集計です。";
  }

  function responseStateText(session) {
    if (isCancelled(session)) return "This practice has been cancelled. Please check the Google Group for the reason and any next steps. / この練習は中止になりました。理由と今後の対応はGoogle Groupで確認してください。";
    if (session.responseStatus === "manual") {
      return "For this additional practice, check the Google Group for attendance, roles and key arrangements. / 追加練習の出欠・担当・鍵の受け渡しはGoogle Groupの案内をご確認ください。";
    }
    if (session.responseStatus === "upcoming") {
      return "The attendance form opens during the week of the practice. / 出欠フォームは練習のある週に受付を開始します。";
    }
    if (session.responseStatus === "closed") {
      return "The attendance change window in the form has closed. Please email any later changes to the Google Group. / フォームでの出欠変更受付は終了しました。以降の変更はGoogle Groupへメールしてください。";
    }
    if (session.responseStatus === "changes-open") {
      return "If practice goes ahead, you can update attendance through the same form until 30 minutes before practice. New signups at or after Thursday 17:00 JST update attendance while the form is open. They do not count toward the four-member minimum and are not included in automatic role selection. Those members receive an email reminder to reply before the deadline whenever possible. / 開催する場合、練習開始30分前まで同じフォームから出欠を変更できます。木曜17:00以降の新しい参加登録も受付中は出欠に反映しますが、開催に必要な部員4名には数えず、自動担当選出の対象にも含めません。回答者本人へ、次回以降はできるだけ締切前に回答していただくよう、ご案内メールを送ります。";
    }
    return "Attendance status is unavailable. Please check the Google Group for updates. / 出欠の受付状況を確認できません。最新の情報はGoogle Groupで確認してください。";
  }

  function renderSessions(sessions, nextSession) {
    const container = document.getElementById("session-list");
    if (!container) return;
    if (!sessions.length) {
      container.innerHTML = `<p class="muted">There are no upcoming practices on the schedule. / 現在、今後の練習予定はありません。</p>`;
      return;
    }
    const detailedSessions = sessions.slice(0, 4);
    const laterSessions = sessions.slice(4);
    const detailedMarkup = detailedSessions.map((session) => {
      const isNext = nextSession && session.sessionId === nextSession.sessionId;
      const cancelled = isCancelled(session);
      const statusClass = cancelled ? "status cancelled" : "status";
      const formUrl = sessionFormUrl(session);
      const formLink = formUrl
        ? `<a class="session-form-link" href="${escapeHtml(formUrl)}" rel="noopener" data-analytics-event="attendance_form_click">${session.responseStatus === "changes-open" ? "Update attendance / 出欠を変更" : "Attendance form / 出欠フォーム"}</a>`
        : session.responseStatus === "closed"
          ? `<span class="muted">${escapeHtml(responseStateText(session))}</span>`
          : "";
      const countMarkup = cancelled || !["open", "changes-open", "closed"].includes(session.responseStatus)
        ? `<p class="response-state">${escapeHtml(responseStateText(session))}</p>`
        : `<div class="counts">
            ${countBlock(session.attendingCount, "Attending / 参加")}
            ${countBlock(session.absentCount, "Not attending / 不参加")}
            ${countBlock(session.unansweredCount, "No response / 未回答")}
            ${countBlock(session.guestCount, "Guests / ゲスト")}
          </div>`;
      const changeWindowMarkup = session.responseStatus === "changes-open"
        ? `<p class="response-state">${escapeHtml(responseStateText(session))}</p>`
        : "";
      const publicNote = session.publicNote
        ? `<p class="session-note"><strong>Note / 連絡事項:</strong> ${escapeHtml(session.publicNote)}</p>`
        : "";
      const reservationDetails = reservationDetailsText(session);
      const reservationMarkup = reservationDetails
        ? `<div class="reservation-details">${escapeHtml(reservationDetails)}</div>`
        : "";
      return `
        <article class="session-card ${isNext ? "is-next" : ""}">
          <div class="session-topline">
            <div>
              <div class="session-date">${escapeHtml(formatDate(session.date))}</div>
              <div class="muted">Practice / 練習: ${escapeHtml(session.time)}</div>
            </div>
            <span class="${statusClass}">${escapeHtml(formatStatus(cancelled ? "cancelled" : session.status))}</span>
          </div>
          ${reservationMarkup}
          ${countMarkup}
          ${session.responseStatus === "manual" ? "" : keyPickupStatusBlock(session)}
          ${changeWindowMarkup}
          ${publicNote}
          ${formLink ? `<div>${formLink}</div>` : ""}
        </article>
      `;
    }).join("");
    const laterMarkup = laterSessions.length
      ? `<div class="session-date-list" aria-label="Later practice dates / 以降の練習日">
          ${laterSessions.map((session) => {
            const cancelled = isCancelled(session);
            const state = cancelled ? "cancelled" : session.status === "tentative" ? "tentative" : "";
            const label = state ? ` — ${formatStatus(state)}` : "";
            return `<span class="session-date-item${state ? ` is-${state}` : ""}">${escapeHtml(formatDate(session.date))}${escapeHtml(label)}</span>`;
          }).join("")}
        </div>`
      : "";
    container.innerHTML = detailedMarkup + laterMarkup;
  }

  function policyRequirement(item) {
    // Older published summaries still count guests. Retire this translation
    // once the publisher and its retained summary both use the member rule.
    if (typeof item === "string" && item.includes("締切時点で参加表明がゲスト込みで3人以下の場合、通常練習は中止です。")) {
      return "Regular practice requires at least 4 club members to sign up before Thursday 17:00. Guests do not count toward this minimum. If practice is cancelled, members can arrange an informal session through the Google Group. / 通常練習は、木曜17:00より前に参加を表明した部員が4名以上の場合に開催します。ゲストはこの人数に含めません。中止の場合は、Google Groupで連絡を取り合って自主練習を調整できます。";
    }
    return item;
  }

  function renderPolicy(policy = {}) {
    const container = document.getElementById("policy-content");
    if (!container) return;
    const eligible = (policy.eligible || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("");
    const requirements = (policy.requirements || []).map((item) => `<li>${escapeHtml(policyRequirement(item))}</li>`).join("");
    container.innerHTML = `
      <div>
        <h3>Who can join / 参加対象</h3>
        <ul>${eligible}</ul>
      </div>
      <div>
        <h3>What to bring and how to contact us / 持ち物・連絡方法</h3>
        <ul>${requirements}</ul>
      </div>
      <div>
        <h3>Participation fees / 参加費</h3>
        <p>${escapeHtml(policy.fees || "")}</p>
      </div>
      <div>
        <h3>Rackets / ラケット</h3>
        <p>${escapeHtml(policy.rackets || "")}</p>
      </div>
      <div>
        <h3>Guests / ゲスト</h3>
        <p>${escapeHtml(policy.guests || "")}</p>
      </div>
    `;
  }

  function renderMeta(data) {
    const groupLink = document.getElementById("group-link");
    const membership = data.membership || {};
    const membershipUrl = safeHref(membership.requestUrl || "join.html");
    if (groupLink) {
      if (membershipUrl) groupLink.href = membershipUrl;
      groupLink.textContent = "Join or Leave / 入退会";
      groupLink.title = "Join or leave the club, or update your registered email address / 入会・退会・登録メールアドレス変更";
    }

    const calendar = data.calendar || {};
    const calendarLink = document.getElementById("calendar-link");
    const calendarUrl = safeHref(calendar.url);
    if (calendarLink) {
      if (calendarUrl) calendarLink.href = calendarUrl;
      calendarLink.textContent = calendar.access
        ? "Google Calendar (group only) / Googleカレンダー（部員限定）"
        : "Google Calendar / Googleカレンダー";
      if (calendar.access) calendarLink.title = calendar.access;
    }

    const venue = data.venue || {};
    const mapLink = document.getElementById("map-link");
    const mapEmbed = document.getElementById("map-embed");
    const mapLocationName = document.getElementById("map-location-name");
    if (mapLocationName) {
      mapLocationName.textContent = venue.name || "Mishima Municipal Nishikida Elementary School Gym / 三島市立錦田小学校 体育館";
    }
    const mapUrl = safeHref(venue.mapUrl);
    const mapEmbedUrl = safeHref(venue.mapEmbedUrl);
    if (mapLink && mapUrl) mapLink.href = mapUrl;
    if (mapEmbed && mapEmbedUrl && mapEmbed.src !== mapEmbedUrl) mapEmbed.src = mapEmbedUrl;
  }

  loadData()
    .then((data) => {
      validateData(data);
      renderUpdateInfo(data);
      renderMemberStats(data.memberStats || {});
      if (document.getElementById("session-list") || document.getElementById("next-session-title")) {
        renderMeta(data);
        renderPolicy(data.policy || {});
        watchTokyoDay(clock => {
          const sessions = upcomingSessions(data.sessions, clock);
          const nextSession = findNextSession(sessions, clock);
          renderNextSession(nextSession, data.groupUrl);
          renderSessions(sessions, nextSession);
        });
      }
    })
    .catch((error) => {
      console.error(error);
      const title = document.getElementById("next-session-title");
      if (title) title.textContent = "Practice schedule unavailable / 練習予定を読み込めません";
      const detail = document.getElementById("member-stats-detail");
      if (detail) detail.textContent = "Member counts are unavailable. / 部員数を読み込めません。";
      const sessions = document.getElementById("session-list");
      if (sessions) sessions.innerHTML = `<p class="muted">The practice schedule could not be loaded. / 練習予定を読み込めませんでした。</p>`;
      const policy = document.getElementById("policy-content");
      if (policy) policy.textContent = "Participation information could not be loaded. / 参加案内を読み込めませんでした。";
      renderLoadError(document.getElementById("data-health"), "The website data could not be loaded. / サイトのデータを読み込めませんでした。");
    });
})();
