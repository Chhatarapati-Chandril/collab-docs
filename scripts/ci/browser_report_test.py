import copy
import importlib.util
import pathlib
import unittest

spec = importlib.util.spec_from_file_location("browser_report", pathlib.Path(__file__).with_name("browser-report.py"))
reporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reporter)


class BrowserReportTests(unittest.TestCase):
    def setUp(self):
        self.report = {
            "suites": [{
                "specs": [{"title": title, "ok": True, "tests": [{
                    "expectedStatus": "passed", "status": "expected",
                    "results": [{"status": "passed"}],
                }]} for title in sorted(reporter.EXPECTED)]
            }]
        }

    def test_complete_manifest_passes(self):
        self.assertEqual(reporter.validate(self.report), len(reporter.EXPECTED))

    def test_missing_or_duplicate_workflow_rejected(self):
        specs = self.report["suites"][0]["specs"]
        missing = copy.deepcopy(self.report)
        missing["suites"][0]["specs"].pop()
        with self.assertRaises(ValueError):
            reporter.validate(missing)
        specs.append(copy.deepcopy(specs[0]))
        with self.assertRaises(ValueError):
            reporter.validate(self.report)

    def test_skips_failures_and_retries_rejected(self):
        for outcome in ("skipped", "failed", "timedOut"):
            report = copy.deepcopy(self.report)
            report["suites"][0]["specs"][0]["tests"][0]["results"][0]["status"] = outcome
            with self.assertRaises(ValueError):
                reporter.validate(report)
        self.report["suites"][0]["specs"][0]["tests"][0]["results"].append({"status": "passed"})
        with self.assertRaises(ValueError):
            reporter.validate(self.report)
