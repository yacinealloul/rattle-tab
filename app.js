// The page: a proof editor, the checker, and the checker's answer beside the proof.

import { loadChecker } from "./checker.js";
import { createEditor } from "./editor.js";
import { hiddenIn } from "./highlight.js";
import { layOut } from "./report.js";
import { shareLink, sharedProof } from "./share.js";
import { verdictOf } from "./verdict.js";

// Where a proof of the reader's own is checked: a module of a small project that depends on
// AnTT's library, so that `from std.Nat use …` works in it.
const SCRATCH = "play/src/Main.antt";

// What the tabs open on. `swap` is a one-click way to see a rejection: the first text is the proof
// as it holds, the second the same line made false.
const STARTS = [
  { id: "add", label: "2 + 2 = 4", file: SCRATCH, swap: ["add 2 2 ≡ 4", "add 2 2 ≡ 5"] },
  { id: "toy", label: "Upstream primer", file: "docs/primer/src/Toy.antt" },
  { id: "nat", label: "Library: natural numbers", file: "lib/src/Nat.antt" },
  { id: "integral", label: "Library: Riemann integral", file: "lib/reals/src/Analysis/Integral.antt" },
  { id: "own", label: "Blank", file: SCRATCH, text: "" },
];

// How long the typing has to pause before the text is checked, in milliseconds.
const PAUSE = 600;

const $ = (id) => document.getElementById(id);
const [answer, verdict, summary, note, messages, facts, progress, button, action, breaker, sharer, picker] = [
  "answer", "verdict", "summary", "note", "messages", "facts", "progress", "check", "action", "break", "share", "tabs",
].map($);

const edits = new Map(); // what the reader left in each tab
let checker = null;
let current = null;
let running = null; // the check in flight
let waiting = 0; // the timer of a check that waits for the typing to pause

const editor = createEditor($("editor"), ({ pasted }) => edited(pasted ? 0 : PAUSE));
const secondsSince = (began) => (performance.now() - began) / 1000;

function show(state, title, line = "") {
  delete answer.dataset.stale;
  verdict.dataset.state = state;
  verdict.textContent = title;
  summary.textContent = line;
  // Restart the entry motion, so that a second identical verdict is still seen to arrive.
  verdict.getAnimations().forEach((animation) => animation.cancel());
  verdict.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
}

// Ends the check in flight, if there is one, and says how long it had run.
function halt() {
  if (!running) return null;
  const { run, began, ticking } = running;
  running = null;
  run.stop();
  clearInterval(ticking);
  action.textContent = "Check";
  return secondsSince(began);
}

// Shows what antt printed: laid out, with the text as antt printed it one click away.
function present(text, file) {
  const { nodes, lines } = layOut(text, file, (line, column) => editor.select(line, column));
  const raw = document.createElement("pre");
  raw.className = "raw";
  raw.textContent = text;
  const swap = document.createElement("button");
  swap.className = "swap";
  swap.textContent = "Show antt's output as printed";
  swap.addEventListener("click", () => {
    swap.textContent = messages.toggleAttribute("data-raw") ? "Show it laid out" : "Show antt's output as printed";
  });
  messages.removeAttribute("data-raw");
  // (with no message there is nothing to lay out: the one line that antt printed is all there is)
  messages.replaceChildren(...nodes, ...(lines.size > 0 || nodes.length > 1 ? [raw, swap] : []));
  editor.mark(lines);
}

// What a reader should know about the text before trusting a verdict on it.
function caution(tab, text) {
  const notes = [];
  if (tab.id === "shared") {
    notes.push("This proof came with the link that opened the page. A verdict is about what the text states, so read its statements too.");
  }
  const hidden = hiddenIn(text);
  if (hidden.length > 0) {
    const lines = [...new Set(hidden.map((it) => it.line))];
    const which = `line${lines.length === 1 ? "" : "s"} ${lines.slice(0, 6).join(", ")}${lines.length > 6 ? " and more" : ""}`;
    notes.push(`This text holds ${hidden.length} character${hidden.length === 1 ? " that does" : "s that do"} not show, or that change the direction of writing (${which}). The editor marks them in red.`);
  }
  note.textContent = notes.join(" ");
  note.hidden = notes.length === 0;
}

