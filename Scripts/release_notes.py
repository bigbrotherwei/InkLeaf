"""Read the versioned bullet list displayed on GitHub and in the macOS update window."""
import argparse
from html import escape
from pathlib import Path
import re

NOTES_DIR = Path(__file__).resolve().parents[1] / "ReleaseNotes"
SECTIONS = ("功能更新", "问题修复")


def read_notes(tag, directory=NOTES_DIR):
    if not re.fullmatch(r"v(?:[0-9]+(?:\.[0-9]+){0,2}-[1-9][0-9]*|[0-9]+\.[0-9]+\.[0-9]+)", tag):
        raise ValueError(f"Invalid release tag: {tag}")
    path = directory / f"{tag}.md"
    if not path.is_file():
        raise ValueError(f"Missing release notes: {path}")
    sections = {}
    section = None
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line:
            continue
        if line.startswith("## "):
            section = line[3:]
            if section not in SECTIONS or section in sections:
                raise ValueError(f"Unexpected or repeated release notes heading in {path}: {line}")
            sections[section] = []
        elif section and line.startswith("- "):
            sections[section].append(line[2:].strip())
        else:
            raise ValueError(f"Expected a section heading or a bullet in {path}: {line}")
    if not sections or not all(sections.values()):
        raise ValueError(f"Each included section needs at least one change in {path}")
    return {name: sections[name] for name in SECTIONS if name in sections}


def notes_html(notes):
    return "".join(f"<h3>{escape(title)}</h3><ul>" + "".join(f"<li>{escape(note)}</li>" for note in bullets) + "</ul>"
                   for title, bullets in notes.items())


def set_description(item, notes):
    doc = item.ownerDocument
    description = doc.createElement("description")
    description.appendChild(doc.createCDATASection(notes_html(notes)))
    old = next((child for child in item.childNodes if child.nodeName == "description"), None)
    if old is None:
        item.appendChild(description)
    else:
        item.replaceChild(description, old)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--notes-dir", type=Path, default=NOTES_DIR)
    args = parser.parse_args()
    try:
        sections = read_notes(args.tag, args.notes_dir)
        print("\n\n".join(f"## {title}\n\n" + "\n".join(f"- {note}" for note in bullets)
                         for title, bullets in sections.items()))
    except ValueError as error:
        parser.exit(1, f"{error}\n")
