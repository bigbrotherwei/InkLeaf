"use strict";

const contextIcon = (() => {
  // The same row-and-plus silhouette rotates to match the insertion edge.
  const alignLeft = '<path d="M15 12H3m14 6H3M21 6H3"/>';
  const insertAbove = '<rect x="3" y="13" width="18" height="8" rx="2"/><path d="M12 2v7m-3.5-3.5h7"/>';
  const icons = {
    // Supplied Lucide controls and the table edge handles.
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    fill: '<path d="m9 11l-6 6v3h9l3-3"/><path d="m22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    settings: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    left: alignLeft,
    "row-select": '<path d="M12 5h.01M12 12h.01M12 19h.01" stroke-width="4"/>',
    "col-select": '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="4"/>',
    "table-select": '<path d="M7.5 7.5h.01m9-.01h.01m-9 9h.01m9 0h.01" stroke-width="5"/>',
    right: '<g transform="translate(24 0) scale(-1 1)">' + alignLeft + '</g>',
    center: '<path d="M3 6h18M6 12h12M5 18h14"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    "row-before": insertAbove,
    "row-after": '<g transform="rotate(180 12 12)">' + insertAbove + '</g>',
    "col-before": '<g transform="rotate(-90 12 12)">' + insertAbove + '</g>',
    "col-after": '<g transform="rotate(90 12 12)">' + insertAbove + '</g>',
    remove: '<path d="M3 6h18M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M5 6l1 13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7"/>',
    up: '<path d="M12 20V4m-7 7 7-7 7 7"/>',
    down: '<path d="M12 4v16m-7-7 7 7 7-7"/>',
    append: '<path d="M12 4v16M4 12h16"/>',
    close: '<path d="m6 6 12 12M6 18 18 6"/>'
  };
  return name => {
    if (name === "code") return inkIcon("inline-code");
    return Object.hasOwn(icons, name) ? inkGlyph(icons[name]) : "";
  };
})();
