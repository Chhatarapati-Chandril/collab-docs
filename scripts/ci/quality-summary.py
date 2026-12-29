"""Publish a same-run dashboard from validated reports, without another provider."""

import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load_script(name):
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


verify = load_script("verify-reports")
browser = load_script("browser-report")
ROOT = verify.ROOT
REPORTS = verify.REPORTS
SUMMARY = REPORTS / "quality-summary"
STAGES = {
    "backend-unit": ("backend-unit",),
    "frontend": ("frontend",),
    "postgres": ("integration", "durability"),
    "browser": ("browser",),
}
LABELS = {
    "backend-unit": "Backend Jest (TS / Istanbul)",
    "frontend": "Angular Vitest (TS / V8)",
    "integration": "PostgreSQL integration (compiled JS / V8)",
    "durability": "PostgreSQL durability (compiled JS / V8)",
    "browser": "Playwright Chromium (real browser)",
}
BUILD_STAGES = {"backend-unit", "postgres", "browser"}
REQUIRED_FILES = {
    "backend-unit": ("backend-unit/tests.json", "backend-unit/coverage/coverage-summary.json",
                     "backend-unit/coverage/lcov.info", "backend-unit/coverage/lcov-report/index.html"),
    "frontend": ("frontend/tests.json", "frontend/coverage/coverage-summary.json",
                 "frontend/coverage/lcov.info", "frontend/coverage/lcov-report/index.html"),
    "postgres": ("postgres/integration.xml", "postgres/integration.lcov",
                 "postgres/durability.xml", "postgres/durability.lcov"),
    "browser": ("browser/results.json",),
}
ARTIFACTS = {
    "backend-unit": "backend-unit-reports: `tests.json`, `coverage/lcov-report/index.html`, `coverage/lcov.info`",
    "frontend": "frontend-reports: `tests.json`, `coverage/lcov-report/index.html`, `coverage/lcov.info`",
    "postgres": "postgres-reports: `integration.xml`, `integration.lcov`, `durability.xml`, `durability.lcov`",
    "browser": "browser-e2e-report: `results.json`",
}


def source_commit():
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()


def expected_suites(baseline):
    return {
        "backend-unit": baseline["backend-unit"],
        "frontend": baseline["frontend"],
        **baseline["postgres"],
        "browser": {"tests": sorted(browser.EXPECTED)},
    }


def validate_suite(name, observed, expected):
    tests = observed["tests"]
    verify.require(isinstance(tests, list) and all(isinstance(t, str) for t in tests),
                   f"{name}: malformed test identities")
    verify.compare_tests(tests, expected["tests"], name)
    if name == "browser":
        verify.require(set(observed) == {"tests"} and set(tests) == browser.EXPECTED,
                       "Unexpected browser summary")
        return
    coverage = observed["coverage"]
    files, metrics = coverage["files"], coverage["metrics"]
    verify.require(isinstance(files, list) and len(files) == len(set(files))
                   and all(isinstance(f, str) for f in files), f"{name}: malformed source inventory")
    for metric, value in metrics.items():
        covered, total = value["covered"], value["total"]
        verify.require(type(covered) is int and type(total) is int and 0 <= covered <= total and total > 0,
                       f"{name}: invalid {metric} counts")
    verify.compare_coverage(coverage, expected["coverage"], name)


def build_receipt(commit):
    artifact = REPORTS / "backend-build"
    verify.require((artifact / "commit.txt").read_text().strip() == commit,
                   "Build artifact commit differs from checkout")
    # The build and both consumer jobs already create/verify all file checksums.
    # This identifies the exact same manifest in the central dashboard.
    return hashlib.sha256((artifact / "SHA256SUMS").read_bytes()).hexdigest()


def verify_envelope(stage, report, commit, run_id, baseline):
    verify.require(report["stage"] == stage and report["commit"] == commit
                   and report["run_id"] == run_id, f"{stage}: summary provenance mismatch")
    verify.require(set(report["suites"]) == set(STAGES[stage]), f"{stage}: summary suites mismatch")
    verify.require(set(report) == {"stage", "commit", "run_id", "suites", "build_manifest_sha256"},
                   f"{stage}: malformed summary envelope")
    digest = report["build_manifest_sha256"]
    verify.require(
        (isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) is not None)
        if stage in BUILD_STAGES else digest is None, f"{stage}: invalid build receipt")
    expected = expected_suites(baseline)
    for name, suite in report["suites"].items():
        validate_suite(name, suite, expected[name])


def display_metric(value):
    return f"{value['covered']}/{value['total']} ({100 * value['covered'] / value['total']:.2f}%)"


def display_floor(value):
    text = display_metric(value)
    if "min_covered" in value:
        text += f"; ≥{value['min_covered']} covered counters"
    return text


