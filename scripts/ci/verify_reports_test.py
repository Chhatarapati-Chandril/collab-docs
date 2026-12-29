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

    def integration_branches(self, hits, total, **metadata):
        return {
            "files": ["dist/my-logger/my-logger.service.js"],
            "metrics": {"branches": {"covered": hits, "total": total, **metadata}},
        }

    def test_observed_native_branch_denominator_drift_keeps_same_covered_count(self):
        baseline = self.integration_branches(687, 1071, min_covered=687)
        for total in (1070, 1071):
            with self.subTest(total=total):
                verify.compare_coverage(self.integration_branches(687, total), baseline, "native")

    def test_native_branch_covered_count_loss_fails_even_when_ratio_improves(self):
        baseline = self.integration_branches(687, 1071, min_covered=687)
        # 686/1069 is a better ratio than 687/1071; it still lost a hit.
        with self.assertRaisesRegex(ValueError, "covered-count regressed"):
            verify.compare_coverage(self.integration_branches(686, 1069), baseline, "native")

    def test_native_branch_ratio_regression_fails_even_with_same_hit_count(self):
        baseline = self.integration_branches(687, 1071, min_covered=687)
        with self.assertRaisesRegex(ValueError, "coverage regressed"):
            verify.compare_coverage(self.integration_branches(687, 1072), baseline, "native")

    def test_invalid_explicit_covered_count_floor_fails_closed(self):
        for invalid in (True, None, 686, 1072):
            baseline = self.integration_branches(687, 1071, min_covered=invalid)
            with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "invalid covered-count floor"):
                verify.compare_coverage(self.integration_branches(687, 1070), baseline, "native")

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
