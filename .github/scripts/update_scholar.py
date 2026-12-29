#!/usr/bin/env python3
"""Update data/scholar.json through the SerpAPI Scholar Author API."""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path


AUTHOR_ID = "GDTyz2kAAAAJ"
API_URL = "https://serpapi.com/search.json"
OUTPUT = Path(__file__).resolve().parents[2] / "data" / "scholar.json"
PROFILE_URL = f"https://scholar.google.com/citations?hl=en&user={AUTHOR_ID}"
BEIJING_TIME = dt.timezone(dt.timedelta(hours=8))


def number(value, field: str) -> int:
    """Convert a SerpAPI numeric value to a non-negative integer."""

    if isinstance(value, dict):
        value = value.get("all")
    if value is None or isinstance(value, bool):
        raise RuntimeError(f"invalid {field}")

    try:
        result = int(str(value).replace(",", "").strip())
    except ValueError as error:
        raise RuntimeError(f"invalid {field}") from error
    if result < 0:
        raise RuntimeError(f"invalid {field}")
    return result


def fetch(api_key: str, start: int = 0, *, fresh: bool = False) -> dict:
    params = urllib.parse.urlencode(
        {
            "engine": "google_scholar_author",
            "author_id": AUTHOR_ID,
            "num": 100,
            "start": start,
            "hl": "en",
            "no_cache": "true" if fresh else "false",
            "api_key": api_key,
        }
    )
    request = urllib.request.Request(
        f"{API_URL}?{params}",
        headers={"User-Agent": "ScholarStatsUpdater/1.0"},
    )

    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"SerpAPI returned HTTP {error.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        # Do not print the exception: it may contain the URL and API key.
        raise RuntimeError(
            f"SerpAPI request failed ({error.__class__.__name__})"
        ) from None

    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RuntimeError("SerpAPI returned invalid JSON") from error
    if not isinstance(data, dict):
        raise RuntimeError("SerpAPI returned invalid data")
    if data.get("error"):
        raise RuntimeError("SerpAPI returned an API error")
    return data


def parse_article(row: dict) -> dict:
    """Keep only public fields used for matching and linking a publication."""
    title = row.get("title") if isinstance(row, dict) else None
    if not isinstance(title, str) or not title.strip():
        raise RuntimeError("invalid article title")
    cited = row.get("cited_by")
    if cited is None:
        cited = {}
    if not isinstance(cited, dict):
        raise RuntimeError("invalid article citation data")
    value = cited.get("value")
    article = {
        "title": title.strip(),
        "citations": None if value in (None, "") else number(value, "article citations"),
    }
    citation_id = row.get("citation_id")
    if isinstance(citation_id, str) and re.fullmatch(rf"{AUTHOR_ID}:[\w-]+", citation_id):
        article["citation_id"] = citation_id

    # Merged editions can have several IDs, each larger than a JS safe integer.
    cites = cited.get("cites_id")
    if not cites and isinstance(cited.get("link"), str):
        query = urllib.parse.parse_qs(cited["link"].partition("?")[2])
        cites = query.get("cites", [""])[0]
    if cites and re.fullmatch(r"[0-9]+(?:,[0-9]+)*", str(cites)):
        article["cites_id"] = str(cites)
    return article


def collect_articles(page: dict, api_key: str, *, fresh: bool = False) -> list[dict]:
    articles = []
    seen = set()
    while True:
        rows = page.get("articles")
        if not isinstance(rows, list) or not rows:
            raise RuntimeError("article list is missing or empty")
        for row in rows:
            article = parse_article(row)
            identity = article.get("citation_id")
            if identity and identity in seen:
                raise RuntimeError("duplicate article in Scholar results")
            if identity:
                seen.add(identity)
            articles.append(article)
        pagination = page.get("serpapi_pagination") or {}
        if not isinstance(pagination, dict):
            raise RuntimeError("invalid article pagination")
        if not pagination.get("next"):
            break
        if len(articles) >= 1000:
            raise RuntimeError("unexpected number of Scholar results")
        page = fetch(api_key, start=len(articles), fresh=fresh)
    if not any(item["citations"] is not None for item in articles):
        raise RuntimeError("all article citation counts are missing")
    return articles


def title_key(title: str) -> str:
    # Keep this equivalent to normalize() in assets/frontend/publications.js.
    name = unicodedata.normalize("NFKC", title).lower()
    return "".join(char for char in name if char.isalnum())


def reconcile_articles(articles: list[dict], old: dict) -> list[dict]:
    """Keep the site's title and last trusted counts across Scholar changes."""
    previous = old.get("articles", [])
    if not isinstance(previous, list) or any(
        not isinstance(row, dict) or not isinstance(row.get("title"), str)
        for row in previous
    ):
        raise RuntimeError("invalid previous article list")

    by_id = {row["citation_id"]: row for row in articles if row.get("citation_id")}
    by_title = {title_key(row["title"]): row for row in articles}
    previous_titles = Counter(title_key(row["title"]) for row in previous)
    current_titles = Counter(title_key(row["title"]) for row in articles)
    previous_ids = {row["citation_id"] for row in previous if row.get("citation_id")}
    if any(current_titles[title_key(row["title"])] > 1 and not row.get("citation_id")
           for row in articles):
        raise RuntimeError("ambiguous article titles without Scholar IDs")

    retained = 0
    for before in previous:
        identity = before.get("citation_id")
        row = by_id.get(identity)
        key = title_key(before["title"])
        if row is None and key and previous_titles[key] == current_titles[key] == 1:
            candidate = by_title[key]
            # Never claim another work's ID through a title match.
            if candidate.get("citation_id") not in previous_ids:
                row = candidate

        if row is None:
            row = before.copy()
            articles.append(row)
        else:
            original = before.get("site_title", before["title"])
            if title_key(row["title"]) != title_key(original):
                row["site_title"] = original
            if identity and not row.get("citation_id"):
                row["citation_id"] = identity
            if before.get("cites_id") and not row.get("cites_id") and identity == row.get("citation_id"):
                row["cites_id"] = before["cites_id"]
            if row["citations"] is not None:
                continue
            row["citations"] = before.get("citations")

        if row.get("citations") is not None:
            row["last_known"] = before.get("last_known", old.get("updated"))
            retained += 1

    if retained:
        print(
            f"Warning: retained {retained} previous article counts due to missing or ambiguous results.",
            file=sys.stderr,
        )
    # A new ranking alone should not cause a commit.
    return sorted(articles, key=lambda item: (item["title"], item.get("citation_id", "")))


