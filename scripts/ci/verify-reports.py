#!/usr/bin/env python3
"""Fail closed on incomplete/missing reports, skipped tests, lost tests and coverage regressions."""

import json
import sys
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]
REPORTS = ROOT / "ci-artifacts"
BASELINE = Path(__file__).with_name("baselines.json")
METRICS = ("statements", "branches", "functions", "lines")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    with path.open(encoding="utf-8") as stream:
        return json.load(stream)


def source_path(path, package):
    # Reports are generated on a fresh checkout with runner-specific absolute
    # paths. Anchor identities to the checked-out package, not a runner path.
    path = Path(path)
    if path.is_absolute():
        return path.relative_to(ROOT / package).as_posix()
    return path.as_posix()


def jest_like_tests(path, package):
    report = read_json(path)
    require(report["success"] is True, f"{path}: runner did not report success")
    for key in ("numFailedTests", "numPendingTests", "numTodoTests", "numFailedTestSuites", "numPendingTestSuites"):
        require(report[key] == 0, f"{path}: {key}={report[key]}")
    require(report["numPassedTestSuites"] == report["numTotalTestSuites"] > 0, f"{path}: incomplete test suites")
    require(report.get("numRuntimeErrorTestSuites", 0) == 0, f"{path}: runtime suite errors")
    tests = []
    for suite in report["testResults"]:
        require(suite["status"] == "passed", f"{path}: suite not passed: {suite['name']}")
        for assertion in suite["assertionResults"]:
            require(assertion["status"] == "passed", f"{path}: {assertion['fullName']} is {assertion['status']}")
            tests.append(f"{source_path(suite['name'], package)} :: {assertion['fullName']}")
    require(len(tests) == report["numTotalTests"] == report["numPassedTests"] > 0, f"{path}: count mismatch or no tests")
    return tests


def junit_tests(path):
    parser = ElementTree.XMLParser(target=ElementTree.TreeBuilder(insert_comments=True))
    root = ElementTree.parse(path, parser=parser).getroot()
    require(root.tag == "testsuites", f"{path}: missing native Node JUnit testsuites root")
    tests = []
    for case in root.iter("testcase"):
        require(
            not any(case.find(tag) is not None for tag in ("failure", "error", "skipped")),
            f"{path}: unpassed test: {case.get('name')}",
        )
        require(case.get("name") and case.get("file"), f"{path}: unnamed testcase or source")
        tests.append(f"{source_path(case.get('file'), 'server')} :: {case.get('name')}")
    # Node's JUnit reporter emits aggregate counts as XML comments, including
    # cancelled, skipped and todo which must never masquerade as success.
    counts = {}
    for comment in root.iter(ElementTree.Comment):
        words = (comment.text or "").split()
        if len(words) == 2 and words[0] in ("tests", "pass", "fail", "cancelled", "skipped", "todo"):
            counts[words[0]] = int(words[1])
    require(counts.get("tests") == counts.get("pass") == len(tests) > 0, f"{path}: incomplete or empty JUnit report")
    for key in ("fail", "cancelled", "skipped", "todo"):
        require(counts.get(key) == 0, f"{path}: {key}={counts.get(key)}")
    return tests


def coverage(path, package):
    report = read_json(path)
    summary = report["total"]
    files = sorted(source_path(f, package) for f in report if f != "total")
    require(files, f"{path}: no source coverage files")
    values = {}
    for metric in METRICS:
        total, covered = summary[metric]["total"], summary[metric]["covered"]
        require(type(total) is int and type(covered) is int and total > 0 and 0 <= covered <= total, f"{path}: invalid {metric} total")
        require(summary[metric]["skipped"] == 0, f"{path}: skipped coverage counters")
        for key, expected in (("total", total), ("covered", covered)):
            observed = sum(item[metric][key] for name, item in report.items() if name != "total")
            require(observed == expected, f"{path}: inconsistent {metric} {key}")
        values[metric] = {"covered": covered, "total": total}
    return {"files": files, "metrics": values}


