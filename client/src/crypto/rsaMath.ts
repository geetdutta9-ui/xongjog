/**
 * FILE: client/src/crypto/rsaMath.ts
 * PURPOSE: Pure BigInt Textbook RSA implementation from scratch (Zero crypto libraries)
 *          for live viva mathematical verification in the Admin SOC Console.
 */

function isPrime(n: bigint): boolean {
  if (n < 2n) return false;
  if (n === 2n || n === 3n) return true;
  if (n % 2n === 0n || n % 3n === 0n) return false;
  for (let i = 5n; i * i <= n; i += 6n) {
    if (n % i === 0n || n % (i + 2n) === 0n) return false;
  }
  return true;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a;
  let y = b;
  while (y !== 0n) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x;
}

function modInverse(e: bigint, phi: bigint): bigint {
  let [oldR, r] = [e, phi];
  let [oldS, s] = [1n, 0n];
  while (r !== 0n) {
    const q = oldR / r;
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  if (oldR !== 1n) throw new Error('Modular inverse does not exist.');
  return ((oldS % phi) + phi) % phi;
}

function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  let res = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) res = (res * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return res;
}

export function generateTextbookRSA(pVal: number, qVal: number) {
  const p = BigInt(pVal);
  const q = BigInt(qVal);
  if (!isPrime(p) || !isPrime(q)) throw new Error('Both p and q must be prime numbers.');
  if (p === q) throw new Error('Primes p and q must be distinct.');

  const n = p * q;
  if (n < 128n) throw new Error('Product n = p * q must be >= 128 to encode ASCII characters.');
  const phi = (p - 1n) * (q - 1n);

  let e = 65537n;
  if (e >= phi || gcd(e, phi) !== 1n) {
    e = 3n;
    while (e < phi && gcd(e, phi) !== 1n) e += 2n;
  }

  const d = modInverse(e, phi);
  return {
    p: p.toString(),
    q: q.toString(),
    n: n.toString(),
    phi: phi.toString(),
    e: e.toString(),
    d: d.toString(),
    verification: ((e * d) % phi).toString()
  };
}

export function traceTextbookRSA(message: string, keys: { n: string; e: string; d: string }) {
  const n = BigInt(keys.n);
  const e = BigInt(keys.e);
  const d = BigInt(keys.d);
  return Array.from(message).map((ch) => {
    const m = BigInt(ch.charCodeAt(0));
    const c = modPow(m, e, n);
    const decM = modPow(c, d, n);
    return {
      char: ch,
      ascii: m.toString(),
      ciphertext: c.toString(),
      decryptedAscii: decM.toString(),
      recoveredChar: String.fromCharCode(Number(decM))
    };
  });
}