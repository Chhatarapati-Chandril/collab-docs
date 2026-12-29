#!/usr/bin/env python3
"""Informational production npm audit; no advisory-severity release gate yet."""

import json
import os
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
output = root / "ci-artifacts" / "dependency-audit"
output.mkdir(parents=True, exist_ok=True)
summary = ["## Production dependency audit (informational only)", "", "| Package | Critical | High | Moderate | Low | Info |", "|---|---:|---:|---:|---:|---:|"]
invalid = False

for package in ("server", "client"):
    result = subprocess.run(
        ["npm", "audit", "--omit=dev", "--package-lock-only", "--json"],
        cwd=root / package,
        capture_output=True,
        text=True,
        check=False,
        timeout=120,
    )
    path = output / f"{package}.json"
    path.write_text(result.stdout, encoding="utf-8")
    (output / f"{package}.stderr.txt").write_text(result.stderr, encoding="utf-8")
    try:
        report = json.loads(result.stdout)
        counts = report["metadata"]["vulnerabilities"]
        total = counts["total"]
        levels = [counts[key] for key in ("critical", "high", "moderate", "low", "info")]
        if "error" in report or result.returncode not in (0, 1) or not all(type(x) is int and x >= 0 for x in [total, *levels]) or sum(levels) != total or (result.returncode == 0) != (total == 0):
            raise ValueError("inconsistent or failed audit response")
        summary.append(f"| {package} | " + " | ".join(map(str, levels)) + " |")
        if total:
            print(f"::warning::{package} reports {total} affected dependency entries. Findings are informational, not an approval.")
    except (KeyError, ValueError, TypeError, json.JSONDecodeError) as exc:
        invalid = True
        summary.append(f"| {package} | unavailable | unavailable | unavailable | unavailable | unavailable |")
        print(f"::error::{package} dependency audit could not produce a valid report: {exc}")

summary += ["", "Advisory counts do not block the functional Quality gate. Review actual exposure separately; this report is not proof of security."]
content = "\n".join(summary) + "\n"
(output / "summary.md").write_text(content, encoding="utf-8")
if os.environ.get("GITHUB_STEP_SUMMARY"):
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as stream:
        stream.write(content)
print(content)
# No blanket '|| true': invalid provider response fails the informational job,
# but the final functional gate explicitly reports and excludes audit severity.
sys.exit(1 if invalid else 0)
