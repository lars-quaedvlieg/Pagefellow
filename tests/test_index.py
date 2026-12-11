import os
import time
from pathlib import Path

from pagefellow.index import Index, title_of


def write(root: Path, path: str, text: str) -> Path:
    file = root / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text)
    return file


def settle(file: Path) -> None:
    """Dates the file back, past the time a change could hide in the same timestamp."""
    os.utime(file, ns=(time.time_ns() - 10**10,) * 2)


def test_title_is_the_first_heading_on_its_own_line():
    assert title_of("#\nText\n# Real", "file") == "Real"  # a bare `#` isn't a heading
    assert title_of("# Closed ##", "file") == "Closed"
    assert title_of("no heading", "file") == "file"


def test_the_tree_is_the_folders_and_pages_by_title(tmp_path: Path):
    write(tmp_path, "b.md", "# Alpha")
    write(tmp_path, "a.md", "# Beta")
    write(tmp_path, "notes/index.md", "# Zed notes")
    write(tmp_path, "notes/fourier.md", "# Fourier")
    write(tmp_path, ".comments/a.json", "{}")  # hidden: not pages
    write(tmp_path, "notes/draft.txt", "not Markdown")
    write(tmp_path, "odd name.md", "# Not a page name")
    (tmp_path / "empty").mkdir()
    (tmp_path / "loop").symlink_to(tmp_path)  # a folder link would never end
    tree = Index(tmp_path).tree()
    assert [(p.path, p.title) for p in tree.pages] == [("b", "Alpha"), ("a", "Beta")]
    assert [f.path for f in tree.folders] == ["empty", "notes"]
    assert [p.path for p in tree.folders[1].pages] == ["notes/index", "notes/fourier"]  # the index page first


def test_a_link_to_a_file_outside_isnt_a_page(tmp_path: Path):
    outside = write(tmp_path, "outside/secret.md", "# Secret")
    content = tmp_path / "content"
    write(content, "a.md", "# A")
    (content / "b.md").symlink_to(write(content, "real.md", "# Real"))
    (content / "c.md").symlink_to(outside)
    assert [p.path for p in Index(content).pages()] == ["a", "b", "real"]  # the same title: by name


def test_follows_files_changed_by_anyone(tmp_path: Path):
    index = Index(tmp_path)
    assert index.pages() == []
    file = write(tmp_path, "a.md", "# First")
    assert [p.title for p in index.pages()] == ["First"]
    file.write_text("# Second, longer")
    assert [p.title for p in index.pages()] == ["Second, longer"]
    file.unlink()
    assert index.pages() == []


def test_sees_a_change_that_kept_the_size_and_the_timestamp(tmp_path: Path):
    file = write(tmp_path, "a.md", "# One")
    index = Index(tmp_path)
    stat = file.stat()
    assert index.search("one")
    with file.open("r+") as f:  # in place: the same inode
        f.write("# Two")
    os.utime(file, ns=(stat.st_atime_ns, stat.st_mtime_ns))
    assert index.search("two") and not index.search("one")


def test_reads_only_files_that_changed(tmp_path: Path, monkeypatch):
    settle(write(tmp_path, "a.md", "# A"))
    settle(write(tmp_path, "b.md", "# B"))
    index = Index(tmp_path)
    index.refresh()
    read = []
    monkeypatch.setattr(Path, "read_text", lambda self, **_: read.append(self.name) or "# B again")
    settle(write(tmp_path, "b.md", "# B, changed"))
    index.refresh()
    assert read == ["b.md"]


def test_search_finds_lines_and_ranks_title_matches_first(tmp_path: Path):
    write(tmp_path, "a.md", "# Options\n\nSome text\nA call option, a put option\n")
    write(tmp_path, "notes/b.md", "# Notes\n\nOPTION one\noption two\noption three\n")
    hits = Index(tmp_path).search("option")
    assert [hit.path for hit in hits] == ["a", "notes/b"]  # title match first, despite fewer matches
    assert [(m.line, m.text) for m in hits[0].matches] == [(1, "# Options"), (4, "A call option, a put option")]
    assert len(hits[1].matches) == 3


def test_search_finds_any_piece_of_text_ignoring_case(tmp_path: Path):
    write(tmp_path, "a.md", '# Straße\n\nSay "hi" to $x^2$ — Écoute\n')
    index = Index(tmp_path)
    for query in ["STRASSE", "ße", "x", 'y "hi"', "x^2$", "ÉCOU", "coute"]:
        assert [hit.path for hit in index.search(query)] == ["a"], query
    assert index.search("hi to") == []
    assert index.search("   ") == []


def test_ties_keep_tree_order(tmp_path: Path):
    for name in ["c", "a", "b"]:
        write(tmp_path, f"{name}.md", f"# {name.upper()}\n\nword\n")
    assert [hit.path for hit in Index(tmp_path).search("word")] == ["a", "b", "c"]


def test_mentioned_is_exact(tmp_path: Path):
    write(tmp_path, "a.md", "![chart](/.files/chart-0123abcd.png)\n")
    index = Index(tmp_path)
    assert index.mentioned(["/.files/chart-0123abcd.png", "/.files/CHART-0123abcd.png", "/.files/c.png", "/.files/x"]) == {
        "/.files/chart-0123abcd.png"
    }


def test_folders_show_their_title_and_settings(tmp_path: Path):
    write(tmp_path, "notes/index.md", "# My notes")
    write(tmp_path, "notes/a.md", "# A")
    write(tmp_path, "notes/b.md", "# B")
    write(tmp_path, "notes/sub/x.md", "# X")
    write(tmp_path, "notes/.folder.yaml", "space: true\norder: [b, gone, sub, a]\n")
    write(tmp_path, "broken/.folder.yaml", "order: [unclosed\n")  # read as defaults
    index = Index(tmp_path)
    broken, notes = index.tree().folders
    assert (notes.title, notes.space, notes.order) == ("My notes", True, ["b", "sub/", "a"])
    assert (broken.title, broken.space, broken.order) == ("broken", False, [])
    settle(write(tmp_path, "notes/.folder.yaml", "order: [a]\n"))
    assert index.tree().folders[1].order == ["a", "sub/", "b"]  # the rest: folders first, then by title
    assert set(index.folder_settings()) == {"notes", "broken"}
