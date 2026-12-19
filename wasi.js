// A WASI (preview 1) host for one run of a command-line program, over files held in memory.
// It has no dependencies and runs in a browser worker or in Node. It implements the calls that
// the WebAssembly build of antt imports, and nothing else.

const ERRNO = { BADF: 8, EXIST: 20, INVAL: 28, ISDIR: 31, NOENT: 44, NOSYS: 52, NOTDIR: 54, NOTEMPTY: 55, NOTCAPABLE: 76 };
const FILETYPE = { CHARACTER_DEVICE: 2, DIRECTORY: 3, REGULAR_FILE: 4 };
const OPEN = { CREATE: 1, DIRECTORY: 2, EXCLUSIVE: 4, TRUNCATE: 8 };
const ALL_RIGHTS = (1n << 30n) - 1n;
const ROOT_FD = 3;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const nowNs = () => BigInt(Date.now()) * 1_000_000n;

let inodes = 1n;

class Folder {
  constructor() {
    this.entries = new Map();
    this.inode = inodes++;
    this.changed = nowNs();
  }
}

class File {
  constructor(bytes = new Uint8Array(0)) {
    this.bytes = bytes;
    this.size = bytes.length;
    this.inode = inodes++;
    this.changed = nowNs();
  }

  write(at, data) {
    const end = at + data.length;
    if (end > this.bytes.length) {
      const grown = new Uint8Array(Math.max(end, this.bytes.length * 2, 256));
      grown.set(this.bytes.subarray(0, this.size));
      this.bytes = grown;
    }
    this.bytes.set(data, at);
    this.size = Math.max(this.size, end);
    this.changed = nowNs();
  }
}

/** The files of a run: a tree of folders, made from `{ "a/b.txt": "text" | Uint8Array }`. */
export class Files {
  constructor(entries = {}) {
    this.root = new Folder();
    for (const [path, content] of Object.entries(entries)) this.put(path, content);
  }

  put(path, content) {
    const parts = path.split("/").filter(Boolean);
    let folder = this.root;
    for (const part of parts.slice(0, -1)) {
      if (!folder.entries.has(part)) folder.entries.set(part, new Folder());
      folder = folder.entries.get(part);
    }
    const bytes = typeof content === "string" ? encoder.encode(content) : content;
    folder.entries.set(parts.at(-1), new File(bytes));
  }

  /** The node at `parts`, or undefined. */
  at(parts) {
    let node = this.root;
    for (const part of parts) {
      if (!(node instanceof Folder)) return undefined;
      node = node.entries.get(part);
      if (node === undefined) return undefined;
    }
    return node;
  }
}

/** Thrown through the program's frames when it calls `proc_exit`. */
class Exit {
  constructor(code) {
    this.code = code;
  }
}

/**
 * Runs `module` (a compiled WASI command) once. `files` is a `Files`, the program's current
 * directory. Returns its exit code, what it wrote on its two streams, and the size its memory
 * reached. A trap inside the program is thrown to the caller as the engine raised it.
 */
