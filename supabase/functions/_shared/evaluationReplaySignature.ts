// Tamper-proof replay of server-produced Cycle 1 / Cycle 2 payloads.
//
// The server signs what it produced with HMAC-SHA256 under a secret only the
// Edge Function holds (JOB_EVALUATION_SIGNING_KEY). A client may send a signed
// payload back to skip a paid AI step, but any change to it (a downgraded
// status, a swapped requirement, another user's or another posting's payload)
// breaks the signature and the replay is rejected.
//
// What is signed is a canonical JSON "material" that binds the payload hash to
// the verified user id and the posting hash (evidence additionally to the
// requirement set and the career profile it was matched against).

export const REPLAY_SIGNATURE_VERSION = "v1";
/** 32 bytes of entropy at minimum (e.g. `openssl rand -base64 48`). */
export const REPLAY_SIGNING_KEY_MIN_LENGTH = 32;

export type ReplaySigner = {
  sign(material: unknown): Promise<string>;
  /** Constant-time verification (WebCrypto HMAC verify). Never throws. */
  verify(material: unknown, signature: unknown): Promise<boolean>;
};

/** JSON with object keys sorted at every level; undefined members dropped, as JSON.stringify does. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new TypeError("value is not JSON-serializable");
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`);
  return `{${entries.join(",")}}`;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const canonicalSha256 = (value: unknown) => sha256Hex(canonicalJson(value));

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null; // 32-byte HMAC-SHA256
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=");
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Returns null when the secret is missing or too short: callers must fail closed. */
export function createHmacReplaySigner(secret: string): ReplaySigner | null {
  if (typeof secret !== "string" || secret.length < REPLAY_SIGNING_KEY_MIN_LENGTH) return null;
  const key = crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const data = (material: unknown) => new TextEncoder().encode(`${REPLAY_SIGNATURE_VERSION}\n${canonicalJson(material)}`);
  return {
    async sign(material) {
      const mac = await crypto.subtle.sign("HMAC", await key, data(material));
      return `${REPLAY_SIGNATURE_VERSION}.${toBase64Url(new Uint8Array(mac))}`;
    },
    async verify(material, signature) {
      try {
        if (typeof signature !== "string" || !signature.startsWith(`${REPLAY_SIGNATURE_VERSION}.`)) return false;
        const mac = fromBase64Url(signature.slice(REPLAY_SIGNATURE_VERSION.length + 1));
        if (!mac) return false;
        return await crypto.subtle.verify("HMAC", await key, mac, data(material));
      } catch {
        return false;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Signed materials. Only hashes go in: the signature never carries content.
// ---------------------------------------------------------------------------
// Keep the original ON material byte-for-byte. TEST uses distinct signed
// kinds for both cycles, selected only from the server configuration.
export type RequirementsReplayBinding = { test: boolean; userId: string; jobDescriptionSha256: string; requirementParseResult: unknown };
export type EvidenceReplayBinding = RequirementsReplayBinding & { profileSha256: string; candidateEvidence: unknown };

export async function requirementsReplayMaterial(binding: RequirementsReplayBinding) {
  return {
    kind: binding.test ? "test:job-requirements" : "job-requirements",
    userId: binding.userId,
    jobDescriptionSha256: binding.jobDescriptionSha256,
    payloadSha256: await canonicalSha256(binding.requirementParseResult),
  };
}

export async function evidenceReplayMaterial(binding: EvidenceReplayBinding) {
  return {
    kind: binding.test ? "test:candidate-evidence" : "candidate-evidence",
    userId: binding.userId,
    jobDescriptionSha256: binding.jobDescriptionSha256,
    requirementsSha256: await canonicalSha256(binding.requirementParseResult),
    profileSha256: binding.profileSha256,
    payloadSha256: await canonicalSha256(binding.candidateEvidence),
  };
}
