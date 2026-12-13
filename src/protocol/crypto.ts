import _sodium from 'libsodium-wrappers';

let sodiumReady: Promise<typeof _sodium> | null = null;

export async function getSodium(): Promise<typeof _sodium> {
  if (!sodiumReady) {
    sodiumReady = _sodium.ready.then(() => _sodium);
  }
  return sodiumReady;
}

function makeSeqNonce(seq: bigint): Uint8Array {
  const nonce = new Uint8Array(24);
  const view = new DataView(nonce.buffer);
  view.setBigUint64(0, seq, true);
  return nonce;
}

/**
 * Matches RustDesk `hbb_common::tcp::Encrypt` (XSalsa20-Poly1305 with per-direction
 * monotonic 64-bit little-endian sequence number placed in the first 8 bytes of the 24B nonce).
 */
export class SodiumEncryptor {
  private sendSeq = 0n;
  private recvSeq = 0n;

  constructor(
    private readonly sodium: typeof _sodium,
    private readonly key: Uint8Array,
  ) {}

  encrypt(plaintext: Uint8Array): Uint8Array {
    this.sendSeq += 1n;
    const nonce = makeSeqNonce(this.sendSeq);
    return this.sodium.crypto_secretbox_easy(plaintext, nonce, this.key);
  }

  getRecvSeq(): bigint {
    return this.recvSeq;
  }

  decrypt(ciphertext: Uint8Array): Uint8Array {
    // Matches RustDesk `Encrypt::dec`: frames of length <= 1 are unencrypted keepalive/empty frames.
    if (ciphertext.length <= 1) {
      return ciphertext;
    }
    this.recvSeq += 1n;
    const nonce = makeSeqNonce(this.recvSeq);
    return this.sodium.crypto_secretbox_open_easy(ciphertext, nonce, this.key);
  }
}

export async function openSignedBytes(
  signed: Uint8Array,
  serverKeyBase64?: string,
): Promise<Uint8Array> {
  if (!serverKeyBase64) {
    // Without a pinned server public key, strip the 64-byte Ed25519 signature prefix directly.
    return signed.length > 64 ? signed.slice(64) : signed;
  }
  const sodium = await getSodium();
  try {
    const pk = sodium.from_base64(serverKeyBase64.trim(), sodium.base64_variants.ORIGINAL);
    if (pk.length === sodium.crypto_sign_PUBLICKEYBYTES) {
      return sodium.crypto_sign_open(signed, pk);
    }
  } catch {
    // Fallback if server key is empty or non-Ed25519
  }
  return signed.length > 64 ? signed.slice(64) : signed;
}

export async function createSessionKeyHandshake(peerSignPk: Uint8Array): Promise<{
  asymmetricValue: Uint8Array;
  symmetricValue: Uint8Array;
  encryptor: SodiumEncryptor;
}> {
  const sodium = await getSodium();
  const theirBoxPk =
    peerSignPk.length === sodium.crypto_box_PUBLICKEYBYTES
      ? peerSignPk
      : sodium.crypto_sign_ed25519_pk_to_curve25519(peerSignPk);

  const myKeyPair = sodium.crypto_box_keypair();
  const symmetricKey = sodium.randombytes_buf(sodium.crypto_secretbox_KEYBYTES);
  const zeroNonce = new Uint8Array(sodium.crypto_box_NONCEBYTES);
  const sealed = sodium.crypto_box_easy(
    symmetricKey,
    zeroNonce,
    theirBoxPk,
    myKeyPair.privateKey,
  );
  return {
    asymmetricValue: myKeyPair.publicKey,
    symmetricValue: sealed,
    encryptor: new SodiumEncryptor(sodium, symmetricKey),
  };
}

function sha256Fallback(data: Uint8Array): Uint8Array {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const W = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = dv.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
      const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, H[i], false);
  return out;
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  }
  return sha256Fallback(bytes);
}

export async function computeRustDeskPasswordHash(
  password: string,
  salt: string,
  challenge: string,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const step1Hash = await sha256(encoder.encode(password + salt));
  const challengeBytes = encoder.encode(challenge);
  const step2Input = new Uint8Array(step1Hash.length + challengeBytes.length);
  step2Input.set(step1Hash, 0);
  step2Input.set(challengeBytes, step1Hash.length);
  return sha256(step2Input);
}
