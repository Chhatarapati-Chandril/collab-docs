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
        baseline = {"files": ["src/a.ts"], "metrics": {"lines": {"covered": 8, "total": 10, "floor_basis_points": 8000}}}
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
        baseline = self.integration_branches(687, 1071, floor_basis_points=6400, min_covered=687)
        for total in (1070, 1071, 1072):
            with self.subTest(total=total):
                verify.compare_coverage(self.integration_branches(687, total), baseline, "native")

    def test_native_branch_covered_count_loss_fails_even_when_ratio_improves(self):
        baseline = self.integration_branches(687, 1071, floor_basis_points=6400, min_covered=687)
        # 686/1069 is a better ratio than 687/1071; it still lost a hit.
        with self.assertRaisesRegex(ValueError, "covered-count regressed"):
            verify.compare_coverage(self.integration_branches(686, 1069), baseline, "native")

    def test_native_branch_ratio_regression_fails_even_with_same_hit_count(self):
        baseline = self.integration_branches(687, 1071, floor_basis_points=6400, min_covered=687)
        with self.assertRaisesRegex(ValueError, "coverage regressed"):
            verify.compare_coverage(self.integration_branches(687, 1074), baseline, "native")

    def test_improved_reference_does_not_force_absolute_floor_ratchet(self):
        baseline = self.integration_branches(690, 1071, floor_basis_points=6400, min_covered=687)
        verify.compare_coverage(self.integration_branches(687, 1072), baseline, "native")
        with self.assertRaisesRegex(ValueError, "covered-count regressed"):
            verify.compare_coverage(self.integration_branches(686, 1069), baseline, "native")

    def test_invalid_explicit_covered_count_floor_fails_closed(self):
        for invalid in (True, None, 0, 688, 1072):
            baseline = self.integration_branches(687, 1071, floor_basis_points=6400, min_covered=invalid)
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

    def stable_line_reference(self, **metadata):
        return {"files": ["src/a.ts"], "metrics": {
            "lines": {"covered": 8788, "total": 10000, **metadata},
        }}

    def line_observation(self, covered, total):
        return {"files": ["src/a.ts"], "metrics": {
            "lines": {"covered": covered, "total": total},
        }}

    def test_valid_coverage(self):
        baseline = self.stable_line_reference(floor_basis_points=8750)
        verify.compare_coverage(self.line_observation(8788, 10000), baseline, "fixture")

    def test_stable_floor_accepts_small_denominator_drift_and_exact_boundary(self):
        baseline = self.stable_line_reference(floor_basis_points=8750)
        for covered, total in ((8751, 10000), (8750, 10000), (8788, 10043)):
            with self.subTest(covered=covered, total=total):
                verify.compare_coverage(self.line_observation(covered, total), baseline, "fixture")
        for covered, total in ((8749, 10000), (8750, 10001)):
            with self.subTest(covered=covered, total=total), self.assertRaisesRegex(ValueError, "coverage regressed"):
                verify.compare_coverage(self.line_observation(covered, total), baseline, "fixture")

    def test_unknown_metric_and_invalid_observed_counts_rejected(self):
        baseline = self.stable_line_reference(floor_basis_points=8750)
        observed = self.line_observation(8788, 10000)
        observed["metrics"]["unexpected"] = {"covered": 1, "total": 1}
        with self.assertRaisesRegex(ValueError, "coverage metrics"):
            verify.compare_coverage(observed, baseline, "fixture")
        observed["metrics"].pop("unexpected")
        for covered, total in ((True, 10000), (10001, 10000), (-1, 10000), (0, 0)):
            with self.subTest(covered=covered, total=total), self.assertRaisesRegex(ValueError, "invalid observed counts"):
                verify.compare_coverage(self.line_observation(covered, total), baseline, "fixture")

    def test_missing_invalid_or_unmeasured_floor_fails_closed(self):
        for metadata in ({}, {"floor_basis_points": True}, {"floor_basis_points": 0},
                         {"floor_basis_points": 10001}, {"floor_basis_points": 8800}):
            with self.subTest(metadata=metadata), self.assertRaisesRegex(ValueError, "percentage floor"):
                verify.compare_coverage(self.line_observation(8788, 10000),
                                        self.stable_line_reference(**metadata), "fixture")


if __name__ == "__main__":
    unittest.main()
