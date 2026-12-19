// Colours AnTT source for the editor. The token classes follow upstream's TextMate grammar
// (antt/editors/antt.tmLanguage.json). It colours what it sees and parses nothing, so it is never
// what decides whether a proof holds.

const DELIMITER = /[\s"(),.;@{}«»⦃⦄]/;
const KEYWORDS = new Set(
  "data record where module mutual deriving use mod pub package unfoldable abbrev axiom unfold open unfolding ruleset let in do elim as infix infixl infixr Type coe fcoe tcoe hcom com λ".split(" "),
);
// Words that are keywords only where a line begins.
const OPENERS = new Set(["from", "instance", "instances", "pattern"]);
const OPERATORS = new Set(["→", "×", ":", "=", "↦", "|", "_"]);
const NUMBER = /^(?:0x[0-9a-fA-F]+(?:_[0-9a-fA-F]+)*|0o[0-7]+(?:_[0-7]+)*|0b[01]+(?:_[01]+)*|[0-9]+(?:_[0-9]+)*)$/;
const DECLARES = /^\s*(?:\{[^{}]*\}\s*)?:(?:\s|$)/;
const SYMBOLS = /^[^\p{L}\p{N}_']+$/u;

// Characters that take no room or that change the direction of writing. A text can use them to
// read as something other than what it says, so they are marked where they stand.
const HIDDEN = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;

const escape = (text) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(HIDDEN, (hidden) => `<span class="x" title="U+${hidden.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}">${hidden}</span>`);

/** Where `text` holds such a character: `{ line, code }` for each, lines counted from 1. */
export function hiddenIn(text) {
  const found = [];
  text.split("\n").forEach((line, k) => {
    for (const hidden of line.match(HIDDEN) ?? []) found.push({ line: k + 1, code: hidden.codePointAt(0) });
  });
  return found;
}

// The class of a word: c comment, k keyword, n number, s string, h hole, d declared name, t type,
// o operator, or none.
function classOf(word, opens, rest) {
  if (KEYWORDS.has(word) || (opens && OPENERS.has(word))) return "k";
  if (NUMBER.test(word) || word === "𝕀" || word === "𝔽") return "n";
  if (word.startsWith("?")) return "h";
  if (OPERATORS.has(word)) return "o";
  if (opens && DECLARES.test(rest)) return "d";
  if (/^[A-Zℕℤℚℝ]/.test(word)) return "t";
  return SYMBOLS.test(word) ? "o" : "";
}

/** The HTML of each line of `text`, in order. Every character of the text is in it, escaped. */
export function paint(text) {
  let depth = 0; // how many block comments are open, which carries from line to line
  return text.split("\n").map((line) => {
    let html = "";
    let at = 0;
    let opens = true;
    const put = (kind, piece) => (html += kind ? `<span class="${kind}">${escape(piece)}</span>` : escape(piece));

    while (at < line.length) {
      let end = at;
      if (depth > 0 || line.startsWith("{-", at)) {
        while (end < line.length) {
          if (line.startsWith("{-", end)) (depth += 1), (end += 2);
          else if (line.startsWith("-}", end)) {
            (depth -= 1), (end += 2);
            if (depth === 0) break;
          } else end += 1;
        }
        put("c", line.slice(at, end));
      } else if (line[at] === '"') {
        end = at + 1;
        while (end < line.length && line[end] !== '"') end += line[end] === "\\" ? 2 : 1;
        end = Math.min(end + 1, line.length);
        put("s", line.slice(at, end));
      } else if (DELIMITER.test(line[at])) {
        end = at + 1;
        put("", line[at]);
      } else {
        while (end < line.length && !DELIMITER.test(line[end])) end += 1;
        const word = line.slice(at, end);
        if (word.startsWith("--")) {
          end = line.length;
          put("c", line.slice(at));
        } else {
          put(classOf(word, opens, line.slice(end)), word);
          opens = false;
        }
      }
      at = end;
    }
    return html;
  });
}
