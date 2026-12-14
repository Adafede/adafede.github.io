"""Regression tests for Pandoc Lua filters."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]


def test_cito_lua_escapes_hyphenated_citekeys_when_rewriting_citations() -> None:
    """Hyphens in citekeys must not act as Lua non-greedy quantifiers."""
    markdown = "See [@uses_method_in:smith-2024a] for details."
    result = subprocess.run(
        [
            "pandoc",
            "--from=markdown",
            "--to=json",
            f"--lua-filter={PROJECT_ROOT / 'content' / '_extensions' / 'cito' / 'cito.lua'}",
        ],
        input=markdown,
        check=True,
        capture_output=True,
        text=True,
    )
    doc = json.loads(result.stdout)
    cite = next(
        inline
        for block in doc["blocks"]
        for inline in block.get("c", [])
        if isinstance(inline, dict) and inline.get("t") == "Cite"
    )
    rendered_text = "".join(
        part.get("c", "")
        for part in cite["c"][1]
        if isinstance(part, dict) and part.get("t") == "Str"
    )
    assert cite["c"][0][0]["citationId"] == "smith-2024a"
    assert "@smith-2024a" in rendered_text
    assert "uses_method_in:" not in rendered_text
