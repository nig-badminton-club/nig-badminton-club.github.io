(function () {
  const { loadData, renderLoadError, validateData, escapeHtml, watchTokyoDay, isCancelled, renderUpdateInfo } = window.NigBadmintonPublic;
  const monthLabels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const recentLimit = 20;
  let showAllRecords = false;
  let chartState = null;
  let tooltipFrame = 0;
  let pointerPosition = null;

  function formatDate(dateString) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateString || ""));
    if (!match) return String(dateString || "");
    return `${Number(match[1])}/${Number(match[2])}/${Number(match[3])}`;
  }

  function sessionDate(session) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(session.date || ""));
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12) return null;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    if (day < 1 || day > daysInMonth) return null;
    return {
      date: session.date,
      year,
      month,
      day,
      xValue: month - 1 + (day - 1) / daysInMonth,
    };
  }

  function sessionPoint(session) {
    const date = sessionDate(session);
    if (!date || !Number.isFinite(session.attendingCount)) return null;
    const attending = Math.max(0, Number(session.attendingCount));
    const guests = Number.isFinite(session.guestCount) ? Math.max(0, Number(session.guestCount)) : 0;
    return {
      ...date,
      attending,
      guests,
      total: attending + guests,
    };
  }

  function noPracticePoints(weeks, sessions, today) {
    if (!Array.isArray(weeks)) throw new Error("No-practice weeks must be an array.");
    if (!weeks.length) return [];
    // Check only the seven valid dates of each recorded week. Include future
    // sessions so a booking later this week also takes precedence.
    const sessionDates = new Set(sessions.map(session => session.date));
    const seen = new Set();
    return weeks.map(week => {
      const date = week && sessionDate({ date: week.weekStart });
      if (!date) throw new Error("Invalid no-practice week.");
      const start = new Date(Date.UTC(date.year, date.month - 1, date.day));
      const end = new Date(Date.UTC(date.year, date.month - 1, date.day + 6)).toISOString().slice(0, 10);
      if (start.getUTCDay() !== 1 || week.weekEnd !== end || week.reason !== "no-reservation" || seen.has(date.date)) {
        throw new Error("Invalid or duplicate no-practice week.");
      }
      seen.add(date.date);
      if (date.date > today) return null;
      for (let day = 0; day < 7; day++) {
        if (sessionDates.has(start.toISOString().slice(0, 10))) return null;
        start.setUTCDate(start.getUTCDate() + 1);
      }
      return { ...date, cancelled: true, noPractice: true, weekEnd: end, reason: "No gym reservation / 体育館の予約なし" };
    }).filter(Boolean);
  }

  function collectSeries(sessions, noPracticeWeeks, todayKey) {
    const points = [];
    const cancellations = [];
    for (const session of sessions) {
      if (String(session.date || "") >= todayKey) continue;
      if (isCancelled(session)) {
        const date = sessionDate(session);
        if (date) cancellations.push({ ...date, cancelled: true, reason: String(session.publicNote || "").trim() });
      } else {
        const point = sessionPoint(session);
        if (point) points.push(point);
      }
    }
    for (const week of noPracticePoints(noPracticeWeeks, sessions, todayKey)) cancellations.push(week);
    const byDate = (a, b) => a.date.localeCompare(b.date);
    cancellations.sort(byDate);
    points.sort(byDate);
    const grouped = new Map();
    [...points, ...cancellations].forEach((point) => {
      if (!grouped.has(point.year)) grouped.set(point.year, { points: [], cancellations: [] });
      grouped.get(point.year)[point.cancelled ? "cancellations" : "points"].push(point);
    });
    const years = Array.from(grouped.keys()).sort((a, b) => a - b);
    return {
      points,
      cancellations,
      series: years.map((year, index) => ({
        year,
        ...grouped.get(year),
        color: colorForYear(index, years.length),
        lineWidth: index === years.length - 1 ? 3 : 2,
      })),
    };
  }

  function colorForYear(index, count) {
    const progress = count <= 1 ? 1 : index / (count - 1);
    const lightness = Math.round(70 - progress * 38);
    return `hsl(207 58% ${lightness}%)`;
  }

  function renderSummary(points, series) {
    const count = document.getElementById("recorded-session-count");
    const range = document.getElementById("recorded-year-range");
    if (count) count.textContent = String(points.length);
    if (range) {
      const years = series.map((item) => item.year);
      range.textContent = years.length === 0
        ? "—"
        : years.length === 1
          ? String(years[0])
          : `${years[0]}–${years[years.length - 1]}`;
    }
  }

  function renderLegend(series) {
    const legend = document.getElementById("attendance-legend");
    if (!legend) return;
    legend.innerHTML = series.map((item) => `
      <li class="attendance-legend-item">
        <span class="attendance-legend-line" style="background:${escapeHtml(item.color)}"></span>
        ${escapeHtml(item.year)}
      </li>
    `).join("");
  }

  function renderTable(points) {
    const body = document.getElementById("attendance-records-body");
    if (!body) return;
    const toggle = document.getElementById("attendance-records-toggle");
    if (toggle) {
      toggle.hidden = points.length <= recentLimit;
      if (toggle.hidden) showAllRecords = false;
      toggle.setAttribute("aria-expanded", String(showAllRecords));
      toggle.innerHTML = showAllRecords
        ? `<span lang="en">Show latest ${recentLimit}</span> / 最新${recentLimit}件を表示`
        : `<span lang="en">Show all ${points.length}</span> / 全${points.length}件を表示`;
      toggle.onclick = () => {
        showAllRecords = !showAllRecords;
        renderTable(points);
      };
    }
    body.innerHTML = points.length
      ? points.slice(showAllRecords ? 0 : -recentLimit).reverse().map((point) => `
          <tr>
            <th scope="row">${escapeHtml(formatDate(point.date))}</th>
            <td>${escapeHtml(point.attending)}</td>
            <td>${escapeHtml(point.guests)}</td>
            <td><strong>${escapeHtml(point.total)}</strong></td>
          </tr>
        `).join("")
      : `<tr><td colspan="4">No completed totals / 集計済みデータなし</td></tr>`;
  }

  function cancellationReason(point) {
    return point.reason || "Reason not recorded / 理由未記録";
  }

  function renderCancellations(cancellations) {
    const body = document.getElementById("cancelled-records-body");
    if (!body) return;
    body.innerHTML = cancellations.length
      ? cancellations.slice().reverse().map((point) => `
          <tr>
            <th scope="row">${escapeHtml(formatDate(point.date))}${point.noPractice ? `<span class="no-practice-week-end">– ${escapeHtml(formatDate(point.weekEnd))}</span>` : ""}</th>
            <td>${escapeHtml(cancellationReason(point))}</td>
          </tr>
        `).join("")
      : `<tr><td colspan="2">No recorded cancellations / 休み・中止の記録なし</td></tr>`;
  }

  function renderDownload(points) {
    const link = document.getElementById("attendance-download");
    if (!link) return;
    if (!points.length) {
      link.removeAttribute("href");
      link.setAttribute("role", "link");
      link.setAttribute("aria-disabled", "true");
      link.tabIndex = -1;
      return;
    }
    const rows = [
      ["date", "attending_count", "guest_count", "total_participants"],
      ...points.map((point) => [point.date, point.attending, point.guests, point.total]),
    ];
    const tsv = `\uFEFF${rows.map((row) => row.join("\t")).join("\r\n")}\r\n`;
    link.href = `data:text/tab-separated-values;charset=utf-8,${encodeURIComponent(tsv)}`;
    link.download = "nig-badminton-attendance.tsv";
    link.removeAttribute("role");
    link.removeAttribute("aria-disabled");
    link.removeAttribute("tabindex");
  }

  function chartLayout(width, height, maxTotal, cancellationRows) {
    const narrow = width < 620;
    const margin = {
      top: 22,
      right: narrow ? 14 : 24,
      bottom: (narrow ? 58 : 54) + cancellationRows * 28 + (cancellationRows ? 22 : 0),
      left: narrow ? 44 : 54,
    };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const yMax = Math.max(5, Math.ceil(maxTotal / 5) * 5);
    return {
      width,
      height,
      margin,
      plotWidth,
      plotHeight,
      yMax,
      x: (value) => margin.left + (value / 11.999) * plotWidth,
      y: (value) => margin.top + plotHeight - (value / yMax) * plotHeight,
    };
  }

  function drawChart(series, maxTotal) {
    hideTooltip();
    const canvas = document.getElementById("attendance-chart");
    if (!canvas || !window.CanvasRenderingContext2D) return;
    const wrap = canvas.parentElement;
    const width = Math.max(1, Math.floor(wrap.clientWidth));
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (chartState && chartState.layout.width === width && chartState.ratio === ratio) return;
    const cancelledSeries = series.filter(item => item.cancellations.length);
    const bandHeight = cancelledSeries.length * 28 + (cancelledSeries.length ? 22 : 0);
    const height = (width < 620 ? 390 : 470) + bandHeight;
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(ratio, ratio);

    const layout = chartLayout(width, height, maxTotal, cancelledSeries.length);
    const { margin, plotWidth, plotHeight, yMax } = layout;
    context.clearRect(0, 0, width, height);
    context.font = "12px system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
    context.textBaseline = "middle";

    for (let value = 0; value <= yMax; value += 5) {
      const y = layout.y(value);
      context.strokeStyle = value === 0 ? "#9ba7b7" : "#e1e6ee";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(margin.left, y);
      context.lineTo(margin.left + plotWidth, y);
      context.stroke();
      context.fillStyle = "#5d6878";
      context.textAlign = "right";
      context.fillText(String(value), margin.left - 10, y);
    }

    monthLabels.forEach((label, index) => {
      const x = layout.x(index);
      context.strokeStyle = "#edf0f5";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(x, margin.top);
      context.lineTo(x, margin.top + plotHeight);
      context.stroke();
      context.save();
      context.translate(x, margin.top + plotHeight + 16);
      context.rotate(width < 620 ? -Math.PI / 3 : 0);
      context.fillStyle = "#5d6878";
      context.textAlign = width < 620 ? "right" : "center";
      context.fillText(width < 620 ? String(index + 1) : label, 0, 0);
      context.restore();
    });

    const hitPoints = [];
    series.forEach((item) => {
      context.strokeStyle = item.color;
      context.lineWidth = item.lineWidth;
      context.lineCap = "round";
      context.lineJoin = "round";
      context.beginPath();
      item.points.forEach((point, index) => {
        const x = layout.x(point.xValue);
        const y = layout.y(point.total);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      if (item.points.length > 1) context.stroke();

      item.points.forEach((point) => {
        const x = layout.x(point.xValue);
        const y = layout.y(point.total);
        const radius = item.year === series[series.length - 1].year ? 5 : 4;
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fillStyle = item.color;
        context.fill();
        context.strokeStyle = "#fffdf8";
        context.lineWidth = 2;
        context.stroke();
        hitPoints.push({ x, y, point, radius });
      });
    });

    if (cancelledSeries.length) {
      const bandTop = height - bandHeight;
      context.fillStyle = "#5d6878";
      context.textAlign = "left";
      context.fillText("Breaks / 休み・中止", margin.left, bandTop + 2);
      cancelledSeries.forEach((item, index) => {
        const y = bandTop + 24 + index * 28;
        context.fillStyle = "#f4f6f9";
        context.fillRect(margin.left, y - 10, plotWidth, 20);
        context.textAlign = "right";
        context.fillStyle = "#5d6878";
        context.fillText(String(item.year), margin.left - 8, y);
        item.cancellations.forEach((point) => {
          const x = layout.x(point.xValue);
          context.strokeStyle = item.color;
          context.lineWidth = 2;
          if (point.noPractice) {
            context.strokeRect(x - 4, y - 4, 8, 8);
          } else {
            context.beginPath();
            context.moveTo(x - 4, y - 4);
            context.lineTo(x + 4, y + 4);
            context.moveTo(x - 4, y + 4);
            context.lineTo(x + 4, y - 4);
            context.stroke();
          }
          hitPoints.push({ x, y, point });
        });
      });
    }

    context.save();
    context.translate(14, margin.top + plotHeight / 2);
    context.rotate(-Math.PI / 2);
    context.fillStyle = "#5d6878";
    context.textAlign = "center";
    context.fillText("People / 人", 0, 0);
    context.restore();
    chartState = { canvas, hitPoints, layout, ratio, series, maxTotal };
  }

  function hideTooltip() {
    window.cancelAnimationFrame(tooltipFrame);
    tooltipFrame = 0;
    pointerPosition = null;
    if (chartState) chartState.shownPoint = null;
    const tooltip = document.getElementById("attendance-tooltip");
    if (tooltip) tooltip.hidden = true;
  }

  function attendanceTooltip(nearest) {
    // Compare the drawn circles, independently of the larger pointer target.
    const distance = hit => Math.hypot(hit.x - nearest.x, hit.y - nearest.y);
    const dots = chartState.hitPoints.filter(hit => !hit.point.cancelled && distance(hit) < nearest.radius + hit.radius);
    if (dots.length === 1) {
      const { point } = nearest;
      return `<strong>${escapeHtml(formatDate(point.date))}</strong><span>Total / 合計: ${escapeHtml(point.total)}</span><span>Attending / 参加回答者: ${escapeHtml(point.attending)} · Guests / ゲスト: ${escapeHtml(point.guests)}</span>`;
    }

    // Keep the closest dates visible on small screens, newest first for ties.
    dots.sort((a, b) => distance(a) - distance(b) || b.point.date.localeCompare(a.point.date));
    const visible = dots.slice(0, 4);
    const more = dots.length - visible.length;
    return `<strong>Attending + Guests = Total<br>参加回答者 + ゲスト = 合計</strong>`
      + visible.map(({ point }) =>
        `<span>${escapeHtml(formatDate(point.date))}&emsp;${point.attending} + ${point.guests} = ${point.total}</span>`
      ).join("")
      + (more ? `<span>${more} more in Recorded practices<br>ほか${more}件は集計済みの練習一覧へ</span>` : "");
  }

  function showNearestPoint(event) {
    if (!chartState) return;
    const tooltip = document.getElementById("attendance-tooltip");
    if (!tooltip) return;
    const rect = chartState.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    let nearest = null;
    let distanceSquared = Infinity;
    for (const candidate of chartState.hitPoints) {
      const distance = (candidate.x - x) ** 2 + (candidate.y - y) ** 2;
      // For tied dots, use the radius of the one drawn on top.
      if (distance < distanceSquared || (distance === distanceSquared && !candidate.point.cancelled)) {
        nearest = candidate;
        distanceSquared = distance;
      }
    }
    if (!nearest || distanceSquared > 22 ** 2) {
      hideTooltip();
      return;
    }
    if (chartState.shownPoint === nearest.point && !tooltip.hidden) return;
    chartState.shownPoint = nearest.point;
    const nearbyBreaks = nearest.point.cancelled
      ? chartState.hitPoints.filter(candidate => candidate.point.cancelled && candidate.y === nearest.y
        && Math.abs(candidate.x - nearest.x) < 8)
      : [];
    tooltip.innerHTML = nearest.point.cancelled
      ? nearbyBreaks.map(({ point }) => {
        const date = point.noPractice ? `${formatDate(point.date)}–${formatDate(point.weekEnd)}` : formatDate(point.date);
        return `<strong>${escapeHtml(date)} · ${point.noPractice ? "No practice / 練習なし" : "Cancelled / 休み・中止"}</strong><span>${escapeHtml(cancellationReason(point))}</span>`;
      }).join("")
      : attendanceTooltip(nearest);
    // Measure at the compact width, even when the previous detail was expanded.
    tooltip.classList.remove("is-expanded");
    tooltip.hidden = false;
    const height = tooltip.offsetHeight;
    if (height > chartState.layout.height) {
      tooltip.classList.add("is-expanded");
      return;
    }
    const halfWidth = tooltip.offsetWidth / 2;
    tooltip.style.left = `${Math.min(Math.max(nearest.x, halfWidth), chartState.layout.width - halfWidth)}px`;
    const above = nearest.y - 12 - height;
    const below = Math.min(nearest.y + 12, chartState.layout.height - height);
    tooltip.style.top = `${Math.max(0, above >= 0 ? above : below)}px`;
  }

  function queueNearestPoint(event) {
    pointerPosition = { clientX: event.clientX, clientY: event.clientY };
    if (tooltipFrame) return;
    tooltipFrame = window.requestAnimationFrame(() => {
      tooltipFrame = 0;
      const position = pointerPosition;
      pointerPosition = null;
      if (position) showNearestPoint(position);
    });
  }

  function renderHistory({ sessions, noPracticeWeeks = [] }, today) {
    const { points, cancellations, series } = collectSeries(sessions, noPracticeWeeks, today);
    renderSummary(points, series);
    renderLegend(series);
    renderTable(points);
    renderCancellations(cancellations);
    renderDownload(points);

    const empty = document.getElementById("attendance-empty");
    const figure = document.getElementById("attendance-figure");
    if (empty) empty.hidden = points.length > 0;
    if (figure) figure.hidden = series.length === 0;
    // A new day can change the series even when the canvas size is unchanged.
    chartState = null;
    if (!series.length) return;

    const maxTotal = points.reduce((max, point) => Math.max(max, point.total), 0);
    drawChart(series, maxTotal);
  }

  function render(data) {
    validateData(data);
    watchTokyoDay(({ today }) => renderHistory(data, today));
    renderUpdateInfo(data);
    const canvas = document.getElementById("attendance-chart");
    if (canvas) {
      const wrap = canvas.parentElement;
      // A swipe may start on the chart before the expanded detail comes into view.
      const deferTouch = event => event.pointerType === "touch" && wrap.querySelector(".is-expanded:not([hidden])");
      function selectPoint(event) {
        if (event.target !== canvas) {
          if (!wrap.contains(event.target)) hideTooltip();
          return;
        }
        window.cancelAnimationFrame(tooltipFrame);
        tooltipFrame = 0;
        pointerPosition = null;
        showNearestPoint(event);
      }
      document.addEventListener("pointerdown", event => {
        if (!deferTouch(event)) selectPoint(event);
      }, true);
      document.addEventListener("click", event => {
        if (deferTouch(event)) selectPoint(event);
      });
      canvas.addEventListener("pointermove", event => {
        if (!deferTouch(event)) queueNearestPoint(event);
      });
      wrap.addEventListener("pointerleave", (event) => {
        if (event.pointerType !== "touch" && !wrap.contains(event.relatedTarget)) hideTooltip();
      }, true);
      canvas.addEventListener("pointercancel", event => {
        if (!deferTouch(event)) hideTooltip();
      });
      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") hideTooltip();
      });
    }
    let resizeFrame = 0;
    window.addEventListener("resize", () => {
      window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() => {
        if (chartState) drawChart(chartState.series, chartState.maxTotal);
      });
    });
  }

  loadData()
    .then(render)
    .catch((error) => {
      console.error(error);
      const message = "Attendance data could not be loaded. / 参加者数のデータを読み込めませんでした。";
      renderLoadError(document.getElementById("attendance-empty"), message);
      const figure = document.getElementById("attendance-figure");
      if (figure) figure.hidden = true;
      for (const field of document.querySelectorAll("#recorded-session-count, #recorded-year-range")) {
        field.textContent = "Unavailable / 取得できません";
      }
      const records = document.getElementById("attendance-records-body");
      if (records) records.innerHTML = `<tr><td colspan="4">${message}</td></tr>`;
      const cancellations = document.getElementById("cancelled-records-body");
      if (cancellations) cancellations.innerHTML = `<tr><td colspan="2">Cancellation data could not be loaded. / 休み・中止日のデータを読み込めませんでした。</td></tr>`;
    });
})();
