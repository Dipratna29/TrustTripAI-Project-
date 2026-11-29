"""
Test isolation: no test may reach the live Supabase project from the developer's .env.
Anything that forgets to mock get_supabase fails loudly instead of writing production data.
"""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from database import supabase_client  # noqa: E402


@pytest.fixture(autouse=True)
def _block_live_database(monkeypatch):
    def refuse(*_args, **_kwargs):
        raise RuntimeError("Tests must not connect to the live database; mock get_supabase instead.")

    monkeypatch.setattr(supabase_client, "_supabase_client", None)
    monkeypatch.setattr(supabase_client, "create_client", refuse)
    yield
