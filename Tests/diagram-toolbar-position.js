// Run in the installed editor, whether the diagram shows its source or just its preview.
(label => {
  const edit = document.querySelector(".diagram-edit-toggle");
  const type = edit?.closest(".vditor-copy")?.querySelector(".code-language-toggle");
  const block = edit?.closest('[data-type="code-block"]');
  if (!type || !block || edit.innerText.trim() !== label) return false;
  const a = type.getBoundingClientRect(), b = edit.getBoundingClientRect();
  const gap = b.left - a.right, inset = a.left - block.getBoundingClientRect().left;
  return a.width > 0 && b.width > 0 && inset >= -1 && inset <= 38 &&
    gap >= -0.5 && gap <= 12 && Math.abs(a.top + a.height / 2 - b.top - b.height / 2) <= 2;
})
