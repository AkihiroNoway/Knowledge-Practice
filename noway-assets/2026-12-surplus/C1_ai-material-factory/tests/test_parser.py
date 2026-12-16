from mfactory.md_parser import parse
from mfactory.model import Answer, Bullets, Code, Diagram, Exercise, Table


def test_sample_structure(sample_deck):
    d = sample_deck
    assert d.meta["title"].startswith("Git入門")
    assert [c.title for c in d.chapters] == ["Gitの全体像", "共有と協働"]
    slides = [s for _, s in d.all_slides()]
    assert len(slides) == 8
    assert not [i for i in d.issues if i.level == "error"]
    assert all(s.key_message for s in slides)


def test_blocks(sample_deck):
    s = {s.title: s for _, s in sample_deck.all_slides()}
    flow = s["Gitの3つの領域"].blocks[0]
    assert isinstance(flow, Diagram) and flow.type == "flow"
    assert flow.rows[0][0] == ("作業ツリー", "git add")
    assert flow.rows[0][-1] == ("リモートリポジトリ", None)
    t = s["主要コマンドと役割"].blocks[0]
    assert isinstance(t, Table) and t.header == ["コマンド", "役割", "対象の領域"] and len(t.rows) == 5
    assert s["主要コマンドと役割"].source.startswith("参考")
    kinds = [type(b) for b in s["最初のコミットまでの手順"].blocks]
    assert kinds == [Code, Exercise, Answer]
    assert "演習10分" in s["最初のコミットまでの手順"].notes
    stack = s["協働の流れを層で捉える"].blocks[0]
    assert stack.type == "stack" and stack.rows[0] == ("レビューと統合", "プルリクエストで確認してから main に統合")
    b = s["ブランチで作業を分ける"].blocks[0]
    assert isinstance(b, Bullets) and (1, "統合の方法には merge と rebase がある") in b.items
    ans = s["演習: ブランチを作って統合する"].blocks[1]
    assert isinstance(ans.blocks[0], Bullets) and ans.blocks[0].ordered


def test_errors_detected():
    d = parse("# 章\n## スライド\n```diagram cycle\nA\n```\n| a | b |\n| x | y |\n::: foo\nz\n:::\n")
    msgs = " ".join(i.message for i in d.issues if i.level == "error")
    assert "title" in msgs
    assert "未対応の図" in msgs
    assert "区切り行" in msgs
    assert "未対応の区画" in msgs


def test_warnings_for_density():
    body = "\n".join(f"- 項目{i}" for i in range(9))
    d = parse(f"---\ntitle: t\n---\n# 章\n## s\n> {'長' * 70}\n{body}\n")
    msgs = " ".join(i.message for i in d.issues)
    assert "キーメッセージ" in msgs and "箇条書き" in msgs


def test_unclosed_fence_and_div():
    d = parse("---\ntitle: t\n---\n# 章\n## s\n```python\nx=1\n::: notes\nabc\n")
    assert any("閉じていません" in i.message for i in d.issues)


# ---- 別視点レビューの回帰テスト
def test_headings_inside_notes_are_not_split():
    d = parse("---\ntitle: t\n---\n# 章\n## s\n> 要点\n::: notes\n# これは見出しではない\n---\n## これも違う\n:::\n- 本文\n")
    assert len(d.chapters) == 1 and len(d.chapters[0].slides) == 1
    s = d.chapters[0].slides[0]
    assert "# これは見出しではない" in s.notes and "## これも違う" in s.notes
    assert s.blocks and s.blocks[0].items == [(0, "本文")]


def test_bom_utf8(tmp_path):
    from mfactory.md_parser import parse_file
    p = tmp_path / "bom.md"
    p.write_bytes("---\ntitle: BOM\n---\n# 章\n## s\n- a\n".encode("utf-8-sig"))
    d = parse_file(p)
    assert d.meta["title"] == "BOM" and not [i for i in d.issues if i.level == "error"]


def test_line_numbers_after_div_removed():
    text = "---\ntitle: t\n---\n# 章\n## s\n::: notes\na\nb\nc\nd\n:::\n| a | b |\n| x | y |\n"
    d = parse(text)
    err = [i for i in d.issues if "区切り行" in i.message][0]
    assert err.line == 12
