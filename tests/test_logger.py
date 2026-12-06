"""Logging configuration."""

import logging

import pytest

from scripts.infrastructure.logger import setup_logging


def test_an_unknown_level_names_the_ones_that_exist():
    """A typo in a caller's level names the valid logging levels."""
    with pytest.raises(ValueError, match=r"Unknown logging level 'LOUD'.*INFO"):
        setup_logging(level="LOUD")


def test_a_known_level_is_applied():
    root = logging.getLogger()
    prev_level = root.level
    prev_handlers = root.handlers[:]
    setup_logging(level="debug")
    try:
        assert root.level == logging.DEBUG
    finally:
        root.setLevel(prev_level)
        root.handlers[:] = prev_handlers
