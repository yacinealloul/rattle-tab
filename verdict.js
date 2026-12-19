// Turns the end of an antt run into the verdict that the page shows. It fails closed: "Accepted"
// takes exit status 0 and antt's own count line for the file, with nothing rejected and no hole.

const COUNTS = /^(\d+) declaration\(s\) admitted, (\d+) rejected, (\d+) with holes(?:, (\d+) axiom\S*)?/;

const count = (declarations) => `${declarations} declaration${declarations === 1 ? "" : "s"}`;

/** The counts on the last line that antt printed about `file`, or null if it printed none. */
function countsFor(file, text) {
  const lines = text.split("\n").filter((line) => line.startsWith(`${file}: `));
  const found = COUNTS.exec(lines.at(-1)?.slice(file.length + 2) ?? "");
  if (!found) return null;
  const [admitted, rejected, holes, axioms] = found.slice(1).map((digits) => Number(digits ?? 0));
  return { admitted, rejected, holes, axioms };
}

/**
 * `{ state, title, line }` for a run of `antt check` on `file` that ended with status `code` after
 * printing `text`. `state` is "accepted", "rejected", "unsure" (antt gave no verdict) or "idle".
 */
export function verdictOf(code, text, file) {
  const counts = countsFor(file, text);
  if (code === 0 && counts) {
    const { admitted, rejected, holes, axioms } = counts;
    const clean = rejected === 0 && holes === 0;
    if (clean && admitted > 0 && axioms > 0) {
      return { state: "accepted", title: "Accepted, with axioms", line: `${count(admitted)} checked, resting on ${axioms} axiom${axioms === 1 ? "" : "s"} that nothing proves.` };
    }
    if (clean && admitted > 0) return { state: "accepted", title: "Accepted", line: `${count(admitted)} checked, none rejected.` };
    if (clean) return { state: "idle", title: "Nothing to check", line: "The file declares nothing." };
  }
  if (code === 1 && counts?.rejected > 0) {
    const all = counts.admitted + counts.rejected + counts.holes;
    return { state: "rejected", title: "Rejected", line: `${counts.rejected} of ${count(all)} rejected.` };
  }
  if (code === 1 && counts?.holes > 0) {
    return { state: "rejected", title: "Not finished", line: `${counts.holes} of ${count(counts.admitted + counts.holes)} left with a hole.` };
  }
  if (code === 1) return { state: "rejected", title: "Rejected", line: "antt refused the file. Its message is below." };
  if (code === 3) return { state: "unsure", title: "Could not tell", line: "antt met one of its limits before it reached a verdict. Its message is below." };
  return { state: "unsure", title: "Could not check", line: `antt stopped with status ${code}. Its message is below.` };
}
