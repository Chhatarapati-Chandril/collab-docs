"""Fail closed if any required browser workflow is missing, skipped, or retried."""
import json
import sys
from pathlib import Path

EXPECTED = {
    "desktop compact chrome preserves long titles, action order, editing and responsive fallback",
    "touch formatting and scroll work in compact view and assistant stays reachable on short screens",
    "assistant replacement follows concurrent prefix edits and rejects a modified selection",
    "editor canvas fits narrow screens and outline navigation never writes shared content",
    "collaborative undo and redo preserve peer changes and hydrated history",
    "workspace AI append converges once with zero and two open editor tabs and persists",
    "unauthenticated browser is redirected from protected editor",
    "owner creates, edits, checkpoints and reopens a document",
    "two authenticated browser contexts share, sync and downgrade live editor",
    "real maintenance boot overlays active editor and blocks fresh bootstrap until automatic recovery",
}

def specs(suite):
    yield from suite.get("specs", [])
    for nested in suite.get("suites", []):
        yield from specs(nested)

def validate(report):
    actual = set()
    for suite in report["suites"]:
        for spec in specs(suite):
            title = spec["title"]
            if title in actual or not spec["ok"]:
                raise ValueError(f"Duplicate or failed browser spec: {title}")
            actual.add(title)
            tests = spec["tests"]
            if len(tests) != 1:
                raise ValueError(f"Expected exactly one Chromium execution: {title}")
            test = tests[0]
            results = test["results"]
            if test["expectedStatus"] != "passed" or test["status"] != "expected" or len(results) != 1 or results[0]["status"] != "passed":
                raise ValueError(f"Missing, skipped, retried or failed execution: {title}")
    if actual != EXPECTED:
        raise ValueError(f"Browser workflow manifest mismatch: missing={EXPECTED-actual}, extra={actual-EXPECTED}")
    return len(actual)


if __name__ == '__main__':
    try:
        count = validate(json.loads(Path(sys.argv[1]).read_text()))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SystemExit(str(exc))
    print(f'Browser gate: {count} required Chromium workflows executed and passed.')