async function check() {
  clearTimeout(waiting);
  halt();
  // Nothing of an earlier answer stays on screen while a new one is awaited.
  messages.replaceChildren();
  facts.textContent = "";
  const tab = current;
  const text = editor.value;
  caution(tab, text);
  if (!text.trim()) {
    show("idle", "Paste a proof", "It is checked on your machine as soon as it is in the editor.");
    return;
  }

  show("busy", "Checking…");
  const args = ["check", "--no-cache", "-j", "1", tab.file];
  const began = performance.now();
  const mine = { run: checker.run({ ...checker.sources, [tab.file]: text }, args), began };
  mine.ticking = setInterval(() => (summary.textContent = `${secondsSince(began).toFixed(1)} s`), 100);
  running = mine;
  action.textContent = "Stop";
  const result = await mine.run.done;
  // An edit, a stop or a later check ends this one (`halt`), so an answer that arrives here is
  // about the text that the editor still holds.
  if (running !== mine || editor.value !== text) return;
  halt();

  const seconds = (result.ms / 1000).toFixed(2);
  if (result.failed) {
    show("unsure", "Could not run", result.failed);
    if (result.output?.trim()) present(result.output, tab.file);
    facts.textContent = `Stopped after ${seconds} s. antt gave no verdict.`;
    return;
  }
  const { state, title, line } = verdictOf(result.code, result.output, tab.file);
  show(state, title, line);
  present(result.output, tab.file);
  facts.textContent = `antt ${args.join(" ")}, ${seconds} s on your machine. The checker runs in this tab and has no access to the network.`;
}

// What follows from a change to the text: the one-click button, and a new check once the typing pauses.
function edited(delay) {
  reflect();
  halt();
  // From here on, the answer on screen is about an older text.
  answer.dataset.stale = "";
  clearTimeout(waiting);
  if (checker) waiting = setTimeout(check, delay);
}

function reflect() {
  const [holds, fails] = current?.swap ?? [];
  breaker.hidden = !current?.swap || !(editor.value.includes(holds) || editor.value.includes(fails));
  breaker.textContent = editor.value.includes(holds) ? "Break it" : "Fix it";
}

function open(tab) {
  if (current) edits.set(current.id, editor.value);
  current = tab;
  for (const it of picker.children) it.setAttribute("aria-pressed", String(it.dataset.id === tab.id));
  editor.value = edits.get(tab.id) ?? tab.text ?? checker.sources[tab.file];
  reflect();
  check();
}

// Says `text` on a button for a moment, then gives it its own words back.
function flash(control, text) {
  const own = control.dataset.own ?? (control.dataset.own = control.textContent);
  control.textContent = text;
  control.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
  clearTimeout(control.flashing);
  control.flashing = setTimeout(() => (control.textContent = own), 1800);
}

$("shortcut").textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘↵" : "Ctrl ↵";
button.addEventListener("click", () => {
  if (!running) return check();
  const seconds = halt();
  show("idle", "Stopped", `The check was stopped after ${seconds.toFixed(1)} s. antt gave no verdict.`);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && checker) {
    event.preventDefault();
    check();
  }
});
breaker.addEventListener("click", () => {
  const [holds, fails] = current.swap;
  editor.value = editor.value.includes(holds) ? editor.value.replace(holds, fails) : editor.value.replace(fails, holds);
  reflect();
  check();
});
sharer.addEventListener("click", async () => {
  const link = await shareLink(editor.value);
  if (!link) return flash(sharer, "Too long for a link");
  history.replaceState(null, "", link);
  // (a browser that neither copies nor refuses within a moment is taken to have refused)
  const copied = navigator.clipboard.writeText(link).then(() => "Link copied", () => "Link is in the address bar");
  const late = new Promise((resolve) => setTimeout(resolve, 800, "Link is in the address bar"));
  flash(sharer, await Promise.race([copied, late]));
});

show("busy", "Loading the checker…", "17 MB, once.");
try {
  const onProgress = (share) => {
    progress.style.transform = `scaleX(${share})`;
    summary.textContent = `17 MB, once. ${Math.round(share * 100)} %`;
  };
  const [loaded, shared] = await Promise.all([loadChecker(onProgress), sharedProof()]);
  checker = loaded;
  progress.dataset.done = "";
  const tabs = shared === null ? STARTS : [{ id: "shared", label: "From the link", file: SCRATCH, text: shared }, ...STARTS];
  for (const tab of tabs) {
    const control = document.createElement("button");
    control.textContent = tab.label;
    control.dataset.id = tab.id;
    control.setAttribute("aria-pressed", "false");
    control.addEventListener("click", () => open(tab));
    picker.append(control);
  }
  button.disabled = sharer.disabled = false;
  // A proof that was pasted while the checker loaded is kept, in the blank tab.
  const early = editor.value;
  if (early.trim()) edits.set("own", early);
  open(early.trim() ? tabs.find((tab) => tab.id === "own") : tabs[0]);
} catch (thrown) {
  show("unsure", "Could not load", thrown.message);
}