def render(suites, expected, commit, build_digest, stages):
    lines = ["### Validated engineering report", "", f"Tested revision: `{commit}`", ""]
    if build_digest:
        lines += [f"Validated backend checksum-manifest SHA-256: `{build_digest}`", ""]
    lines += ["| Product suite | Passed | Required | Failed / skipped |",
              "| --- | ---: | ---: | ---: |"]
    for name, suite in suites.items():
        lines.append(f"| {LABELS[name]} | {len(suite['tests'])} | {len(expected[name]['tests'])} | 0 |")
    lines.append(f"| **Total for included suites** | **{sum(len(s['tests']) for s in suites.values())}** | "
                 f"**{sum(len(expected[n]['tests']) for n in suites)}** | **0** |")
    lines += ["", "#### Coverage: actual vs minimum measured floor", "",
              "Coverage scopes are separate. Compiled JS/native V8 metrics are not interchangeable "
              "with TypeScript unit/component metrics. Native V8 reports lines, functions and branches, not statements. Browser journeys have no source coverage; their gate also rejects retries.", "",
              "| Suite | Metric | Actual | Required floor |",
              "| --- | --- | ---: | ---: |"]
    for name, suite in suites.items():
        if "coverage" not in suite:
            continue
        for metric, value in suite["coverage"]["metrics"].items():
            baseline = expected[name]["coverage"]["metrics"][metric]
            lines.append(f"| {LABELS[name]} | {metric.capitalize()} | {display_metric(value)} | "
                         f"{display_floor(baseline)} |")
    lines += ["", "#### Download reports", "",
              "Open this Actions run's **Artifacts** panel, download and extract the named artifact:"]
    lines += [f"- {ARTIFACTS[stage]}" for stage in stages]
    lines += ["", "The `validated-backend` artifact contains `commit.txt`, `SHA256SUMS` and "
              "`dist/`; runtime consumers verify both commit and checksums before tests.",
              "No provider credentials, production requests or external coverage upload are used."]
    lines += ["", "#### Release and deployment context", "",
              "This run verifies the tested revision, not necessarily the deployed revision. "
              "A green gate is not proof of a successful live deployment."]
    if os.environ.get("GITHUB_REPOSITORY") and os.environ.get("GITHUB_SERVER_URL"):
        repository = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}"
        if os.environ.get("GITHUB_RUN_ID"):
            lines += [f"- [This run (Artifacts panel)]({repository}/actions/runs/{os.environ['GITHUB_RUN_ID']})"]
        lines += [f"- [Tested commit]({repository}/commit/{commit})",
                  f"- [Pull requests / release candidates]({repository}/pulls)",
                  f"- [Production Health Monitor (liveness only)]({repository}/actions/workflows/backend-health.yml)",
                  f"- [Deployed-site verification guide at tested revision]({repository}/blob/{commit}/docs/deployed-verification.md)"]
    return "\n".join(lines) + "\n"


def publish_markdown(content):
    print(content)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as stream:
            stream.write(content + "\n")


def collect(stage):
    for item in REQUIRED_FILES[stage]:
        path = REPORTS / item
        verify.require(path.is_file() and path.stat().st_size > 0, f"Missing/empty report artifact: {item}")
    baseline = verify.read_json(verify.BASELINE)
    commit = source_commit()
    run_id = os.environ.get("GITHUB_RUN_ID")
    if stage == "postgres":
        suites = verify.observe_pg()
    elif stage == "browser":
        count = browser.validate(verify.read_json(REPORTS / "browser" / "results.json"))
        verify.require(count == len(browser.EXPECTED), "Browser test count mismatch")
        suites = {"browser": {"tests": sorted(browser.EXPECTED)}}
    else:
        suites = {stage: verify.observe(stage)}
    receipt = build_receipt(commit) if stage in BUILD_STAGES else None
    report = {"stage": stage, "commit": commit, "run_id": run_id,
              "suites": suites, "build_manifest_sha256": receipt}
    verify_envelope(stage, report, commit, run_id, baseline)
    folder = SUMMARY / stage
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "summary.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    publish_markdown(render(suites, expected_suites(baseline), commit, receipt, (stage,)))


def consolidate(folder, commit, run_id, baseline):
    suites, receipts = {}, {}
    for stage in STAGES:
        report = verify.read_json(folder / stage / "summary.json")
        verify_envelope(stage, report, commit, run_id, baseline)
        suites.update(report["suites"])
        if stage in BUILD_STAGES:
            receipts[stage] = report["build_manifest_sha256"]
    verify.require(len(set(receipts.values())) == 1, "The backend and consumer build manifests differ")
    return render(suites, expected_suites(baseline), commit, receipts["backend-unit"], STAGES)


if __name__ == "__main__":
    try:
        if len(sys.argv) == 3 and sys.argv[1] == "collect" and sys.argv[2] in STAGES:
            collect(sys.argv[2])
        elif sys.argv[1:] == ["consolidate"]:
            publish_markdown(consolidate(SUMMARY, source_commit(), os.environ.get("GITHUB_RUN_ID"),
                                         verify.read_json(verify.BASELINE)))
        else:
            raise ValueError("Usage: quality-summary.py collect <stage> | consolidate")
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Quality dashboard validation failed: {exc}")
