"""Run from this directory with python -m unittest -v."""

import unittest
from hashlib import sha256

from axiom.grounding import Excerpt, locate_quote, verify_candidate


class GroundingTests(unittest.TestCase):
    phrase = "Buyer approval is required."

    def test_unicode_before_and_inside_quote_uses_absolute_code_points(self):
        prefix = "🧾 PRÉP\r\n"
        quote = "Épreuve 🖨️ acceptée."
        text = prefix + quote + "\nFin."
        view = Excerpt(text, len(prefix) - 2, len(text))
        status, anchor = verify_candidate({("src1v1", "e1"): view}, "src1v1", "e1", quote)
        self.assertEqual(status, "matched")
        self.assertEqual((anchor.start, anchor.end), (len(prefix), len(prefix) + len(quote)))
        self.assertEqual(text[anchor.start:anchor.end], anchor.literal_quote)
        self.assertEqual(anchor.source_hash, sha256(text.encode("utf-8")).hexdigest())

    def test_repeated_phrase_within_excerpt_is_ambiguous(self):
        text = self.phrase + " " + self.phrase
        self.assertEqual(locate_quote(text, 0, len(text), self.phrase), ("ambiguous", None))

    def test_overlapping_occurrences_are_ambiguous(self):
        self.assertEqual(locate_quote("a" * 9, 0, 9, "a" * 8), ("ambiguous", None))

    def test_only_one_occurrence_in_selected_excerpt(self):
        text = self.phrase + " " + self.phrase
        start = len(self.phrase) + 1
        self.assertEqual(locate_quote(text, start, len(text), self.phrase),
                         ("matched", (start, len(text))))

    def test_wrong_source_version_or_excerpt_is_not_searched(self):
        packet = {("v1", "e1"): Excerpt(self.phrase, 0, len(self.phrase))}
        for source, excerpt in [("v2", "e1"), ("v1", "e2")]:
            with self.subTest(source=source, excerpt=excerpt):
                self.assertEqual(verify_candidate(packet, source, excerpt, self.phrase),
                                 ("invalid_reference", None))

    def test_phrase_in_unshared_part_of_source_is_missing(self):
        text = self.phrase + " Packing note."
        view = Excerpt(text, len(self.phrase), len(text))
        self.assertEqual(verify_candidate({("v1", "e1"): view}, "v1", "e1", self.phrase),
                         ("missing", None))

    def test_case_whitespace_and_unicode_normalization_are_significant(self):
        text = "Épreuve de\r\ncontrôle."
        for changed in [text.lower(), text.replace("\r\n", " "), text.replace("É", "E\u0301")]:
            with self.subTest(changed=changed):
                self.assertEqual(locate_quote(text, 0, len(text), changed), ("missing", None))

    def test_empty_too_short_too_long_and_invalid_ranges(self):
        text = "12345678" + " " * 233
        for quote in ["", "1234567", " " * 12, text]:
            with self.subTest(length=len(quote)):
                self.assertEqual(locate_quote(text, 0, len(text), quote), ("missing", None))
        for start, end in [(-1, 9), (0, 0), (0, len(text) + 1), (8, 1)]:
            with self.subTest(start=start, end=end):
                self.assertEqual(locate_quote(text, start, end, "12345678"), ("missing", None))

    def test_context_change_produces_a_new_hash_even_when_quote_is_unchanged(self):
        first = "In pilot jobs: " + self.phrase
        second = "In standard jobs: " + self.phrase
        packet = {("v1", "e"): Excerpt(first, 0, len(first)),
                  ("v2", "e"): Excerpt(second, 0, len(second))}
        _, a = verify_candidate(packet, "v1", "e", self.phrase)
        _, b = verify_candidate(packet, "v2", "e", self.phrase)
        self.assertEqual(a.literal_quote, b.literal_quote)
        self.assertNotEqual(a.source_hash, b.source_hash)
        self.assertNotEqual(a.source_version_id, b.source_version_id)


if __name__ == "__main__":
    unittest.main()
