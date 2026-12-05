"use strict";

const byId = id => document.getElementById(id);

// New releases use vMAJOR.MINOR.PATCH. Earlier tags include the internal build.
function parseReleaseTag(tag) {
  if (typeof tag !== "string") return null;
  const match = /^v(\d+\.\d+(?:\.\d+)?)(?:-(\d+))?$/.exec(tag);
  if (!match) return null;
  const version = match[1], parts = version.split(".").map(Number);
  const build = match[2] === undefined ? null : Number(match[2]);
  if (!parts.every(Number.isSafeInteger) || (build === null ? parts.length !== 3 : !Number.isSafeInteger(build))) return null;
  return {tag, version, parts, build};
}

function compareReleases(a, b) {
  for (let i = 0; i < 3; i++) {
    const difference = (a.parts[i] ?? 0) - (b.parts[i] ?? 0);
    if (difference) return difference;
  }
  if (a.build === null || b.build === null) return Number(a.build === null) - Number(b.build === null);
  return a.build - b.build;
}

async function latestDesktopRelease() {
  const repository = "bigbrotherwei/InkLeaf";
  try {
    const response = await fetch("https://api.github.com/repos/" + repository + "/releases?per_page=30", {
      credentials: "omit", cache: "no-cache"
    });
    if (!response.ok) return null;
    let newest;
    for (const release of await response.json()) {
      const parsed = parseReleaseTag(release.tag_name);
      if (!parsed || release.draft || !Array.isArray(release.assets) || (newest && compareReleases(parsed, newest) <= 0)) continue;
      const base = "https://github.com/" + repository + "/releases/download/" + parsed.tag + "/InkLeaf-" + parsed.tag.slice(1);
      const mac = base + ".dmg", windows = base + "-windows-x64.zip", linux = base + "-linux-amd64.deb";
      const files = new Set(release.assets.filter(asset => asset.state === "uploaded" && asset.size > 0)
        .map(asset => asset.browser_download_url));
      if (files.has(mac) && files.has(windows) && files.has(linux)) newest = {...parsed, mac, windows, linux, preview: release.prerelease};
    }
    return newest;
  } catch {
    return null;
  }
}