def lcov_coverage(path):
    """Native Node coverage over compiled server JS, separate from TS unit coverage."""
    counters = {"lines": ("LH", "LF"), "functions": ("FNH", "FNF"), "branches": ("BRH", "BRF")}
    files = {}
    current = None
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("SF:"):
            require(current is None, f"{path}: unterminated LCOV entry")
            current = source_path(line[3:], "server")
            require(current.startswith("dist/") and current.endswith(".js"), f"{path}: unexpected coverage source {current}")
            require(current not in files, f"{path}: duplicate coverage source {current}")
            files[current] = {}
        elif line == "end_of_record":
            require(current is not None, f"{path}: LCOV entry missing source")
            current = None
        elif current and ":" in line:
            field, value = line.split(":", 1)
            if field in {counter for pair in counters.values() for counter in pair}:
                require(field not in files[current], f"{path}: duplicate counter {field}")
                files[current][field] = int(value)
    require(current is None and files, f"{path}: empty or truncated LCOV report")
    values = {}
    for metric, (hit, found) in counters.items():
        covered = sum(item[hit] for item in files.values())
        total = sum(item[found] for item in files.values())
        require(0 <= covered <= total and total > 0, f"{path}: invalid {metric} counters")
        values[metric] = {"covered": covered, "total": total}
    return {"files": sorted(files), "metrics": values}


def compare_tests(observed, expected, name):
    require(len(observed) == len(set(observed)), f"{name}: duplicate testcase identities in report")
    require(len(observed) > 0, f"{name}: did not execute tests")
    missing = set(expected) - set(observed)
    require(not missing, f"{name}: required test(s) missing: {sorted(missing)}")
    print(f"{name}: {len(observed)} passed, all {len(expected)} required tests present, zero skipped/failed")


def compare_coverage(observed, expected, name):
    require(set(observed["metrics"]) == set(expected["metrics"]), f"{name}: missing or unexpected coverage metrics")
    missing = set(expected["files"]) - set(observed["files"])
    require(not missing, f"{name}: required coverage source(s) missing: {sorted(missing)}")
    for metric, value in observed["metrics"].items():
        baseline = expected["metrics"][metric]
        reference_covered, reference_total = baseline["covered"], baseline["total"]
        floor = baseline.get("floor_basis_points")
        require(
            type(reference_covered) is int and type(reference_total) is int
            and 0 <= reference_covered <= reference_total and reference_total > 0,
            f"{name}: {metric} invalid measured reference",
        )
        require(
            type(floor) is int and 0 < floor <= 10000
            and floor * reference_total <= 10000 * reference_covered,
            f"{name}: {metric} missing, invalid or unmeasured percentage floor",
        )
        require(
            type(value["covered"]) is int and type(value["total"]) is int
            and 0 <= value["covered"] <= value["total"] and value["total"] > 0,
            f"{name}: {metric} invalid observed counts",
        )
        # The calibrated native branches also retain an absolute count floor.
        if "min_covered" in baseline:
            minimum = baseline["min_covered"]
            require(
                type(minimum) is int and 0 < minimum <= reference_covered,
                f"{name}: {metric} invalid covered-count floor",
            )
            require(
                value["covered"] >= minimum,
                f"{name}: {metric} covered-count regressed: {value['covered']} below {minimum}",
            )
        # Compare integer basis points, not rounded display percentages.
        require(
            value["covered"] * 10000 >= floor * value["total"],
            f"{name}: {metric} coverage regressed: {value['covered']}/{value['total']} below {floor / 100:.2f}% floor",
        )
        print(f"{name}: {metric} {value['covered']}/{value['total']} ({100 * value['covered'] / value['total']:.2f}%; floor {floor / 100:.2f}%)")


def observe(stage):
    if stage == "backend-unit":
        path, package = REPORTS / stage, "server"
    elif stage == "frontend":
        path, package = REPORTS / stage, "client"
    else:
        raise ValueError(f"Unknown stage {stage}")
    return {
        "tests": sorted(jest_like_tests(path / "tests.json", package)),
        "coverage": coverage(path / "coverage" / "coverage-summary.json", package),
    }


def observe_pg():
    return {
        name: {
            "tests": sorted(junit_tests(REPORTS / "postgres" / f"{name}.xml")),
            "coverage": lcov_coverage(REPORTS / "postgres" / f"{name}.lcov"),
        }
        for name in ("integration", "durability")
    }


def main(stage):
    baseline = read_json(BASELINE)
    if stage == "postgres":
        for name, observed in observe_pg().items():
            compare_tests(observed["tests"], baseline["postgres"][name]["tests"], name)
            compare_coverage(observed["coverage"], baseline["postgres"][name]["coverage"], name)
    else:
        observed = observe(stage)
        compare_tests(observed["tests"], baseline[stage]["tests"], stage)
        compare_coverage(observed["coverage"], baseline[stage]["coverage"], stage)


if __name__ == "__main__":
    try:
        require(len(sys.argv) == 2, "Usage: verify-reports.py backend-unit|frontend|postgres")
        main(sys.argv[1])
    except (ValueError, KeyError, TypeError, OSError, ElementTree.ParseError) as error:
        sys.exit(f"Report validation failed: {error}")
