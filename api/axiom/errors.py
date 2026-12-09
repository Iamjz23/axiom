"""Small problem type so routes answer with one stable envelope."""

from __future__ import annotations


class ApiProblem(Exception):
    def __init__(self, status: int, code: str, message: str, details: dict | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        # Optional structured detail a client can act on (e.g. the stage counters
        # behind an unavailable fallback).
        self.details = details
