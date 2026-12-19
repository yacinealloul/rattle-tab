// The proof editor: a plain textarea takes the typing, and the same text is drawn in colour
// over it, line for line. The textarea's own letters are transparent, and the drawing lets every
// click through to it.

import { paint } from "./highlight.js";

/**
 * Makes an editor of `root`, which holds a `.gutter`, a `.paint` and a `textarea`. `onEdit` is
 * called after each change that the reader makes, with `{ pasted }`: whether the change put in
 * text from elsewhere. Returns `{ value, mark, select, focus }`: `mark(lines)` shows those line
 * numbers as faulty until the next change.
 */
export function createEditor(root, onEdit) {
  const gutter = root.querySelector(".gutter");
  const painted = root.querySelector(".paint");
  const input = root.querySelector("textarea");
  let marked = new Set();

  const follow = () => {
    painted.scrollTop = input.scrollTop;
    painted.scrollLeft = input.scrollLeft;
    gutter.scrollTop = input.scrollTop;
  };

  function draw() {
    const lines = paint(input.value);
    const faulty = (k) => (marked.has(k + 1) ? " bad" : "");
    // An empty line still needs a height, which a zero-width space gives it. The wrapper is as
    // wide as the longest line, so that a marked line is marked across all of it.
    const rows = lines.map((html, k) => `<div class="l${faulty(k)}">${html || "\u200b"}</div>`).join("");
    painted.innerHTML = `<div class="lines">${rows}</div>`;
    gutter.innerHTML = lines.map((_, k) => `<span class="${faulty(k)}">${k + 1}</span>`).join("\n");
    follow();
  }

  input.addEventListener("scroll", follow);
  input.addEventListener("input", (event) => {
    marked = new Set();
    draw();
    onEdit({ pasted: event.inputType === "insertFromPaste" || event.inputType === "insertFromDrop" });
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Tab" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      // `execCommand` keeps the change in the textarea's undo history, which `setRangeText` does not.
      if (!document.execCommand("insertText", false, "  ")) input.setRangeText("  ", input.selectionStart, input.selectionEnd, "end");
      input.dispatchEvent(new Event("input"));
    }
  });
  draw();

  return {
    get value() {
      return input.value;
    },
    set value(text) {
      input.value = text;
      input.scrollTop = input.scrollLeft = 0;
      marked = new Set();
      draw();
    },
    mark(lines) {
      marked = new Set(lines);
      draw();
    },
    /**
     * Selects from `column` to the end of `line`, both counted from 1, and brings it into view.
     * antt counts a column in characters, and a textarea in UTF-16 units, which are two for `𝕀`.
     */
    select(line, column) {
      const lines = input.value.split("\n");
      const text = lines[line - 1] ?? "";
      const start = lines.slice(0, line - 1).reduce((sum, it) => sum + it.length + 1, 0);
      const units = [...text].slice(0, Math.max(0, column - 1)).join("").length;
      input.focus();
      input.setSelectionRange(start + units, start + text.length);
      const row = painted.firstElementChild?.children[line - 1];
      if (row) input.scrollTop = Math.max(0, row.offsetTop - input.clientHeight / 3);
    },
    focus: () => input.focus(),
  };
}
