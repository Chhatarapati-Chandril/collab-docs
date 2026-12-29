"""Negative controls for the fail-closed report validator, not product tests."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("verify_reports", Path(__file__).with_name("verify-reports.py"))
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


class ReportValidation(unittest.TestCase):
    def test_missing_and_duplicate_test_identities(self):
        for observed in ([], ["other"], ["required", "required"]):
            with self.subTest(observed=observed), self.assertRaises(ValueError):
                verify.compare_tests(observed, ["required"], "fixture")

    def test_regressed_coverage_and_missing_scope(self):
        baseline = {"files": ["src/a.ts"], "metrics": {"lines": {"covered": 8, "total": 10}}}
        for actual in (
            {"files": [], "metrics": baseline["metrics"]},
            {"files": baseline["files"], "metrics": {"lines": {"covered": 8, "total": 11}}},
        ):
            with self.subTest(actual=actual), self.assertRaises(ValueError):
                verify.compare_coverage(actual, baseline, "fixture")

    def test_junit_rejects_skipped_and_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "test.xml"
            for case in ('<testcase file="test/x.cjs" name="x"><skipped /></testcase>', ''):
                report.write_text(f'<testsuites>{case}<!-- tests 1 --><!-- pass 1 --><!-- fail 0 --><!-- cancelled 0 --><!-- skipped 0 --><!-- todo 0 --></testsuites>')
                with self.assertRaises(ValueError):
                    verify.junit_tests(report)

    def test_json_rejects_pending_and_missing_reports(self):
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "test.json"
            with self.assertRaises(OSError):
                verify.jest_like_tests(report, "server")
            report.write_text(json.dumps({"success": True, "numFailedTests": 0, "numPendingTests": 1}))
            with self.assertRaises(ValueError):
                verify.jest_like_tests(report, "server")

    def test_valid_coverage(self):
        baseline = {"files": ["src/a.ts"], "metrics": {"lines": {"covered": 8, "total": 10}}}
        verify.compare_coverage(baseline, baseline, "fixture")


if __name__ == "__main__":
    unittest.main()
