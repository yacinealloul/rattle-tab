// Loads the checker once (antt compiled to WebAssembly, and the proof sources it reads), and
// runs each check in a fresh worker.

const MODULE = "antt.wasm.gz";
const SOURCES = "files.json";

async function fetched(url, part) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${part} (${url}) did not load: HTTP ${response.status}`);
  return response;
}

// The module's bytes as a stream, unzipped here unless the server already did, with the share
// that has arrived reported as it grows.
async function moduleStream(onProgress) {
  const response = await fetched(MODULE, "The checker's module");
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body.getReader();
  const first = await reader.read();
  let arrived = first.value?.length ?? 0;
  const bytes = new ReadableStream({
    start(controller) {
      if (!first.done) controller.enqueue(first.value);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) return controller.close();
      arrived += value.length;
      if (total) onProgress(Math.min(1, arrived / total));
      controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  const zipped = first.value?.[0] === 0x1f && first.value?.[1] === 0x8b;
  if (zipped && !("DecompressionStream" in globalThis)) {
    throw new Error("This browser cannot unpack the checker's module (it has no DecompressionStream). A current Chrome, Firefox or Safari can.");
  }
  return zipped ? bytes.pipeThrough(new DecompressionStream("gzip")) : bytes;
}

/**
 * The SHA-256 of the module that this address serves, unpacked, as `shasum -a 256 antt.wasm`
 * prints it. It fetches the module again, which the browser's cache usually answers.
 */
export async function moduleDigest() {
  const bytes = await new Response(await moduleStream(() => {})).arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return { sha256: Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(""), bytes: bytes.byteLength };
}

// The worker's code as one script, fetched once, so that starting a worker for a check asks the
// network for nothing.
async function workerScript() {
  const [host, worker] = await Promise.all(
    ["wasi.js", "worker.js"].map(async (url) => (await fetched(url, "The checker's worker")).text()),
  );
  return URL.createObjectURL(new Blob([host, "\n", worker.replace(/^import .*$/m, "")], { type: "text/javascript" }));
}

/**
 * Resolves to `{ sources, run, runModule }`. `sources` maps each packed path to its text.
 * `run(files, args)` starts `antt ARGS` over `files` and returns `{ done, stop }`: `done` resolves
 * to the worker's answer: `{ code, stdout, stderr, output, memoryBytes, ms }`, or, when the run was
 * stopped before antt answered, `{ kind, failed, output, ms }` with the reason in words in `failed`.
 * `runModule(module, files, args)` does the same with another WebAssembly module.
 */
export async function loadChecker(onProgress = () => {}) {
  const compiled = (stream) =>
    WebAssembly.compileStreaming(new Response(stream, { headers: { "content-type": "application/wasm" } })).catch((thrown) => {
      if (!(thrown instanceof WebAssembly.CompileError)) throw thrown;
      throw new Error(`This browser could not compile the checker's module (${thrown.message}). The module uses WebAssembly's current exception handling, which older browsers lack.`);
    });
  const [module, sources, script] = await Promise.all([
    moduleStream(onProgress).then(compiled),
    fetched(SOURCES, "The proof sources").then((response) => response.json()),
    workerScript(),
  ]);

  const runModule = (module, files, args, env = {}) => {
    const worker = new Worker(script, { type: "module" });
    const began = performance.now();
    const done = new Promise((resolve) => {
      const failed = (why) => resolve({ kind: "worker", failed: why, ms: performance.now() - began });
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => failed(`The worker that runs the checker failed: ${event.message}`);
      worker.onmessageerror = () => failed("The worker that runs the checker sent an answer that could not be read.");
      worker.postMessage({ module, files, args, env });
    }).finally(() => worker.terminate());
    return { done, stop: () => worker.terminate() };
  };

  return { sources, runModule, run: (files, args, env) => runModule(module, files, args, env) };
}
