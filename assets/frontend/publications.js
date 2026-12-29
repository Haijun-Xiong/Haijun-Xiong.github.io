(function () {
  "use strict";

  const template = document.getElementById("paper-tools");
  if (!template) return;
  const arxivBase = "https://arxiv.org/abs/";

  function normalize(title) {
    return title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  }

  function makeBibTeX(paper, defaultType) {
    const { title, authors, doi, arxiv, bibtex = {} } = paper;
    // Keep the arXiv button independent of the version used for citations.
    const preprint = bibtex.source === "arxiv" && arxiv && !doi;
    const type = preprint ? "misc" : (bibtex.type || defaultType);
    const year = preprint ? bibtex.year : paper.year;
    const key = (preprint && bibtex.key) ||
      authors[0].split(" ").pop() + year + title.split(/[\s:]/)[0].replace(/\W/g, "");
    const fields = {
      // The inner braces protect title capitalization in BibTeX styles.
      title: "{" + title + "}",
      author: authors.join(" and ")
    };
    if (preprint) {
      fields.year = year;
      fields.eprint = arxiv;
      fields.archivePrefix = "arXiv";
      if (bibtex.primaryClass) fields.primaryClass = bibtex.primaryClass;
      fields.url = arxivBase + arxiv;
    } else {
      fields[type === "article" ? "journal" : "booktitle"] = bibtex.venue || paper.venue;
      fields.year = year;
      for (const name of ["volume", "number", "pages"]) {
        if (paper[name]) fields[name] = paper[name];
      }
      if (doi) fields.doi = doi;
    }
    const lines = Object.entries(fields).map(([name, value]) => "  " + name + " = {" + value + "}");
    return "@" + type + "{" + key.toLowerCase() + ",\n" + lines.join(",\n") + "\n}";
  }

  function enableBibTeX(item, title, tools, index, bibtex) {
    const toggle = tools.querySelector(".bib-toggle");
    const copy = tools.querySelector(".bib-copy");
    const status = tools.querySelector(".bib-status");
    const pre = document.createElement("pre");
    pre.className = "paper-bibtex";
    pre.id = "bib-" + index;
    pre.hidden = true;
    pre.textContent = bibtex;
    item.append(pre);
    toggle.setAttribute("aria-controls", pre.id);
    toggle.setAttribute("aria-label", "BibTeX for " + title);
    copy.setAttribute("aria-label", "Copy BibTeX for " + title);
    function expand(open) {
      pre.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
    }
    toggle.addEventListener("click", () => expand(pre.hidden));
    let timer;
    copy.addEventListener("click", async () => {
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(pre.textContent);
        status.textContent = "Copied";
      } catch {
        expand(true);
        window.getSelection().selectAllChildren(pre);
        status.textContent = "Select and copy below";
      }
      timer = setTimeout(() => { status.textContent = ""; }, 2200);
    });
  }

  function showCount(paper, article) {
    const count = article?.citations;
    // Incomplete results must not erase a known count or unhide a zero.
    if (!Number.isSafeInteger(count) || count < 0) return;
    const label = count.toLocaleString("en-US");
    const cites = article.cites_id;
    const direct = typeof cites === "string" && /^\d+(,\d+)*$/.test(cites);
    const link = paper.link;
    link.style.display = count === 0 ? "none" : "";
    link.querySelector(".paper-count").textContent = label;
    link.href = "https://scholar.google.com/scholar?hl=en&" + (direct
      ? "cites=" + encodeURIComponent(cites)
      : "q=" + encodeURIComponent('"' + paper.title + '"'));
    link.title = direct ? "View citing articles on Google Scholar" : "Find this paper on Google Scholar";
    if (article.last_known) link.title += " · Last confirmed " + article.last_known;
    link.setAttribute("aria-label", "Cited by " + label + ". " + link.title + ". " + paper.title);
  }

  function matchArticle(paper, articles) {
    if (paper.id) {
      const byId = articles.filter(row => row.citation_id === paper.id);
      if (byId.length) return byId.length === 1 ? byId[0] : null;
    }
    const candidates = articles.filter(row => !paper.fixedId || !row.citation_id);
    const aliases = candidates.filter(row =>
      typeof row.site_title === "string" && normalize(row.site_title) === paper.key);
    if (aliases.length) return aliases.length === 1 ? aliases[0] : null;
    const matches = candidates.filter(row => normalize(row.title) === paper.key);
    return matches.length === 1 ? matches[0] : null;
  }

  function element(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function externalLink(url, text, className) {
    const link = element("a", text, className);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }

  function renderPaper(paper, list, entries) {
    const type = list.dataset.type;
    const { title, authors, venue, abbr, year, doi, arxiv, note, scholarId } = paper;
    const item = element("li");
    const line = element("p");
    const byline = element("span", "", "paper-authors");
    authors.forEach((name, i) => {
      if (i > 0) {
        const last = i === authors.length - 1;
        if (authors.length > 2 || !last) byline.append(",");
        byline.append(last ? " and " : " ");
      }
      byline.append(name === "Haijun Xiong" ? element("strong", name) : name);
    });

    const doiUrl = doi && "https://doi.org/" + doi;
    const arxivUrl = arxiv && /^\d{4}\.\d{4,5}(?:v\d+)?$/.test(arxiv) ? arxivBase + arxiv : null;
    const titleUrl = paper.url || doiUrl || arxivUrl;
    const journal = type === "article";
    const heading = !(journal && doi) && /^https?:\/\//i.test(titleUrl)
      ? externalLink(titleUrl, title, "paper-title")
      : element("span", title, "paper-title");
    line.append(byline, ". “", heading, "”. ", element("span", venue, "paper-venue"),
      " (", element("abbr", abbr), ") ", element("time", year));
    if (note) line.append(" (", element("strong", note), ")");
    line.append(".");
    if (journal && doi) line.append(" ", externalLink(doiUrl, "DOI:\u00a0" + doi, "paper-doi"));

    const tools = template.content.firstElementChild.cloneNode(true);
    const link = tools.querySelector(".paper-citations");
    link.style.display = "none";
    if (arxivUrl) {
      const resource = externalLink(arxivUrl, "arxiv", "paper-resource");
      resource.title = "View abstract on arXiv";
      resource.setAttribute("aria-label", "arXiv abstract for " + title);
      tools.prepend(resource);
    }
    line.append(" ", tools);
    // Join adjacent text nodes so the browser can kern and wrap whole author names.
    line.normalize();
    item.append(line);
    enableBibTeX(item, title, tools, list.id + "-" + entries.length, makeBibTeX(paper, type));
    entries.push({ title, id: scholarId, fixedId: scholarId, key: normalize(title), link });
    return item;
  }

  // Either list can arrive before or after the latest Scholar snapshot.
  const papers = [];
  let snapshot;
  function updateCounts(data) {
    if (!data || !papers.length) return;
    const articles = data.articles.filter(row => row && typeof row.title === "string");
    for (const paper of papers) {
      const row = matchArticle(paper, articles);
      if (row?.citation_id) paper.id = row.citation_id;
      showCount(paper, row);
    }
    const date = new Date(data.updated + "T00:00:00Z");
    const source = document.getElementById("paper-citations-source");
    source.textContent = "Google Scholar";
    if (Number.isFinite(date.getTime())) {
      source.textContent += " · " + date.toLocaleDateString("en-US", {
        month: "short", day: "numeric", year: "numeric", timeZone: "UTC"
      });
    }
  }

  document.addEventListener("scholar-updated", event => {
    const data = event.detail;
    if (!Array.isArray(data?.articles) || !data.articles.length) return;
    snapshot = data;
    updateCounts(snapshot);
  });

  const pending = new Map([
    ["journals.json", document.getElementById("journals")],
    ["conferences.json", document.getElementById("conferences")]
  ]);
  const local = document.getElementById("publications-local");
  const fallback = document.getElementById("publications-fallback");

  function renderList(filename, rows) {
    const list = pending.get(filename);
    if (!list) return;
    if (!Array.isArray(rows)) throw new Error("Invalid publication list: " + filename);
    const entries = [];
    list.replaceChildren(...rows.map(row => renderPaper(row, list, entries)));
    list.parentElement.hidden = rows.length === 0;
    papers.push(...entries);
    pending.delete(filename);
    fallback.hidden = pending.size === 0 && papers.length > 0;
    updateCounts(snapshot);
  }

  // Browsers may block file:// reads. Accept either file or both in any order.
  function showLocalPrompt() {
    local.hidden = pending.size === 0;
    if (local.hidden) return;
    local.querySelector("[role=status]").textContent =
      "Choose " + [...pending.keys()].join(" and ") + " from the data folder.";
  }

  const input = local.querySelector("input");
  local.querySelector("button").addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const files = Array.from(input.files);
    input.value = "";
    for (const file of files) {
      if (!pending.has(file.name)) continue;
      try {
        renderList(file.name, JSON.parse(await file.text()));
      } catch (error) {
        console.warn("Could not read " + file.name, error);
      }
    }
    showLocalPrompt();
  });

  async function loadList(filename) {
    try {
      const response = await fetch("./data/" + filename, { cache: "no-cache" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      renderList(filename, await response.json());
    } catch (error) {
      if (location.protocol !== "file:") console.warn("Could not load " + filename, error);
    }
  }

  Promise.all([...pending.keys()].map(loadList)).then(() => {
    if (location.protocol === "file:" && pending.size) showLocalPrompt();
  });
})();
