"""Pure helpers: where a lesson's sections begin and end, and which block a
quote comes from. No database, so they are unit-tested on their own.

A lesson's extracted text is a flat list of blocks (heading, paragraph,
image). A section is a heading and every block up to the next heading --
what the table of contents has always shown. Blocks before the first heading
form an untitled opening section, so every block belongs to exactly one
section.
"""

from dataclasses import dataclass
from typing import Any

from app.documents.diffing import hash_bytes

# Stands in for a heading's hash on the untitled opening section, so it can be
# matched across a text replace like any other section.
OPENING_SECTION_KEY = "__opening__"


@dataclass(frozen=True)
class SectionSpan:
    title: str | None
    # Identifies the section across a text replace: the hash of its heading.
    key: str
    start_block: int
    end_block: int  # exclusive


def normalise(text: str) -> str:
    """Whitespace-insensitive text, as quotes are compared against a lesson
    (line breaks in an import file are not a mismatch)."""
    return " ".join(text.split())


def derive_sections(blocks: list[dict[str, Any]]) -> list[SectionSpan]:
    """The sections of a lesson's blocks, in order. An empty lesson has none;
    a lesson with no headings is one untitled section."""
    starts: list[tuple[int, str | None, str]] = []
    for index, block in enumerate(blocks):
        text = normalise(block.get("text") or "")
        if block.get("type") == "heading" and text:
            starts.append((index, text, hash_bytes(text.encode())))
    if not blocks:
        return []
    if not starts or starts[0][0] > 0:
        starts.insert(0, (0, None, OPENING_SECTION_KEY))
    spans: list[SectionSpan] = []
    for position, (start, title, key) in enumerate(starts):
        end = starts[position + 1][0] if position + 1 < len(starts) else len(blocks)
        spans.append(SectionSpan(title=title, key=key, start_block=start, end_block=end))
    return spans


def block_of_quotes(blocks: list[dict[str, Any]], quotes: list[str]) -> int | None:
    """The block holding the first quote the text contains, or None when none
    of them is found -- where "See in lesson" would take the learner."""
    texts = [normalise(block.get("text") or "") for block in blocks]
    for quote in quotes:
        wanted = normalise(quote)
        if not wanted:
            continue
        for index, text in enumerate(texts):
            if wanted in text:
                return index
    return None


def span_of_block(spans: list[SectionSpan], block_index: int) -> int | None:
    """Which span (by position) covers `block_index`."""
    for position, span in enumerate(spans):
        if span.start_block <= block_index < span.end_block:
            return position
    return None
