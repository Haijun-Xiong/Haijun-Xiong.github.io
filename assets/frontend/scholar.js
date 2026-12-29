(function () {
  "use strict";

  var citations = document.getElementById("gs-citations");
  var hindex = document.getElementById("gs-hindex");
  var yearChart = document.getElementById("gs-year-chart");
  var footerYear = document.getElementById("footer-year");

  function animateNumber(element, previous, target) {
    var duration = 900;
    var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var startTime;

    if (!element || !Number.isFinite(target)) {
      return;
    }

    if (reducedMotion || !Number.isSafeInteger(previous) || previous < 0 || previous >= target) {
      element.textContent = target.toLocaleString("en-US");
      return;
    }

    element.textContent = previous.toLocaleString("en-US");

    function step(timestamp) {
      var progress;
      var eased;
      var value;

      if (startTime === undefined) {
        startTime = timestamp;
      }

      progress = Math.min((timestamp - startTime) / duration, 1);
      eased = progress * progress * (3 - 2 * progress);
      value = Math.round(previous + (target - previous) * eased);
      element.textContent = value.toLocaleString("en-US");

      if (progress < 1) {
        window.requestAnimationFrame(step);
      }
    }

    window.requestAnimationFrame(step);
  }

  function renderYearChart(yearsByCount) {
    var years;
    var maxCitations;
    var svg;
    var svgNamespace = "http://www.w3.org/2000/svg";
    var chartHeight = 37;
    var barStep = 9;
    var barWidth = 7;

    if (!yearChart || !yearsByCount || typeof yearsByCount !== "object") {
      return;
    }

    years = Object.keys(yearsByCount)
      .filter(function (year) {
        return /^\d{4}$/.test(year) && Number.isFinite(Number(yearsByCount[year]));
      })
      .sort();

    if (!years.length) {
      return;
    }

    maxCitations = Math.max.apply(null, years.map(function (year) {
      return Number(yearsByCount[year]);
    }));

    if (maxCitations <= 0) {
      return;
    }

    svg = document.createElementNS(svgNamespace, "svg");
    svg.setAttribute("class", "gs-year-graph");
    svg.setAttribute("width", String(years.length * barStep - (barStep - barWidth)));
    svg.setAttribute("height", String(chartHeight));
    svg.setAttribute("viewBox", "0 0 " + (years.length * barStep - (barStep - barWidth)) + " " + chartHeight);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Citations per year");

    years.forEach(function (year, index) {
      var count = Number(yearsByCount[year]);
      var height = Math.max(2, Math.round(count / maxCitations * chartHeight));
      var bar = document.createElementNS(svgNamespace, "rect");
      var title = document.createElementNS(svgNamespace, "title");

      bar.setAttribute("x", String(index * barStep));
      bar.setAttribute("y", String(chartHeight - height));
      bar.setAttribute("width", String(barWidth));
      bar.setAttribute("height", String(height));
      bar.setAttribute("rx", "2");
      bar.style.setProperty("--bar-index", String(index));
      bar.style.setProperty("--bar-delay", (0.42 + index * 0.08).toFixed(2) + "s");
      title.textContent = year + ": " + count.toLocaleString("en-US") + " citations";
      bar.appendChild(title);
      svg.appendChild(bar);
    });

    yearChart.replaceChildren(svg);
    yearChart.title = years.map(function (year) {
      return year + ": " + Number(yearsByCount[year]).toLocaleString("en-US");
    }).join(" · ");
  }

  if (footerYear) {
    footerYear.textContent = String(new Date().getFullYear());
  }

  if (!citations || !hindex) {
    return;
  }

  function displayDetails(data, prior) {
    citations.parentElement.hidden = false;
    hindex.parentElement.hidden = false;
    document.dispatchEvent(new CustomEvent("scholar-updated", { detail: data }));
    if (JSON.stringify(data.years) !== JSON.stringify(prior?.years)) {
      renderYearChart(data.years);
    }
  }

  function displaySnapshot(data, visible, entering = true) {
    if (data !== visible) displayDetails(data, visible);
    // Animate only the chosen snapshot. Never rewind an already visible value
    // when a newer revision arrives after the initial fade-in.
    for (const [key, element] of [["citations", citations], ["hindex", hindex]]) {
      const previous = data.previous?.[key];
      const start = entering || previous >= visible[key] ? previous : null;
      animateNumber(element, start, data[key]);
    }
  }

  function validateSnapshot(snapshot) {
    if (!snapshot || !Number.isSafeInteger(snapshot.citations) ||
        !Number.isSafeInteger(snapshot.hindex) || snapshot.hindex < 0 ||
        snapshot.hindex > snapshot.citations || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.updated)) {
      return null;
    }
    return snapshot;
  }

  async function readSnapshot(url, signal) {
    const response = await fetch(url, { cache: "no-store", credentials: "omit", signal });
    return response.ok ? validateSnapshot(await response.json()) : null;
  }

  const status = document.getElementById("gs-status");

  function chooseLocalSnapshot() {
    // Browsers can block file:// pages from reading a neighboring JSON file.
    // Let the user select the same local file without sending it anywhere.
    const button = document.getElementById("gs-load");
    const input = document.getElementById("gs-file");
    button.hidden = false;
    button.addEventListener("click", () => input.click());
    input.addEventListener("change", async () => {
      const file = input.files[0];
      if (!file) return;
      input.value = "";
      let data;
      try {
        data = validateSnapshot(JSON.parse(await file.text()));
      } catch {
        data = null;
      }
      if (!data || !Array.isArray(data.articles)) {
        status.textContent = "Could not load statistics. Choose data/scholar.json.";
        return;
      }
      status.textContent = "";
      button.hidden = true;
      displaySnapshot(data);
    });
  }

  async function refresh() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const started = Date.now();
    let visible;
    // On Pages, show the first valid copy while checking the other revision.
    function preview(data) {
      if (data && !visible) {
        visible = data;
        citations.textContent = data.citations.toLocaleString("en-US");
        hindex.textContent = data.hindex.toLocaleString("en-US");
        displayDetails(data);
      }
      return data;
    }

    try {
      const read = url => readSnapshot(url, controller.signal).catch(() => null);
      const path = "data/scholar.json";
      const local = read("./" + path);
      if (location.hostname !== "haijun-xiong.github.io") {
        const data = await local;
        if (data) displaySnapshot(data);
        else if (location.protocol === "file:") chooseLocalSnapshot();
        else status.textContent = "Citation data unavailable.";
        return;
      }

      // A weekly bot commit may be ahead of the published copy of this file.
      const url = "https://raw.githubusercontent.com/Haijun-Xiong/Haijun-Xiong.github.io/main/" + path;
      const [published, latest] = await Promise.all([
        local.then(preview),
        read(url).then(data => Array.isArray(data?.articles) && data.articles.length ? data : null).then(preview)
      ]);
      const data = latest && (!published || latest.updated >= published.updated) ? latest : published;
      if (data) displaySnapshot(data, visible, Date.now() - started < 180);
      else status.textContent = "Citation data unavailable.";
    } finally {
      clearTimeout(timeout);
    }
  }

  refresh();
})();
