"""Read both files produced by WebView2 PrintToPdfAsync in the native Windows test."""
import sys
import unicodedata
from pypdf import PdfReader


def contains_photo(resources):
    if hasattr(resources, "get_object"):
        resources = resources.get_object()
    objects = resources.get("/XObject", {})
    for reference in objects.get_object().values() if objects else ():
        obj = reference.get_object()
        if obj["/Subtype"] == "/Image" and (obj["/Width"], obj["/Height"]) == (83, 41):
            return True
        if obj["/Subtype"] == "/Form" and contains_photo(obj.get("/Resources", {})):
            return True
    return False


for filename, expected_photo in zip(sys.argv[1:], (True, False)):
    pages = PdfReader(filename).pages
    assert len(pages) >= 2, "Export did not paginate the document"
    text = ["".join(unicodedata.normalize("NFKC", page.extract_text()).split()) for page in pages]
    assert "中文工作记录" in text[0] and "ExportEndMarker" in text[-1], "Missing first-page or last-page text"
    assert any(contains_photo(page["/Resources"]) for page in pages) == expected_photo, "Unexpected PDF illustration"
    print(f"PASS Windows PDF reopened: pages={len(pages)}, body photo={expected_photo}, first and last text verified")
