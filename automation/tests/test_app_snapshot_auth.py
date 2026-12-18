import os
import unittest
from unittest.mock import patch

from automation import run_daily


class AppSnapshotAuthTests(unittest.TestCase):
    def test_snapshot_reads_send_the_automation_key(self):
        with patch.dict(os.environ, {"RATINGS_API_KEY": "synthetic-key"}), \
             patch.object(run_daily, "request_json", return_value={}) as request:
            run_daily.fetch_app_json("https://app.test/", "/api/preferences")

        request.assert_called_once_with(
            "https://app.test/api/preferences", headers={"x-api-key": "synthetic-key"}, timeout=30)

    def test_snapshot_reads_omit_the_header_without_a_key(self):
        with patch.dict(os.environ, {"RATINGS_API_KEY": ""}), \
             patch.object(run_daily, "request_json", return_value={}) as request:
            run_daily.fetch_app_json("https://app.test", "/api/ratings")

        request.assert_called_once_with("https://app.test/api/ratings", headers=None, timeout=30)


class RatingPublishTests(unittest.TestCase):
    def test_publishes_only_changed_ratings(self):
        updates = {"123": {"igdb_id": 1, "rating_count": 5}}
        with patch.object(run_daily, "request_json", return_value={}) as request:
            run_daily.publish_rating_updates("https://app.test/", "synthetic-key", updates)

        request.assert_called_once_with(
            "https://app.test/api/ratings", method="PUT", payload=updates,
            headers={"x-api-key": "synthetic-key"}, timeout=45)

    def test_skips_the_request_when_nothing_changed(self):
        with patch.object(run_daily, "request_json") as request:
            run_daily.publish_rating_updates("https://app.test", "synthetic-key", {})

        request.assert_not_called()


if __name__ == "__main__":
    unittest.main()
