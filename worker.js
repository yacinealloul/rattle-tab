// Runs one check in a fresh WebAssembly instance, off the page's thread. The page starts a new
// worker for each check and ends it afterwards, which gives the instance's memory back.

import { Files, run } from "./wasi.js";

// What stopped the module: `kind` for code that asks, `failed` in words that say which part failed.
function describe(thrown) {
  const message = String(thrown?.message ?? thrown);
  if (thrown?.unstarted) {
    return { kind: "start", failed: `The browser could not start the checker's module (${message}). The module asks for 66 MiB of memory to begin with, which a device short of memory refuses.` };
  }
  if (/call stack|too much recursion/i.test(message)) {
    return { kind: "call-stack", failed: "The browser's call stack ran out inside the checker: this proof nests deeper than a browser allows (Chrome gives WebAssembly about 1 MB). The native antt, which runs its kernel on a 1 GiB stack, may still check it." };
  }
  if (thrown instanceof WebAssembly.RuntimeError && /unreachable/i.test(message)) {
    return { kind: "trap", failed: `The checker aborted (${message}). That most often means that it ran out of memory.` };
  }
  if (thrown instanceof WebAssembly.RuntimeError) {
    return { kind: "trap", failed: `The checker's WebAssembly module stopped on a trap (${message}). An access out of bounds most often means that its own 64 MiB stack ran out: the proof nests deeper than this build allows.` };
  }
  return { kind: "host", failed: `The page's file and system layer failed: ${message}` };
}

self.onmessage = ({ data: { module, files, args, env = {} } }) => {
  const began = performance.now();
  try {
    const result = run(module, { args: ["antt", ...args], env: { TERM: "dumb", ...env }, files: new Files(files) });
    self.postMessage({ ...result, ms: performance.now() - began });
  } catch (thrown) {
    // What the program wrote before it was stopped goes along: it may say why.
    self.postMessage({ ...describe(thrown), output: thrown?.written ?? "", ms: performance.now() - began });
  }
};
