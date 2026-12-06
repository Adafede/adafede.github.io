"""Author service for ORCID and Scholia link injection."""

from __future__ import annotations

import re
from pathlib import Path

from bs4 import BeautifulSoup, Tag

from scripts.infrastructure import (
    FileSystem,
    HtmlProcessor,
    YamlLoader,
    get_logger,
)
from scripts.url_utils import url_has_host

logger = get_logger(__name__)


class AuthorService:
    """Handles author metadata enrichment (ORCID icons, Scholia links)."""

    # Official SVG assets from Scholia repository
    ORCID_SVG_URL: str = (
        "https://raw.githubusercontent.com/WDscholia/scholia/main/"
        "scholia/app/static/images/orcid.svg"
    )

    SCHOLIA_SVG_URL: str = (
        "https://raw.githubusercontent.com/WDscholia/scholia/main/"
        "scholia/app/static/images/scholia_logo.svg"
    )

    def __init__(
        self,
        filesystem: FileSystem,
        html_processor: HtmlProcessor,
        yaml_loader: YamlLoader,
    ):
        """Initialize author service.

        Args:
            filesystem: FileSystem instance
            html_processor: HtmlProcessor instance
            yaml_loader: YamlLoader instance
        """
        self.fs: FileSystem = filesystem
        self.html: HtmlProcessor = html_processor
        self.yaml: YamlLoader = yaml_loader

    def extract_author_metadata(self, qmd_path: Path) -> list[dict[str, str]]:
        """Extract author metadata from QMD file and metadata files.

        Args:
            qmd_path: Path to QMD file

        Returns:
            List of author metadata dictionaries
        """
        authors_by_key: dict[str, dict[str, str]] = {}

        # Load QMD frontmatter
        metadata = self.yaml.load_from_path(qmd_path)
        if not metadata or not isinstance(metadata, dict):
            return []

        # Load from metadata-files
        metadata_files = metadata.get("metadata-files", [])
        if isinstance(metadata_files, list):
            for metadata_path in metadata_files:
                metadata_doc = self.yaml.load_metadata_file(
                    metadata_path,
                    qmd_path.parent,
                )
                if metadata_doc and isinstance(metadata_doc, dict):
                    authors = self._parse_authors(metadata_doc)
                    self._merge_authors(authors_by_key, authors)

        # Apply authors from QMD frontmatter (overrides)
        qmd_authors = self._parse_authors(metadata)
        self._merge_authors(authors_by_key, qmd_authors)

        authors_data = list(authors_by_key.values())
        logger.debug(f"Extracted {len(authors_data)} authors from {qmd_path.name}")
        return authors_data

    def _parse_authors(
        self,
        doc: dict[str, object] | list[object],
    ) -> list[dict[str, str]]:
        """Parse author metadata from YAML document.

        Args:
            doc: YAML document dictionary

        Returns:
            List of author metadata dictionaries
        """
        if not doc or not isinstance(doc, dict):
            return []

        authors_data = []

        # Handle both 'author' (singular) and 'authors' (plural)
        author_field = doc.get("author")
        if author_field is None:
            author_field = doc.get("authors", [])

        # Normalize to list
        if isinstance(author_field, dict):
            author_field = [author_field]
        elif not isinstance(author_field, list):
            return []

        for author in author_field:
            if not isinstance(author, dict):
                continue

            # Copy all author fields
            author_info = author.copy()

            # Normalize name field
            name = author.get("name")
            computed_name: str | None = None

            if isinstance(name, dict):
                # Prefer explicit literal form
                literal = name.get("literal")
                if isinstance(literal, str) and literal.strip():
                    computed_name = literal.strip()
                else:
                    given = name.get("given", "")
                    family = name.get("family", "")
                    computed_name = f"{given} {family}".strip()
            elif isinstance(name, str):
                computed_name = name.strip()

            if not computed_name:
                continue

            author_info["_computed_name"] = computed_name
            authors_data.append(author_info)

        return authors_data

    def _merge_authors(
        self,
        authors_by_key: dict[str, dict[str, str]],
        new_authors: list[dict[str, str]],
    ) -> None:
        """Merge authors into dictionary by id or name.

        Args:
            authors_by_key: Dictionary to merge into
            new_authors: New authors to merge
        """
        for author in new_authors:
            key = author.get("id") or author.get("_computed_name")
            if not key:
                continue

            if key in authors_by_key:
                authors_by_key[key].update(author)
            else:
                authors_by_key[key] = author.copy()

    def inject_into_html(
        self,
        qmd_path: Path,
        html_path: Path,
    ) -> int:
        """Inject ORCID icons and Scholia links into HTML.

        Args:
            qmd_path: Path to QMD source file
            html_path: Path to HTML output file

        Returns:
            Number of enrichments made
        """
        # Extract author metadata
        authors = self.extract_author_metadata(qmd_path)
        if not authors:
            logger.debug(f"No authors found for {qmd_path.name}")
            return 0

        # Load HTML
        soup = self.html.load_from_path(html_path)
        if soup is None:
            return 0

        # Inject links
        enriched_count = self._inject_author_links(soup, authors)

        # Save if changed
        if enriched_count > 0:
            self.html.save_to_path(soup, html_path)
            logger.info(
                f"Injected author links for {enriched_count} author(s) in {html_path.name}",
            )

        return enriched_count

    def _inject_author_links(
        self,
        soup: BeautifulSoup,
        authors: list[dict[str, str]],
    ) -> int:
        """Inject ORCID and Scholia links for authors.

        Args:
            soup: BeautifulSoup object
            authors: List of author metadata dictionaries

        Returns:
            Number of enrichments made
        """
        enriched_count = 0

        # Find author elements
        author_elements = self._find_author_elements(soup)

        for author_elem in author_elements:
            author_text = author_elem.get_text(" ").strip()

            # Find matching author data
            author_data = self._find_author_data(author_text, authors)

            if author_data:
                # Add ORCID icon
                orcid = author_data.get("orcid")
                if orcid and self._inject_orcid_icon(soup, author_elem, orcid):
                    enriched_count += 1

                # Add Scholia link
                qid = author_data.get("qid")
                if qid and self._inject_scholia_link(soup, author_elem, qid):
                    enriched_count += 1

        return enriched_count

    def _find_author_elements(self, soup: BeautifulSoup) -> list[Tag]:
        """Find unique author-related elements in document order."""
        seen: set[int] = set()
        author_elements: list[Tag] = []
        for cls in ("author", "quarto-title-author-name", "author-meta"):
            for elem in soup.find_all(class_=cls):
                elem_id = id(elem)
                if elem_id not in seen:
                    seen.add(elem_id)
                    author_elements.append(elem)
        return author_elements

    def _find_author_data(
        self,
        author_text: str,
        authors: list[dict[str, str]],
    ) -> dict[str, str] | None:
        """Find author data by name.

        Args:
            author_text: Author text from HTML
            authors: List of author metadata

        Returns:
            Author data or None
        """
        author_text_lower = author_text.lower()

        for author in authors:
            computed_name = author.get("_computed_name", "")
            if author_text_lower == computed_name.lower():
                return author

        matches = [
            author
            for author in authors
            if re.search(
                r"\b" + re.escape(author.get("_computed_name", "")) + r"\b",
                author_text_lower,
                re.IGNORECASE,
            )
        ]
        if matches:
            return max(matches, key=lambda a: len(a.get("_computed_name", "")))

        return None

    def _inject_orcid_icon(
        self,
        soup: BeautifulSoup,
        element,
        orcid: str,
    ) -> bool:
        """Inject ORCID icon into element; returns False if already up to date."""
        existing_link = element.find(
            "a",
            href=lambda href: url_has_host(href, "orcid.org"),
        )

        expected_url = f"https://orcid.org/{orcid}"
        if existing_link is not None:
            raw_classes = existing_link.get("class") or []
            classes = (
                raw_classes.split()
                if isinstance(raw_classes, str)
                else [str(c) for c in raw_classes]
            )
            img = existing_link.find("img")
            if (
                existing_link.get("href") == expected_url
                and "orcid-link" in classes
                and img is not None
                and img.get("src") == self.ORCID_SVG_URL
            ):
                return False

        self._remove_existing_orcid_icons(element)

        orcid_img = (
            f'<img src="{self.ORCID_SVG_URL}" alt="ORCID" '
            f'style="height:1em; vertical-align:middle; margin-left:0.25em;" />'
        )

        if existing_link is not None:
            raw_classes = existing_link.get("class") or []
            classes = (
                raw_classes.split()
                if isinstance(raw_classes, str)
                else [str(c) for c in raw_classes]
            )
            if "orcid-link" not in classes:
                classes.append("orcid-link")
            existing_link.clear()
            existing_link.append(BeautifulSoup(orcid_img, "html.parser"))
            existing_link["class"] = classes
            existing_link["target"] = "_blank"
            existing_link["rel"] = "noopener noreferrer"
            existing_link["title"] = f"ORCID: {orcid}"
            existing_link["href"] = expected_url
            return True

        # Create new ORCID link
        orcid_attrs: dict[str, str] = {
            "class": "orcid-link",
            "target": "_blank",
            "rel": "noopener noreferrer",
            "title": f"ORCID: {orcid}",
        }
        orcid_link = soup.new_tag("a", href=expected_url, attrs=orcid_attrs)
        _ = orcid_link.append(BeautifulSoup(orcid_img, "html.parser"))
        element.append(" ")
        element.append(orcid_link)

        logger.debug(f"Added ORCID icon for {orcid}")
        return True

    def _inject_scholia_link(
        self,
        soup: BeautifulSoup,
        element,
        qid: str,
    ) -> bool:
        """Inject Scholia link into element.

        Args:
            soup: BeautifulSoup object
            element: Element to inject into
            qid: Wikidata QID

        Returns:
            True if injected, False otherwise
        """
        # Check if already has Scholia link
        existing_link = element.find(
            "a",
            href=lambda href: url_has_host(
                href,
                "scholia.toolforge.org",
                "scholia.wiki",
            ),
        )
        if existing_link:
            return False

        scholia_url = f"https://qlever.scholia.wiki/author/{qid}"
        scholia_img = (
            f'<img src="{self.SCHOLIA_SVG_URL}" alt="Scholia" '
            f'style="height:1em; vertical-align:middle; margin-left:0.25em;" />'
        )

        scholia_attrs: dict[str, str] = {
            "class": "scholia-link",
            "target": "_blank",
            "rel": "noopener noreferrer",
            "title": f"Scholia profile: {qid}",
        }
        link = soup.new_tag("a", href=scholia_url, attrs=scholia_attrs)
        _ = link.append(BeautifulSoup(scholia_img, "html.parser"))

        element.append(" ")
        element.append(link)

        logger.debug(f"Added Scholia link for {qid}")
        return True

    def _remove_existing_orcid_icons(self, element) -> None:
        """Remove existing ORCID icon elements.

        Args:
            element: Element to clean
        """
        # Remove icon tags
        for tag in element.find_all("i"):
            classes = tag.get("class", [])
            if (
                any(cls.startswith("ai") for cls in classes)
                or "orcid" in " ".join(classes).lower()
            ):
                tag.decompose()

        # Remove SVG tags
        for svg in element.find_all("svg"):
            aria_label = svg.get("aria-label", "")
            if "orcid" in aria_label.lower():
                svg.decompose()

        # Remove existing ORCID images
        for img in element.find_all("img"):
            src = (img.get("src") or "").lower()
            alt = (img.get("alt") or "").lower()
            if "orcid" in src or "orcid" in alt:
                img.decompose()
