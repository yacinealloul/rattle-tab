// Lays out what antt printed, for reading: each message keeps its words, with its place made into
// a button, its kind set apart and its `quoted` code set as code. Blank lines and indentation go,
// so the page keeps antt's text as printed beside this, one click away.

const MESSAGE = /^(\S+?):(\d+):(\d+): (?:([A-Z]\w+): )?(.*)$/;

// Text with each `quoted` run set as code.
function prose(text) {
  const parts = document.createDocumentFragment();
  text.split(/(`[^`]*`)/).forEach((piece) => {
    if (piece.length > 2 && piece.startsWith("`") && piece.endsWith("`")) {
      const code = document.createElement("code");
      code.textContent = piece.slice(1, -1);
      parts.append(code);
    } else parts.append(piece);
  });
  return parts;
}

const element = (tag, className, ...children) => {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...children);
  return made;
};

/**
 * Returns `{ nodes, lines }` for antt's output on `file`: the nodes to show, and the numbers of the
 * lines of `file` that a message names. `goTo(line, column)` is called when a place is pressed.
 */
export function layOut(text, file, goTo) {
  const nodes = [];
  const lines = new Set();
  let message = null;
  for (const line of text.split("\n")) {
    const found = MESSAGE.exec(line);
    if (found) {
      const [, path, row, column, kind, rest] = found;
      const here = path === file;
      const place = element(here ? "button" : "span", "place", here ? `${row}:${column}` : `${path}:${row}:${column}`);
      if (here) {
        lines.add(Number(row));
        place.title = `Go to line ${row}, column ${column}`;
        place.addEventListener("click", () => goTo(Number(row), Number(column)));
      }
      const head = element("div", "where", place);
      if (kind) head.append(element("span", "kind", kind));
      message = element("div", "message", head, element("p", "", prose(rest)));
      nodes.push(message);
    } else if (message && /^\s+\S/.test(line)) {
      // An indented line goes on with the message above it.
      message.append(element("p", "more", prose(line.trim())));
    } else if (line.trim()) {
      message = null;
      nodes.push(element("p", "plain", prose(line)));
    }
  }
  return { nodes, lines };
}
