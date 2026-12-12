"""Stands in for Claude Code where it writes up a recording (`pagefellow/recordings/claude.py`): no model, the
same conversation. It answers with what's in its file beside it, if there is one (`PAGEFELLOW_FAKE_CLAUDE`: JSON,
by what's asked for: `title` or `text`; `"fail"`: what it says as it stops); else it makes do: the
title is "About" and the first word said with a number, no asks, and the text is what was heard, in capitals."""

import json
import os
import re
import sys
import time
from pathlib import Path

arguments = dict(zip(sys.argv[1:], [*sys.argv[2:], ""], strict=True))
asked = json.loads(arguments["--json-schema"])["properties"]
prompt = sys.stdin.read()
assert arguments["--tools"] == "" and "--safe-mode" in arguments and "--strict-mcp-config" in arguments
heard = re.search(r"<transcript>\n(.*)\n</transcript>", prompt, re.DOTALL)[1]
told = Path(os.environ.get("PAGEFELLOW_FAKE_CLAUDE", "/nowhere"))
told = json.loads(told.read_text()) if told.exists() else {}
time.sleep(told.get("takes", 0))

if "fail" in told:
    print(json.dumps({"is_error": True, "result": told["fail"]}))
    sys.exit(1)
if "text" in asked:
    answer = {"text": told.get("text", heard.upper())}
else:
    folders = re.findall(r"^(\S+) — ", prompt, re.MULTILINE)
    answer = {
        "title": "About " + (re.findall(r"-?\d+", heard) or ["nothing"])[0],
        "summary": ["Numbers were said."],
        "todos": ["Count them"],
        "place": folders[0] if folders else None,
        "asks": [],
    } | told.get("about", {})
print(json.dumps({"result": "", "structured_output": answer}))
