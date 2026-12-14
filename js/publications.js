(function () {
  "use strict";

  const template = document.getElementById("paper-tools");
  if (!template) return;

  function normalize(title) {
    return title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  }

  function makeBibTeX(item, title) {
    const type = item.closest("ol").dataset.type;
    const authors = item.querySelector(".paper-authors").textContent.split(/,\s+(?:and )?/);
    const year = item.querySelector("time").textContent;
    const venue = item.querySelector(".paper-venue").textContent;
    const key = authors[0].split(" ").pop() + year + title.split(/[\s:]/)[0].replace(/\W/g, "");
    const fields = {
      title: "{" + title + "}",
      author: authors.join(" and "),
      [type === "article" ? "journal" : "booktitle"]: venue,
      year: year
    };
    for (const name of ["volume", "number", "pages", "doi"]) {
      if (item.dataset[name]) fields[name] = item.dataset[name];
    }
    const doi = item.querySelector("a.paper-doi");
    if (doi) fields.doi = doi.pathname.slice(1);
    if (item.dataset.eprint) {
      fields.archivePrefix = "arXiv";
      fields.eprint = item.dataset.eprint;
    }
    const lines = Object.entries(fields).map(([name, value]) => "  " + name + " = {" + value + "}");
    return "@" + type + "{" + key.toLowerCase() + ",\n" + lines.join(",\n") + "\n}";
  }

  function enableBibTeX(item, title, tools, index) {
    const toggle = tools.querySelector(".bib-toggle");
    const copy = tools.querySelector(".bib-copy");
    const status = tools.querySelector(".bib-status");
    const pre = document.createElement("pre");
    pre.className = "paper-bibtex";
    pre.id = "bib-" + index;
    pre.hidden = true;
    pre.textContent = makeBibTeX(item, title);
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

  const papers = [];
  document.querySelectorAll(".publications .paper-title").forEach((heading, index) => {
    const item = heading.closest("li");
    const title = heading.textContent.trim();
    const tools = template.content.firstElementChild.cloneNode(true);
    const link = tools.querySelector(".paper-citations");
    const arxivId = item.dataset.eprint;
    if (arxivId && /^\d{4}\.\d{4,5}(?:v\d+)?$/.test(arxivId)) {
      const arxivLink = document.createElement("a");
      arxivLink.className = "paper-resource";
      arxivLink.href = "https://arxiv.org/abs/" + arxivId;
      arxivLink.textContent = "arxiv";
      arxivLink.title = "View abstract on arXiv";
      arxivLink.setAttribute("aria-label", "arXiv abstract for " + title);
      tools.insertBefore(arxivLink, link);
    }
    item.querySelector("p").append(" ", tools);
    const fixedId = item.dataset.scholarId;
    const paper = { title, id: fixedId, fixedId, key: normalize(title), link };
    papers.push(paper);
    link.style.display = "none";
    enableBibTeX(item, title, tools, index);
  });

  document.addEventListener("scholar-updated", event => {
    const data = event.detail;
    if (!Array.isArray(data.articles) || !data.articles.length) return;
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
  });
})();
