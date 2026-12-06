"""Metadata service for YAML header updates."""

from __future__ import annotations

import re
import secrets
from datetime import date
from pathlib import Path
from typing import override

import yaml

from scripts.infrastructure import FileSystem, get_logger

logger = get_logger(__name__)

_CROCKFORD_BASE32 = "0123456789abcdefghjkmnpqrstvwxyz"


class MetadataService:
    """Handles YAML metadata updates for posts."""

    YAML_FRONTMATTER_PATTERN: re.Pattern[str] = re.compile(
        r"\A---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)(.*)\Z",
        re.DOTALL,
    )

    def __init__(self, filesystem: FileSystem):
        self.fs: FileSystem = filesystem

    def update_post_metadata(
        self,
        post_path: Path,
        generate_doi: bool = True,
    ) -> bool:
        """Update YAML frontmatter for a post.

        Ensures the ``date`` field matches the filename and generates a DOI
        when missing (if ``generate_doi`` is set).  Returns ``True`` if the
        file was written.
        """
        content = self.fs.read_text(post_path)

        match = self.YAML_FRONTMATTER_PATTERN.match(content)
        if match:
            front_matter, body = match.groups()
            loaded = yaml.safe_load(front_matter)
            data: dict[str, object] = (
                {str(k): v for k, v in loaded.items()}
                if isinstance(loaded, dict)
                else {}
            )
        else:
            data = {}
            body = content

        changed = False

        # Update date from filename if needed
        date_str = self.fs.extract_date_from_filename(post_path)
        current_date = data.get("date")

        # YAML parses dates as datetime.date objects, need to normalize for comparison
        if isinstance(current_date, str):
            should_update = current_date != date_str
        elif isinstance(current_date, date):
            should_update = current_date.isoformat() != date_str
        else:
            should_update = True

        if should_update:
            data["date"] = date_str
            changed = True

        # Generate DOI if missing
        if generate_doi and "doi" not in data:
            data["doi"] = self._generate_doi()
            changed = True

        if changed:
            self._write_frontmatter(post_path, data, body)
            logger.info(f"Updated metadata for {post_path.name}")

        return changed

    def _generate_doi(self) -> str:
        """Generate a random Rogue Scholar DOI with a Crockford Base32 suffix and MOD 97-10 checksum."""
        number = secrets.randbits(40)
        n = number
        chars: list[str] = []
        while n > 0:
            n, rem = divmod(n, 32)
            chars.append(_CROCKFORD_BASE32[rem])
        base = "".join(reversed(chars)) or "0"
        checksum = 98 - ((100 * number) % 97)
        encoded = f"{base}{checksum:02d}".zfill(10)
        return f"10.59350/{encoded[:5]}-{encoded[5:]}"

    def _write_frontmatter(
        self,
        path: Path,
        data: dict[str, object],
        body: str,
    ) -> None:
        """Write YAML frontmatter and body back to *path* with stable formatting."""

        # Custom YAML dumper for consistent formatting
        class CustomDumper(yaml.SafeDumper):
            @override
            def increase_indent(
                self,
                flow: bool = False,
                indentless: bool = False,
            ) -> None:
                super().increase_indent(flow, False)

        new_front = yaml.dump(
            data,
            sort_keys=False,
            allow_unicode=True,
            default_style=None,
            indent=2,
            default_flow_style=False,
            width=float("inf"),
            Dumper=CustomDumper,
        )

        lines = new_front.split("\n")
        for i, line in enumerate(lines):
            if line.startswith("date:"):
                lines[i] = line.replace('"', "").replace("'", "")

        new_front = "\n".join(lines)
        new_content = f"---\n{new_front}---\n\n{body.lstrip()}"
        self.fs.write_text(path, new_content)
