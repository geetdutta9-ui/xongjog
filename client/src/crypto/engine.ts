/**
 * FILE: client/src/crypto/engine.ts
 * PURPOSE: Browser-Native Web Crypto Hybrid Encryption Engine.
 *          - RSA-2048 OAEP (Key Wrapping) + RSASSA-PKCS1-v1_5 (Digital Signatures)
 *          - AES-256-GCM (Authenticated Encryption with 96-bit IV + AAD Seq Binding)
 *          - PBKDF2-SHA256 Password-Protected Private Key Vault (Offline E2EE)
 */

import type { IdentityKeys, WireMessage } from '../types';

const enc = new TextEncoder();
const dec = new TextDecoder();

// --- SECTION 1: Base64 Helpers ---
export function toB64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function computeFingerprint(pubKeyB64: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(pubKeyB64));
  const hex = Array.from(new Uint8Array(hash))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{1,4}/g)?.join(':') || hex;
}

// --- SECTION 2: PBKDF2 Key Derivation for Zero-Knowledge Private Key Vault ---
async function deriveVaultKey(password: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes as BufferSource, iterations: 100000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Called on Registration: Generates RSA-2048 Encryption & Signing keypairs,
 * encrypts both Private Keys locally with the user's password, and returns the
 * Zero-Knowledge Vault payload to back up in PostgreSQL.
 */
export async function generateIdentityAndVault(password: string) {
  const encKeyPair = await crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['encrypt', 'decrypt']
  );

  const signKeyPair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256'
    },
    true,
    ['sign', 'verify']
  );

  const rsaEncPub = toB64(await crypto.subtle.exportKey('spki', encKeyPair.publicKey));
  const rsaSignPub = toB64(await crypto.subtle.exportKey('spki', signKeyPair.publicKey));
  const encPrivB64 = toB64(await crypto.subtle.exportKey('pkcs8', encKeyPair.privateKey));
  const signPrivB64 = toB64(await crypto.subtle.exportKey('pkcs8', signKeyPair.privateKey));

  const vaultSaltBytes = crypto.getRandomValues(new Uint8Array(16));
  const vaultIvBytes = crypto.getRandomValues(new Uint8Array(12));
  const vaultKey = await deriveVaultKey(password, vaultSaltBytes);

  const vaultPlain = JSON.stringify({ encPrivB64, signPrivB64 });
  const vaultCipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: vaultIvBytes },
    vaultKey,
    enc.encode(vaultPlain)
  );

  const fingerprint = await computeFingerprint(rsaEncPub);

  return {
    rsaEncPub,
    rsaSignPub,
    encryptedVault: toB64(vaultCipher),
    vaultIv: toB64(vaultIvBytes),
    vaultSalt: toB64(vaultSaltBytes),
    keys: { encKeyPair, signKeyPair, rsaEncPub, rsaSignPub, fingerprint } as IdentityKeys
  };
}

/**
 * Called on Login: Unlocks the user's encrypted RSA Private Keys locally in RAM
 * so offline messages & historical chats decrypt automatically.
 */
export async function unlockIdentityVault(
  password: string,
  encryptedVault: string,
  vaultIv: string,
  vaultSalt: string,
  rsaEncPub: string,
  rsaSignPub: string
): Promise<IdentityKeys> {
  const vaultKey = await deriveVaultKey(password, fromB64(vaultSalt));
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(vaultIv) as BufferSource },
    vaultKey,
    fromB64(encryptedVault) as BufferSource
  );
  const { encPrivB64, signPrivB64 } = JSON.parse(dec.decode(decrypted));

const [encPub, encPriv, signPub, signPriv] = await Promise.all([
    crypto.subtle.importKey('spki', fromB64(rsaEncPub) as BufferSource, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['encrypt']),
    crypto.subtle.importKey('pkcs8', fromB64(encPrivB64) as BufferSource, { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['decrypt']),
    crypto.subtle.importKey('spki', fromB64(rsaSignPub) as BufferSource, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['verify']),
    crypto.subtle.importKey('pkcs8', fromB64(signPrivB64) as BufferSource, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, true, ['sign'])
  ]);

  const fingerprint = await computeFingerprint(rsaEncPub);

  return {
    encKeyPair: { publicKey: encPub, privateKey: encPriv },
    signKeyPair: { publicKey: signPub, privateKey: signPriv },
    rsaEncPub,
    rsaSignPub,
    fingerprint
  };
}

// --- SECTION 3: AES-256-GCM & RSA-2048 Wrapping Primitives ---
export async function generateAesKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

export async function wrapAesKeyWithRsa(aesKey: CryptoKey, targetRsaEncPubB64: string): Promise<string> {
  const rawAes = await crypto.subtle.exportKey('raw', aesKey);
  const pubKey = await crypto.subtle.importKey(
    'spki',
    fromB64(targetRsaEncPubB64) as BufferSource,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  );
  const wrapped = await crypto.subtle.encrypt({ name: 'RSA-OAEP' }, pubKey, rawAes);
  return toB64(wrapped);
}

