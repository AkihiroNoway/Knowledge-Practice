"""原稿の中間データ構造。Markdown -> Deck -> (PPTX, DOCX) の共通正本。"""
from __future__ import annotations
from dataclasses import dataclass, field, asdict
from typing import List, Optional, Tuple


@dataclass
class Bullets:
    items: List[Tuple[int, str]]          # (階層0/1, 文字列)
    ordered: bool = False
    kind: str = "bullets"


@dataclass
class Paragraph:
    text: str
    kind: str = "paragraph"


@dataclass
class Table:
    header: List[str]
    rows: List[List[str]]
    align: List[str]                      # "left" | "right" | "center" | "auto"
    caption: str = ""
    kind: str = "table"


@dataclass
class Diagram:
    type: str                             # "flow" | "stack"
    rows: list                            # flow: [[(node, edge_label_to_next|None), ...], ...] / stack: [(name, desc)]
    kind: str = "diagram"


@dataclass
class Code:
    lang: str
    text: str
    kind: str = "code"


@dataclass
class Exercise:
    title: str
    blocks: list
    kind: str = "exercise"


@dataclass
class Answer:
    title: str
    blocks: list
    kind: str = "answer"


@dataclass
class Slide:
    title: str
    line: int
    key_message: str = ""
    blocks: list = field(default_factory=list)
    notes: str = ""
    source: str = ""


@dataclass
class Chapter:
    title: str
    line: int
    slides: List[Slide] = field(default_factory=list)


@dataclass
class Issue:
    level: str        # "error" | "warning" | "info"
    line: int
    message: str


@dataclass
class Deck:
    meta: dict
    chapters: List[Chapter]
    issues: List[Issue] = field(default_factory=list)

    def all_slides(self):
        for ch in self.chapters:
            for s in ch.slides:
                yield ch, s

    def to_dict(self):
        return asdict(self)
