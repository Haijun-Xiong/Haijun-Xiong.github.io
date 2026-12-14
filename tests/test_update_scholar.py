"""Offline tests for the Scholar snapshot updater."""

import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import call, patch
from urllib.parse import parse_qs, urlparse

from tools import update_scholar as scholar


def response(a, b, total=10, hindex=2):
    return {
        "cited_by": {"table": [{"citations": {"all": total}}, {"h_index": {"all": hindex}}]},
        "articles": [
            {"title": "A", "cited_by": {"value": a}},
            {"title": "B", "cited_by": {"value": b}},
        ],
    }


class ScholarTests(unittest.TestCase):
    def test_pagination_and_unknown_counts(self):
        page = response(0, "1,234")
        page["serpapi_pagination"] = {"next": "https://example.com/next"}
        with patch.object(scholar, "fetch", return_value={"articles": [{"title": "C"}]}) as fetch:
            articles = scholar.collect_articles(page, "test")
        fetch.assert_called_once_with("test", start=2, fresh=False)
        self.assertEqual([item["citations"] for item in articles], [0, 1234, None])

    def test_merged_cites_ids_are_exact_strings(self):
        ids = "11857341765727177149,16204114791750186183"
        link = "https://scholar.google.com/scholar?hl=en&cites=" + ids.replace(",", "%2C")
        for source in ({"cites_id": ids}, {"link": link}):
            with self.subTest(source=source):
                item = scholar.parse_article({"title": "A", "cited_by": {"value": 2, **source}})
                self.assertEqual(item["cites_id"], ids)

    def test_invalid_or_duplicate_articles_are_rejected(self):
        row = {"title": "A", "citation_id": scholar.AUTHOR_ID + ":abc", "cited_by": {"value": 1}}
        for rows in ([], [{"title": "A"}], [row, row], response(10, -1)["articles"]):
            with self.subTest(rows=rows), self.assertRaises(RuntimeError):
                scholar.collect_articles({"articles": rows}, "test")

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "scholar.json"
        for context in (
            patch.object(scholar, "OUTPUT", self.path),
            patch.dict("os.environ", {"SERPAPI_KEY": "test"}),
            patch("sys.stdout", new_callable=io.StringIO),
            patch("sys.stderr", new_callable=io.StringIO),
        ):
            context.start()
            self.addCleanup(context.stop)

    def test_previous_is_only_the_last_successful_pair_of_totals(self):
        with patch.object(scholar, "fetch", side_effect=[
            response(7, 3), response(8, 4, 12, 3),
            response(7, 2, 9, 2), response(8, 4, 12, 3),  # unconfirmed decrease
            response(9, 4, 13, 3),
        ]):
            self.assertEqual(scholar.main(), 0)
            self.assertEqual(scholar.load_existing()["previous"], {"citations": 10, "hindex": 2})
            self.assertEqual(scholar.main(), 0)
            increased = scholar.load_existing()
            self.assertEqual(increased["previous"], {"citations": 10, "hindex": 2})
            self.assertEqual(scholar.main(), 1)
            self.assertEqual(scholar.load_existing(), increased)
            self.assertEqual(scholar.main(), 0)
            self.assertEqual(scholar.load_existing()["previous"], {"citations": 12, "hindex": 3})

    def test_decrease_requires_fresh_reading_and_becomes_next_baseline(self):
        for total, hindex in [(138, 6), (139, 5)]:
            with self.subTest(total=total, hindex=hindex):
                scholar.save({"citations": 139, "hindex": 6})
                first = response(120, total - 120, total, hindex)
                confirmed = response(119, total - 119, total, hindex)
                with patch.object(scholar, "fetch", side_effect=[first, confirmed]) as fetch:
                    self.assertEqual(scholar.main(), 0)
                    self.assertEqual(fetch.call_args_list, [call("test"), call("test", fresh=True)])
                data = scholar.load_existing()
                self.assertEqual(data["previous"], {"citations": 139, "hindex": 6})
                self.assertEqual(data["articles"][0]["citations"], 119)
                with patch.object(scholar, "fetch", return_value=response(120, 20, 140, 6)):
                    self.assertEqual(scholar.main(), 0)
                self.assertEqual(scholar.load_existing()["previous"], {"citations": total, "hindex": hindex})

    def test_verification_bypasses_cache_and_preserves_data_on_error(self):
        with patch.object(scholar.urllib.request, "urlopen") as get:
            get.return_value.__enter__.return_value.read.return_value = b"{}"
            scholar.fetch("test", fresh=True)
            query = parse_qs(urlparse(get.call_args.args[0].full_url).query)
            self.assertEqual(query["no_cache"], ["true"])
        scholar.save({"citations": 10, "hindex": 2})
        original = self.path.read_bytes()
        with patch.object(scholar, "fetch", side_effect=[response(7, 2, 9), RuntimeError("offline")]):
            self.assertEqual(scholar.main(), 1)
        self.assertEqual(self.path.read_bytes(), original)

    def test_flat_week_stops_growth_once_without_changing_the_date(self):
        with patch.object(scholar, "fetch", return_value=response(7, 3)):
            self.assertEqual(scholar.main(), 0)
            old = scholar.load_existing()
            old["updated"] = "2026-12-07"
            old["previous"] = {"citations": 8, "hindex": 2}
            scholar.save(old)
            self.assertEqual(scholar.main(), 0)
            current = scholar.load_existing()
            self.assertEqual(current["previous"], {"citations": 10, "hindex": 2})
            self.assertEqual(current["updated"], old["updated"])
            with patch.object(scholar, "save") as save:
                self.assertEqual(scholar.main(), 0)
                save.assert_not_called()

    def test_only_article_counts_change(self):
        first, second = response(7, 3), response(6, 4)
        with patch.object(scholar, "fetch", side_effect=[first, second]):
            self.assertEqual(scholar.main(), 0)
            self.assertEqual(scholar.main(), 0)
        snapshot = scholar.load_existing()
        self.assertEqual(snapshot["previous"], {"citations": 10, "hindex": 2})
        self.assertEqual(snapshot["articles"], [{"title": "A", "citations": 6}, {"title": "B", "citations": 4}])
        second["articles"].reverse()
        with patch.object(scholar, "fetch", return_value=second), patch.object(scholar, "save") as save:
            self.assertEqual(scholar.main(), 0)
            save.assert_not_called()

    def test_blank_is_zero_only_when_all_citations_are_accounted_for(self):
        for known, expected in [(9, None), (10, 0)]:
            with self.subTest(known=known), patch.object(scholar, "fetch", return_value=response(known, None)):
                self.assertEqual(scholar.main(), 0)
                self.assertEqual(scholar.load_existing()["articles"][1]["citations"], expected)

    def test_missing_row_or_count_is_retained_until_recovery(self):
        partial = response(8, 3, 11)
        partial["articles"].pop()
        with patch.object(scholar, "fetch", side_effect=[
            response(7, 3), partial, response(9, None, 12), response(9, 4, 13),
        ]):
            self.assertEqual(scholar.main(), 0)
            original = scholar.load_existing()
            original["updated"] = "2026-12-07"
            scholar.save(original)
            for total in (11, 12):
                self.assertEqual(scholar.main(), 0)
                current = scholar.load_existing()
                self.assertEqual(current["citations"], total)
                self.assertEqual(current["articles"], [
                    {"title": "A", "citations": total - 3},
                    {"title": "B", "citations": 3, "last_known": "2026-12-07"},
                ])
            self.assertEqual(scholar.main(), 0)
            self.assertEqual(scholar.load_existing()["articles"][1], {"title": "B", "citations": 4})

    def test_learn_ids_once_and_keep_original_title_through_renames(self):
        identity = scholar.AUTHOR_ID + ":paperA"
        first = response(7, 3)
        second = response(8, 3, 11)
        second["articles"][0].update(title="Ａ!", citation_id=identity)
        third = response(9, 3, 12)
        third["articles"][0].update(title="New Title", citation_id=identity)
        fourth = response(10, 3, 13)
        fourth["articles"][0].update(title="Final Title", citation_id=identity)
        with patch.object(scholar, "fetch", side_effect=[first, second, third, fourth]):
            for _ in range(4):
                self.assertEqual(scholar.main(), 0)
            articles = scholar.load_existing()["articles"]
            self.assertEqual(len(articles), 2)
            self.assertEqual(articles[1], {
                "title": "Final Title", "site_title": "Ａ!", "citation_id": identity, "citations": 10,
            })

    def test_id_wins_over_title_and_ambiguous_response_does_not_overwrite(self):
        old = {"articles": [{"title": "A", "citations": 7, "citation_id": "id1"}]}
        articles = [{"title": "A", "citations": 1, "citation_id": "id2"},
                    {"title": "New title", "citations": 8, "citation_id": "id1"}]
        result = scholar.reconcile_articles(articles, old)
        self.assertEqual(result[1]["site_title"], "A")
        self.assertEqual(result[1]["citations"], 8)
        with self.assertRaises(RuntimeError):
            scholar.reconcile_articles([{"title": "A", "citations": 2}, {"title": "A!", "citations": 9}], old)

    def test_failed_second_page_preserves_snapshot(self):
        incomplete = response(6, 4)
        incomplete["serpapi_pagination"] = {"next": "https://example.com/next"}
        with patch.object(scholar, "fetch", side_effect=[response(7, 3), incomplete, RuntimeError("timeout")]):
            self.assertEqual(scholar.main(), 0)
            original = self.path.read_bytes()
            self.assertEqual(scholar.main(), 1)
            self.assertEqual(self.path.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
