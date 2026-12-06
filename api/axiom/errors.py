"""Small problem type so routes answer with one stable envelope."""

from __future__ import annotations


class ApiProblem(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