def parse(data: dict) -> tuple[int, int, dict[str, int]]:
    cited_by = data.get("cited_by")
    if not isinstance(cited_by, dict):
        raise RuntimeError("cited_by data is missing")

    citations = None
    hindex = None
    table = cited_by.get("table", [])
    if not isinstance(table, list):
        raise RuntimeError("citation table is invalid")

    for row in table:
        if not isinstance(row, dict):
            continue
        if "citations" in row:
            citations = number(row["citations"], "citations")
        elif "h_index" in row:
            hindex = number(row["h_index"], "h-index")

    if citations is None or hindex is None:
        raise RuntimeError("citation statistics are missing")
    if hindex > citations:
        raise RuntimeError("h-index is greater than total citations")

    graph = cited_by.get("graph", [])
    if not isinstance(graph, list):
        raise RuntimeError("citation graph is invalid")

    years = {}
    for row in graph:
        if not isinstance(row, dict):
            raise RuntimeError("citation graph entry is invalid")
        year = number(row.get("year"), "citation year")
        count = number(row.get("citations"), "yearly citations")
        if not 1900 <= year <= 3000:
            raise RuntimeError("citation year is invalid")
        years[str(year)] = count

    return citations, hindex, dict(sorted(years.items()))


def load_existing() -> dict:
    try:
        data = json.loads(OUTPUT.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except json.JSONDecodeError as error:
        raise RuntimeError("existing scholar.json is invalid") from error
    except OSError as error:
        raise RuntimeError("cannot read existing scholar.json") from error

    if not isinstance(data, dict):
        raise RuntimeError("existing scholar.json is invalid")
    return data


def save(data: dict) -> None:
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    temporary = OUTPUT.with_suffix(".json.tmp")
    try:
        temporary.write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        os.replace(temporary, OUTPUT)
    finally:
        temporary.unlink(missing_ok=True)


def main() -> int:
    api_key = os.environ.get("SERPAPI_KEY", "").strip()
    if not api_key:
        print("Error: SERPAPI_KEY is not set", file=sys.stderr)
        return 1

    try:
        old = load_existing()
        response = fetch(api_key)
        citations, hindex, years = parse(response)
        old_citations = number(old.get("citations", citations), "existing citations")
        old_hindex = number(old.get("hindex", hindex), "existing h-index")
        previous = {"citations": old_citations, "hindex": old_hindex}

        checking_drop = citations < old_citations or hindex < old_hindex
        if checking_drop:
            # A real correction is possible. Require an independent, uncached reading.
            print("Scholar totals decreased. Checking again without the API cache.")
            response = fetch(api_key, fresh=True)
            verified_citations, verified_hindex, years = parse(response)
            if (verified_citations, verified_hindex) != (citations, hindex):
                raise RuntimeError("second reading did not confirm the decrease")

        articles = collect_articles(response, api_key, fresh=checking_drop)
        if any((row["citations"] or 0) > citations for row in articles):
            raise RuntimeError("article citations exceed the profile total")
        # Scholar can leave uncited rows blank. Only infer zero when the
        # explicit counts already account for the entire profile total.
        if sum(item["citations"] or 0 for item in articles) == citations:
            for item in articles:
                if item["citations"] is None:
                    item["citations"] = 0

        # Retained values must never enter the zero inference or the profile totals.
        articles = reconcile_articles(articles, old)

        if not years:
            old_years = old.get("years", {})
            if not isinstance(old_years, dict):
                raise RuntimeError("existing citation graph is invalid")
            years = old_years

        unchanged = (
            citations == old.get("citations")
            and hindex == old.get("hindex")
            and years == old.get("years", {})
            and articles == old.get("articles")
            and PROFILE_URL == old.get("profile")
        )
        if unchanged:
            # A successful flat week ends the last animation without changing
            # the date of the last actual statistics update.
            if old.get("previous") != previous:
                save({**old, "previous": previous})
            print(f"No change: citations={citations}, h-index={hindex}")
            return 0

        data = {
            "citations": citations,
            "hindex": hindex,
            "previous": previous,
            "updated": dt.datetime.now(BEIJING_TIME).date().isoformat(),
            "profile": PROFILE_URL,
            "years": years,
            "articles": articles,
        }
        save(data)
        print(f"Updated: citations={citations}, h-index={hindex}, articles={len(articles)}")
        return 0
    except (OSError, RuntimeError) as error:
        print(f"Error: {error}; existing data was left unchanged", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
