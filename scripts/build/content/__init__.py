"""Sync authored Quarto content under `content/` into `build/content/`."""

from __future__ import annotations

import logging

from scripts.build.content.articles import migrate_articles
from scripts.build.content.cv import migrate_cv
from scripts.build.content.entities import collect_entities
from scripts.build.content.events import migrate_events
from scripts.build.content.posts import migrate_posts
from scripts.build.content.varia import migrate_varia

logger = logging.getLogger(__name__)


def migrate() -> int:
    """Migrate all site content sections into `build/content/`."""
    authors_all, affils_all = collect_entities()
    written = 0
    written += migrate_posts()
    written += migrate_events()
    written += migrate_varia()
    written += migrate_articles(affils_all)
    written += migrate_cv()

    logger.info(
        "\n%d authors, %d affiliations in registry",
        len(authors_all),
        len(affils_all),
    )
    logger.info("%d file(s) migrated into build/content/", written)
    return written