export function run(module, { args, env = {}, files }) {
  const output = { 1: [], 2: [], both: [] };
  const open = new Map([
    [0, { kind: "stream" }],
    [1, { kind: "stream" }],
    [2, { kind: "stream" }],
    [ROOT_FD, { kind: "folder", parts: [] }],
  ]);
  let nextFd = ROOT_FD + 1;
  let memory;

  const view = () => new DataView(memory.buffer);
  const bytes = (at, length) => new Uint8Array(memory.buffer, at >>> 0, length >>> 0);
  const text = (at, length) => decoder.decode(bytes(at, length).slice());

  // A path under an open folder, as the parts of an absolute path. It cannot leave the root.
  const resolve = (fd, at, length) => {
    const from = open.get(fd);
    if (from?.kind !== "folder") return { error: ERRNO.BADF };
    const parts = [...from.parts];
    for (const part of text(at, length).split("/")) {
      if (part === "" || part === ".") continue;
      if (part !== "..") parts.push(part);
      else if (parts.pop() === undefined) return { error: ERRNO.NOTCAPABLE };
    }
    return { parts, node: files.at(parts) };
  };

  const strings = (list) => list.map((it) => encoder.encode(`${it}\0`));
  const sizesOf = (list) => (countAt, sizeAt) => {
    view().setUint32(countAt >>> 0, list.length, true);
    view().setUint32(sizeAt >>> 0, list.reduce((sum, it) => sum + it.length, 0), true);
    return 0;
  };
  const listOf = (list) => (pointersAt, at) => {
    let [pointer, next] = [pointersAt >>> 0, at >>> 0];
    for (const it of list) {
      view().setUint32(pointer, next, true);
      bytes(next, it.length).set(it);
      [pointer, next] = [pointer + 4, next + it.length];
    }
    return 0;
  };
  const argList = strings(args);
  const envList = strings(Object.entries(env).map(([name, value]) => `${name}=${value}`));

  const typeOf = (node) => (node instanceof Folder ? FILETYPE.DIRECTORY : FILETYPE.REGULAR_FILE);
  const writeStat = (at, node) => {
    const stat = view();
    const base = at >>> 0;
    bytes(base, 64).fill(0);
    if (node === null) {
      stat.setUint8(base + 16, FILETYPE.CHARACTER_DEVICE);
      return 0;
    }
    stat.setBigUint64(base + 8, node.inode, true);
    stat.setUint8(base + 16, typeOf(node));
    stat.setBigUint64(base + 24, 1n, true);
    stat.setBigUint64(base + 32, BigInt(node instanceof File ? node.size : 0), true);
    for (const offset of [40, 48, 56]) stat.setBigUint64(base + offset, node.changed, true);
    return 0;
  };
  const nodeOf = (entry) => (entry.kind === "file" ? entry.node : entry.kind === "folder" ? files.at(entry.parts) : null);

  // The buffers of a read or a write: `count` pairs of (address, length).
  const buffers = (at, count) => {
    const list = [];
    for (let k = 0; k < count; k++) {
      const pair = (at >>> 0) + 8 * k;
      list.push([view().getUint32(pair, true), view().getUint32(pair + 4, true)]);
    }
    return list;
  };

  const calls = {
    args_sizes_get: sizesOf(argList),
    args_get: listOf(argList),
    environ_sizes_get: sizesOf(envList),
    environ_get: listOf(envList),

    clock_time_get(clock, _precision, at) {
      const now = clock === 0 ? nowNs() : BigInt(Math.round(performance.now() * 1e6));
      view().setBigUint64(at >>> 0, now, true);
      return 0;
    },

    random_get(at, length) {
      for (let done = 0; done < length >>> 0; done += 65536) {
        crypto.getRandomValues(bytes((at >>> 0) + done, Math.min(65536, (length >>> 0) - done)));
      }
      return 0;
    },

    // Nothing waits here: one thread runs, and a sleep would only stop it.
    poll_oneoff(subscriptionsAt, eventsAt, count, storedAt) {
      for (let k = 0; k < count; k++) {
        const [subscription, event] = [(subscriptionsAt >>> 0) + 48 * k, (eventsAt >>> 0) + 32 * k];
        const userData = view().getBigUint64(subscription, true);
        const type = view().getUint8(subscription + 8);
        bytes(event, 32).fill(0);
        view().setBigUint64(event, userData, true);
        view().setUint8(event + 10, type);
      }
      view().setUint32(storedAt >>> 0, count, true);
      return 0;
    },

    sched_yield: () => 0,

    proc_exit(code) {
      throw new Exit(code);
    },

    fd_close(fd) {
      return open.delete(fd) ? 0 : ERRNO.BADF;
    },

    fd_fdstat_get(fd, at) {
      const entry = open.get(fd);
      if (!entry) return ERRNO.BADF;
      const node = nodeOf(entry);
      const base = at >>> 0;
      bytes(base, 24).fill(0);
      view().setUint8(base, node === null ? FILETYPE.CHARACTER_DEVICE : typeOf(node));
      view().setUint16(base + 2, entry.append ? 1 : 0, true);
      view().setBigUint64(base + 8, ALL_RIGHTS, true);
      view().setBigUint64(base + 16, ALL_RIGHTS, true);
      return 0;
    },

    fd_fdstat_set_flags: (fd) => (open.has(fd) ? 0 : ERRNO.BADF),

    fd_filestat_get(fd, at) {
      const entry = open.get(fd);
      if (!entry) return ERRNO.BADF;
      const node = nodeOf(entry);
      return node === undefined ? ERRNO.NOENT : writeStat(at, node);
    },

    fd_prestat_get(fd, at) {
      if (fd !== ROOT_FD) return ERRNO.BADF;
      view().setUint8(at >>> 0, 0);
      view().setUint32((at >>> 0) + 4, 1, true);
      return 0;
    },

    fd_prestat_dir_name(fd, at, length) {
      if (fd !== ROOT_FD) return ERRNO.BADF;
      if (length < 1) return ERRNO.INVAL;
      bytes(at, 1).set(encoder.encode("."));
      return 0;
    },

    fd_read(fd, buffersAt, count, readAt) {
      const entry = open.get(fd);
      if (!entry) return ERRNO.BADF;
      if (entry.kind === "folder") return ERRNO.ISDIR;
      let read = 0;
      if (entry.kind === "file") {
        for (const [at, length] of buffers(buffersAt, count)) {
          const part = entry.node.bytes.subarray(entry.position, Math.min(entry.node.size, entry.position + length));
          bytes(at, part.length).set(part);
          entry.position += part.length;
          read += part.length;
          if (part.length < length) break;
        }
      }
      view().setUint32(readAt >>> 0, read, true);
      return 0;
    },

    fd_write(fd, buffersAt, count, writtenAt) {
      const entry = open.get(fd);
      if (!entry) return ERRNO.BADF;
      if (entry.kind === "folder") return ERRNO.ISDIR;
      let written = 0;
      for (const [at, length] of buffers(buffersAt, count)) {
        const data = bytes(at, length).slice();
        if (entry.kind === "file") {
          if (entry.append) entry.position = entry.node.size;
          entry.node.write(entry.position, data);
          entry.position += length;
        } else if (output[fd]) {
          output[fd].push(data);
          output.both.push(data);
        }
        written += length;
      }
      view().setUint32(writtenAt >>> 0, written, true);
      return 0;
    },

    fd_seek(fd, offset, whence, positionAt) {
      const entry = open.get(fd);
      if (entry?.kind !== "file") return entry ? ERRNO.INVAL : ERRNO.BADF;
      const from = [0, entry.position, entry.node.size][whence];
      const to = from === undefined ? -1 : from + Number(offset);
      if (to < 0) return ERRNO.INVAL;
      entry.position = to;
      view().setBigUint64(positionAt >>> 0, BigInt(to), true);
      return 0;
    },

    fd_readdir(fd, at, length, cookie, usedAt) {
      const entry = open.get(fd);
      const folder = entry?.kind === "folder" ? files.at(entry.parts) : undefined;
      if (!(folder instanceof Folder)) return entry ? ERRNO.NOTDIR : ERRNO.BADF;
      const [base, room] = [at >>> 0, length >>> 0];
      const listed = [...folder.entries].slice(Number(cookie));
      let used = 0;
      for (const [index, [name, node]] of listed.entries()) {
        const encoded = encoder.encode(name);
        const record = new Uint8Array(24 + encoded.length);
        const fields = new DataView(record.buffer);
        fields.setBigUint64(0, cookie + BigInt(index) + 1n, true);
        fields.setBigUint64(8, node.inode, true);
        fields.setUint32(16, encoded.length, true);
        fields.setUint8(20, typeOf(node));
        record.set(encoded, 24);
        const fits = Math.min(record.length, room - used);
        bytes(base + used, fits).set(record.subarray(0, fits));
        used += fits;
        if (used === room) break;
      }
      view().setUint32(usedAt >>> 0, used, true);
      return 0;
    },

    path_filestat_get(fd, _flags, at, length, statAt) {
      const found = resolve(fd, at, length);
      if (found.error) return found.error;
      return found.node === undefined ? ERRNO.NOENT : writeStat(statAt, found.node);
    },

    // There are no symbolic links: a path that exists is not one.
    path_readlink(fd, at, length) {
      const found = resolve(fd, at, length);
      if (found.error) return found.error;
      return found.node === undefined ? ERRNO.NOENT : ERRNO.INVAL;
    },

    path_link: () => ERRNO.NOSYS,

    path_open(fd, _lookup, at, length, flags, _rights, _inherited, fdFlags, openedAt) {
      const found = resolve(fd, at, length);
      if (found.error) return found.error;
      let node = found.node;
      if (node !== undefined && flags & OPEN.EXCLUSIVE) return ERRNO.EXIST;
      if (node === undefined) {
        const parent = files.at(found.parts.slice(0, -1));
        if (!(flags & OPEN.CREATE) || found.parts.length === 0) return ERRNO.NOENT;
        if (!(parent instanceof Folder)) return parent === undefined ? ERRNO.NOENT : ERRNO.NOTDIR;
        node = new File();
        parent.entries.set(found.parts.at(-1), node);
        parent.changed = nowNs();
      }
      if (flags & OPEN.DIRECTORY && !(node instanceof Folder)) return ERRNO.NOTDIR;
      if (node instanceof File && flags & OPEN.TRUNCATE) {
        // (a new buffer, so that a later write past the start leaves zeros before it, not old bytes)
        node.bytes = new Uint8Array(0);
        node.size = 0;
        node.changed = nowNs();
      }
      const entry =
        node instanceof Folder
          ? { kind: "folder", parts: found.parts }
          : { kind: "file", node, position: 0, append: Boolean(fdFlags & 1) };
      open.set(nextFd, entry);
      view().setUint32(openedAt >>> 0, nextFd++, true);
      return 0;
    },

    path_create_directory(fd, at, length) {
      const found = resolve(fd, at, length);
      if (found.error) return found.error;
      if (found.node !== undefined) return ERRNO.EXIST;
      const parent = files.at(found.parts.slice(0, -1));
      if (!(parent instanceof Folder) || found.parts.length === 0) return ERRNO.NOENT;
      parent.entries.set(found.parts.at(-1), new Folder());
      parent.changed = nowNs();
      return 0;
    },

    path_remove_directory(fd, at, length) {
      const found = resolve(fd, at, length);
      if (found.error) return found.error;
      if (found.node === undefined) return ERRNO.NOENT;
      if (!(found.node instanceof Folder)) return ERRNO.NOTDIR;
      if (found.node.entries.size > 0) return ERRNO.NOTEMPTY;
      if (found.parts.length === 0) return ERRNO.NOTCAPABLE;
      files.at(found.parts.slice(0, -1)).entries.delete(found.parts.at(-1));
      return 0;
    },

    path_unlink_file(fd, at, length) {
      const found = resolve(fd, at, length);
      if (found.error) return found.error;
      if (found.node === undefined) return ERRNO.NOENT;
      if (found.node instanceof Folder) return ERRNO.ISDIR;
      files.at(found.parts.slice(0, -1)).entries.delete(found.parts.at(-1));
      return 0;
    },

    path_rename(fd, at, length, toFd, toAt, toLength) {
      const [from, to] = [resolve(fd, at, length), resolve(toFd, toAt, toLength)];
      if (from.error || to.error) return from.error || to.error;
      if (from.node === undefined || from.parts.length === 0 || to.parts.length === 0) return ERRNO.NOENT;
      const parent = files.at(to.parts.slice(0, -1));
      if (!(parent instanceof Folder)) return ERRNO.NOENT;
      if (to.node instanceof Folder && to.node.entries.size > 0) return ERRNO.NOTEMPTY;
      files.at(from.parts.slice(0, -1)).entries.delete(from.parts.at(-1));
      parent.entries.set(to.parts.at(-1), from.node);
      parent.changed = nowNs();
      return 0;
    },
  };

  const said = (stream) => decoder.decode(concat(output[stream]));
  let instance;
  try {
    instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: calls });
  } catch (thrown) {
    // (marked, so that the caller can tell a module that never started from one that was stopped)
    throw thrown instanceof Error ? Object.assign(thrown, { unstarted: true }) : thrown;
  }
  memory = instance.exports.memory;
  let code = 0;
  try {
    instance.exports._start();
  } catch (thrown) {
    // An error that is not the program's exit goes on to the caller, with what the program had written.
    if (!(thrown instanceof Exit)) throw thrown instanceof Error ? Object.assign(thrown, { written: said("both") }) : thrown;
    code = thrown.code;
  }
  // `output` is the two streams in the order in which they were written, as a terminal shows them.
  return { code, stdout: said(1), stderr: said(2), output: said("both"), memoryBytes: memory.buffer.byteLength };
}

function concat(chunks) {
  const all = new Uint8Array(chunks.reduce((sum, it) => sum + it.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}
