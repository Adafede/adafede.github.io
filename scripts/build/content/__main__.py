"""CLI entry point for `uv run python -m scripts.build.content`."""

from __future__ import annotations

import argparse
import logging

from scripts.build.content import migrate

logger = logging.getLogger(__name__)


def main() -> int:
    """Sync authored content into `build/content/`."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--clean",
        action="store_true",
        help="remove generated files and exit",
    )
    args = parser.parse_args()
    logger.info("Migrating content -> build/content/")
    migrate(clean=args.clean)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
