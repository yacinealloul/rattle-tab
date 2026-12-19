// Puts a proof in the page's address and reads it back: the text is deflated, then written in
// base64url after "#p=". A browser does not send the fragment of an address to the server, so
// this site never sees a shared proof. Whoever carries the link can read it.

const LONGEST_LINK = 6000; // characters: well under what a browser takes in an address
const LONGEST_PROOF = 1 << 20; // bytes: a link cannot make the page unpack more than this

async function through(transform, bytes, most = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > most) throw new Error("too long");
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** A link to this page that opens on `text`, or null if the text is too long for a link. */
export async function shareLink(text) {
  const packed = await through(new CompressionStream("deflate-raw"), new TextEncoder().encode(text));
  const letters = btoa(Array.from(packed, (byte) => String.fromCharCode(byte)).join(""));
  const link = `${location.origin}${location.pathname}#p=${letters.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  return link.length <= LONGEST_LINK ? link : null;
}

/** The proof that the page's address carries, or null if it carries none that can be read. */
export async function sharedProof() {
  const found = /^#p=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!found) return null;
  try {
    const packed = Uint8Array.from(atob(found[1].replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
    const bytes = await through(new DecompressionStream("deflate-raw"), packed, LONGEST_PROOF);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