async function showAvailableRelease() {
  if (!["http:", "https:"].includes(location.protocol)) return;
  const mac = byId("main-action");
  const pinned = parseReleaseTag(/\/releases\/download\/([^/]+)\//.exec(mac.pathname)?.[1]);
  if (!pinned) return;
  // Sparkle can also serve update-only ZIPs. The website offers full installers for all three platforms.
  const release = await latestDesktopRelease();
  if (!release || compareReleases(release, pinned) < 0) return;
  mac.href = release.mac;
  byId("windows-action").href = release.windows;
  byId("linux-action").href = release.linux;
  byId("release-note").textContent = (release.preview ? "测试版 " : "正式版 ") + release.version +
    (release.build === null ? "" : " · 构建 " + release.build);
}

function installTableDemo() {
  const table = byId("demo-table"), frame = table.parentElement;
  const rows = Array.from(table.rows), columns = rows[0].cells.length;
  const outline = frame.querySelector(".selection-outline");
  let anchor = rows[1].cells[1], end = rows[2].cells[2], press;
  const at = (r,c) => rows[Math.max(0, Math.min(rows.length-1, r))].cells[Math.max(0, Math.min(columns-1, c))];
  function draw() {
    const r1 = Math.min(anchor.parentElement.rowIndex,end.parentElement.rowIndex), r2 = Math.max(anchor.parentElement.rowIndex,end.parentElement.rowIndex);
    const c1 = Math.min(anchor.cellIndex,end.cellIndex), c2 = Math.max(anchor.cellIndex,end.cellIndex);
    for (const row of rows) for (const cell of row.cells) {
      const selected = row.rowIndex >= r1 && row.rowIndex <= r2 && cell.cellIndex >= c1 && cell.cellIndex <= c2;
      cell.classList.toggle("selected",selected);
      cell.setAttribute("aria-selected",String(selected));
      cell.tabIndex = cell === end ? 0 : -1;
    }
    const first = at(r1,c1).getBoundingClientRect(), last = at(r2,c2).getBoundingClientRect(), box = frame.getBoundingClientRect();
    Object.assign(outline.style, {left:first.left-box.left-frame.clientLeft+"px", top:first.top-box.top-frame.clientTop+"px",
      width:last.right-first.left+"px",height:last.bottom-first.top+"px"});
  }
  function announce() {
    byId("table-status").textContent = "已选中 " + (1+Math.abs(end.parentElement.rowIndex-anchor.parentElement.rowIndex)) + " 行、" + (1+Math.abs(end.cellIndex-anchor.cellIndex)) + " 列。";
  }
  table.addEventListener("pointerdown", e => {
    const cell = e.target.closest("td,th");
    if (!cell || e.button !== 0 || !e.isPrimary) return;
    press = e.pointerId;
    if (!e.shiftKey) anchor = cell;
    end = cell;
    cell.focus({preventScroll:true});
    table.setPointerCapture(e.pointerId);
    draw();
  });
  table.addEventListener("pointermove", e => {
    if (press !== e.pointerId) return;
    const cell = document.elementFromPoint(e.clientX,e.clientY)?.closest("td,th");
    if (table.contains(cell) && cell !== end) { end = cell; draw(); }
  });
  function finish(e) {
    if (e.pointerId !== press) return;
    press = undefined;
    announce();
  }
  table.addEventListener("pointerup",finish);
  table.addEventListener("pointercancel",finish);
  table.addEventListener("keydown", e => {
    const delta = {ArrowRight:[0,1],ArrowLeft:[0,-1],ArrowDown:[1,0],ArrowUp:[-1,0]}[e.key];
    if (!delta) return;
    e.preventDefault();
    end = at(end.parentElement.rowIndex+delta[0],end.cellIndex+delta[1]);
    if (!e.shiftKey) anchor = end;
    draw(); end.focus({preventScroll:true}); announce();
  });
  new ResizeObserver(draw).observe(frame);
  draw();
}

function installFlowDemo() {
  const type = byId("flow-type"), editor = byId("flow-code"), input = byId("flow-source"), toggle = byId("edit-flow");
  const nodes = [...document.querySelectorAll(".flow-path li")];
  let labels = nodes.map(node => node.textContent);
  const drafts = new Map();
  const initial = () => type.value === "mermaid"
    ? "flowchart LR\n  A[" + labels[0] + "] --> B[" + labels[1] + "] --> C[" + labels[2] + "]"
    : ["a=>start: " + labels[0],"b=>operation: " + labels[1],"c=>end: " + labels[2],"a->b->c"].join("\n");
  function render() {
    const code = input.value;
    drafts.set(type.value,code);
    const match = type.value === "mermaid"
      ? /^(?:flowchart|graph)\s+LR\s+\w+\[([^\]\n]+)\]\s*-->\s*\w+\[([^\]\n]+)\]\s*-->\s*\w+\[([^\]\n]+)\]\s*;?$/.exec(code.trim())
      : /^(\w+)=>start:\s*([^\n]+)\n(\w+)=>operation:\s*([^\n]+)\n(\w+)=>end:\s*([^\n]+)\n\1\s*->\s*\3\s*->\s*\5$/.exec(code.trim());
    if (!match) {
      byId("flow-error").textContent = "请保留三个相连的步骤。当前显示上一次有效预览。";
      input.setAttribute("aria-invalid","true"); return;
    }
    labels = (type.value === "mermaid" ? match.slice(1,4) : [match[2],match[4],match[6]]).map(label=>label.trim());
    nodes.forEach((node,i)=>{node.textContent=labels[i];});
    byId("flow-error").textContent = ""; input.removeAttribute("aria-invalid");
  }
  input.value = initial();
  type.addEventListener("change", () => {input.value = drafts.get(type.value) ?? initial(); render();});
  toggle.addEventListener("click", () => {
    editor.hidden = !editor.hidden; toggle.setAttribute("aria-expanded",String(!editor.hidden));
    toggle.textContent = editor.hidden ? "编辑代码" : "收起代码";
    if (!editor.hidden) input.focus({preventScroll:true});
  });
  input.addEventListener("input",render);
  input.addEventListener("keydown", e => {if (e.key === "Escape") { toggle.click(); toggle.focus(); }});
}

function installExampleButtons() {
  for (const button of document.querySelectorAll(".try-action")) {
    const example = byId(button.getAttribute("aria-controls"));
    button.hidden = false;
    button.addEventListener("click", () => {
      example.hidden = !example.hidden;
      button.setAttribute("aria-expanded", String(!example.hidden));
      if (!example.hidden) {
        const firstControl = example.querySelector('[tabindex="0"], select');
        firstControl?.focus({preventScroll: true});
        example.scrollIntoView({block: "nearest"});
      }
    });
  }
}

