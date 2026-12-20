"""CLI entry point for `uv run python -m scripts.build.content`."""

from __future__ import annotations

import logging

from scripts.build.content import migrate

logger = logging.getLogger(__name__)


def main() -> int:
    """Sync authored content into `build/content/`."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    logger.info("Migrating content -> build/content/")
    migrate()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
