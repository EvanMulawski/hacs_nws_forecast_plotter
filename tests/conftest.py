"""Shared fixtures."""

from pathlib import Path

import pytest


@pytest.fixture(autouse=True)
def auto_enable_custom_integrations(enable_custom_integrations):
    """Let Home Assistant load the integration under test."""


@pytest.fixture
def dwml() -> bytes:
    """Return a real NWS response."""
    return (Path(__file__).parent / "fixtures" / "dwml.xml").read_bytes()
