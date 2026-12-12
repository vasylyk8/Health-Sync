#!/usr/bin/env python3
"""Prints "Bundle/Class/testMethod" for every failed test case in an Xcode result bundle, one per line.

Prints nothing when the bundle cannot be read (e.g. the build itself failed). Same rule as failed_tests in
ios/fastlane/Fastfile.

  failed-tests.py qa.xcresult
"""
import json
import os
import subprocess
import sys


def main() -> None:
    bundle = sys.argv[1]
    if not os.path.isdir(bundle):
        return
    try:
        out = subprocess.run(["xcrun", "xcresulttool", "get", "test-results", "tests", "--path", bundle, "--compact"],
                             check=True, capture_output=True, text=True).stdout
        nodes = json.loads(out).get("testNodes") or []
    except (subprocess.CalledProcessError, ValueError, OSError) as e:
        print(f"Could not read failed tests ({type(e).__name__}); not retrying", file=sys.stderr)
        return
    found: list[str] = []

    def walk(node: dict, path: list[str]) -> None:
        kind = node.get("nodeType")
        if kind == "Test Case":
            if node.get("result") == "Failed":
                name = str(node.get("name", "")).removesuffix("()")
                found.append("/".join(path + [name]))
            return
        named = path + [node.get("name", "")] if kind in ("Unit test bundle", "UI test bundle", "Test Suite") else path
        for child in node.get("children") or []:
            walk(child, named)

    for node in nodes:
        walk(node, [])
    for test in dict.fromkeys(found):
        print(test)


if __name__ == "__main__":
    main()
