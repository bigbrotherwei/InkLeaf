// Measure both the editable text and the glyphs actually painted on older WebKit.
window.codeEditMetrics = (blockIndex, editing) => {
  const area = editor.vditor.wysiwyg.element;
  const block = area.querySelectorAll('[data-type="code-block"]')[blockIndex];
  const code = block.querySelector(editing ? '.vditor-wysiwyg__pre > code' : '.vditor-wysiwyg__preview > code');
  const mirror = editing && document.querySelector('.ink-code-mirror:not([hidden])');
  const glyph = (root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const offset = walker.currentNode.data.indexOf(word);
      if (offset < 0) continue;
      const range = document.createRange();
      range.setStart(walker.currentNode, offset);
      range.setEnd(walker.currentNode, offset + word.length);
      const box = range.getBoundingClientRect();
      return [box.left, box.top, box.width, box.height];
    }
    throw Error('Missing fixture text: ' + word);
  };
  const metrics = element => {
    const first = glyph(element, 'lantern'), second = glyph(element, 'ribbon');
    return {glyphWidth:first[2], glyphHeight:first[3], spacing:second[1] - first[1],
      left:first[0], top:first[1], font:getComputedStyle(element).fontSize};
  };
  const box = code.getBoundingClientRect(), view = area.getBoundingClientRect();
  const raw = metrics(code), painted = mirror ? metrics(mirror) : raw;
  return {raw, painted, mirror:!!mirror, selected:code.contains(getSelection().focusNode),
    scroll:area.scrollTop, inner:code.scrollTop, mirrorInner:mirror ? mirror.scrollTop : null,
    top:box.top, height:box.height, visible:code.clientHeight, content:code.scrollHeight,
    parentHeight:code.parentElement.clientHeight, parentContent:code.parentElement.scrollHeight,
    parentScroll:code.parentElement.scrollTop, width:code.clientWidth, contentWidth:code.scrollWidth,
    viewTop:view.top, viewBottom:view.bottom,
    mode:getComputedStyle(code).whiteSpace};
};
true;