export async function unwrapAesKeyWithRsa(wrappedB64: string, myEncPrivKey: CryptoKey): Promise<CryptoKey> {
  const rawAes = await crypto.subtle.decrypt(
    { name: 'RSA-OAEP' },
    myEncPrivKey,
    fromB64(wrappedB64) as BufferSource
  );
  // extractable: true allows group admins to re-wrap this AES key for late-joining members
  return crypto.subtle.importKey('raw', rawAes, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

// --- SECTION 4: Hybrid Direct Message Encryption (Offline-Capable) ---
export async function encryptDirectPayload(
  plaintext: string,
  myKeys: IdentityKeys,
  peerRsaEncPub: string,
  seqNum: number
) {
  const aesKey = await generateAesKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = enc.encode(`seq:${seqNum}`);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    aesKey,
    enc.encode(plaintext)
  );

  const ciphertext = toB64(cipherBuf);
  const ivB64 = toB64(iv);

  // Wrap AES key for both receiver and sender so both can decrypt offline history
  const [wrappedKeyForReceiver, wrappedKeyForSender] = await Promise.all([
    wrapAesKeyWithRsa(aesKey, peerRsaEncPub),
    wrapAesKeyWithRsa(aesKey, myKeys.rsaEncPub)
  ]);

  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    myKeys.signKeyPair.privateKey,
    enc.encode(`${ciphertext}|${ivB64}|${seqNum}`)
  );

  return {
    iv: ivB64,
    ciphertext,
    wrappedKeyForReceiver,
    wrappedKeyForSender,
    signature: toB64(sigBuf)
  };
}

export async function decryptDirectPayload(
  msg: WireMessage,
  myUsername: string,
  myKeys: IdentityKeys,
  senderRsaSignPub?: string
): Promise<{ ok: true; plaintext: string } | { ok: false; detail: string }> {
  try {
    // 1. Verify Digital Signature (Defeats MITM Forgery / Tampering)
    if (senderRsaSignPub && msg.signature) {
      const signPub = await crypto.subtle.importKey(
        'spki',
        fromB64(senderRsaSignPub) as BufferSource,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
      const valid = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        signPub,
        fromB64(msg.signature) as BufferSource,
        enc.encode(`${msg.ciphertext}|${msg.iv}|${msg.seq_num}`)
      );
      if (!valid) {
        return {
          ok: false,
          detail: `RSA-SHA256 Digital Signature mismatch on Frame #${msg.seq_num} — MITM Tampering Detected!`
        };
      }
    }

    // 2. Unwrap Ephemeral AES-256 Key using local RSA-2048 Private Key
    const wrapped =
      msg.sender === myUsername ? msg.wrapped_key_for_sender : msg.wrapped_key_for_receiver;
    if (!wrapped) {
      return { ok: false, detail: 'Missing RSA-wrapped session key for this device.' };
    }

    const aesKey = await unwrapAesKeyWithRsa(wrapped, myKeys.encKeyPair.privateKey);

    // 3. Decrypt AES-256-GCM + Authenticate 128-bit GCM Tag & AAD Sequence
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromB64(msg.iv) as BufferSource,
        additionalData: enc.encode(`seq:${msg.seq_num}`)
      },
      aesKey,
      fromB64(msg.ciphertext) as BufferSource
    );

    return { ok: true, plaintext: dec.decode(plainBuf) };
  } catch {
    return {
      ok: false,
      detail: `AES-256-GCM Authentication Tag failed on Frame #${msg.seq_num} — Ciphertext was corrupted or altered in transit!`
    };
  }
}

// --- SECTION 5: Encrypted Group Message Helpers ---
export async function encryptGroupPayload(
  plaintext: string,
  groupAesKey: CryptoKey,
  myKeys: IdentityKeys,
  seqNum: number
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`seq:${seqNum}`) },
    groupAesKey,
    enc.encode(plaintext)
  );
  const ciphertext = toB64(cipherBuf);
  const ivB64 = toB64(iv);

  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    myKeys.signKeyPair.privateKey,
    enc.encode(`${ciphertext}|${ivB64}|${seqNum}`)
  );

  return { iv: ivB64, ciphertext, signature: toB64(sigBuf) };
}

export async function decryptGroupPayload(
  msg: WireMessage,
  groupAesKey: CryptoKey
): Promise<{ ok: true; plaintext: string } | { ok: false; detail: string }> {
  try {
    const plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromB64(msg.iv) as BufferSource,
        additionalData: enc.encode(`seq:${msg.seq_num}`)
      },
      groupAesKey,
      fromB64(msg.ciphertext) as BufferSource
    );
    return { ok: true, plaintext: dec.decode(plainBuf) };
  } catch {
    return { ok: false, detail: `Group AES-256-GCM integrity check failed on Frame #${msg.seq_num}.` };
  }
}