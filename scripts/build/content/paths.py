"""Centralized filesystem paths for the site build pipeline."""

from __future__ import annotations

from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[3]

CONTENT_DIR = PROJECT_ROOT / "content"
POSTS_DIR = CONTENT_DIR / "posts"
ARTICLES_DIR = CONTENT_DIR / "articles"
TALKS_DIR = CONTENT_DIR / "talks"
TEACHING_DIR = CONTENT_DIR / "teaching"
VARIA_DIR = CONTENT_DIR / "varia"
CV_DIR = CONTENT_DIR / "cv"
ENTITIES_DIR = CONTENT_DIR / "entities"

STATIC_DIR = PROJECT_ROOT / "static"
DATA_DIR = PROJECT_ROOT / "data"

BUILD_DIR = PROJECT_ROOT / "build"
BUILD_CONTENT_DIR = BUILD_DIR / "content"
BUILD_ASSETS_DIR = BUILD_DIR / "assets"
BUILD_INCLUDES_DIR = BUILD_DIR / "includes"
BUILD_PDFS_DIR = BUILD_DIR / "pdfs"

DIST_DIR = PROJECT_ROOT / "dist"