function installFilms() {
  if (!("IntersectionObserver" in window)) return;
  const videos = [...document.querySelectorAll(".feature-media video")];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const started = new WeakSet();
  const visible = new Map();
  const play = video => video.play().catch(() => {
    // Browsers may require a user's gesture before starting muted media.
  });

  function pauseAll() {
    for (const video of videos) video.pause();
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const video = entry.target;
      visible.set(video, entry.intersectionRatio);
      if (!entry.isIntersecting) video.pause();
    }
    if (motion.matches || navigator.connection?.saveData || document.hidden ||
        videos.some(video => !video.paused)) return;
    const next = videos.filter(video => visible.get(video) >= 0.6 && !started.has(video))
      .sort((a, b) => visible.get(b) - visible.get(a))[0];
    if (next) {
      started.add(next);
      play(next);
    }
  }, {threshold: [0, 0.6, 1]});

  for (const video of videos) {
    const controls = byId("film-controls").content.firstElementChild.cloneNode(true);
    const toggle = controls.querySelector(".film-toggle");
    const label = toggle.querySelector("span");
    const fill = controls.querySelector(".film-timeline i");
    const fullscreen = controls.querySelector(".film-fullscreen");
    const subject = video.getAttribute("aria-label");
    function updateButton() {
      toggle.dataset.state = video.ended ? "replay" : video.paused ? "play" : "pause";
      label.textContent = video.ended ? "重新播放" : video.paused ? "播放演示" : "暂停演示";
      toggle.setAttribute("aria-label", label.textContent + "：" + subject);
    }
    function togglePlayback() {
      started.add(video);
      if (video.paused) play(video);
      else video.pause();
    }
    toggle.addEventListener("click", togglePlayback);
    video.addEventListener("click", () => {
      if (!video.controls) togglePlayback();
    });
    video.addEventListener("play", () => {
      started.add(video);
      for (const other of videos) if (other !== video && !other.paused) other.pause();
      updateButton();
    });
    video.addEventListener("pause", updateButton);
    video.addEventListener("ended", updateButton);
    video.addEventListener("timeupdate", () => {
      if (video.duration > 0) fill.style.transform = "scaleX(" + (video.currentTime / video.duration) + ")";
    });
    if ((document.fullscreenEnabled && video.requestFullscreen) || video.webkitEnterFullscreen) {
      fullscreen.hidden = false;
      fullscreen.setAttribute("aria-label", "全屏观看：" + subject);
      fullscreen.addEventListener("click", async () => {
        // On iOS the system player needs metadata to enter native fullscreen.
        if (!video.readyState) await play(video);
        try {
          if (document.fullscreenEnabled && video.requestFullscreen) await video.requestFullscreen();
          else video.webkitEnterFullscreen();
        } catch {
          video.controls = true;
        }
      });
      video.addEventListener("fullscreenchange", () => {
        video.controls = document.fullscreenElement === video;
      });
    }
    video.addEventListener("error", () => {
      controls.hidden = true;
      video.controls = true;
    }, {once: true});
    updateButton();
    video.after(controls);
    video.controls = false;
    observer.observe(video);
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) pauseAll(); });
  motion.addEventListener("change", () => { if (motion.matches) pauseAll(); });
}

function installViewer() {
  const dialog = byId("viewer"), picture = byId("full-image");
  if (typeof dialog.showModal !== "function") return;
  const captions = {editor:"正文与大纲", table:"表格选区与格式面板", diagram:"流程图源码与实时预览"};
  const buttons = [...dialog.querySelectorAll("[data-image]")];
  function show(name) {
    picture.src = document.querySelector(`a[data-screenshot="${name}"]`).href;
    picture.alt = "轻页实际窗口，" + captions[name];
    byId("viewer-title").textContent = captions[name];
    buttons.forEach(button => button.setAttribute("aria-pressed",String(button.dataset.image === name)));
  }
  for (const link of document.querySelectorAll("[data-screenshot]")) {
    link.addEventListener("click", e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      show(link.dataset.screenshot);
      dialog.showModal();
    });
  }
  buttons.forEach(button => button.addEventListener("click",()=>show(button.dataset.image)));
  byId("close-viewer").addEventListener("click",()=>dialog.close());
  dialog.addEventListener("click",e => {if (e.target===dialog) {const r=dialog.getBoundingClientRect();if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) dialog.close();}});
}
installTableDemo();
installFlowDemo();
installExampleButtons();
installFilms();
installViewer();
showAvailableRelease();
