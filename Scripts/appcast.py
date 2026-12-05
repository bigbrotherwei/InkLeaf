"""Merge entries without losing Sparkle enclosures, delta signatures, CDATA or other channels."""
import re
from xml.dom import Node, minidom


SPARKLE = "http://www.andymatuschak.org/xml-namespaces/sparkle"


def elements(parent, tag, ns=None):
    return [item for item in parent.childNodes if item.nodeType == Node.ELEMENT_NODE
            and item.namespaceURI == ns and item.localName == tag]


def field(item, tag, ns=None):
    nodes = elements(item, tag, ns)
    if not nodes:
        return ""
    return "".join(node.data for node in nodes[0].childNodes
                   if node.nodeType in (Node.TEXT_NODE, Node.CDATA_SECTION_NODE)).strip()


def build_of(item):
    enclosures = elements(item, "enclosure")
    build = field(item, "version", SPARKLE) or (enclosures[0].getAttributeNS(SPARKLE, "version") if enclosures else "")
    if not re.fullmatch(r"[1-9][0-9]*", build):
        raise ValueError("Expected an integer CFBundleVersion in the InkLeaf appcast")
    return int(build)


def refresh_description(existing, incoming):
    current = elements(existing, "description")
    desired = elements(incoming, "description")
    if not desired:
        return False
    if len(desired) != 1 or len(current) > 1:
        raise ValueError("Expected one release description per update")
    if current and current[0].toxml() == desired[0].toxml():
        return False
    replacement = existing.ownerDocument.importNode(desired[0], deep=True)
    if current:
        existing.replaceChild(replacement, current[0])
    else:
        existing.appendChild(replacement)
    return True


class Appcast:
    def __init__(self, raw):
        self.document = minidom.parseString(raw)
        channels = elements(self.document.documentElement, "channel")
        if self.document.documentElement.tagName != "rss" or len(channels) != 1:
            raise ValueError("Expected one RSS channel in the appcast")
        self.channel = channels[0]

    @property
    def items(self):
        return elements(self.channel, "item")

    def matches(self, item):
        build = build_of(item)
        return [old for old in self.items if build_of(old) == build and
                field(old, "channel", SPARKLE) == field(item, "channel", SPARKLE)]

    def put(self, item):
        same = self.matches(item)
        if len(same) > 1:
            raise ValueError("Multiple updates for the same build and channel")
        old_archives = elements(same[0], "enclosure") if same else []
        if old_archives:
            archives = elements(item, "enclosure")
            if not archives:
                return False
            if (item.getAttribute("data-inkleaf") == same[0].getAttribute("data-inkleaf") == "signed-dmg"
                    and len(archives) == len(old_archives) == 1
                    and dict(archives[0].attributes.items()) == dict(old_archives[0].attributes.items())
                    and all(field(item, key, ns) == field(same[0], key, ns) for key, ns in
                            (("link", None), ("minimumSystemVersion", SPARKLE), ("shortVersionString", SPARKLE)))):
                return refresh_description(same[0], item)
            raise ValueError("A different downloadable update already exists for this build")
        # A late-finishing release cannot replace a more recent notice for the same
        # macOS floor. Different minimum versions remain useful to older machines.
        generated = item.getAttribute("data-inkleaf") == "manual-download"
        peers = [old for old in self.items if generated and old.getAttribute("data-inkleaf") == "manual-download" and
                 not elements(old, "enclosure") and field(old, "channel", SPARKLE) == field(item, "channel", SPARKLE) and
                 field(old, "minimumSystemVersion", SPARKLE) == field(item, "minimumSystemVersion", SPARKLE)]
        if any(build_of(old) > build_of(item) for old in peers):
            return False
        # Importing a node between XML documents does not copy namespace declarations from its former root.
        entry = self.document.importNode(item, deep=True)
        if self.document.documentElement.getAttribute("xmlns:sparkle") != SPARKLE:
            entry.setAttribute("xmlns:sparkle", SPARKLE)
        if same:
            if not elements(item, "enclosure") and all(field(same[0], name, namespace) == field(item, name, namespace)
                    for name, namespace in (("link", None), ("shortVersionString", SPARKLE), ("minimumSystemVersion", SPARKLE))):
                return refresh_description(same[0], item)
            self.channel.replaceChild(entry, same[0])
        else:
            before = next((old for old in self.items if build_of(old) < build_of(entry)), None)
            if before is not None:
                self.channel.insertBefore(entry, before)
                self.channel.insertBefore(self.document.createTextNode("\n    "), before)
            else:
                last = self.channel.lastChild
                whitespace = last if last and last.nodeType == Node.TEXT_NODE and not last.data.strip() else None
                self.channel.insertBefore(self.document.createTextNode("\n    "), whitespace)
                self.channel.insertBefore(entry, whitespace)
        for old in peers:
            if build_of(old) < build_of(item):
                pad = old.previousSibling
                if pad is not None and pad.nodeType == Node.TEXT_NODE and not pad.data.strip():
                    self.channel.removeChild(pad)
                self.channel.removeChild(old)
        return True

    def xml(self):
        return self.document.toxml(encoding="utf-8") + b"\n"
