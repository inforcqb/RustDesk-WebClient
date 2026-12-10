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

  decrypt(ciphertext: Uint8Array): Uint8Array {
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

export async function computeRustDeskPasswordHash(
  password: string,
  salt: string,
  challenge: string,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const step1Input = encoder.encode(password + salt);
  const step1Hash = new Uint8Array(await crypto.subtle.digest('SHA-256', step1Input));
  const challengeBytes = encoder.encode(challenge);
  const step2Input = new Uint8Array(step1Hash.length + challengeBytes.length);
  step2Input.set(step1Hash, 0);
  step2Input.set(challengeBytes, step1Hash.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', step2Input));
}
