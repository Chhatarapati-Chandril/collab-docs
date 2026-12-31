"""Fail closed if any required browser workflow is missing, skipped, or retried."""
import json
import sys
from pathlib import Path

EXPECTED = {
    "a real transport interruption retains local edits and resumes authorized convergence",
    "assistant replacement follows concurrent prefix edits and rejects a modified selection",
    "collaborative undo and redo preserve peer changes and hydrated history",
    "dark workspace feature deck preserves readable chapters and authentic local notebook interaction",
    "dedicated sign-in destination fits narrow and short windows in either theme",
    "deleting a linked document closes an active drafting desk and removes its conversation",
    "desktop chapters follow native wheel and anchor navigation without trapping short windows",
    "desktop compact chrome preserves long titles, action order, editing and responsive fallback",
    "drafting desk exposes source context, recovers a failed reply and stops a stream without editing",
    "editor canvas fits narrow screens and outline navigation never writes shared content",
    "guest anchor and lazy notebook keep stable layout with native scroll momentum",
    "guest appearance menu supports keyboard dismissal, exclusive choice and system preference",
    "guest studio preserves neutral surfaces and readable controls in both themes",
    "guest writing retains selection and visible keyboard focus without rectangular pointer outlines",
    "login adapts to viewport and system theme without clipping or duplicate authentication",
    "login demo edits rich text and merges a separate local teammate replica without persistence",
    "mobile sharing reflows with named controls and readable collaborator avatars",
    "native print preview preserves the snapshot and closes on live permission changes",
    "notification token refresh outage recovers missed durable items in a mounted page",
    "owner creates, edits, checkpoints and reopens a document",
    "paper fold moves on request, stops at rest and respects reduced motion",
    "profile keyboard editing retains validation, acknowledged identity and focus",
    "real maintenance boot overlays active editor and blocks fresh bootstrap until automatic recovery",
    "the cinematic manuscript lazily merges two real local edits into the notebook without replacing personal text",
    "touch formatting and scroll work in compact view and assistant stays reachable on short screens",
    "two authenticated browser contexts share, sync and downgrade live editor",
    "unauthenticated browser is redirected from protected editor",
    "workspace AI append converges once with zero and two open editor tabs and persists",
    "workspace discovery, action menus and inbox reflow with keyboard and mobile themes",
    "workspace foundation keeps readable controls, approved cards and editor isolation",
    "editor Back waits for pending local changes before reopening the complete draft",
    "Collab AI stays neutral and keyboard reachable from the floating dock to the drafting desk",
}

def specs(suite):
    yield from suite.get("specs", [])
    for nested in suite.get("suites", []):
        yield from specs(nested)

def validated_workflows(report):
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
    missing = EXPECTED - actual
    if missing:
        raise ValueError(f"Required browser workflows missing: {sorted(missing)}")
    return sorted(actual)


def validate(report):
    return len(validated_workflows(report))


if __name__ == '__main__':
    try:
        count = validate(json.loads(Path(sys.argv[1]).read_text()))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SystemExit(str(exc))
    print(f'Browser gate: {count} Chromium workflows executed and passed (all required included).')
