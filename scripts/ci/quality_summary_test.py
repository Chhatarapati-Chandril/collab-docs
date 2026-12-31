"""Fail-closed dashboard fixtures; never counted as product tests."""
import contextlib
import copy
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("quality_summary", Path(__file__).with_name("quality-summary.py"))
dashboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dashboard)


class QualitySummaryTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.folder = Path(self.directory.name)
        self.baseline = dashboard.verify.read_json(dashboard.verify.BASELINE)
        expected = dashboard.expected_suites(self.baseline)
        self.envelopes = {
            stage: {"stage": stage, "commit": "a" * 40, "run_id": "123",
                    "suites": {suite: {key: copy.deepcopy(value) for key, value in expected[suite].items()
                                       if key in {"tests", "coverage"}} for suite in suites},
                    "build_manifest_sha256": "b" * 64 if stage in dashboard.BUILD_STAGES else None}
            for stage, suites in dashboard.STAGES.items()
        }

    def write(self):
        for stage, report in self.envelopes.items():
            directory = self.folder / stage
            directory.mkdir(exist_ok=True)
            (directory / "summary.json").write_text(json.dumps(report))

    def report(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return dashboard.consolidate(self.folder, "a" * 40, "123", self.baseline)

    def test_every_suite_count_floor_and_build_receipt_rendered(self):
        self.write()
        report = self.report()
        expected = dashboard.expected_suites(self.baseline)
        total = sum(len(suite["tests"]) for suite in expected.values())
        self.assertIn(f"**{total}** | **{total}** | **0**", report)
        for name, suite in expected.items():
            self.assertIn(dashboard.LABELS[name], report)
            for metric in suite.get("coverage", {}).get("metrics", {}).values():
                self.assertIn(dashboard.display_metric(metric), report)
                self.assertIn(dashboard.display_floor(metric), report)
        self.assertIn("b" * 64, report)
        self.assertIn("coverage/lcov-report/index.html", report)
        self.assertIn("integration.lcov", report)
        self.assertIn("browser-e2e-report", report)
        self.assertEqual(dashboard.display_floor({"covered": 687, "total": 1071,
                                                   "floor_basis_points": 6400, "min_covered": 687}),
                         "64.00%; ≥687 covered counters")

    def test_dashboard_distinguishes_actual_stable_floor_and_reference(self):
        suite = self.envelopes["frontend"]["suites"]["frontend"]
        reference = self.baseline["frontend"]["coverage"]["metrics"]["lines"]
        actual = suite["coverage"]["metrics"]["lines"]
        actual["covered"], actual["total"] = 2450, 3060
        self.write()
        report = self.report()
        self.assertIn(f"| {dashboard.LABELS['frontend']} | Lines | {dashboard.display_metric(actual)} | "
                      f"{dashboard.display_floor(reference)} | {dashboard.display_metric(reference)} |", report)

    def test_missing_artifact_fails(self):
        self.write()
        (self.folder / "postgres" / "summary.json").unlink()
        with self.assertRaises(FileNotFoundError):
            self.report()

    def test_wrong_commit_or_run_rejected(self):
        for key in ("commit", "run_id"):
            with self.subTest(key=key):
                original = self.envelopes["frontend"][key]
                self.envelopes["frontend"][key] = "unrelated"
                self.write()
                with self.assertRaisesRegex(ValueError, "provenance mismatch"):
                    self.report()
                self.envelopes["frontend"][key] = original

    def test_consumer_checksum_mismatch_rejected(self):
        self.envelopes["browser"]["build_manifest_sha256"] = "c" * 64
        self.write()
        with self.assertRaisesRegex(ValueError, "manifests differ"):
            self.report()

    def test_missing_test_or_regressed_coverage_rejected(self):
        suite = self.envelopes["frontend"]["suites"]["frontend"]
        original = suite["tests"].pop()
        self.write()
        with self.assertRaisesRegex(ValueError, "required test"):
            self.report()
        suite["tests"].append(original)
        suite["coverage"]["metrics"]["lines"]["covered"] = 0
        self.write()
        with self.assertRaisesRegex(ValueError, "coverage regressed"):
            self.report()

    def test_missing_coverage_metric_rejected(self):
        self.envelopes["backend-unit"]["suites"]["backend-unit"]["coverage"]["metrics"].pop("lines")
        self.write()
        with self.assertRaisesRegex(ValueError, "coverage metrics"):
            self.report()

    def test_browser_additional_workflow_included_in_dashboard(self):
        tests = self.envelopes["browser"]["suites"]["browser"]["tests"]
        tests.append("additional ordinary workflow")
        self.write()
        report = self.report()
        expected = dashboard.expected_suites(self.baseline)
        required = len(expected["browser"]["tests"])
        total = sum(len(suite["tests"]) for suite in expected.values())
        self.assertIn(f"| {dashboard.LABELS['browser']} | {required + 1} | {required} | 0 |", report)
        self.assertIn(f"**{total + 1}** | **{total}** | **0**", report)

    def test_browser_missing_duplicate_or_unexpected_suite_rejected(self):
        suite = self.envelopes["browser"]["suites"]["browser"]
        original = suite["tests"].pop()
        self.write()
        with self.assertRaisesRegex(ValueError, "required test"):
            self.report()
        suite["tests"].append(original)
        suite["tests"].append(original)
        self.write()
        with self.assertRaisesRegex(ValueError, "duplicate testcase"):
            self.report()
        suite["tests"].pop()
        suite["unexpected"] = {}
        self.write()
        with self.assertRaisesRegex(ValueError, "Unexpected browser"):
            self.report()
        self.envelopes["browser"]["suites"] = {}
        self.write()
        with self.assertRaisesRegex(ValueError, "summary suites mismatch"):
            self.report()


if __name__ == "__main__":
    unittest.main()
