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

    def test_additional_passing_workflow_is_allowed(self):
        extra = copy.deepcopy(self.report["suites"][0]["specs"][0])
        extra["title"] = "additional ordinary workflow"
        self.report["suites"][0]["specs"].append(extra)
        self.assertEqual(reporter.validate(self.report), len(reporter.EXPECTED) + 1)
        self.assertEqual(reporter.validated_workflows(self.report), sorted(reporter.EXPECTED | {extra["title"]}))

    def test_additional_unpassed_workflow_is_rejected(self):
        for outcome in ("skipped", "failed", "timedOut"):
            report = copy.deepcopy(self.report)
            extra = copy.deepcopy(report["suites"][0]["specs"][0])
            extra["title"] = "additional ordinary workflow"
            extra["tests"][0]["results"][0]["status"] = outcome
            report["suites"][0]["specs"].append(extra)
            with self.assertRaises(ValueError):
                reporter.validate(report)
        report = copy.deepcopy(self.report)
        extra = copy.deepcopy(report["suites"][0]["specs"][0])
        extra["title"] = "additional ordinary workflow"
        extra["tests"][0]["results"].append({"status": "passed"})
        report["suites"][0]["specs"].append(extra)
        with self.assertRaises(ValueError):
            reporter.validate(report)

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
