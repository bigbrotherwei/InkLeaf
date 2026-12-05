"use strict";

const chapters = [...document.querySelectorAll(".guide-body section[id]")];
const chapterLinks = [...document.querySelectorAll(".contents nav a")];
let queued = false;
let requested = chapters.find(chapter => "#" + chapter.id === location.hash);

function followChapter(hash) {
  requested = chapters.find(chapter => "#" + chapter.id === hash);
  scheduleMark();
}

function markChapter() {
  const boundary = Math.min(window.innerHeight * 0.3, 160);
  let current = chapters[0];
  for (const chapter of chapters) {
    if (chapter.getBoundingClientRect().top > boundary) break;
    current = chapter;
  }
  if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) {
    // Several short sections can share the last possible scroll position.
    current = requested && requested.getBoundingClientRect().top >= -2
      ? requested : chapters[chapters.length - 1];
  }
  for (const link of chapterLinks) {
    if (link.hash === "#" + current.id) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
  queued = false;
}

function scheduleMark() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(markChapter);
}
for (const link of chapterLinks) link.addEventListener("click", () => followChapter(link.hash));
window.addEventListener("hashchange", () => followChapter(location.hash));
function resumeTracking() { requested = null; scheduleMark(); }
window.addEventListener("wheel", resumeTracking, {passive:true});
window.addEventListener("touchmove", resumeTracking, {passive:true});
window.addEventListener("keydown", event => {
  if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "End", "Home", " "].includes(event.key)) resumeTracking();
});
window.addEventListener("scroll", scheduleMark, {passive:true});
window.addEventListener("resize", scheduleMark);
window.addEventListener("load", scheduleMark);
markChapter();
