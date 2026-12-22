// shinobi_immortals_base.js
//
// The foundation of the Shinobi Immortals Javascript API.  This file holds everything that is needed to interact with
// the Shinobi Immortals program at the lowest level, without any network access or state:
//
// - The addresses of the program, of the accounts that it owns at fixed addresses, and of the programs and sysvars
//   that it uses
// - The instruction codes of the program
// - Functions that derive the addresses of the program's accounts (blocks, entries, whitelists, bids, etc)
// - Functions that decode the data of the program's accounts
// - Functions that mirror the program's calculations (prices, minimum bids, Ki harvests)
// - Functions that build the program's instructions
// - The address, decoding, and system program instructions of a wallet's durable nonce account, with which a
//   transaction can be signed without the time limit of a recent blockhash
// - The addresses and instructions of stake accounts made from the wallet's SOL, with which an Immortal can be bound
//   without a stake account made beforehand
//
// This file has no dependencies.  Addresses are base58 strings, byte data is Uint8Array, and instructions are plain
// objects in the form used by @solana/kit (see "Instructions" below), so that they can be used directly with that
// library, or converted for use with version 1 of @solana/web3.js.
//
// Higher level functionality (querying the cluster, tracking entries and wallets, and signing and submitting
// transactions) is in shinobi_immortals.js, which is built on this file.  A project that only needs to build
// instructions, for example to include them in its own transactions, needs only this file.

const LAMPORTS_PER_SOL = 1000 * 1000 * 1000;

// Primitives ----------------------------------------------------------------------------------------------------------
//
// This file has no dependencies, so it implements the little that it needs itself: base58 encoding of addresses, the
// SHA-256 hash, and the check of whether 32 bytes are a point on the ed25519 curve, which are needed to derive program
// addresses; and the SHA-512 hash and ed25519 signature verification, with which a signature can be checked before a
// transaction is sent.  None of these handle secrets; they only work with public data (addresses, signatures, and
// messages), and there is nothing here that signs.


// The base58 alphabet, as used by Solana (and Bitcoin) for addresses
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

// Map from each base58 character to its value
const BASE58_VALUES = new Map([ ...BASE58_ALPHABET ].map((c, i) => [ c, i ]));


// Returns the base58 string encoding of bytes (an array, Uint8Array, or Buffer)
function base58_encode(bytes)
{
    // Each leading zero byte is encoded as a leading "1"
    let zeros = 0;
    while ((zeros < bytes.length) && (bytes[zeros] == 0)) {
        zeros += 1;
    }

    // Convert the remaining bytes, a big-endian base 256 number, into base 58 digits, held least significant first.
    // Each byte multiplies the number so far by 256 and adds the byte.
    let digits = [ ];
    for (let i = zeros; i < bytes.length; i++) {
        let carry = bytes[i];
        for (let j = 0; j < digits.length; j++) {
            carry += digits[j] * 256;
            digits[j] = carry % 58;
            carry = Math.floor(carry / 58);
        }
        while (carry > 0) {
            digits.push(carry % 58);
            carry = Math.floor(carry / 58);
        }
    }

    // Emit the leading "1"s and then the digits, most significant first
    let result = "1".repeat(zeros);
    for (let i = digits.length - 1; i >= 0; i--) {
        result += BASE58_ALPHABET[digits[i]];
    }

    return result;
}


// Returns as a Uint8Array the bytes that the base58 string str encodes.  Throws if str is not base58.
function base58_decode(str)
{
    if (typeof(str) != "string") {
        throw new Error("Not a base58 string: " + str);
    }

    // Each leading "1" is a leading zero byte
    let zeros = 0;
    while ((zeros < str.length) && (str[zeros] == "1")) {
        zeros += 1;
    }

    // Convert the remaining characters, a big-endian base 58 number, into bytes, held least significant first.  Each
    // character multiplies the number so far by 58 and adds the character's value.
    let bytes = [ ];
    for (let i = zeros; i < str.length; i++) {
        let carry = BASE58_VALUES.get(str[i]);
        if (carry === undefined) {
            throw new Error("Invalid base58 string: " + str);
        }
        for (let j = 0; j < bytes.length; j++) {
            carry += bytes[j] * 58;
            bytes[j] = carry & 0xFF;
            carry >>= 8;
        }
        while (carry > 0) {
            bytes.push(carry & 0xFF);
            carry >>= 8;
        }
    }

    // The leading zero bytes, and then the bytes, most significant first
    let result = new Uint8Array(zeros + bytes.length);
    for (let i = 0; i < bytes.length; i++) {
        result[zeros + i] = bytes[bytes.length - 1 - i];
    }

    return result;
}


// Returns the address that address represents, as a base58 string.  address may be a base58 string, or any object
// with a toBase58() method (such as a PublicKey of version 1 of @solana/web3.js).  Throws if it is not a 32 byte
// address.
function to_address(address)
{
    if ((address != null) && (typeof(address) == "object") && (typeof(address.toBase58) == "function")) {
        address = address.toBase58();
    }

    // Decoding checks that the address is base58 and 32 bytes long
    address_to_bytes(address);

    return address;
}


// Returns as a Uint8Array the 32 bytes of the base58 string address.  Throws if it is not a 32 byte address.
function address_to_bytes(address)
{
    let bytes = base58_decode(address);

    if (bytes.length != 32) {
        throw new Error("Invalid address: " + address);
    }

    return bytes;
}


// Returns as a Uint8Array the UTF-8 encoding of str
function utf8_to_bytes(str)
{
    return new TextEncoder().encode(str);
}


// Returns the lowercase hex string of bytes (an array, Uint8Array, or Buffer)
function bytes_to_hex(bytes)
{
    let result = "";
    for (let i = 0; i < bytes.length; i++) {
        result += (bytes[i] & 0xFF).toString(16).padStart(2, "0");
    }
    return result;
}


// Returns as a Uint8Array the bytes of the hex string hex.  Throws if hex is not an even length string of hex digits.
function hex_to_bytes(hex)
{
    if ((typeof(hex) != "string") || !/^([0-9a-fA-F]{2})*$/.test(hex)) {
        throw new Error("Invalid hex string: " + hex);
    }

    let result = new Uint8Array(hex.length / 2);
    for (let i = 0; i < result.length; i++) {
        result[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return result;
}


// The SHA-256 round constants: the first 32 bits of the fractional parts of the cube roots of the first 64 primes
const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);


// Returns as a Uint8Array the SHA-256 hash of bytes (an array, Uint8Array, or Buffer), as specified in FIPS 180-4
function sha256(bytes)
{
    // Rotates the 32 bit value x right by n bits
    const rotr = (x, n) => ((x >>> n) | (x << (32 - n)));

    // Pad the message: append a 1 bit (0x80), then zero bytes until 8 bytes short of a multiple of 64 bytes, then the
    // message length in bits as a big-endian 64 bit number
    let length = bytes.length;
    let padded_length = Math.ceil((length + 9) / 64) * 64;
    let message = new Uint8Array(padded_length);
    message.set(bytes);
    message[length] = 0x80;
    let bit_length = length * 8;
    let view = new DataView(message.buffer);
    view.setUint32(padded_length - 8, Math.floor(bit_length / 0x100000000));
    view.setUint32(padded_length - 4, bit_length >>> 0);

    // The initial hash value: the first 32 bits of the fractional parts of the square roots of the first 8 primes
    let hash = new Uint32Array([ 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 ]);

    // The message schedule; storing into a Uint32Array reduces each value modulo 2^32
    let w = new Uint32Array(64);

    // Process each 64 byte block
    for (let block = 0; block < padded_length; block += 64) {
        // The first 16 words of the schedule are the block's big-endian words; the rest are mixed from earlier words
        for (let t = 0; t < 16; t++) {
            w[t] = view.getUint32(block + (t * 4));
        }
        for (let t = 16; t < 64; t++) {
            let s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
            let s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
            w[t] = w[t - 16] + s0 + w[t - 7] + s1;
        }

        // The 64 rounds of compression, with "| 0" keeping each sum to 32 bits
        let [ a, b, c, d, e, f, g, h ] = hash;
        for (let t = 0; t < 64; t++) {
            let S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            let ch = (e & f) ^ (~e & g);
            let temp1 = (h + S1 + ch + SHA256_K[t] + w[t]) | 0;
            let S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = (S0 + maj) | 0;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) | 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) | 0;
        }

        // Add the compressed block into the hash
        hash[0] += a;
        hash[1] += b;
        hash[2] += c;
        hash[3] += d;
        hash[4] += e;
        hash[5] += f;
        hash[6] += g;
        hash[7] += h;
    }

    // The hash is the big-endian bytes of its 8 words
    let result = new Uint8Array(32);
    let result_view = new DataView(result.buffer);
    for (let i = 0; i < 8; i++) {
        result_view.setUint32(i * 4, hash[i]);
    }
    return result;
}


// The prime of the field over which the ed25519 curve is defined: 2^255 - 19
const ED25519_P = (1n << 255n) - 19n;

// The constant d of the ed25519 curve -x^2 + y^2 = 1 + d x^2 y^2, which is -121665/121666 modulo ED25519_P
const ED25519_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;


// Returns base raised to the power exponent, modulo modulus, for non-negative BigInts
function mod_pow(base, exponent, modulus)
{
    let result = 1n;
    base %= modulus;
    while (exponent > 0n) {
        if (exponent & 1n) {
            result = (result * base) % modulus;
        }
        base = (base * base) % modulus;
        exponent >>= 1n;
    }
    return result;
}


// Returns true if the 32 bytes are the compressed form of a point on the ed25519 curve, exactly as the Solana runtime
// decides it when deriving program addresses (it uses curve25519-dalek's CompressedEdwardsY::decompress).  A
// compressed point is the little-endian y coordinate, whose top bit is replaced by the sign of x.  It is a point on
// the curve if there is an x for that y: if x^2 = (y^2 - 1) / (d y^2 + 1) has a solution, which is when the right hand
// side is zero or a square modulo p.  Since the division is by a nonzero number (d y^2 + 1 is never zero, because -1/d
// is not a square), it is a square exactly when u v is, for u = y^2 - 1 and v = d y^2 + 1; and by Euler's criterion, a
// number is a nonzero square modulo p exactly when raising it to (p - 1) / 2 gives 1.
function is_on_curve(bytes)
{
    // Read the little-endian y coordinate, ignoring the top bit (the sign of x), and reduce it modulo p as
    // curve25519-dalek does
    let y = 0n;
    for (let i = 31; i >= 0; i--) {
        y = (y << 8n) | BigInt(bytes[i]);
    }
    y = (y & ((1n << 255n) - 1n)) % ED25519_P;

    let y2 = (y * y) % ED25519_P;
    let u = (y2 + ED25519_P - 1n) % ED25519_P;
    let v = ((ED25519_D * y2) + 1n) % ED25519_P;

    let legendre = mod_pow((u * v) % ED25519_P, (ED25519_P - 1n) / 2n, ED25519_P);

    return (legendre == 0n) || (legendre == 1n);
}


// SHA-512 and ed25519 signature verification -------------------------------------------------------------------------
//
// Signature verification is needed so that a signature can be checked before a transaction is sent, which catches a
// wrong or mistyped signature (for example one pasted back from an offline signing tool) with a clear error rather
// than a rejected transaction.  It only ever handles public data (addresses, signatures, and messages), never a
// secret key, so it has no need to be constant time; it favors simplicity and readability over speed.  It takes a
// few milliseconds per signature.
//
// The verification is exactly that of the Solana runtime, which verifies transaction signatures with
// VerificationKey::verify_dalek of the solana-ed25519 crate (equivalent to ed25519-dalek's verify_strict).  Any
// signature that it accepts is also accepted by the more permissive ZIP-215 rules that Solana is moving to
// (SIMD-0376).  BigInts are used throughout, for both the 64 bit words of SHA-512 and the 255 bit field elements of
// the curve.


// Returns the integer k-th root of the non-negative BigInt n: the largest r for which r^k <= n, found by Newton's
// method starting from a power of two that is known to be too large
function integer_root(n, k)
{
    if (n == 0n) {
        return 0n;
    }
    let r = 1n << BigInt(Math.ceil(n.toString(2).length / Number(k)));
    while (true) {
        let next = (((k - 1n) * r) + (n / (r ** (k - 1n)))) / k;
        if (next >= r) {
            return r;
        }
        r = next;
    }
}


// The first 80 primes, from which the SHA-512 constants are derived
const SHA512_PRIMES = (() => {
    let primes = [ ];
    for (let n = 2n; primes.length < 80; n++) {
        if (primes.every((p) => (n % p) != 0n)) {
            primes.push(n);
        }
    }
    return primes;
})();

// The SHA-512 round constants: the first 64 bits of the fractional parts of the cube roots of the first 80 primes
// (FIPS 180-4 section 4.2.3).  They are computed here rather than listed, as the integer cube root of p * 2^192 is
// the cube root of p to 64 binary places; test_primitives.js checks SHA-512 against Node's own implementation.
const SHA512_K = SHA512_PRIMES.map((p) => BigInt.asUintN(64, integer_root(p << 192n, 3n)));

// The SHA-512 initial hash value: the first 64 bits of the fractional parts of the square roots of the first 8 primes
// (FIPS 180-4 section 5.3.5)
const SHA512_H = SHA512_PRIMES.slice(0, 8).map((p) => BigInt.asUintN(64, integer_root(p << 128n, 2n)));


// Returns as a Uint8Array the SHA-512 hash of bytes (an array, Uint8Array, or Buffer), as specified in FIPS 180-4
function sha512(bytes)
{
    const MASK = (1n << 64n) - 1n;

    // Rotates the 64 bit value x right by n bits
    const rotr = (x, n) => ((x >> n) | (x << (64n - n))) & MASK;

    // Pad the message: append a 1 bit (0x80), then zero bytes until 16 bytes short of a multiple of 128 bytes, then
    // the message length in bits as a big-endian 128 bit number (of which only the low 64 bits can be nonzero here)
    let length = bytes.length;
    let padded_length = Math.ceil((length + 17) / 128) * 128;
    let message = new Uint8Array(padded_length);
    message.set(bytes);
    message[length] = 0x80;
    let view = new DataView(message.buffer);
    view.setBigUint64(padded_length - 8, BigInt(length) * 8n);

    let hash = SHA512_H.slice();

    // The message schedule
    let w = new Array(80);

    // Process each 128 byte block
    for (let block = 0; block < padded_length; block += 128) {
        // The first 16 words of the schedule are the block's big-endian words; the rest are mixed from earlier words
        for (let t = 0; t < 16; t++) {
            w[t] = view.getBigUint64(block + (t * 8));
        }
        for (let t = 16; t < 80; t++) {
            let s0 = rotr(w[t - 15], 1n) ^ rotr(w[t - 15], 8n) ^ (w[t - 15] >> 7n);
            let s1 = rotr(w[t - 2], 19n) ^ rotr(w[t - 2], 61n) ^ (w[t - 2] >> 6n);
            w[t] = (w[t - 16] + s0 + w[t - 7] + s1) & MASK;
        }

        // The 80 rounds of compression, with "& MASK" keeping each sum to 64 bits
        let [ a, b, c, d, e, f, g, h ] = hash;
        for (let t = 0; t < 80; t++) {
            let S1 = rotr(e, 14n) ^ rotr(e, 18n) ^ rotr(e, 41n);
            let ch = (e & f) ^ (~e & MASK & g);
            let temp1 = (h + S1 + ch + SHA512_K[t] + w[t]) & MASK;
            let S0 = rotr(a, 28n) ^ rotr(a, 34n) ^ rotr(a, 39n);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = (S0 + maj) & MASK;
            h = g;
            g = f;
            f = e;
            e = (d + temp1) & MASK;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) & MASK;
        }

        // Add the compressed block into the hash
        let compressed = [ a, b, c, d, e, f, g, h ];
        hash = hash.map((value, i) => (value + compressed[i]) & MASK);
    }

    // The hash is the big-endian bytes of its 8 words
    let result = new Uint8Array(64);
    let result_view = new DataView(result.buffer);
    for (let i = 0; i < 8; i++) {
        result_view.setBigUint64(i * 8, hash[i]);
    }
    return result;
}


// The order of the ed25519 base point (the prime order of the subgroup in which signatures are made):
// 2^252 + 27742317777372353535851937790883648493
const ED25519_L = (1n << 252n) + 27742317777372353535851937790883648493n;

// A square root of -1 modulo ED25519_P: 2^((p - 1) / 4)
const ED25519_SQRT_M1 = mod_pow(2n, (ED25519_P - 1n) / 4n, ED25519_P);


// Returns x reduced to the range 0 to ED25519_P - 1 (x may be negative)
function fe(x)
{
    x %= ED25519_P;
    return (x < 0n) ? (x + ED25519_P) : x;
}


// Returns the BigInt whose little-endian bytes are bytes
function le_bytes_to_bigint(bytes)
{
    let n = 0n;
    for (let i = bytes.length - 1; i >= 0; i--) {
        n = (n << 8n) | BigInt(bytes[i]);
    }
    return n;
}


// Points of the curve are held in extended twisted Edwards coordinates [ X, Y, Z, T ], which represent the point
// x = X/Z, y = Y/Z, with x y = T/Z.  These allow points to be added without any division.

// The identity point (x = 0, y = 1)
const ED25519_IDENTITY = [ 0n, 1n, 1n, 0n ];


// Returns the sum of points p and q.  This is the "add-2008-hwcd-3" formula for twisted Edwards curves with a = -1
// (Hisil, Wong, Carter, and Dawson, "Twisted Edwards Curves Revisited", 2008), which is complete for ed25519: it gives
// the correct sum for every pair of points, including when p and q are the same point or the identity, so it is also
// used for doubling.
function point_add(p, q)
{
    let [ x1, y1, z1, t1 ] = p;
    let [ x2, y2, z2, t2 ] = q;
    let a = fe((y1 - x1) * (y2 - x2));
    let b = fe((y1 + x1) * (y2 + x2));
    let c = fe(t1 * 2n * ED25519_D * t2);
    let d = fe(z1 * 2n * z2);
    let e = b - a;
    let f = d - c;
    let g = d + c;
    let h = b + a;
    return [ fe(e * f), fe(g * h), fe(f * g), fe(e * h) ];
}


// Returns the negation of point p: (-x, y)
function point_negate(p)
{
    return [ fe(-p[0]), p[1], p[2], fe(-p[3]) ];
}


// Returns the point n p, for a non-negative BigInt n, by doubling and adding over the bits of n from the most
// significant down
function point_multiply(n, p)
{
    let result = ED25519_IDENTITY;
    for (let bit = BigInt(n.toString(2).length) - 1n; bit >= 0n; bit--) {
        result = point_add(result, result);
        if ((n >> bit) & 1n) {
            result = point_add(result, p);
        }
    }
    return result;
}


// Returns true if points p and q are the same point.  x1 = x2 exactly when X1/Z1 = X2/Z2, which is when
// X1 Z2 = X2 Z1, and likewise for y.
function point_equals(p, q)
{
    return (fe(p[0] * q[2]) == fe(q[0] * p[2])) && (fe(p[1] * q[2]) == fe(q[1] * p[2]));
}


// Returns true if point p has small order: if 8 p (8 being the curve's cofactor) is the identity, as
// curve25519-dalek's EdwardsPoint::is_small_order decides it.  There are 8 such points.
function point_is_small_order(p)
{
    let p8 = point_add(p, p);
    p8 = point_add(p8, p8);
    p8 = point_add(p8, p8);
    return point_equals(p8, ED25519_IDENTITY);
}


// Returns the point whose compressed form is the 32 bytes, or null if they are not the compressed form of a point on
// the curve, exactly as curve25519-dalek's CompressedEdwardsY::decompress does it (as is_on_curve also follows).
// Like that function, this accepts the non-canonical forms: a y coordinate of ED25519_P or more (which is reduced
// modulo ED25519_P), and a sign bit of 1 when x is 0.  A compressed point is the little-endian y coordinate, whose top
// bit is replaced by the sign (lowest bit) of x.
function point_decompress(bytes)
{
    let y = fe(le_bytes_to_bigint(bytes) & ((1n << 255n) - 1n));
    let sign = BigInt(bytes[31] >> 7);

    // x^2 = u / v, for u = y^2 - 1 and v = d y^2 + 1.  The candidate root of u / v is computed without a division as
    // x = u v^3 (u v^7)^((p - 5) / 8) (RFC 8032 section 5.1.3).  Then v x^2 is either u (x is a root), -u (x times
    // the square root of -1 is a root), or neither (u / v is not a square, and there is no point with this y).
    let y2 = fe(y * y);
    let u = fe(y2 - 1n);
    let v = fe((ED25519_D * y2) + 1n);
    let v3 = fe(v * v * v);
    let x = fe(u * v3 * mod_pow(fe(u * v3 * v3 * v), (ED25519_P - 5n) / 8n, ED25519_P));
    let vx2 = fe(v * x * x);
    if (vx2 == fe(-u)) {
        x = fe(x * ED25519_SQRT_M1);
    }
    else if (vx2 != u) {
        return null;
    }

    // Choose the root whose lowest bit is the sign bit.  When x is 0, both roots are 0, and the sign bit is ignored.
    if ((x & 1n) != sign) {
        x = fe(-x);
    }

    return [ x, y, 1n, fe(x * y) ];
}


// Returns the 32 byte (canonical) compressed form of point p: the little-endian y coordinate, with the lowest bit of
// x as the top bit
function point_compress(p)
{
    // Convert to affine coordinates, dividing by Z (multiplying by its inverse Z^(p - 2), by Fermat's little theorem)
    let z_inverse = mod_pow(p[2], ED25519_P - 2n, ED25519_P);
    let x = fe(p[0] * z_inverse);
    let y = fe(p[1] * z_inverse);

    let bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
        bytes[i] = Number((y >> BigInt(i * 8)) & 0xffn);
    }
    bytes[31] |= Number(x & 1n) << 7;
    return bytes;
}


// The ed25519 base point B: the point whose y is 4/5 and whose x is even
const ED25519_BASE_POINT = point_decompress((() => {
    let y = fe(4n * mod_pow(5n, ED25519_P - 2n, ED25519_P));
    let bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
        bytes[i] = Number((y >> BigInt(i * 8)) & 0xffn);
    }
    return bytes;
})());


// Returns true if signature (64 bytes) is a valid ed25519 signature of message (bytes) by the key whose public key
// (32 bytes, the same bytes as the key's address) is public_key.  Each argument may be an array, Uint8Array, or
// Buffer.
//
// This is the verification of the Solana runtime (VerificationKey::verify_dalek of the solana-ed25519 crate), step by
// step.  The signature is R (its first 32 bytes, a compressed point) and s (its last 32 bytes, a little-endian
// number); it is valid when R is the compressed form of s B - h A, where A is the public key's point, B is the base
// point, and h is the SHA-512 hash of R, the public key, and the message, as a number modulo ED25519_L.  On top of that
// basic check, the Solana runtime (like ed25519-dalek's verify_strict) rejects public keys and R values that are
// points of small order, which would otherwise allow signatures that are valid for more than one message, and s values
// that are not less than ED25519_L, which would otherwise allow more than one signature for one message.
function ed25519_verify(public_key, signature, message)
{
    if ((public_key.length != 32) || (signature.length != 64)) {
        return false;
    }
    let r_bytes = Uint8Array.from(signature.slice(0, 32));

    // The public key must be a point, not of small order
    let a = point_decompress(public_key);
    if ((a == null) || point_is_small_order(a)) {
        return false;
    }

    // R must be a point, not of small order
    let r = point_decompress(r_bytes);
    if ((r == null) || point_is_small_order(r)) {
        return false;
    }

    // s must be less than ED25519_L
    let s = le_bytes_to_bigint(signature.slice(32, 64));
    if (s >= ED25519_L) {
        return false;
    }

    // h is the hash of R, the public key, and the message, each as given
    let h = le_bytes_to_bigint(sha512([ ...r_bytes, ...public_key, ...message ])) % ED25519_L;

    // s B - h A must compress to exactly the bytes of R
    let expected_r = point_compress(point_add(point_multiply(s, ED25519_BASE_POINT),
                                              point_multiply(h, point_negate(a))));

    return expected_r.every((byte, i) => byte == r_bytes[i]);
}


// The most seeds, and the longest seed, that a program derived address may have
const MAX_SEEDS = 16;
const MAX_SEED_LENGTH = 32;


// Returns the program derived address of the seeds (each an array, Uint8Array, or Buffer of bytes) for the program
// at program_address, or null if those seeds give a point on the ed25519 curve (which cannot be a program derived
// address).  This is the Solana runtime's create_program_address.
function create_program_address(seeds, program_address)
{
    if (seeds.length > MAX_SEEDS) {
        throw new Error("Too many seeds");
    }

    // Hash the seeds, then the program's address, then the marker "ProgramDerivedAddress"
    let parts = [ ];
    for (let seed of seeds) {
        if (seed.length > MAX_SEED_LENGTH) {
            throw new Error("Seed is longer than " + MAX_SEED_LENGTH + " bytes");
        }
        parts.push(...seed);
    }
    parts.push(...address_to_bytes(program_address));
    parts.push(...utf8_to_bytes("ProgramDerivedAddress"));

    let hash = sha256(parts);

    return is_on_curve(hash) ? null : base58_encode(hash);
}


// Returns [ address, bump_seed ]: the program derived address of the seeds for the program at program_address, found
// as the Solana runtime's find_program_address does, by appending to the seeds a single byte "bump seed", trying each
// value from 255 down until one gives a valid program derived address.
function find_pda(seeds, program_address)
{
    for (let bump_seed = 255; bump_seed >= 0; bump_seed--) {
        let address = create_program_address(seeds.concat([ [ bump_seed ] ]), program_address);
        if (address != null) {
            return [ address, bump_seed ];
        }
    }

    throw new Error("No program derived address found");
}


// Instructions --------------------------------------------------------------------------------------------------------
//
// Instructions are plain objects in the form used by @solana/kit, so that they can be passed directly to its
// appendTransactionMessageInstruction:
//
// {
//     programAddress : the address of the program, as a base58 string,
//     accounts : an array of { address : base58 string, role : one of the AccountRole values },
//     data : Uint8Array
// }
//
// Projects that use version 1 of @solana/web3.js can convert them with:
//
//     new TransactionInstruction({
//         programId : new PublicKey(instruction.programAddress),
//         keys : instruction.accounts.map((a) => ({ pubkey : new PublicKey(a.address),
//                                                   isSigner : (a.role & 2) != 0,
//                                                   isWritable : (a.role & 1) != 0 })),
//         data : Buffer.from(instruction.data) });


// The role of an account in an instruction, with the same values as AccountRole of @solana/kit: bit 1 means that the
// account signs, and bit 0 that it is writable
const AccountRole = Object.freeze({
    READONLY        : 0,
    WRITABLE        : 1,
    READONLY_SIGNER : 2,
    WRITABLE_SIGNER : 3
});


// Returns the description of an account in an instruction: { address, role }, which is an AccountMeta of
// @solana/kit.  address may be anything that to_address accepts.
function account_meta(address, is_signer, is_writable)
{
    return { address : to_address(address),
             role : (is_signer ? AccountRole.READONLY_SIGNER : AccountRole.READONLY) | (is_writable ? 1 : 0) };
}


// Returns an instruction of this program with the given accounts and data (an array of bytes)
function make_instruction(accounts, data)
{
    return { programAddress : g_self_program_address, accounts : accounts, data : Uint8Array.from(data) };
}


// Addresses -----------------------------------------------------------------------------------------------------------

const g_system_program_address = "11111111111111111111111111111111";

const g_self_program_address = "Shin1cdrR1pmemXZU3yDV3PnQ48SX9UmrtHF4GbKzWG";

const g_metaplex_program_address = "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s";

const g_spl_token_program_address = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const g_spl_associated_token_program_address = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const g_stake_program_address = "Stake11111111111111111111111111111111111111";

const g_config_program_address = "Config1111111111111111111111111111111111111";

const g_validator_info_address = "Va1idator1nfo111111111111111111111111111111";

const g_program_authority_address = find_pda([ [ 2 ] ], g_self_program_address)[0];

const g_program_state_address = find_pda([ [ 1 ] ], g_self_program_address)[0];

// The Shinobi Systems vote account, which is compiled into the program (see GNUmakefile).  It is the only validator
// that the program delegates stake accounts to.  This is the one that the mainnet program is built with.  On other
// clusters, where the Shinobi Systems validator does not run, the program is built with some other validator's vote
// account standing in for it; so each function below that makes an instruction that needs the vote account takes its
// address as an optional last argument, whose default is this one.
const g_shinobi_systems_vote_address = "BLADE1qNA1uNjRgER6DtUFf7FU3c1TWLLdpPeEcKatZ2";

const g_ki_mint_address = find_pda([ [ 3 ] ], g_self_program_address)[0];

const g_ki_metadata_address = get_metaplex_metadata_address(g_ki_mint_address);

const g_bid_marker_mint_address = find_pda([ [ 7 ] ], g_self_program_address)[0];

const g_bid_marker_metadata_address = get_metaplex_metadata_address(g_bid_marker_mint_address);

// The reference stake account, which Initialize creates and delegates to Shinobi Systems, and from which
// MeasureRewardRate measures the reward rate that a delegator to Shinobi Systems earns
const g_reference_stake_address = find_pda([ [ 12 ] ], g_self_program_address)[0];

const g_rent_sysvar_address = "SysvarRent111111111111111111111111111111111";

const g_clock_sysvar_address = "SysvarC1ock11111111111111111111111111111111";

const g_stake_history_sysvar_address = "SysvarStakeHistory1111111111111111111111111";

const g_stake_config_address = "StakeConfig11111111111111111111111111111111";

const g_epoch_rewards_sysvar_address = "SysvarEpochRewards1111111111111111111111111";

// Instruction codes of the program's instructions (see sdk/c/inc/shinobi_immortals/instruction.h)
const INSTRUCTION_INITIALIZE = 0;
const INSTRUCTION_SET_ADMIN = 1;
const INSTRUCTION_CREATE_BLOCK = 2;
const INSTRUCTION_ADD_ENTRIES_TO_BLOCK = 3;
const INSTRUCTION_SET_METADATA_BYTES = 4;
const INSTRUCTION_UNVEIL_ENTRIES = 5;
const INSTRUCTION_ADD_WHITELIST_ENTRIES = 6;
const INSTRUCTION_DELETE_WHITELIST = 7;
const INSTRUCTION_WITHDRAW_EXCESS = 8;
const INSTRUCTION_BUY = 9;
const INSTRUCTION_REFUND = 10;
const INSTRUCTION_BID = 11;
const INSTRUCTION_CLAIM_LOSING = 12;
const INSTRUCTION_BIND = 13;
const INSTRUCTION_RELEASE = 14;
const INSTRUCTION_THAW = 15;
const INSTRUCTION_HARVEST = 16;
const INSTRUCTION_LEVEL_UP = 17;
const INSTRUCTION_SETTLE_WINNING_BID = 18;
const INSTRUCTION_DELEGATE = 19;
const INSTRUCTION_UPDATE_EPOCHS_BOUND = 20;
const INSTRUCTION_MEASURE_REWARD_RATE = 21;
const INSTRUCTION_REAUTHORIZE = 22;

// The account type of the authority account (SI_AccountType_Authority in sdk/c/inc/shinobi_immortals/account_type.h)
const ACCOUNT_TYPE_AUTHORITY = 6;

// The types of account that the admin may withdraw excess lamports from with make_withdraw_excess_instruction().  The
// "code" of each is the value that the program knows the type by (SI_WithdrawExcessAccountType in
// sdk/c/inc/shinobi_immortals/instruction.h).
const WithdrawExcessAccountType = Object.freeze(
{
    // The program state account
    ProgramState  : Object.freeze({ code : 0, name : "ProgramState" }),
    // The authority account.  The purchase prices of veiled entries that have not yet been unveiled or refunded are
    // held there in escrow, and are never withdrawn.
    Authority     : Object.freeze({ code : 1, name : "Authority" }),
    // A block account
    Block         : Object.freeze({ code : 2, name : "Block" }),
    // An entry account
    Entry         : Object.freeze({ code : 3, name : "Entry" }),
    // The whitelist account of a block
    Whitelist     : Object.freeze({ code : 4, name : "Whitelist" })
});


// Address derivation -------------------------------------------------------------------------------------------------


function get_metaplex_metadata_address(mint_address)
{
    return find_pda([ utf8_to_bytes("metadata"),
                      address_to_bytes(g_metaplex_program_address),
                      address_to_bytes(mint_address) ],
                    g_metaplex_program_address)[0];
}


function get_block_address(group_number, block_number)
{
    return find_pda([ [ 10 ],
                      u32_to_le_bytes(group_number),
                      u32_to_le_bytes(block_number) ],
                    g_self_program_address)[0];
}


function get_whitelist_address(block_address)
{
    return find_pda([ [ 9 ],
                      address_to_bytes(block_address) ],
                    g_self_program_address)[0];
}


function get_entry_mint_address(block_address, entry_index)
{
    return find_pda([ [ 4 ],
                      address_to_bytes(block_address),
                      u16_to_le_bytes(entry_index) ],
                    g_self_program_address)[0];
}


function get_entry_address(entry_mint_address)
{
    return find_pda([ [ 11 ],
                      address_to_bytes(entry_mint_address) ],
                    g_self_program_address)[0];
}


// Returns the address of an entry's own token account, which holds the entry's token from when the entry is added to
// its block until the entry is bought or its auction is settled
function get_entry_token_address(entry_mint_address)
{
    return find_pda([ [ 5 ],
                      address_to_bytes(entry_mint_address) ],
                    g_self_program_address)[0];
}


function get_associated_token_address(token_owner_address, token_mint_address)
{
    return find_pda([ address_to_bytes(token_owner_address),
                      address_to_bytes(g_spl_token_program_address),
                      address_to_bytes(token_mint_address) ],
                    g_spl_associated_token_program_address)[0];
}


function get_bid_marker_token_address(entry_mint_address, bidder_address)
{
    return find_pda([ [ 8 ],
                      address_to_bytes(entry_mint_address),
                      address_to_bytes(bidder_address) ],
                    g_self_program_address)[0];
}


function get_bid_address(bid_marker_token_address)
{
    return find_pda([ [ 6 ],
                      address_to_bytes(bid_marker_token_address) ],
                    g_self_program_address)[0];
}


// Returns the address of an entry: its address property if it has one (an Entry from shinobi_immortals.js does), or
// otherwise the address derived from its mint (as for an entry returned by decode_entry)
function entry_address_of(entry)
{
    return (entry.address != null) ? entry.address : get_entry_address(entry.mint_address);
}


// Returns the address of an entry's block: that of its block property if it has one (an Entry from
// shinobi_immortals.js does), or otherwise the address derived from its group and block numbers (as for an entry
// returned by decode_entry)
function block_address_of(entry)
{
    return ((entry.block != null) && (entry.block.address != null)) ?
        entry.block.address : get_block_address(entry.group_number, entry.block_number);
}


// Account data decoding ----------------------------------------------------------------------------------------------


// Decodes the data of the program state account (SI_ProgramState in sdk/c/inc/shinobi_immortals/program_state.h).
// Returns null if the data is not long enough to be a program state; otherwise returns:
//   {
//     admin_address : string, the admin's address,
//     reward_rate : number, the reward rate that LevelUp uses, as a fraction of 2^32 per year (see
//                   compute_reward_rate_bps): set by Initialize, then updated by MeasureRewardRate,
//     reward_rate_window : BigInt, the level credit window in which reward_rate was last set,
//     snapshot_stake : BigInt, the delegated stake of the reference stake account snapshot that the next measurement
//                      is made from; 0 if there is no snapshot,
//     snapshot_epoch : BigInt, the epoch of that snapshot,
//     snapshot_epoch_start_timestamp : BigInt, the start time of that epoch
//   }
function decode_program_state(data)
{
    if ((data == null) || (data.length < 72)) {
        return null;
    }

    return {
        admin_address : buffer_address(data, 4),
        reward_rate : buffer_le_u32(data, 36),
        reward_rate_window : buffer_le_u64(data, 40),
        snapshot_stake : buffer_le_u64(data, 48),
        snapshot_epoch : buffer_le_u64(data, 56),
        snapshot_epoch_start_timestamp : buffer_le_s64(data, 64)
    };
}


// Decodes the data of the authority account (SI_Authority in sdk/c/inc/shinobi_immortals/authority.h): a 4 byte data
// type, 4 bytes of padding, and the 8 byte escrow total.  Returns null if the data is not that of an authority account;
// otherwise returns { veiled_escrow_lamports : BigInt, the total purchase price of all veiled entries that have been
// bought and not yet unveiled or refunded }.
function decode_authority(data)
{
    if ((data == null) || (data.length != 16) || (buffer_le_u32(data, 0) != ACCOUNT_TYPE_AUTHORITY)) {
        return null;
    }

    return { veiled_escrow_lamports : buffer_le_u64(data, 8) };
}


// Decodes the data of a block account (SI_Block in sdk/c/inc/shinobi_immortals/block.h), returning an object holding
// its fields
function decode_block(data)
{
    let block = { };

    // The configuration (BlockConfiguration) starts at offset 8; its fields are ordered so that it has no padding
    block.group_number = buffer_le_u32(data, 8);
    block.block_number = buffer_le_u32(data, 12);
    block.veiled_start_price_lamports = buffer_le_u64(data, 16);
    block.minimum_price_lamports = buffer_le_u64(data, 24);
    block.non_auction_start_price_lamports = buffer_le_u64(data, 32);
    block.veiled_phase_duration = buffer_le_u32(data, 40);
    block.unveil_period_duration = buffer_le_u32(data, 44);
    // Nonzero if the block's unveiled entries are auctioned, for this many seconds; 0 if there is no auction
    block.auction_duration = buffer_le_u32(data, 48);
    // If there is no auction, the seconds over which an unveiled entry's price decays to minimum_price_lamports
    block.final_sale_duration = buffer_le_u32(data, 52);
    block.whitelist_duration = buffer_le_u32(data, 56);
    block.total_entry_count = buffer_le_u16(data, 60);
    block.total_veiled_count = buffer_le_u16(data, 62);
    block.added_entries_count = buffer_le_u16(data, 64);
    // The time at which the block was completed (0 until then), which is also the beginning of the life span of each of
    // its entries, over which their Ki harvests are reduced
    block.block_start_timestamp = Number(buffer_le_s64(data, 72));
    block.veiled_sold_count = buffer_le_u16(data, 80);
    block.veiled_phase_end_timestamp = Number(buffer_le_s64(data, 88));

    return block;
}


// Decodes the data of an entry account (SI_Entry in sdk/c/inc/shinobi_immortals/entry.h), returning an object holding
// its fields. The object can be passed to the instruction building functions below as the entry.
function decode_entry(data)
{
    let entry = { };

    entry.group_number = buffer_le_u32(data, 36);
    entry.block_number = buffer_le_u32(data, 40);
    entry.entry_index = buffer_le_u16(data, 44);
    entry.mint_address = buffer_address(data, 46);
    entry.token_address = buffer_address(data, 78);
    entry.metaplex_metadata_address = buffer_address(data, 110);
    entry.minimum_price_lamports = buffer_le_u64(data, 144);
    entry.has_auction = data[152];
    entry.duration = buffer_le_u32(data, 156);
    entry.non_auction_start_price_lamports = buffer_le_u64(data, 160);
    entry.unveil_sha256 = buffer_sha256(data, 168);
    entry.unveil_timestamp = Number(buffer_le_s64(data, 200));
    entry.purchase_price_lamports = buffer_le_u64(data, 208);
    entry.refund_awarded = data[216];
    // Nonzero once the entry's metadata has been reauthorized to another program; the entry is then retired
    entry.reauthorized = data[217];
    entry.auction_highest_bid_lamports = buffer_le_u64(data, 224);
    entry.auction_winning_bid_address = buffer_address(data, 232);
    entry.owned_stake_account = buffer_address(data, 264);
    entry.owned_last_ki_harvest_stake_account_lamports = buffer_le_u64(data, 296);
    entry.level = data[304];
    entry.most_recent_ki_applied_window = buffer_le_u64(data, 3224);
    entry.ki_applied_this_window = buffer_le_u64(data, 3232);
    entry.total_level_credits = buffer_le_u64(data, 3240);
    // The number of whole epochs that the entry has been bound with stake active at Shinobi Systems, as last
    // counted by the program, and the epoch up to which it has been counted (see sdk/c/inc/shinobi_immortals/entry.h)
    entry.epochs_bound = buffer_le_u64(data, 3248);
    entry.epochs_bound_counted_to_epoch = buffer_le_u64(data, 3256);

    entry.metadata_random = [ buffer_le_u32(data, 308),
                             buffer_le_u32(data, 312),
                             buffer_le_u32(data, 316),
                             buffer_le_u32(data, 320),
                             buffer_le_u32(data, 324),
                             buffer_le_u32(data, 328),
                             buffer_le_u32(data, 332),
                             buffer_le_u32(data, 336),
                             buffer_le_u32(data, 340),
                             buffer_le_u32(data, 344),
                             buffer_le_u32(data, 348),
                             buffer_le_u32(data, 352),
                             buffer_le_u32(data, 356),
                             buffer_le_u32(data, 360),
                             buffer_le_u32(data, 364),
                             buffer_le_u32(data, 368) ];
    entry.level_metadata = [ ];

    for (let i = 0; i < 9; i += 1) {
        entry.level_metadata[i] = {
            // form is a uint32_t in LevelMetadata (sdk/c/inc/shinobi_immortals/entry.h)
            form : buffer_le_u32(data, 372 + (i * 316)),
            skill : data[376 + (i * 316)],
            ki_factor : buffer_le_u32(data, 380 + (i * 316)),
            name : buffer_string(data, 384 + (i * 316), 32),
            title : buffer_string(data, 416 + (i * 316), 40),
            uri : buffer_string(data, 456 + (i * 316), 200),
            uri_contents_sha256 : buffer_sha256(data, 656 + (i * 316))
        };
    }

    // The fraction, of UINT32_MAX, by which Ki harvests are reduced for each day of the entry's life span.  (The
    // expected annual stake reward rate, which calibrates the level credits curve, is the block's: see decode_block.)
    entry.metadata_ki_harvest_reduction_per_day = buffer_le_u32(data, 3216);

    return entry;
}


// The summary of all entries -----------------------------------------------------------------------------------------
//
// The summary holds, for every complete block, the block's fields, and for each of its entries the fields that a page
// needs to show the entry in a list or grid: its state, prices, level, stake, and its current level's name, title,
// form, and off-chain JSON SHA-256.  It is what the Shinobi Immortals web sites draw lists and grids from, so that
// they need not read every entry account.  Its format is not the program's: it is defined by the Shinobi Immortals
// clients' design (shinobi-immortals-clients, www/design.txt section 15, "Summaries"), and the publisher there writes
// the same bytes from Rust (admin/publisher/src/format.rs).  A change to it must be made to both.
//
// A summary is full, holding every block and entry, or incremental, holding only the records that differ from those
// of a full summary (its "full slot" names that full summary).  Every number is little-endian:
//
//   Header, 40 bytes:  "SISM", u16 format version (1), u8 kind (1 full, 2 incremental), u8 0, u64 slot,
//                      i64 unix timestamp, u64 full slot (0 in a full summary), u32 block count, 4 bytes of 0
//   Block, 80 bytes:   u32 group_number, u32 block_number, u16 total_entry_count, u16 total_veiled_count,
//                      u16 added_entries_count, u16 veiled_sold_count, i64 block_start_timestamp,
//                      i64 veiled_phase_end_timestamp, u32 veiled_phase_duration, u32 unveil_period_duration,
//                      u32 auction_duration, u32 final_sale_duration, u64 veiled_start_price_lamports,
//                      u64 minimum_price_lamports, u64 non_auction_start_price_lamports, u16 count of the entry
//                      records that follow, 6 bytes of 0
//   Entry, 168 bytes and the name and title:
//                      u16 entry_index, u8 level, u8 has_auction, u8 refund_awarded, u8 reauthorized, 2 bytes of 0,
//                      u32 form, u32 duration, i64 unveil_timestamp, u64 purchase_price_lamports,
//                      u64 minimum_price_lamports, u64 non_auction_start_price_lamports,
//                      u64 auction_highest_bid_lamports, u64 total_level_credits, u64 stake_lamports (the delegated
//                      stake of its stake account), 32 bytes unveil_sha256, 32 bytes owned_stake_account,
//                      32 bytes uri_contents_sha256, u8 name length, the name's UTF-8 bytes, u8 title length, the
//                      title's UTF-8 bytes
//
// For an entry that is not yet unveiled, form, uri_contents_sha256, name, and title are all 0 or empty: its metadata
// is not final until it is unveiled, and is not to be shown.

const SUMMARY_MAGIC = "SISM";
const SUMMARY_FORMAT_VERSION = 1;
const SUMMARY_KIND_FULL = 1;
const SUMMARY_KIND_INCREMENTAL = 2;
const SUMMARY_HEADER_SIZE = 40;
const SUMMARY_BLOCK_SIZE = 80;
const SUMMARY_ENTRY_FIXED_SIZE = 168;

// The unveil_sha256 of an unveiled entry
const UNVEILED_SHA256 = "0000000000000000000000000000000000000000000000000000000000000000";


// Builds bytes little-endian, growing as needed
class SummaryWriter
{
    constructor()
    {
        this.bytes = new Uint8Array(4096);
        this.view = new DataView(this.bytes.buffer);
        this.length = 0;
    }

    reserve(count)
    {
        if ((this.length + count) <= this.bytes.length) {
            return;
        }
        let bigger = new Uint8Array(Math.max(this.bytes.length * 2, this.length + count));
        bigger.set(this.bytes.subarray(0, this.length));
        this.bytes = bigger;
        this.view = new DataView(bigger.buffer);
    }

    u8(value)
    {
        this.reserve(1);
        this.view.setUint8(this.length, Number(value));
        this.length += 1;
    }

    u16(value)
    {
        this.reserve(2);
        this.view.setUint16(this.length, Number(value), true);
        this.length += 2;
    }

    u32(value)
    {
        this.reserve(4);
        this.view.setUint32(this.length, Number(value), true);
        this.length += 4;
    }

    u64(value)
    {
        this.reserve(8);
        this.view.setBigUint64(this.length, BigInt(value), true);
        this.length += 8;
    }

    i64(value)
    {
        this.reserve(8);
        this.view.setBigInt64(this.length, BigInt(value), true);
        this.length += 8;
    }

    raw(bytes)
    {
        this.reserve(bytes.length);
        this.bytes.set(bytes, this.length);
        this.length += bytes.length;
    }

    zeros(count)
    {
        this.reserve(count);
        this.length += count;
    }

    // At most 255 bytes, preceded by their count
    short_bytes(bytes)
    {
        bytes = bytes.subarray(0, Math.min(bytes.length, 255));
        this.u8(bytes.length);
        this.raw(bytes);
    }

    result()
    {
        return this.bytes.slice(0, this.length);
    }
}


// Reads bytes little-endian, throwing if they run out
class SummaryReader
{
    constructor(bytes)
    {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.offset = 0;
    }

    take(count)
    {
        if ((this.offset + count) > this.bytes.length) {
            throw new Error("Summary ends early");
        }
        let start = this.offset;
        this.offset += count;
        return start;
    }

    u8()
    {
        return this.view.getUint8(this.take(1));
    }

    u16()
    {
        return this.view.getUint16(this.take(2), true);
    }

    u32()
    {
        return this.view.getUint32(this.take(4), true);
    }

    u64()
    {
        return this.view.getBigUint64(this.take(8), true);
    }

    i64()
    {
        return this.view.getBigInt64(this.take(8), true);
    }

    raw(count)
    {
        let start = this.take(count);
        return this.bytes.subarray(start, start + count);
    }

    short_bytes()
    {
        return this.raw(this.u8());
    }
}


// The UTF-8 bytes of a name or title as decode_entry gives it (decode_entry adds a NUL to a string that fills its
// whole field, which is not part of it)
function summary_string_bytes(str)
{
    return utf8_to_bytes(((str == null) ? "" : str).replace(/\0+$/, ""));
}


// The encoded record of a block (as decode_block gives it), with entry_count as its count of entry records
function encode_summary_block(block, entry_count)
{
    let w = new SummaryWriter();
    w.u32(block.group_number);
    w.u32(block.block_number);
    w.u16(block.total_entry_count);
    w.u16(block.total_veiled_count);
    w.u16(block.added_entries_count);
    w.u16(block.veiled_sold_count);
    w.i64(block.block_start_timestamp);
    w.i64(block.veiled_phase_end_timestamp);
    w.u32(block.veiled_phase_duration);
    w.u32(block.unveil_period_duration);
    w.u32(block.auction_duration);
    w.u32(block.final_sale_duration);
    w.u64(block.veiled_start_price_lamports);
    w.u64(block.minimum_price_lamports);
    w.u64(block.non_auction_start_price_lamports);
    w.u16(entry_count);
    w.zeros(6);
    return w.result();
}


// The encoded record of an entry (as decode_entry gives it), whose stake account has stake_lamports delegated
function encode_summary_entry(entry, stake_lamports)
{
    let unveiled = (entry.unveil_sha256 == UNVEILED_SHA256);
    let level = unveiled ? entry.level_metadata[entry.level] : null;

    let w = new SummaryWriter();
    w.u16(entry.entry_index);
    w.u8(entry.level);
    w.u8(entry.has_auction);
    w.u8(entry.refund_awarded);
    w.u8(entry.reauthorized);
    w.zeros(2);
    w.u32((level == null) ? 0 : level.form);
    w.u32(entry.duration);
    w.i64(entry.unveil_timestamp);
    w.u64(entry.purchase_price_lamports);
    w.u64(entry.minimum_price_lamports);
    w.u64(entry.non_auction_start_price_lamports);
    w.u64(entry.auction_highest_bid_lamports);
    w.u64(entry.total_level_credits);
    w.u64((stake_lamports == null) ? 0n : stake_lamports);
    w.raw(sha256_to_bytes(entry.unveil_sha256));
    w.raw(address_to_bytes(entry.owned_stake_account));
    w.raw((level == null) ? new Uint8Array(32) : sha256_to_bytes(level.uri_contents_sha256));
    w.short_bytes((level == null) ? new Uint8Array(0) : summary_string_bytes(level.name));
    w.short_bytes((level == null) ? new Uint8Array(0) : summary_string_bytes(level.title));
    return w.result();
}


function encode_summary_header(writer, kind, slot, unix_timestamp, full_slot, block_count)
{
    writer.raw(utf8_to_bytes(SUMMARY_MAGIC));
    writer.u16(SUMMARY_FORMAT_VERSION);
    writer.u8(kind);
    writer.u8(0);
    writer.u64(slot);
    writer.i64(unix_timestamp);
    writer.u64(full_slot);
    writer.u32(block_count);
    writer.zeros(4);
}


// The encoded records of blocks (see make_summary), as [ { key, block_record, entry_records : [ { key, record } ] } ],
// keyed "group-block" and "group-block-entry"
function summary_records(blocks)
{
    return blocks.map((b) => {
        let block_key = b.block.group_number + "-" + b.block.block_number;
        return {
            key : block_key,
            block : b.block,
            block_record : encode_summary_block(b.block, 0),
            entry_records : b.entries.map((e) => ({ key : block_key + "-" + e.entry.entry_index,
                                                    record : encode_summary_entry(e.entry, e.stake_lamports) }))
        };
    });
}


function bytes_equal_summary(a, b)
{
    if ((a == null) || (b == null) || (a.length != b.length)) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] != b[i]) {
            return false;
        }
    }
    return true;
}


// Returns the bytes of a full summary of blocks, an array of complete blocks in the order of block discovery, each
// { block, entries }: block as decode_block gives it (or a Block of shinobi_immortals.js), and entries all of its
// entries in entry order, each { entry, stake_lamports }, entry as decode_entry gives it (or an Entry), and
// stake_lamports (a BigInt) the delegated stake of its stake account, or 0 if it has none.  slot and unix_timestamp
// are those of the reading that the summary is made from; they may be 0 if not known.
function make_summary(blocks, slot, unix_timestamp)
{
    let w = new SummaryWriter();
    encode_summary_header(w, SUMMARY_KIND_FULL, slot ?? 0, unix_timestamp ?? 0, 0, blocks.length);
    for (let b of blocks) {
        w.raw(encode_summary_block(b.block, b.entries.length));
        for (let e of b.entries) {
            w.raw(encode_summary_entry(e.entry, e.stake_lamports));
        }
    }
    return w.result();
}


// Returns the bytes of an incremental summary of blocks (as make_summary takes them) against the full summary
// full_bytes, or null if no record differs from the full summary's.  The incremental holds every record that differs
// from the full summary's, and also every record that is in previous_incremental_bytes (the incremental published last
// against the same full summary, if any): once a record has differed from the full summary, it stays in every later
// incremental, even if it changes back, so that a reader holding the changed record from the earlier incremental is
// given the newer one.  A block's record is in the incremental if it differs or any of its entries' does.  Throws if
// blocks holds a block that the full summary does not (a new block needs a new full summary), or if
// previous_incremental_bytes is not an incremental of full_bytes.
function make_summary_incremental(full_bytes, previous_incremental_bytes, blocks, slot, unix_timestamp)
{
    let full = read_summary(full_bytes);
    if (full.kind != SUMMARY_KIND_FULL) {
        throw new Error("Not a full summary");
    }

    // The keys of the records that must be in the incremental whatever they hold now
    let sticky = new Set();
    if (previous_incremental_bytes != null) {
        let previous = read_summary(previous_incremental_bytes);
        if ((previous.kind != SUMMARY_KIND_INCREMENTAL) || (previous.full_slot != full.slot)) {
            throw new Error("The previous incremental is not one of the full summary");
        }
        for (let section of previous.sections) {
            sticky.add(section.key);
            for (let e of section.entry_records) {
                sticky.add(e.key);
            }
        }
    }

    let full_records = new Map();
    for (let section of full.sections) {
        full_records.set(section.key, section.block_record);
        for (let e of section.entry_records) {
            full_records.set(e.key, e.record);
        }
    }

    let w = new SummaryWriter();
    let block_count = 0;
    let body = new SummaryWriter();

    for (let section of summary_records(blocks)) {
        if (!full_records.has(section.key)) {
            throw new Error("Block " + section.key + " is not in the full summary");
        }
        let changed_entries = section.entry_records.filter((e) => sticky.has(e.key) ||
                                                                  !bytes_equal_summary(full_records.get(e.key),
                                                                                       e.record));
        let block_changed = sticky.has(section.key) || !bytes_equal_summary(full_records.get(section.key),
                                                                            section.block_record);
        if (!block_changed && (changed_entries.length == 0)) {
            continue;
        }
        block_count += 1;
        body.raw(encode_summary_block(section.block, changed_entries.length));
        for (let e of changed_entries) {
            body.raw(e.record);
        }
    }

    if (block_count == 0) {
        return null;
    }

    encode_summary_header(w, SUMMARY_KIND_INCREMENTAL, slot ?? 0, unix_timestamp ?? 0, full.slot, block_count);
    w.raw(body.result());
    return w.result();
}


// Reads a summary into its header fields and its records, both encoded (as summary_records gives them) and decoded
function read_summary(bytes)
{
    if (!(bytes instanceof Uint8Array)) {
        bytes = new Uint8Array(bytes);
    }
    let r = new SummaryReader(bytes);
    if (new TextDecoder().decode(r.raw(4)) != SUMMARY_MAGIC) {
        throw new Error("Not a summary");
    }
    let version = r.u16();
    if (version != SUMMARY_FORMAT_VERSION) {
        throw new Error("Unsupported summary format version " + version);
    }
    let kind = r.u8();
    if ((kind != SUMMARY_KIND_FULL) && (kind != SUMMARY_KIND_INCREMENTAL)) {
        throw new Error("Unknown summary kind " + kind);
    }
    r.u8();
    let summary = { kind : kind,
                    slot : Number(r.u64()),
                    unix_timestamp : Number(r.i64()),
                    full_slot : Number(r.u64()),
                    sections : [ ] };
    let block_count = r.u32();
    r.take(4);

    for (let i = 0; i < block_count; i++) {
        let start = r.offset;
        let block = {
            group_number : r.u32(),
            block_number : r.u32(),
            total_entry_count : r.u16(),
            total_veiled_count : r.u16(),
            added_entries_count : r.u16(),
            veiled_sold_count : r.u16(),
            block_start_timestamp : Number(r.i64()),
            veiled_phase_end_timestamp : Number(r.i64()),
            veiled_phase_duration : r.u32(),
            unveil_period_duration : r.u32(),
            auction_duration : r.u32(),
            final_sale_duration : r.u32(),
            veiled_start_price_lamports : r.u64(),
            minimum_price_lamports : r.u64(),
            non_auction_start_price_lamports : r.u64()
        };
        let entry_count = r.u16();
        r.take(6);
        // The block's record as it would be encoded with an entry count of 0, for comparison with others
        // (Uint8Array's slice copies; Node's Buffer, which bytes may be, has a slice that does not)
        let block_record = Uint8Array.prototype.slice.call(bytes, start, start + SUMMARY_BLOCK_SIZE);
        block_record.fill(0, 72, 74);

        let key = block.group_number + "-" + block.block_number;
        let section = { key : key, block : block, block_record : block_record, entry_records : [ ], entries : [ ] };

        for (let j = 0; j < entry_count; j++) {
            let entry_start = r.offset;
            let entry = { group_number : block.group_number, block_number : block.block_number };
            entry.entry_index = r.u16();
            entry.level = r.u8();
            entry.has_auction = r.u8();
            entry.refund_awarded = r.u8();
            entry.reauthorized = r.u8();
            r.take(2);
            let form = r.u32();
            entry.duration = r.u32();
            entry.unveil_timestamp = Number(r.i64());
            entry.purchase_price_lamports = r.u64();
            entry.minimum_price_lamports = r.u64();
            entry.non_auction_start_price_lamports = r.u64();
            entry.auction_highest_bid_lamports = r.u64();
            entry.total_level_credits = r.u64();
            entry.stake_lamports = r.u64();
            entry.unveil_sha256 = bytes_to_hex(r.raw(32));
            entry.owned_stake_account = base58_encode(r.raw(32));
            let uri_contents_sha256 = bytes_to_hex(r.raw(32));
            let name = new TextDecoder("utf-8").decode(r.short_bytes());
            let title = new TextDecoder("utf-8").decode(r.short_bytes());

            // The current level's metadata, as decode_entry gives it: level_metadata[level] (and for convenience
            // also name, title, form, and uri_contents_sha256 on the entry itself).  The summary holds no other
            // level's, and no uri (the JSON is found from its SHA-256), so the other levels are null, as is the
            // current one for an entry that is not yet unveiled.
            entry.name = name;
            entry.title = title;
            entry.form = form;
            entry.uri_contents_sha256 = uri_contents_sha256;
            entry.level_metadata = new Array(9).fill(null);
            if (entry.unveil_sha256 == UNVEILED_SHA256) {
                entry.level_metadata[entry.level] = { form : form, name : name, title : title,
                                                      uri_contents_sha256 : uri_contents_sha256 };
            }
            // Marks an entry that came from a summary, which lacks most of the account's fields
            entry.from_summary = true;

            section.entries.push(entry);
            section.entry_records.push({ key : key + "-" + entry.entry_index,
                                         record : bytes.subarray(entry_start, r.offset) });
        }
        summary.sections.push(section);
    }

    if (r.offset != bytes.length) {
        throw new Error("Summary data continues after its last block");
    }

    return summary;
}


// Decodes a full summary, and optionally an incremental of it, returning their records combined (the incremental's
// replacing the full summary's):
//   {
//     slot, unix_timestamp : Numbers, those of the incremental if given, else of the full summary,
//     full_slot : Number, the slot of the full summary,
//     blocks : [ { block, entries }, ... ], in the full summary's order (the form that make_summary takes, except
//              that each entry is itself, not { entry, stake_lamports }): block with the fields that decode_block
//              gives (except whitelist_duration), and entries in entry order, each with the fields of decode_entry
//              that the summary holds, and stake_lamports (a BigInt, the delegated stake of its stake account); see
//              read_summary for its level metadata.  Block and Entry of shinobi_immortals.js can be made from them.
//   }
// Throws if the incremental is not one of the full summary, or names a block that the full summary does not hold.
function decode_summary(full_bytes, incremental_bytes)
{
    let full = read_summary(full_bytes);
    if (full.kind != SUMMARY_KIND_FULL) {
        throw new Error("Not a full summary");
    }

    let result = { slot : full.slot, unix_timestamp : full.unix_timestamp, full_slot : full.slot, blocks : [ ] };
    let by_key = new Map();
    for (let section of full.sections) {
        let block = { block : section.block, entries : section.entries };
        result.blocks.push(block);
        by_key.set(section.key, block);
    }

    if (incremental_bytes != null) {
        let incremental = read_summary(incremental_bytes);
        if ((incremental.kind != SUMMARY_KIND_INCREMENTAL) || (incremental.full_slot != full.slot)) {
            throw new Error("Not an incremental of the full summary");
        }
        for (let section of incremental.sections) {
            let block = by_key.get(section.key);
            if (block == null) {
                throw new Error("The incremental names block " + section.key + ", which the full summary does not");
            }
            block.block = section.block;
            for (let entry of section.entries) {
                let index = block.entries.findIndex((e) => e.entry_index == entry.entry_index);
                if (index < 0) {
                    block.entries.push(entry);
                    block.entries.sort((a, b) => a.entry_index - b.entry_index);
                }
                else {
                    block.entries[index] = entry;
                }
            }
        }
        result.slot = incremental.slot;
        result.unix_timestamp = incremental.unix_timestamp;
    }

    return result;
}


// Calculations -----------------------------------------------------------------------------------------------------

// The unit in which Ki harvest reductions and retentions are expressed: each is a fraction of UINT32_MAX, so this
// value is one (all of a harvest).  SI_KI_HARVEST_RETENTION_ONE in sdk/c/inc/shinobi_immortals/calc.h.
const KI_HARVEST_RETENTION_ONE = 4294967295n;


// Mirrors SI_compute_ki_harvest in sdk/c/src/calc.c: returns as a BigInt the whole Ki earned by
// effective_earnings_lamports of effective stake earnings at ki_factor Ki per SOL, rounded down.  The program computes
// it in two parts to avoid overflow; with BigInts that is unnecessary, but it is done the same way so that the
// correspondence is plain.
function compute_ki_harvest(effective_earnings_lamports, ki_factor)
{
    let earnings = BigInt(effective_earnings_lamports);
    let factor = BigInt(ki_factor);
    let whole_sol = earnings / 1000000000n;
    let remaining_lamports = earnings % 1000000000n;
    return (whole_sol * factor) + ((remaining_lamports * factor) / 1000000000n);
}


// Mirrors SI_compute_retained_ki_harvest in sdk/c/src/calc.c: returns as a BigInt the whole Ki earned
// by effective_earnings_lamports of effective stake earnings at ki_factor Ki per SOL, after reduction to retention (a
// fraction of UINT32_MAX, as returned by compute_ki_harvest_retention).  The reduction is applied to the earnings
// before they are converted to Ki, rounding down (as the program's multiply_fraction does), so that only the final
// result is rounded to whole Ki.
function compute_retained_ki_harvest(effective_earnings_lamports, ki_factor, retention)
{
    retention = BigInt(retention);
    if (retention > KI_HARVEST_RETENTION_ONE) {
        retention = KI_HARVEST_RETENTION_ONE;
    }

    let retained_earnings_lamports = (BigInt(effective_earnings_lamports) * retention) / KI_HARVEST_RETENTION_ONE;

    return compute_ki_harvest(retained_earnings_lamports, ki_factor);
}


// Mirrors SI_compute_ki_harvest_retention in sdk/c/src/calc.c: returns as a BigInt the fraction, of
// UINT32_MAX, of a Ki harvest that is retained by an entry whose life span is lifespan_days whole days (a BigInt)
// and whose harvests are reduced by reduction_per_day (a fraction of UINT32_MAX) per day.  It is computed by
// repeated squaring, rounding down each product to a whole fraction of UINT32_MAX exactly as the program does, so
// that the result is identical.
function compute_ki_harvest_retention(reduction_per_day, lifespan_days)
{
    const ONE = KI_HARVEST_RETENTION_ONE;
    let base = ONE - BigInt(reduction_per_day);
    let result = ONE;
    lifespan_days = BigInt(lifespan_days);
    while (lifespan_days > 0n) {
        if (lifespan_days & 1n) {
            result = (result * base) / ONE;
        }
        if (result == 0n) {
            break;
        }
        base = (base * base) / ONE;
        lifespan_days >>= 1n;
    }
    return result;
}


// Mirrors SI_compute_effective_stake_earnings in sdk/c/src/calc.c, in BigInt lamports.  With
// K = EFFECTIVE_STAKE_CEILING_SOL (230 SOL) and x the stake, earnings are scaled by K / (K + x), rounding down.  The
// program limits x so that K + x fits in a u64; this does the same, so that the result is identical for every stake.
function compute_effective_stake_earnings(earnings_lamports, stake_lamports)
{
    const U64_MAX = 18446744073709551615n;
    // EFFECTIVE_STAKE_CEILING_SOL, in lamports
    const CEILING_LAMPORTS = 230n * 1000000000n;

    if (stake_lamports > (U64_MAX - CEILING_LAMPORTS)) {
        stake_lamports = U64_MAX - CEILING_LAMPORTS;
    }

    return (earnings_lamports * CEILING_LAMPORTS) / (CEILING_LAMPORTS + stake_lamports);
}


// Mirrors SI_compute_price in sdk/c/src/calc.c, in BigInt lamports.  With T = total_seconds,
// t = seconds_elapsed and k = PRICE_CURVE_STEEPNESS (1069), before the end of the sale the price is
//   end_price + floor(floor((start_price - end_price) * T / (kt + T)) * k(T - t) / ((k + 1)T)),
// which is the curve 1/(kx + 1) - 1/(k + 1), x = t/T, scaled between the start and end prices: it falls to 1/10
// of the way from end_price to start_price after 1/120 of the sale (2 hours of a 10 day sale), then keeps falling
// more and more slowly to end_price at the end.  BigInt division of non-negative values rounds down, as the
// program's does.
function compute_price(total_seconds, start_price, end_price, seconds_elapsed)
{
    const PRICE_CURVE_STEEPNESS = 1069n;

    if (seconds_elapsed >= total_seconds) {
        return end_price;
    }

    let added = ((start_price - end_price) * total_seconds) /
        ((PRICE_CURVE_STEEPNESS * seconds_elapsed) + total_seconds);

    added = (added * PRICE_CURVE_STEEPNESS * (total_seconds - seconds_elapsed)) /
        ((PRICE_CURVE_STEEPNESS + 1n) * total_seconds);

    return end_price + added;
}


// Mirrors SI_compute_minimum_bid in sdk/c/src/calc.c: the first bid must be at least the initial
// minimum; every later bid must exceed the current highest bid by at least MINIMUM_BID_INCREMENT_BPS of it,
// rounded up and at least 1 lamport, saturating at the largest u64 value.  Returns 0 if no bid is possible.
function compute_minimum_bid(initial_minimum_bid, current_max_bid)
{
    const U64_MAX = 18446744073709551615n;
    // MINIMUM_BID_INCREMENT_BPS: 500 basis points, which is 5%
    const MINIMUM_BID_INCREMENT_BPS = 500n;

    if (current_max_bid == U64_MAX) {
        return 0n;
    }

    if (current_max_bid < initial_minimum_bid) {
        return initial_minimum_bid;
    }

    let increment = ((current_max_bid * MINIMUM_BID_INCREMENT_BPS) + 9999n) / 10000n;
    if (increment == 0n) {
        increment = 1n;
    }

    let result = current_max_bid + increment;

    return (result > U64_MAX) ? U64_MAX : result;
}


// Reward rates are annual rates held as a fraction of 2^32 (see compute_updated_reward_rate in
// sdk/c/src/calc.c), kept between these bounds (100 and 2000 basis points)
const REWARD_RATE_ONE = 4294967296n;
const REWARD_RATE_MIN = (100n * REWARD_RATE_ONE) / 10000n;
const REWARD_RATE_MAX = (2000n * REWARD_RATE_ONE) / 10000n;


// Mirrors SI_compute_measured_reward_rate in sdk/c/src/calc.c: the annual reward rate, as a fraction
// of 2^32, of a stake account whose delegated stake grew from snapshot_stake to current_stake in seconds.  Returns a
// BigInt.
function compute_measured_reward_rate(snapshot_stake, current_stake, seconds)
{
    snapshot_stake = BigInt(snapshot_stake);
    current_stake = BigInt(current_stake);
    seconds = BigInt(seconds);

    if ((snapshot_stake == 0n) || (seconds == 0n) || (current_stake < snapshot_stake)) {
        return 0n;
    }

    let growth = current_stake - snapshot_stake;
    if (growth > snapshot_stake) {
        return (1n << 64n) - 1n;
    }

    return (((REWARD_RATE_ONE * 31536000n) * growth) / snapshot_stake) / seconds;
}


// Mirrors SI_compute_updated_reward_rate in sdk/c/src/calc.c: the new reward rate given the previous
// one and a new measurement: the measurement limited to within 5% of the previous rate, smoothed (3 parts previous to 1
// part measurement), and kept within REWARD_RATE_MIN and REWARD_RATE_MAX.  Returns a BigInt.
function compute_updated_reward_rate(previous_rate, measured_rate)
{
    previous_rate = BigInt(previous_rate);
    measured_rate = BigInt(measured_rate);

    let lowest = (previous_rate * 95n) / 100n;
    let highest = (previous_rate * 105n) / 100n;
    let limited = (measured_rate < lowest) ? lowest : ((measured_rate > highest) ? highest : measured_rate);
    let rate = ((previous_rate * 3n) + limited) / 4n;

    return (rate < REWARD_RATE_MIN) ? REWARD_RATE_MIN : ((rate > REWARD_RATE_MAX) ? REWARD_RATE_MAX : rate);
}


// Mirrors SI_compute_reward_rate_bps in sdk/c/src/calc.c: a reward rate (a fraction of 2^32) in basis
// points, rounded to the nearest basis point.  Returns a number.
function compute_reward_rate_bps(reward_rate)
{
    return Number(((BigInt(reward_rate) * 10000n) + (REWARD_RATE_ONE / 2n)) / REWARD_RATE_ONE);
}


// Returns the annual reward rate, in basis points, that LevelUp uses to calibrate the level credit curve of every
// entry: the program state's reward rate (program_state, as decoded by decode_program_state; set by Initialize and then
// updated by MeasureRewardRate), rounded to the nearest basis point
function level_up_reward_bps(program_state)
{
    return compute_reward_rate_bps(program_state.reward_rate);
}


// Level credits -------------------------------------------------------------------------------------------------------
//
// Ki applied to an entry earns it level credits, on a curve that flattens as more Ki is applied to the entry within one
// level credit window, and that starts afresh in the next window.  See sdk/c/inc/shinobi_immortals/calc.h, which
// documents all of this in full.  Credits are BigInts in tenths of a credit, as the program holds them (the
// total_level_credits of an entry, for example), and Ki is whole Ki.

// These are the constants of sdk/c/inc/shinobi_immortals/calc.h with SI_ before their names.  The length of a window:
const LEVEL_CREDIT_WINDOW_SECONDS = 5n * 24n * 60n * 60n;
// Windows in a 365 day year
const LEVEL_CREDIT_WINDOWS_PER_YEAR = (365n * 24n * 60n * 60n) / LEVEL_CREDIT_WINDOW_SECONDS;
// Sets the pace of levelling
const LEVEL_CREDIT_SCALE = 47n;
// The credits, in whole credits, needed to reach level index 1 (displayed level 2)
const LEVEL_1_CREDITS = 1024n;

// The highest level index (displayed level 9)
const MAX_LEVEL = 8;


// Mirrors SI_compute_level_credit_window in sdk/c/src/calc.c: returns as a BigInt the level credit window of a
// contribution made at unix_timestamp, which is never before most_recent_window, the one last recorded for the entry
function compute_level_credit_window(unix_timestamp, most_recent_window, window_seconds)
{
    let window = BigInt(unix_timestamp) / BigInt(window_seconds);
    most_recent_window = BigInt(most_recent_window);

    return (window < most_recent_window) ? most_recent_window : window;
}


// Mirrors SI_compute_level_requirement in sdk/c/src/calc.c: returns the total credits, in tenths of a credit, needed to
// reach a level index (upgrades, from 0 to 8).  The program's level_1_credits is always LEVEL_1_CREDITS.
function compute_level_requirement(level_1_credits, upgrades)
{
    let cost = BigInt(level_1_credits) * 10n;
    let total = 0n;

    for (let i = 0; i < upgrades; i += 1) {
        total += cost;
        cost += cost >> 1n;
    }

    return total;
}


// Mirrors SI_compute_level_credits in sdk/c/src/calc.c: returns the credits, in tenths of a credit, that window_ki Ki
// applied in total within one window earns.  ki_factor is that of the entry's level index 0, whatever its current level,
// and reward_bps is as returned by level_up_reward_bps.  The program's level_1_credits and windows_per_year are always
// LEVEL_1_CREDITS and LEVEL_CREDIT_WINDOWS_PER_YEAR.  Returns null where the program reports overflow: if the values do
// not fit in a u64, or if any of the others is zero.
function compute_level_credits(level_1_credits, ki_factor, reward_bps, window_ki, windows_per_year)
{
    const U64_MAX = 18446744073709551615n;

    level_1_credits = BigInt(level_1_credits);
    window_ki = BigInt(window_ki);
    windows_per_year = BigInt(windows_per_year);

    let rate_term = BigInt(ki_factor) * BigInt(reward_bps);

    if ((level_1_credits == 0n) || (rate_term == 0n) || (windows_per_year == 0n)) {
        return null;
    }

    let scaled_windows = windows_per_year * LEVEL_CREDIT_SCALE;
    let denominator = rate_term + (scaled_windows * window_ki);

    if ((scaled_windows > U64_MAX) || (denominator > U64_MAX)) {
        return null;
    }

    return (6n * LEVEL_CREDIT_SCALE * compute_level_requirement(level_1_credits, MAX_LEVEL) * window_ki) / denominator;
}


// Mirrors SI_compute_level_credits_ki_needed in sdk/c/src/calc.c: returns the least Ki that must be applied in total
// within one window for compute_level_credits to reach target_credits, or null (where the program gives UINT64_MAX) if no
// amount of Ki can.  The derivation is in calc.h; with BigInts its result can be rounded up directly.
function compute_level_credits_ki_needed(level_1_credits, ki_factor, reward_bps, target_credits, windows_per_year)
{
    target_credits = BigInt(target_credits);

    if (target_credits == 0n) {
        return 0n;
    }

    let divisor = ((6n * LEVEL_CREDIT_SCALE * compute_level_requirement(level_1_credits, MAX_LEVEL)) -
                   (BigInt(windows_per_year) * LEVEL_CREDIT_SCALE * target_credits));

    if (divisor <= 0n) {
        return null;
    }

    let ki = ((target_credits * BigInt(ki_factor) * BigInt(reward_bps)) + (divisor - 1n)) / divisor;

    // As the program does, accept only an amount whose credits can be computed
    return (compute_level_credits(level_1_credits, ki_factor, reward_bps, ki, windows_per_year) == null) ? null : ki;
}


// Mirrors the calculations of the LevelUp instruction (program/user/user_level_up.c): returns what applying up to
// ki_to_apply whole Ki to entry at unix_timestamp would do, as { ki_burned : BigInt, credits : BigInt, level : number }:
//   ki_burned -- the Ki that would be burned, which is never more than is needed to earn the credits, nor to reach the
//                highest level
//   credits   -- the credits that would be earned, in tenths of a credit.  If this is 0, LevelUp would fail, and burn
//                nothing.
//   level     -- the level index that the entry would then be at
// program_state is as decoded by decode_program_state.  This does not check that the entry is in a state in which it can
// be levelled up, nor that the Ki is available.  LevelUp first harvests the Ki of a bound entry, which can then be
// applied too; this does not add it to ki_to_apply (see Entry.get_harvestable_ki in shinobi_immortals.js).
function compute_level_up(entry, program_state, unix_timestamp, ki_to_apply)
{
    let nothing = { ki_burned : 0n, credits : 0n, level : entry.level };

    let credits_needed = compute_level_requirement(LEVEL_1_CREDITS, MAX_LEVEL) - entry.total_level_credits;

    ki_to_apply = BigInt(ki_to_apply);

    if ((ki_to_apply <= 0n) || (entry.level >= MAX_LEVEL) || (credits_needed <= 0n)) {
        return nothing;
    }

    let ki_factor = entry.level_metadata[0].ki_factor;
    let reward_bps = level_up_reward_bps(program_state);

    let credits_of = (ki) => compute_level_credits(LEVEL_1_CREDITS, ki_factor, reward_bps, ki,
                                                   LEVEL_CREDIT_WINDOWS_PER_YEAR);
    let ki_needed_for = (credits) => compute_level_credits_ki_needed(LEVEL_1_CREDITS, ki_factor, reward_bps, credits,
                                                                     LEVEL_CREDIT_WINDOWS_PER_YEAR);

    // The Ki already applied in the window, if any, has used up the start of the window's curve
    let window = compute_level_credit_window(unix_timestamp, entry.most_recent_ki_applied_window,
                                             LEVEL_CREDIT_WINDOW_SECONDS);
    let previous_ki = (entry.most_recent_ki_applied_window == window) ? entry.ki_applied_this_window : 0n;
    let old_credits = credits_of(previous_ki);

    if (old_credits == null) {
        return nothing;
    }

    // Never more Ki than is needed to reach the highest level
    let new_ki = previous_ki + ki_to_apply;
    let max_ki = ki_needed_for(old_credits + credits_needed);
    if ((max_ki != null) && (new_ki > max_ki)) {
        new_ki = max_ki;
    }

    let new_credits = credits_of(new_ki);

    if ((new_credits == null) || (new_credits <= old_credits)) {
        return nothing;
    }

    // Never more Ki than the least that earns the same credits
    new_ki = ki_needed_for(new_credits);

    let credits = new_credits - old_credits;

    let level = entry.level;
    while ((level < MAX_LEVEL) &&
           ((entry.total_level_credits + credits) >= compute_level_requirement(LEVEL_1_CREDITS, level + 1))) {
        level += 1;
    }

    return { ki_burned : new_ki - previous_ki, credits, level };
}


// Estimates how an entry would be levelled up over time by the Ki that a stake account earns, if at the end of every level
// credit window, all of the Ki earned in it is harvested and applied to the entry.  That is the most effective use of the
// Ki, since the credits that Ki earns diminish with how much of it is applied within a window.  The parameters are:
//
//   entry         -- the entry, at its current level and with its current credits.  It need not be bound.
//   program_state -- as decoded by decode_program_state
//   options       -- an object of:
//     unix_timestamp        -- the time to start from
//     block_start_timestamp -- that of the entry's block, when the entry's life span began
//     stake_lamports        -- the stake, which is taken to be active already; its rewards are added to it, as they really are
//     extra_percent         -- extra Ki, from elsewhere, to apply in each window, as a whole percentage of the Ki harvested in
//                              it: 50 is 50 Ki more for every 100 harvested.  0 if not given.
//     initial_ki            -- Ki that can be harvested already (see Entry.get_harvestable_ki in shinobi_immortals.js), which
//                              is applied in the first window.  0 if not given.
//     max_windows           -- the most windows to look ahead
//
// Returns an array of what would be true after each window's Ki is applied, until the highest level is reached, or
// max_windows have passed.  The first element is the state at the start.  Each is:
//   { unix_timestamp : number, level : number (the level index), total_level_credits : BigInt (in tenths of a credit),
//     ki_harvested : BigInt, ki_extra : BigInt (the extra Ki supplied), ki_burned : BigInt }
// where the Ki amounts are those of that window alone.
//
// This is an estimate: it takes the reward rate to stay as it is now, and rewards to be earned steadily, rather than at the
// end of each epoch.
function compute_levelling_forecast(entry, program_state, options)
{
    let stake = BigInt(options.stake_lamports);
    let extra_percent = BigInt(options.extra_percent ?? 0);
    let initial_ki = BigInt(options.initial_ki ?? 0n);
    let now = BigInt(options.unix_timestamp);
    let block_start = BigInt(options.block_start_timestamp);

    // A copy of what compute_level_up uses of the entry, which is changed as the forecast goes on
    let state = { level : entry.level,
                  level_metadata : entry.level_metadata,
                  total_level_credits : entry.total_level_credits,
                  most_recent_ki_applied_window : entry.most_recent_ki_applied_window,
                  ki_applied_this_window : entry.ki_applied_this_window };

    let steps = [ { unix_timestamp : Number(now), level : state.level, total_level_credits : state.total_level_credits,
                    ki_harvested : 0n, ki_extra : 0n, ki_burned : 0n } ];

    let window = compute_level_credit_window(now, state.most_recent_ki_applied_window, LEVEL_CREDIT_WINDOW_SECONDS);

    // Rewards too small to make a whole Ki are left to accumulate, as harvest_ki in program/util/util_ki.c does
    let unharvested_lamports = 0n;

    // Ki that was supplied but would have earned nothing, which is kept for the next window
    let unused_ki = 0n;

    for (let i = 0; (i < options.max_windows) && (state.level < MAX_LEVEL); i += 1) {
        // The last second of the window
        let window_end = ((window + 1n) * LEVEL_CREDIT_WINDOW_SECONDS) - 1n;

        let earned = (stake * BigInt(program_state.reward_rate) * (window_end - now)) / (REWARD_RATE_ONE * 31536000n);
        stake += earned;
        unharvested_lamports += earned;
        now = window_end;

        let lifespan_days = (now > block_start) ? ((now - block_start) / 86400n) : 0n;
        let ki_harvested = compute_retained_ki_harvest(
            compute_effective_stake_earnings(unharvested_lamports, stake), state.level_metadata[state.level].ki_factor,
            compute_ki_harvest_retention(entry.metadata_ki_harvest_reduction_per_day, lifespan_days));

        if (ki_harvested > 0n) {
            unharvested_lamports = 0n;
        }

        if (i == 0) {
            ki_harvested += initial_ki;
        }

        let ki_extra = (ki_harvested * extra_percent) / 100n;
        let ki = unused_ki + ki_harvested + ki_extra;

        let { ki_burned, credits, level } = compute_level_up(state, program_state, now, ki);

        if (credits > 0n) {
            state.ki_applied_this_window = ki_burned +
                ((state.most_recent_ki_applied_window == window) ? state.ki_applied_this_window : 0n);
            state.most_recent_ki_applied_window = window;
            state.total_level_credits += credits;
            state.level = level;
        }

        unused_ki = ki - ki_burned;

        steps.push({ unix_timestamp : Number(now), level : state.level, total_level_credits : state.total_level_credits,
                     ki_harvested, ki_extra, ki_burned });

        window += 1n;
    }

    return steps;
}


// Returns the excess of an account that holds lamports and is required to hold required_lamports (both BigInt): the
// amount that the WithdrawExcess instruction would withdraw from it, which is zero if it holds no more than is
// required
function excess_of(lamports, required_lamports)
{
    return (lamports > required_lamports) ? (lamports - required_lamports) : 0n;
}


// Instruction building -----------------------------------------------------------------------------------------------
//
// Each of these returns an instruction, as described under "Instructions" above.  Where an entry is taken, it may be
// an Entry from shinobi_immortals.js or an entry returned by decode_entry.  Addresses are base58 strings.  Lamport
// and Ki amounts may be BigInts, numbers, or decimal strings (use a BigInt or a string for values that do not fit in
// 53 bits).


// Superuser instructions ---------------------------------------------------------------------------------------------
//
// These can only be performed by the superuser, whose address is compiled into the program.


// Accounts and data here must match those of scripts/super_initialize_tx.sh.  Initializes the program: creates the
// program state account (recording admin_address as the admin), the authority account, the Ki and bid marker mints
// and their metadata, and the reference stake account (funded with 2 SOL plus its rent exempt reserve, and delegated
// to Shinobi Systems), all paid for by the superuser.  This can only be done once.  initial_reward_bps is the annual
// reward rate, in basis points (from 100 to 2000), that a delegator to Shinobi Systems is estimated to earn; LevelUp
// uses it until MeasureRewardRate measures the real rate, which moves the rate from it gradually.  vote_address is the
// cluster's Shinobi Systems vote account (see g_shinobi_systems_vote_address, the default).
function make_initialize_instruction(superuser_address, admin_address, initial_reward_bps, vote_address)
{
    let accounts = [
        // The superuser, who must sign, and who pays for the accounts that are created
        account_meta(superuser_address, true, true),
        // The program state account, which is created
        account_meta(g_program_state_address, false, true),
        // The program authority account, which is created
        account_meta(g_program_authority_address, false, true),
        // The Ki mint, which is created
        account_meta(g_ki_mint_address, false, true),
        // The Ki mint's Metaplex metadata, which is created
        account_meta(g_ki_metadata_address, false, true),
        // The bid marker mint, which is created
        account_meta(g_bid_marker_mint_address, false, true),
        // The bid marker mint's Metaplex metadata, which is created
        account_meta(g_bid_marker_metadata_address, false, true),
        // Rent sysvar
        account_meta(g_rent_sysvar_address, false, false),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Metaplex program
        account_meta(g_metaplex_program_address, false, false),
        // The reference stake account, which is created and delegated to Shinobi Systems
        account_meta(g_reference_stake_address, false, true),
        // The Shinobi Systems vote account, and the sysvars and programs needed to delegate to it
        account_meta(vote_address ?? g_shinobi_systems_vote_address, false, false),
        account_meta(g_clock_sysvar_address, false, false),
        account_meta(g_stake_history_sysvar_address, false, false),
        account_meta(g_stake_config_address, false, false),
        account_meta(g_stake_program_address, false, false)
    ];

    // The instruction data is the instruction code, the admin's address, 3 bytes of padding (SI_InitializeData in
    // sdk/c/inc/shinobi_immortals/instruction.h aligns its u32), and the initial reward rate
    let data = [ INSTRUCTION_INITIALIZE, ...address_to_bytes(admin_address), 0, 0, 0,
                 ...u32_to_le_bytes(initial_reward_bps) ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/super_set_admin_tx.sh.  Changes the admin to new_admin_address.
function make_set_admin_instruction(superuser_address, new_admin_address)
{
    let accounts = [
        // The superuser, who must sign
        account_meta(superuser_address, true, false),
        // The program state account, which records the admin
        account_meta(g_program_state_address, false, true)
    ];

    // The instruction data is the instruction code and then the new admin's address (SI_SetAdminData in
    // sdk/c/inc/shinobi_immortals/instruction.h)
    let data = [ INSTRUCTION_SET_ADMIN, ...address_to_bytes(new_admin_address) ];

    return make_instruction(accounts, data);
}


// Admin instructions -------------------------------------------------------------------------------------------------
//
// These can only be performed by the admin, whose address is held in the program state account (see
// decode_program_state).  Blocks are identified by their group number and block number, and entries by those and their
// index within the block, as in the scripts.  Where a funding_address is taken, it is the account that pays for the
// accounts that are created, and must also sign; if it is not given, the admin pays.


// The number of groups that there can be (SI_MAX_GROUPS), and of blocks in each group (SI_MAX_BLOCKS_PER_GROUP), and
// of entries in each block (SI_MAX_ENTRIES_PER_BLOCK) of sdk/c/inc/shinobi_immortals/block.h: group numbers are 0 to
// 999, block numbers 0 to 9999, and entry numbers 0 to 999, since each entry's token is named "Shinobi GGG-BBBB-EEE",
// with them in 3 and 4 digits.  CreateBlock fails for larger numbers.
const MAX_GROUPS = 1000;
const MAX_BLOCKS_PER_GROUP = 10000;
const MAX_BLOCK_ENTRIES = 1000;


// Accounts and data here must match those of scripts/admin_create_block_tx.sh.  Creates a block.  config holds the
// block's configuration, with the fields of SI_BlockConfiguration in sdk/c/inc/shinobi_immortals/block.h (see there for
// their meanings):
//
// {
//     group_number : the group number of the block, less than MAX_GROUPS,
//     block_number : the block number of the block within its group, less than MAX_BLOCKS_PER_GROUP,
//     total_entry_count : the number of entries in the block, from 1 to MAX_BLOCK_ENTRIES,
//     total_veiled_count : the number of entries which may be bought veiled,
//     veiled_phase_duration : seconds,
//     veiled_start_price_lamports : lamports,
//     unveil_period_duration : seconds,
//     minimum_price_lamports : lamports,
//     auction_duration : seconds for which each unveiled entry is auctioned, or 0 for no auction,
//     final_sale_duration : seconds over which an unveiled entry's price decays, if there is no auction,
//     final_start_price_lamports : lamports,
//     whitelist_duration : seconds; if nonzero, the block's whitelist must already exist and be non-empty.  If
//                          auction_duration is also nonzero, this must be no more than veiled_phase_duration, and
//                          must be 0 if total_veiled_count is 0; and the whitelist must have no more entries than
//                          total_veiled_count.
// }
function make_create_block_instruction(admin_address, config, funding_address)
{
    if (funding_address == null) {
        funding_address = admin_address;
    }

    let block_address = get_block_address(config.group_number, config.block_number);

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign
        account_meta(admin_address, true, false),
        // The funding account, which pays for the block account
        account_meta(funding_address, true, true),
        // The block account, which is created
        account_meta(block_address, false, true),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The block's whitelist, which is only used if the block uses a whitelist (whitelist_duration is nonzero)
        account_meta(get_whitelist_address(block_address), false, false)
    ];

    // The instruction data is the instruction code, 7 bytes of padding (SI_CreateBlockData in
    // sdk/c/inc/shinobi_immortals/instruction.h aligns the configuration to 8 bytes), and then the BlockConfiguration,
    // whose fields are ordered so that it has no padding
    let data = [
        INSTRUCTION_CREATE_BLOCK, 0, 0, 0, 0, 0, 0, 0,
        // Offset 0 of the configuration
        ...u32_to_le_bytes(config.group_number),
        // Offset 4
        ...u32_to_le_bytes(config.block_number),
        // Offset 8
        ...u64_to_le_bytes(config.veiled_start_price_lamports),
        // Offset 16
        ...u64_to_le_bytes(config.minimum_price_lamports),
        // Offset 24
        ...u64_to_le_bytes(config.final_start_price_lamports),
        // Offset 32
        ...u32_to_le_bytes(config.veiled_phase_duration),
        // Offset 36
        ...u32_to_le_bytes(config.unveil_period_duration),
        // Offset 40
        ...u32_to_le_bytes(config.auction_duration),
        // Offset 44
        ...u32_to_le_bytes(config.final_sale_duration),
        // Offset 48
        ...u32_to_le_bytes(config.whitelist_duration),
        // Offset 52
        ...u16_to_le_bytes(config.total_entry_count),
        // Offset 54
        ...u16_to_le_bytes(config.total_veiled_count)
    ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/admin_add_entries_to_block_tx.sh.  Adds entries to a block,
// starting at index first_entry_index, one for each element of entry_sha256s.  Each element of entry_sha256s is the
// SHA-256 of the entry's metadata and salt, as a 64 character hex string or as 32 bytes; it is checked when the entry
// is unveiled.  metaplex_metadata_uri is the initial uri of each entry's Metaplex metadata, at most 200 bytes of UTF-8.
// second_creator_address is an additional creator to put in each entry's Metaplex metadata, or null for none.
//
// Each entry adds 4 accounts and 32 bytes to the transaction, which limits how many can be added at once.
// An entry that has already been added is ignored if its SHA-256 is the same, and refused (with error 1051,
// EntryAlreadyAdded) if not.
function make_add_entries_to_block_instruction(admin_address, group_number, block_number, metaplex_metadata_uri,
                                               second_creator_address, first_entry_index, entry_sha256s,
                                               funding_address)
{
    if (funding_address == null) {
        funding_address = admin_address;
    }

    // The program treats a second creator of all zeroes (which is the system program address) as none
    if (second_creator_address == null) {
        second_creator_address = g_system_program_address;
    }

    let block_address = get_block_address(group_number, block_number);

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign
        account_meta(admin_address, true, false),
        // The funding account, which pays for the accounts of each entry
        account_meta(funding_address, true, true),
        // The block
        account_meta(block_address, false, true),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Metaplex program
        account_meta(g_metaplex_program_address, false, false),
        // Rent sysvar
        account_meta(g_rent_sysvar_address, false, false)
    ];

    let sha256_bytes = [ ];

    for (let i = 0; i < entry_sha256s.length; i++) {
        let mint_address = get_entry_mint_address(block_address, first_entry_index + i);
        // The entry account, which is created
        accounts.push(account_meta(get_entry_address(mint_address), false, true));
        // The entry's mint, which is created
        accounts.push(account_meta(mint_address, false, true));
        // The entry's own token account, which is created and receives the entry's token
        accounts.push(account_meta(get_entry_token_address(mint_address), false, true));
        // The entry's Metaplex metadata, which is created
        accounts.push(account_meta(get_metaplex_metadata_address(mint_address), false, true));

        sha256_bytes.push(...sha256_to_bytes(entry_sha256s[i]));
    }

    // The instruction data is laid out as SI_AddEntriesToBlockData in sdk/c/inc/shinobi_immortals/instruction.h: the
    // instruction code, the 200 byte zero padded uri, the second creator, a byte of padding to align the u16 that
    // follows, the index of the first entry, and then the SHA-256 of each entry
    let data = [ INSTRUCTION_ADD_ENTRIES_TO_BLOCK,
                                    ...c_string_to_bytes(metaplex_metadata_uri, 200),
                                    ...address_to_bytes(second_creator_address),
                                    0,
                                    ...u16_to_le_bytes(first_entry_index),
                                    ...sha256_bytes ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/admin_set_metadata_bytes_tx.sh.  Sets bytes of an entry's
// metadata (SI_EntryMetadata in sdk/c/inc/shinobi_immortals/entry.h), starting at byte start_index of the metadata.
// bytes is an array, Uint8Array, or Buffer of the bytes to set.  This is only possible before the entry is unveiled,
// and the bytes must be such that the metadata, once complete, matches the SHA-256 that the entry was added with.
function make_set_metadata_bytes_instruction(admin_address, group_number, block_number, entry_index, start_index, bytes)
{
    let block_address = get_block_address(group_number, block_number);

    let entry_address = get_entry_address(get_entry_mint_address(block_address, entry_index));

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign
        account_meta(admin_address, true, false),
        // The block
        account_meta(block_address, false, false),
        // The entry, whose metadata is set
        account_meta(entry_address, false, true)
    ];

    // The instruction data is laid out as SI_SetMetadataBytesData in sdk/c/inc/shinobi_immortals/instruction.h: the
    // instruction code, a byte of padding to align the u16s that follow, the start index, the number of bytes, and
    // then the bytes
    let data = [ INSTRUCTION_SET_METADATA_BYTES, 0,
                                    ...u16_to_le_bytes(start_index),
                                    ...u16_to_le_bytes(bytes.length),
                                    ...bytes ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/admin_unveil_entries_tx.sh.  Unveils entries of a block,
// starting at index first_entry_index, one for each element of salts.  Each element of salts is the salt (a u64, as a
// BigInt, number, or decimal string) that was hashed with the entry's metadata to produce the SHA-256 that the entry
// was added with.  The purchase prices of unveiled entries that were bought as veiled entries, which the program
// authority held in escrow until now, go to the admin.
//
// Each entry adds 2 accounts and 8 bytes to the transaction, which limits how many can be unveiled at once.
function make_unveil_entries_instruction(admin_address, group_number, block_number, first_entry_index, salts)
{
    let block_address = get_block_address(group_number, block_number);

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign, and who receives the escrowed purchase prices of unveiled entries
        account_meta(admin_address, true, true),
        // The block
        account_meta(block_address, false, true),
        // The program authority, which holds the purchase prices of veiled entries in escrow until they are unveiled
        account_meta(g_program_authority_address, false, true),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The Metaplex program
        account_meta(g_metaplex_program_address, false, false)
    ];

    let salt_bytes = [ ];

    for (let i = 0; i < salts.length; i++) {
        let mint_address = get_entry_mint_address(block_address, first_entry_index + i);
        // The entry, which is unveiled
        accounts.push(account_meta(get_entry_address(mint_address), false, true));
        // The entry's Metaplex metadata, which is updated with the unveiled metadata
        accounts.push(account_meta(get_metaplex_metadata_address(mint_address), false, true));

        salt_bytes.push(...u64_to_le_bytes(salts[i]));
    }

    // The instruction data is laid out as SI_UnveilEntriesData in sdk/c/inc/shinobi_immortals/instruction.h: the
    // instruction code, a byte of padding to align the u16 that follows, the index of the first entry, 4 bytes of
    // padding to align the u64s that follow, and then the salt of each entry
    let data = [ INSTRUCTION_UNVEIL_ENTRIES, 0,
                                    ...u16_to_le_bytes(first_entry_index),
                                    0, 0, 0, 0,
                                    ...salt_bytes ];

    return make_instruction(accounts, data);
}


// The most addresses that one AddWhitelistEntries instruction can add (SI_MAX_WHITELIST_ADD_ENTRIES in
// sdk/c/inc/shinobi_immortals/instruction.h)
const MAX_WHITELIST_ADD_ENTRIES = 28;


// Accounts and data here must match those of scripts/admin_add_whitelist_entries_tx.sh.  Adds addresses to the
// whitelist of a block, creating the whitelist if it does not exist yet.  This is only possible before the block is
// created.  addresses is an array of from 1 to MAX_WHITELIST_ADD_ENTRIES addresses; an address that appears more
// than once may buy that many entries.
function make_add_whitelist_entries_instruction(admin_address, group_number, block_number, addresses, funding_address)
{
    if (funding_address == null) {
        funding_address = admin_address;
    }

    if ((addresses.length == 0) || (addresses.length > MAX_WHITELIST_ADD_ENTRIES)) {
        throw new Error("From 1 to " + MAX_WHITELIST_ADD_ENTRIES + " whitelist addresses may be added at once");
    }

    let block_address = get_block_address(group_number, block_number);

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign
        account_meta(admin_address, true, false),
        // The funding account, which pays for the whitelist account if it has to be created
        account_meta(funding_address, true, true),
        // The block, which need not exist yet (and must not, for the whitelist to be added to)
        account_meta(block_address, false, false),
        // The block's whitelist
        account_meta(get_whitelist_address(block_address), false, true),
        // The system program
        account_meta(g_system_program_address, false, false)
    ];

    let address_bytes = [ ];

    for (let address of addresses) {
        address_bytes.push(...address_to_bytes(address));
    }

    // The instruction data is laid out as SI_AddWhitelistEntriesData in sdk/c/inc/shinobi_immortals/instruction.h: the
    // instruction code, a byte of padding to align the u16 that follows, the number of addresses, and then the
    // addresses
    let data = [ INSTRUCTION_ADD_WHITELIST_ENTRIES, 0,
                                    ...u16_to_le_bytes(addresses.length),
                                    ...address_bytes ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/admin_delete_whitelist_tx.sh.  Deletes the whitelist of a block,
// returning its lamports to the admin.  See the description of whitelist_duration in
// sdk/c/inc/shinobi_immortals/block.h for when this is allowed.
function make_delete_whitelist_instruction(admin_address, group_number, block_number)
{
    let block_address = get_block_address(group_number, block_number);

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign, and who receives the whitelist's lamports
        account_meta(admin_address, true, true),
        // The block, which need not exist
        account_meta(block_address, false, false),
        // The block's whitelist, which is deleted
        account_meta(get_whitelist_address(block_address), false, true)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_DELETE_WHITELIST ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/admin_withdraw_excess_tx.sh
function make_withdraw_excess_instruction(account_type, account, wallet_address)
{
    // A Block or Entry may be passed in, or just an address
    let account_address = ((account != null) && (account.address != null)) ? account.address : account;

    // Find the address of the account to withdraw from
    let from_address;
    switch (account_type) {
    case WithdrawExcessAccountType.ProgramState:
        from_address = g_program_state_address;
        break;
    case WithdrawExcessAccountType.Authority:
        from_address = g_program_authority_address;
        break;
    case WithdrawExcessAccountType.Block:
    case WithdrawExcessAccountType.Entry:
        from_address = account_address;
        break;
    case WithdrawExcessAccountType.Whitelist:
        // The whitelist account is derived from the address of its block
        from_address = (account_address == null) ? null : get_whitelist_address(account_address);
        break;
    default:
        throw new Error("Invalid account type");
    }

    if (from_address == null) {
        throw new Error("No account to withdraw from was provided for account type " + account_type.name);
    }

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign and who receives the lamports
        account_meta(wallet_address, true, true),
        // The account to withdraw from
        account_meta(from_address, false, true)
    ];

    // The instruction data is the instruction code followed by the code of the account type
    let data = [ INSTRUCTION_WITHDRAW_EXCESS, account_type.code ];

    return make_instruction(accounts, data);
}


// User instructions --------------------------------------------------------------------------------------------------
//
// These are performed by users: buyers and bidders, and the owners of entries.


// Accounts and data here must match those of scripts/user_buy_tx.sh.  admin_address is the admin's address, which
// is held in the program state account (see decode_program_state).
function make_buy_instruction(entry, maximum_price_lamports, wallet_address, admin_address)
{
    let accounts = [
        // The funding account, which pays the purchase price, and will own the token
        account_meta(wallet_address, true, true),
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who receives the purchase price of an entry that is not veiled
        account_meta(admin_address, false, true),
        // The program authority, which holds the purchase price of a veiled entry in escrow
        account_meta(g_program_authority_address, false, true),
        // The block
        account_meta(block_address_of(entry), false, true),
        // The block's whitelist, whose entry for the funding account is used up if the block is in its whitelist
        // period
        account_meta(get_whitelist_address(block_address_of(entry)), false, true),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The entry's own token account, which holds the token until now and is closed
        account_meta(entry.token_address, false, true),
        // The entry's mint
        account_meta(entry.mint_address, false, false),
        // The wallet's associated token account for the entry's mint, which receives the token, and is created if
        // it does not exist yet
        account_meta(get_associated_token_address(wallet_address, entry.mint_address), false, true),
        // This program
        account_meta(g_self_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Associated Token Account program
        account_meta(g_spl_associated_token_program_address, false, false),
        // The system program
        account_meta(g_system_program_address, false, false)
    ];

    // The instruction data is the instruction code, 7 bytes of padding (the C SDK's SI_BuyData struct aligns its
    // u64 to 8 bytes), and then the maximum price in lamports
    let data = [ INSTRUCTION_BUY, 0, 0, 0, 0, 0, 0, 0,
                                    ...u64_to_le_bytes(maximum_price_lamports) ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_refund_tx.sh.  token_address is the token account that
// holds the entry's token; if it is not given, the wallet's associated token account for the entry's mint is used.
function make_refund_instruction(entry, wallet_address, token_address)
{
    if (token_address == null) {
        token_address = get_associated_token_address(wallet_address, entry.mint_address);
    }

    let accounts = [
        // The token owner, who must sign, and receives the refund
        account_meta(wallet_address, true, true),
        // The block
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The program authority, which holds the purchase price in escrow and pays the refund
        account_meta(g_program_authority_address, false, true),
        // The token account holding the entry's token
        account_meta(token_address, false, false)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_REFUND ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_bid_tx.sh.  If the wallet's bid is already the highest bid on
// the entry, the bid fails (with error 1047, AlreadyHighestBidder) unless raise_own_bid is true.  Set that only if the
// user has said that they want to raise their own bid, so that a bid submitted twice by mistake is not raised.
function make_bid_instruction(entry, minimum_bid_lamports, maximum_bid_lamports, wallet_address, raise_own_bid)
{
    let bid_marker_token_address = get_bid_marker_token_address(entry.mint_address, wallet_address);

    let accounts = [
        // The bidding account, which pays the bid
        account_meta(wallet_address, true, true),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The bid marker mint
        account_meta(g_bid_marker_mint_address, false, true),
        // The bidder's bid marker token account for the entry
        account_meta(bid_marker_token_address, false, true),
        // The bid account, which holds the bid
        account_meta(get_bid_address(bid_marker_token_address), false, true),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // The system program
        account_meta(g_system_program_address, false, false),
        // This program
        account_meta(g_self_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false)
    ];

    // The instruction data is the instruction code, the raise_own_bid flag (1 = the wallet may raise its own highest
    // bid), 6 bytes of padding (the C SDK's SI_BidData struct aligns its u64s to 8 bytes), and then the minimum and
    // maximum bids in lamports
    let data = [ INSTRUCTION_BID, (raise_own_bid ? 1 : 0), 0, 0, 0, 0, 0, 0,
                                    ...u64_to_le_bytes(minimum_bid_lamports),
                                    ...u64_to_le_bytes(maximum_bid_lamports) ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_claim_losing_tx.sh.  The bid marker is reclaimed too
// (its tokens are burned and its token account closed), unless keep_bid_marker is true; keep_bid_marker is needed
// only if the bidder has already burned or closed their bid marker, which would make reclaiming it fail.
function make_claim_losing_instruction(entry, wallet_address, keep_bid_marker)
{
    let bid_marker_token_address = get_bid_marker_token_address(entry.mint_address, wallet_address);

    let accounts = [
        // The bidding account, which receives the bid back
        account_meta(wallet_address, true, true),
        // The entry
        account_meta(entry_address_of(entry), false, false),
        // The bid account, which is closed
        account_meta(get_bid_address(bid_marker_token_address), false, true)
    ];

    if (!keep_bid_marker) {
        // The bid marker mint
        accounts.push(account_meta(g_bid_marker_mint_address, false, true));
        // The bidder's bid marker token account for the entry
        accounts.push(account_meta(bid_marker_token_address, false, true));
        // The program authority
        accounts.push(account_meta(g_program_authority_address, false, false));
        // The SPL Token program
        accounts.push(account_meta(g_spl_token_program_address, false, false));
    }

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_CLAIM_LOSING ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_bind_tx.sh.  The wallet must be both the owner of the
// entry's token (held in its associated token account) and the withdraw authority of the stake account.  vote_address
// is the cluster's Shinobi Systems vote account (see g_shinobi_systems_vote_address, the default).  A stake account that
// is delegated to another validator is refused (with error 1049, StakeTooSmall) if it holds less than the stake
// program's minimum delegation beyond its rent exempt reserve, since it could not be delegated again; see
// compute_bind_stake_shortfall, which finds this out beforehand.  An entry whose token account was left frozen by a
// Release with no_thaw is refused (with error 1050, TokenAccountFrozen) until it is thawed with Thaw.
function make_bind_instruction(entry, stake_address, wallet_address, vote_address)
{
    let accounts = [
        // The block
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The token owner, which must also be the withdraw authority of the stake account
        account_meta(wallet_address, true, false),
        // The token account holding the entry's token, which is frozen for as long as the entry is bound
        account_meta(get_associated_token_address(wallet_address, entry.mint_address), false, true),
        // The stake account
        account_meta(stake_address, false, true),
        // The Shinobi Systems vote account
        account_meta(vote_address ?? g_shinobi_systems_vote_address, false, false),
        // The program authority, which becomes the stake account's authority
        account_meta(g_program_authority_address, false, false),
        // Clock sysvar
        account_meta(g_clock_sysvar_address, false, false),
        // The stake program
        account_meta(g_stake_program_address, false, false),
        // The stake config account, required by the stake program
        account_meta(g_stake_config_address, false, false),
        // Stake history sysvar, required by the stake program
        account_meta(g_stake_history_sysvar_address, false, false),
        // The entry's mint, needed to freeze the token account
        account_meta(entry.mint_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_BIND ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_release_tx.sh
function make_release_instruction(entry, wallet_address, no_ki_harvest, no_thaw)
{
    let accounts = [
        // The funding account, which pays for the Ki destination account if it does not exist yet
        account_meta(wallet_address, true, true),
        // The block
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The token owner, who receives the stake account
        account_meta(wallet_address, true, false),
        // The token account holding the entry's token, which is thawed unless no_thaw
        account_meta(get_associated_token_address(wallet_address, entry.mint_address), false, true),
        // The entry's stake account
        account_meta(entry.owned_stake_account, false, true),
        // The Ki destination account, which receives harvested Ki, and which the token owner owns
        account_meta(get_associated_token_address(wallet_address, g_ki_mint_address), false, true),
        // The Ki mint
        account_meta(g_ki_mint_address, false, true),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // Clock sysvar
        account_meta(g_clock_sysvar_address, false, false),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The stake program
        account_meta(g_stake_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Associated Token Account program
        account_meta(g_spl_associated_token_program_address, false, false),
        // The entry's mint, which is needed to thaw the token account unless no_thaw
        account_meta(entry.mint_address, false, false)
    ];

    // The instruction data is the instruction code, then the no_ki_harvest flag (1 = do not harvest Ki), then the
    // no_thaw flag (1 = leave the token account frozen)
    let data = [ INSTRUCTION_RELEASE, (no_ki_harvest ? 1 : 0), (no_thaw ? 1 : 0) ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_thaw_tx.sh
function make_thaw_instruction(entry, wallet_address)
{
    let accounts = [
        // The block
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, false),
        // The token owner
        account_meta(wallet_address, true, false),
        // The token account holding the entry's token, which is thawed
        account_meta(get_associated_token_address(wallet_address, entry.mint_address), false, true),
        // The entry's mint
        account_meta(entry.mint_address, false, false),
        // The program authority, which is the freeze authority of the entry's mint
        account_meta(g_program_authority_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_THAW ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_harvest_tx.sh
function make_harvest_instruction(entry, wallet_address)
{
    let accounts = [
        // The funding account, which pays for the Ki destination account if it does not exist yet
        account_meta(wallet_address, true, true),
        // The entry's block, whose block_start_timestamp is the beginning of the entry's life span
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The token owner
        account_meta(wallet_address, true, false),
        // The token account holding the entry's token
        account_meta(get_associated_token_address(wallet_address, entry.mint_address), false, false),
        // The entry's stake account
        account_meta(entry.owned_stake_account, false, false),
        // The Ki destination account, which receives harvested Ki, and which the token owner owns
        account_meta(get_associated_token_address(wallet_address, g_ki_mint_address), false, true),
        // The Ki mint
        account_meta(g_ki_mint_address, false, true),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Associated Token Account program
        account_meta(g_spl_associated_token_program_address, false, false)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_HARVEST ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/user_level_up_tx.sh.  ki_to_apply is the most whole Ki to
// burn; only as much of it as earns level credits is burned.  The Ki comes from the wallet's associated Ki token
// account, which LevelUp creates (paid for by the wallet) if it does not exist yet.  minimum_credits is the least level
// credits to accept for the Ki, in tenths of a credit, as compute_level_up gives them: if the Ki would earn fewer, the
// instruction fails (with error 1048, TooFewLevelCredits) and nothing is burned.  If it is not given, it is 0, which
// accepts any amount; a caller that has shown the user what their Ki will earn should give it.
function make_level_up_instruction(entry, ki_to_apply, wallet_address, minimum_credits)
{
    let accounts = [
        // The entry's block, whose block_start_timestamp is the beginning of the entry's life span
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The token owner, who also owns the Ki source account, and pays for it if it has to be created
        account_meta(wallet_address, true, true),
        // The token account holding the entry's token
        account_meta(get_associated_token_address(wallet_address, entry.mint_address), false, false),
        // The entry's Metaplex metadata, which is updated to the new level
        account_meta(entry.metaplex_metadata_address, false, true),
        // The Ki source account, from which Ki is burned
        account_meta(get_associated_token_address(wallet_address, g_ki_mint_address), false, true),
        // The Ki mint
        account_meta(g_ki_mint_address, false, true),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Metaplex program
        account_meta(g_metaplex_program_address, false, false),
        // The entry's stake account; for an entry that is not bound this is the system program address, which is
        // the placeholder that LevelUp expects
        account_meta(entry.owned_stake_account, false, false),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The Associated Token Account program
        account_meta(g_spl_associated_token_program_address, false, false),
        // The program state, whose reward rate calibrates the level credit curve
        account_meta(g_program_state_address, false, false)
    ];

    // The instruction data is the instruction code, 7 bytes of padding (the C SDK's SI_LevelUpData struct aligns
    // its u64s to 8 bytes), and then the most Ki to apply, and the least level credits to accept
    let data = [ INSTRUCTION_LEVEL_UP, 0, 0, 0, 0, 0, 0, 0, ...u64_to_le_bytes(ki_to_apply),
                                                            ...u64_to_le_bytes(minimum_credits ?? 0n) ];

    return make_instruction(accounts, data);
}


// Anyone instructions ------------------------------------------------------------------------------------------------
//
// These can be performed by any wallet (though SettleWinningBid only by the winning bidder until 30 days have
// passed since the end of the auction).


// Accounts and data here must match those of scripts/anyone_settle_winning_bid_tx.sh.  admin_address is the
// admin's address, which is held in the program state account (see decode_program_state).
//
// If the wallet is the bidder, the bid marker is reclaimed too, unless keep_bid_marker is true; keep_bid_marker
// is needed only if the bidder has already burned or closed their bid marker, which would make reclaiming it fail.
function make_settle_winning_bid_instruction(entry, bidder_address, admin_address, wallet_address, keep_bid_marker)
{
    // The bid account of the bidder for this entry
    let bid_address = get_bid_address(get_bid_marker_token_address(entry.mint_address, bidder_address));

    let accounts = [
        // The funding account, which pays for the bidder's associated token account if it does not exist yet
        account_meta(wallet_address, true, true),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The winning bid account
        account_meta(bid_address, false, true),
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who receives the winning bid
        account_meta(admin_address, false, true),
        // The entry's own token account, which holds the token until now and is closed
        account_meta(entry.token_address, false, true),
        // The entry's mint
        account_meta(entry.mint_address, false, false),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // The bidder's associated token account for the entry's mint, which receives the token
        account_meta(get_associated_token_address(bidder_address, entry.mint_address), false, true),
        // The bidder, who receives any lamports that the bid account holds beyond the winning bid
        account_meta(bidder_address, false, true),
        // The system program
        account_meta(g_system_program_address, false, false),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false),
        // The Associated Token Account program
        account_meta(g_spl_associated_token_program_address, false, false)
    ];

    // When the bidder settles their own bid, also reclaim the bid marker, which has no purpose once the bid is
    // settled: two more accounts make the program burn the bidder's bid marker tokens for the entry and close the
    // bid marker token account, returning its lamports to the bidder.  Nobody else can do this, since it needs
    // the bidder's signature.
    if ((wallet_address == bidder_address) && !keep_bid_marker) {
        // The bid marker mint
        accounts.push(account_meta(g_bid_marker_mint_address, false, true));
        // The bidder's bid marker token account for the entry
        accounts.push(account_meta(get_bid_marker_token_address(entry.mint_address, bidder_address), false, true));
    }

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_SETTLE_WINNING_BID ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/anyone_delegate_tx.sh.  vote_address is the cluster's Shinobi
// Systems vote account (see g_shinobi_systems_vote_address, the default).
function make_delegate_instruction(entry, vote_address)
{
    let accounts = [
        // The block
        account_meta(block_address_of(entry), false, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The entry's stake account
        account_meta(entry.owned_stake_account, false, true),
        // The program authority, which is the stake authority of the stake account
        account_meta(g_program_authority_address, false, false),
        // Clock sysvar, required by the stake program
        account_meta(g_clock_sysvar_address, false, false),
        // The stake program
        account_meta(g_stake_program_address, false, false),
        // Stake history sysvar, required by the stake program
        account_meta(g_stake_history_sysvar_address, false, false),
        // The Shinobi Systems vote account
        account_meta(vote_address ?? g_shinobi_systems_vote_address, false, false),
        // The stake config account, required by the stake program
        account_meta(g_stake_config_address, false, false)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_DELEGATE ];

    return make_instruction(accounts, data);
}


// Returns the UpdateEpochsBound instruction for the entry, which brings its epochs_bound up to date.  Another
// program's transaction (for example, a game's) can include it before its own instruction, after which that program
// can rely on the entry's epochs_bound being exact.  Accounts and data here must match those of
// scripts/anyone_update_epochs_bound_tx.sh
function make_update_epochs_bound_instruction(entry)
{
    let accounts = [
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The entry's stake account; for an entry that is not bound this is the system program address, which is
        // a placeholder that UpdateEpochsBound does not use
        account_meta(entry.owned_stake_account, false, false)
    ];

    // The instruction data is just the instruction code
    let data = [ INSTRUCTION_UPDATE_EPOCHS_BOUND ];

    return make_instruction(accounts, data);
}


// Accounts and data here must match those of scripts/anyone_measure_reward_rate_tx.sh.  Returns the MeasureRewardRate
// instruction, which measures the reward rate that a delegator to Shinobi Systems earns, using the reference stake
// account, and records it in the program state for LevelUp to use (at most once per level credit window); and which
// delegates the reference stake account to Shinobi Systems again if it has been deactivated and can be.  Anyone may run
// it, and a wallet that levels up has reason to include it before LevelUp in the same transaction.
//
// If require_measured is true, the instruction fails (with error 1046, RewardRateNotMeasured) if the rate has not been
// measured in the current level credit window and cannot be measured now, which fails the whole transaction; so a
// LevelUp in the same transaction then happens only with a rate that is up to date for the window.  If it is false
// (the default), the instruction then succeeds, doing whatever else it can, and LevelUp uses the most recent rate.
//
// vote_address is the cluster's Shinobi Systems vote account (see g_shinobi_systems_vote_address, the default).
function make_measure_reward_rate_instruction(require_measured, vote_address)
{
    let accounts = [
        // The program state, which records the rate and the snapshot that the next measurement is made from
        account_meta(g_program_state_address, false, true),
        // The reference stake account, which is writable so that it can be delegated again
        account_meta(g_reference_stake_address, false, true),
        // The program authority, which is the reference stake account's stake authority
        account_meta(g_program_authority_address, false, false),
        // The sysvars, vote account, and programs needed to read the epoch and its rewards, and to delegate
        account_meta(g_clock_sysvar_address, false, false),
        account_meta(g_stake_history_sysvar_address, false, false),
        account_meta(g_epoch_rewards_sysvar_address, false, false),
        account_meta(vote_address ?? g_shinobi_systems_vote_address, false, false),
        account_meta(g_stake_config_address, false, false),
        account_meta(g_stake_program_address, false, false)
    ];

    // The instruction data is laid out as SI_MeasureRewardRateData in sdk/c/inc/shinobi_immortals/instruction.h: the
    // instruction code, and whether to fail if no measurement is made
    let data = [ INSTRUCTION_MEASURE_REWARD_RATE, (require_measured ? 1 : 0) ];

    return make_instruction(accounts, data);
}


// Special instructions -----------------------------------------------------------------------------------------------
//
// This requires the signatures of both the admin and the owner of an entry.


// Accounts and data here must match those of scripts/special_reauthorize_tx.sh.  Moves an entry to being managed by
// another program, which requires the signatures of both the admin and the owner of the entry's token.
//
// If the entry is bound, its stake account is returned to token_owner_address (it cannot be sent anywhere else), and
// its token account is thawed, exactly as Release would do, except that no Ki is harvested.  A Harvest instruction may
// be included before this one so that no Ki is lost.
//
// If reauthorize_metadata is true, the entry's Metaplex metadata update authority, and its mint's freeze authority, are
// passed to new_metadata_authority_address, and the entry is retired from this program.  If it is false, only the
// stake account is returned (so the entry must be bound), and new_metadata_authority_address is ignored; this exists
// so that the stake account can be recovered even if the Metaplex program were ever to fail.
//
// token_address is the token account that holds the entry's token; if it is not given, the token owner's associated
// token account for the entry's mint is used.
function make_reauthorize_instruction(entry, admin_address, token_owner_address, new_metadata_authority_address,
                                      reauthorize_metadata, token_address)
{
    if (token_address == null) {
        token_address = get_associated_token_address(token_owner_address, entry.mint_address);
    }

    // new_metadata_authority_address is ignored by the program if reauthorize_metadata is false, so allow it to be
    // omitted then
    if (new_metadata_authority_address == null) {
        if (reauthorize_metadata) {
            throw new Error("A new metadata authority is required to reauthorize metadata");
        }
        new_metadata_authority_address = g_system_program_address;
    }

    let accounts = [
        // The program state account, which identifies the admin
        account_meta(g_program_state_address, false, false),
        // The admin, who must sign
        account_meta(admin_address, true, false),
        // The entry
        account_meta(entry_address_of(entry), false, true),
        // The token owner, who must sign, and who receives the stake account if the entry is bound
        account_meta(token_owner_address, true, false),
        // The token account holding the entry's token, which is thawed if the entry is bound
        account_meta(token_address, false, true),
        // The entry's Metaplex metadata, whose update authority is changed
        account_meta(entry.metaplex_metadata_address, false, true),
        // The entry's stake account; for an entry that is not bound this is the system program address, which the
        // program ignores
        account_meta(entry.owned_stake_account, false, true),
        // The program authority
        account_meta(g_program_authority_address, false, false),
        // Clock sysvar, required by the stake program
        account_meta(g_clock_sysvar_address, false, false),
        // The Metaplex program
        account_meta(g_metaplex_program_address, false, false),
        // The stake program
        account_meta(g_stake_program_address, false, false),
        // The entry's mint, whose freeze authority is passed on with the metadata authority
        account_meta(entry.mint_address, false, true),
        // The SPL Token program
        account_meta(g_spl_token_program_address, false, false)
    ];

    // The instruction data is laid out as SI_ReauthorizeData in sdk/c/inc/shinobi_immortals/instruction.h: the
    // instruction code, whether to reauthorize the metadata, and the new metadata authority
    let data = [ INSTRUCTION_REAUTHORIZE, (reauthorize_metadata ? 1 : 0),
                                    ...address_to_bytes(new_metadata_authority_address) ];

    return make_instruction(accounts, data);
}


// Durable nonce accounts ----------------------------------------------------------------------------------------------
//
// A transaction normally names a recent blockhash, and can only be processed for 150 blocks after it (about 35
// seconds at current block times).  That is too short for a person who signs offline: who carries the transaction to
// another machine, examines it, signs it, and brings back the signature.  A durable nonce lifts the limit.  A nonce
// account (an account of the system program) holds a "nonce" value; a transaction may name that value in place of a
// recent blockhash, provided that its first instruction is the system program's AdvanceNonceAccount, signed by the
// nonce account's authority.  Such a transaction can be processed at any time until the nonce account's value changes,
// which processing it does; so it can be processed at most once, and signing another transaction with the same nonce
// value voids the first one once either is processed.
//
// This is a feature of the Solana runtime; the Shinobi Immortals program knows nothing of it, and its instructions are
// unchanged in a transaction that uses a nonce.
//
// A wallet's nonce accounts are at addresses derived from the wallet's address (with the system program's
// CreateAccountWithSeed), so that they can always be found from the wallet's address alone, with nothing to remember.
// Creating an account at such an address needs the wallet's signature, so nobody else can create it.  Its authority is
// the wallet itself, so the wallet, which signs every transaction as fee payer anyway, is the only signer that a nonce
// transaction needs.
//
// A wallet may have up to MAX_NONCE_ACCOUNTS of them, numbered from 0.  Most need only number 0, the "wallet's nonce
// account", whose seed is NONCE_ACCOUNT_SEED, as it always has been.  The others (seed NONCE_ACCOUNT_SEED + "-" + the
// number) are for signing a batch of transactions offline in one round trip: a nonce value can be used by only one
// outstanding transaction, so a batch of several transactions needs one nonce account for each of them.
//
// The functions here only derive the address, decode the account, and build the system program instructions that
// create, initialize, and close it; shinobi_immortals.js uses them (see the Wallet methods create_nonce, delete_nonce,
// and fetch_nonce_account, and how transactions are signed).

// The recent blockhashes sysvar, which the system program's nonce instructions require
const g_recent_blockhashes_sysvar_address = "SysvarRecentB1ockHashes11111111111111111111";

// The seed from which the address of a wallet's nonce account is derived (with the wallet's address as base, and the
// system program as owner).  Changing it would make the SDK lose track of every existing nonce account.
const NONCE_ACCOUNT_SEED = "shinobi-immortals-nonce";

// The most nonce accounts that the SDK looks for in a wallet (numbers 0 to MAX_NONCE_ACCOUNTS - 1).  Each costs its
// rent exempt minimum (about 0.0015 SOL, returned when it is closed), and the largest batch that the web site makes
// (Harvest all) needs one for each of its transactions, of which a wallet of 100 Immortals needs about 16.
const MAX_NONCE_ACCOUNTS = 16;

// The size of a nonce account's data: the version (u32), the state (u32), and for an initialized account, the
// authority (32 bytes), the nonce value (32 bytes), and the lamports per signature at the time it was set (u64)
const NONCE_ACCOUNT_SIZE = 80;

// The versions of nonce account data.  Only nonce accounts of the current version can be used by transactions;
// legacy ones must first be upgraded (by the system program's UpgradeNonceAccount).  Accounts that the system program
// initializes now are always of the current version.
const NONCE_VERSION_LEGACY = 0;
const NONCE_VERSION_CURRENT = 1;

// The states of nonce account data
const NONCE_STATE_UNINITIALIZED = 0;
const NONCE_STATE_INITIALIZED = 1;

// The system program's instruction codes (the u32 enum discriminant of its bincode encoded instructions) that are
// used here
const SYSTEM_INSTRUCTION_TRANSFER = 2;
const SYSTEM_INSTRUCTION_CREATE_ACCOUNT_WITH_SEED = 3;
const SYSTEM_INSTRUCTION_ADVANCE_NONCE_ACCOUNT = 4;
const SYSTEM_INSTRUCTION_WITHDRAW_NONCE_ACCOUNT = 5;
const SYSTEM_INSTRUCTION_INITIALIZE_NONCE_ACCOUNT = 6;
const SYSTEM_INSTRUCTION_ALLOCATE_WITH_SEED = 9;


// Returns the address that the system program's CreateAccountWithSeed (and the other "with seed" instructions) gives
// to an account made from base_address, seed (a string of at most 32 bytes of UTF-8), and owner_address: the SHA-256
// hash of the base's address, the seed, and the owner's address.  This is the Solana runtime's
// Pubkey::create_with_seed, which, like it, refuses an owner whose address ends with the marker that program derived
// addresses are hashed with (which could otherwise give an address that collides with a program derived address).
function create_address_with_seed(base_address, seed, owner_address)
{
    let seed_bytes = utf8_to_bytes(seed);
    if (seed_bytes.length > MAX_SEED_LENGTH) {
        throw new Error("Seed is longer than " + MAX_SEED_LENGTH + " bytes");
    }

    let owner_bytes = address_to_bytes(owner_address);
    let marker = utf8_to_bytes("ProgramDerivedAddress");
    let tail = owner_bytes.subarray(owner_bytes.length - marker.length);
    if (tail.every((byte, i) => byte == marker[i])) {
        throw new Error("Illegal owner for an address with seed: " + owner_address);
    }

    return base58_encode(sha256([ ...address_to_bytes(base_address), ...seed_bytes, ...owner_bytes ]));
}


// Returns the seed of the wallet's nonce account number index (0 if not given; see "Durable nonce accounts" above)
function get_nonce_account_seed(index)
{
    index = (index == null) ? 0 : Number(index);
    if (!Number.isInteger(index) || (index < 0) || (index >= MAX_NONCE_ACCOUNTS)) {
        throw new Error("Invalid nonce account number: " + index);
    }

    // Number 0 keeps the seed that the wallet's single nonce account has always had
    return (index == 0) ? NONCE_ACCOUNT_SEED : (NONCE_ACCOUNT_SEED + "-" + index);
}


// Returns the address of nonce account number index (0 if not given) of the wallet at wallet_address (see "Durable
// nonce accounts" above)
function get_nonce_account_address(wallet_address, index)
{
    return create_address_with_seed(to_address(wallet_address), get_nonce_account_seed(index),
                                    g_system_program_address);
}


// Decodes the data (a Uint8Array) of a nonce account.  Returns null if it is not the size of a nonce account's data,
// otherwise:
//
// {
//     version : NONCE_VERSION_LEGACY or NONCE_VERSION_CURRENT (or another number, for a version unknown to this SDK),
//     initialized : true if the nonce account is initialized; if not, none of the following fields are present,
//     authority_address : the address of the account that must sign to use or close the nonce account,
//     nonce : the nonce value, a base58 string, which a transaction names in place of a recent blockhash,
//     lamports_per_signature : the fee per signature (a BigInt) when the nonce value was set
// }
function decode_nonce_account(data)
{
    if ((data == null) || (data.length != NONCE_ACCOUNT_SIZE)) {
        return null;
    }

    let nonce_account = {
        version : buffer_le_u32(data, 0),
        initialized : (buffer_le_u32(data, 4) == NONCE_STATE_INITIALIZED)
    };

    if (nonce_account.initialized) {
        nonce_account.authority_address = buffer_address(data, 8);
        nonce_account.nonce = buffer_address(data, 40);
        nonce_account.lamports_per_signature = buffer_le_u64(data, 72);
    }

    return nonce_account;
}


// Returns a system program instruction with the given accounts and data (an array of bytes)
function make_system_instruction(accounts, data)
{
    return { programAddress : g_system_program_address, accounts : accounts, data : Uint8Array.from(data) };
}


// The compute budget program, whose instructions set a transaction's compute unit limit and its price (the priority
// fee).  Some wallets (Phantom among them) add these to a transaction that has none before signing it, which changes
// the transaction that the person reviewed; a transaction that already has them is left alone.  So a transaction
// for such a wallet to sign is made with them (Wallet.set_compute_unit_price).
const COMPUTE_BUDGET_PROGRAM_ADDRESS = "ComputeBudget111111111111111111111111111111";
// What the runtime allows each instruction when a transaction sets no limit, and the most a transaction may have
const DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION = 200000;
const MAX_COMPUTE_UNITS = 1400000;

// Returns the compute budget instructions for a transaction of instruction_count other instructions, at
// unit_price_micro_lamports (a BigInt or number) per compute unit: { instructions (SetComputeUnitLimit then
// SetComputeUnitPrice, to go first in the transaction), unit_limit, fee_lamports (the priority fee that they cost, at
// most, as a BigInt) }.  The limit is what the runtime would allow without them, so that nothing that ran before
// runs short; the priority fee is charged on the limit, not on the units used.
function make_compute_budget_instructions(instruction_count, unit_price_micro_lamports)
{
    let unit_limit = Math.min(MAX_COMPUTE_UNITS, DEFAULT_COMPUTE_UNITS_PER_INSTRUCTION * Math.max(1, instruction_count));
    let price = BigInt(unit_price_micro_lamports);
    let program = to_address(COMPUTE_BUDGET_PROGRAM_ADDRESS);
    return {
        instructions : [
            { programAddress : program, accounts : [ ], data : Uint8Array.from([ 2, ...u32_to_le_bytes(unit_limit) ]) },
            { programAddress : program, accounts : [ ], data : Uint8Array.from([ 3, ...u64_to_le_bytes(price) ]) }
        ],
        unit_limit : unit_limit,
        // Micro-lamports, rounded up to whole lamports, as the runtime charges them
        fee_lamports : (BigInt(unit_limit) * price + 999999n) / 1000000n
    };
}


// Returns the bincode encoding of a string, as the system program's instructions encode their seeds: its length in
// bytes, as a u64, and then its UTF-8 bytes
function bincode_string_bytes(str)
{
    let bytes = utf8_to_bytes(str);

    return [ ...u64_to_le_bytes(bytes.length), ...bytes ];
}


// Returns the system program's Transfer instruction, which moves lamports (a BigInt, number, or decimal string) from
// from_address (which must sign) to to_address
function make_transfer_instruction(from_address, to_address, lamports)
{
    let accounts = [
        // The account that pays, which must sign
        account_meta(from_address, true, true),
        // The account that receives
        account_meta(to_address, false, true)
    ];

    return make_system_instruction(accounts, [ ...u32_to_le_bytes(SYSTEM_INSTRUCTION_TRANSFER),
                                               ...u64_to_le_bytes(lamports) ]);
}


// Returns the system program's CreateAccountWithSeed instruction, which creates the account at the address that
// create_address_with_seed(base_address, seed, owner_address) gives, holding lamports, with space bytes of data, and
// owned by owner_address.  funding_address pays the lamports, and base_address must sign; both sign, and they may be
// the same.  The account must not already hold any lamports.
function make_create_account_with_seed_instruction(funding_address, base_address, seed, lamports, space, owner_address)
{
    let accounts = [
        // The account that pays for the new account, which must sign
        account_meta(funding_address, true, true),
        // The new account
        account_meta(create_address_with_seed(base_address, seed, owner_address), false, true),
        // The base of the new account's address, which must sign
        account_meta(base_address, true, false)
    ];

    // The data is the instruction code, the base's address, the seed, the lamports, the space, and the owner
    let data = [ ...u32_to_le_bytes(SYSTEM_INSTRUCTION_CREATE_ACCOUNT_WITH_SEED),
                 ...address_to_bytes(base_address),
                 ...bincode_string_bytes(seed),
                 ...u64_to_le_bytes(lamports),
                 ...u64_to_le_bytes(space),
                 ...address_to_bytes(owner_address) ];

    return make_system_instruction(accounts, data);
}


// Returns the system program's AllocateWithSeed instruction, which gives the account at the address that
// create_address_with_seed(base_address, seed, owner_address) gives space bytes of data, and owner_address as owner.
// The account must belong to the system program and have no data; base_address must sign.  Unlike
// CreateAccountWithSeed, this works for an account that already holds lamports.
function make_allocate_with_seed_instruction(base_address, seed, space, owner_address)
{
    let accounts = [
        // The account to allocate
        account_meta(create_address_with_seed(base_address, seed, owner_address), false, true),
        // The base of the account's address, which must sign
        account_meta(base_address, true, false)
    ];

    // The data is the instruction code, the base's address, the seed, the space, and the owner
    let data = [ ...u32_to_le_bytes(SYSTEM_INSTRUCTION_ALLOCATE_WITH_SEED),
                 ...address_to_bytes(base_address),
                 ...bincode_string_bytes(seed),
                 ...u64_to_le_bytes(space),
                 ...address_to_bytes(owner_address) ];

    return make_system_instruction(accounts, data);
}


// Returns the system program's InitializeNonceAccount instruction, which makes the account at nonce_address (a
// system program account with NONCE_ACCOUNT_SIZE bytes of uninitialized data, holding at least its rent exempt
// minimum) a nonce account whose authority is authority_address, and sets its first nonce value
function make_initialize_nonce_account_instruction(nonce_address, authority_address)
{
    let accounts = [
        // The nonce account
        account_meta(nonce_address, false, true),
        // The recent blockhashes sysvar, from which the nonce value is made
        account_meta(g_recent_blockhashes_sysvar_address, false, false),
        // The rent sysvar, with which the account is checked to be rent exempt
        account_meta(g_rent_sysvar_address, false, false)
    ];

    return make_system_instruction(accounts, [ ...u32_to_le_bytes(SYSTEM_INSTRUCTION_INITIALIZE_NONCE_ACCOUNT),
                                               ...address_to_bytes(authority_address) ]);
}


// Returns the system program's AdvanceNonceAccount instruction, which a transaction that uses the nonce of the
// account at nonce_address must have as its first instruction; authority_address, the nonce account's authority,
// must sign.  shinobi_immortals.js has @solana/kit add this instruction (with @solana/kit's
// setTransactionMessageLifetimeUsingDurableNonce), so this is only for projects that build their transactions
// themselves.
function make_advance_nonce_account_instruction(nonce_address, authority_address)
{
    let accounts = [
        // The nonce account
        account_meta(nonce_address, false, true),
        // The recent blockhashes sysvar, from which the new nonce value is made
        account_meta(g_recent_blockhashes_sysvar_address, false, false),
        // The nonce account's authority, which must sign
        account_meta(authority_address, true, false)
    ];

    return make_system_instruction(accounts, u32_to_le_bytes(SYSTEM_INSTRUCTION_ADVANCE_NONCE_ACCOUNT));
}


// Returns the system program's WithdrawNonceAccount instruction, which moves lamports (a BigInt, number, or decimal
// string) from the nonce account at nonce_address to to_address; authority_address, the nonce account's authority,
// must sign.  Withdrawing all of its lamports closes the nonce account; otherwise it must be left with at least its
// rent exempt minimum.  The system program refuses to close a nonce account whose nonce value was set in the current
// slot (as it is by a transaction that used it in that slot), so closing one just after using it can fail, and needs
// only to be tried again a moment later.
function make_withdraw_nonce_account_instruction(nonce_address, authority_address, to_address, lamports)
{
    let accounts = [
        // The nonce account
        account_meta(nonce_address, false, true),
        // The account that receives the lamports
        account_meta(to_address, false, true),
        // The recent blockhashes sysvar
        account_meta(g_recent_blockhashes_sysvar_address, false, false),
        // The rent sysvar, with which what is left in the account is checked to be rent exempt
        account_meta(g_rent_sysvar_address, false, false),
        // The nonce account's authority, which must sign
        account_meta(authority_address, true, false)
    ];

    return make_system_instruction(accounts, [ ...u32_to_le_bytes(SYSTEM_INSTRUCTION_WITHDRAW_NONCE_ACCOUNT),
                                               ...u64_to_le_bytes(lamports) ]);
}


// Stake accounts made from SOL ---------------------------------------------------------------------------------------
//
// An Immortal can be bound with SOL from the wallet rather than with a stake account that the wallet already has: one
// transaction creates a stake account, initializes it with the wallet as its stake and withdraw authorities and no
// lockup, and binds it (make_create_stake_account_instructions, then make_bind_instruction).  Bind accepts a stake
// account that is only initialized, and delegates it to Shinobi Systems itself (program/user/user_bind.c), so the
// stake account is never delegated anywhere else.
//
// Such a stake account is at an address derived from the wallet's address (with the system program's
// CreateAccountWithSeed, owned by the stake program), as the wallet's nonce accounts are, rather than at the address
// of a new key pair: so the wallet is the transaction's only signer, which offline signing (where nobody else is
// there to sign) and durable nonces (where the transaction may be signed long after it is made) need.  The seeds are
// numbered (STAKE_ACCOUNT_SEED + "-" + the number); each binding takes the lowest number whose address holds no
// account (Wallet.make_bind_with_sol_instructions in shinobi_immortals.js finds it).  Once released, the stake account
// is the wallet's like any other, and stays at its address until the wallet closes it; so a wallet that binds with SOL
// again uses the next number.
//
// The stake account is found again as any of the wallet's stake accounts are (Wallet.get_stakes: the wallet is its
// withdraw authority, or a bound Immortal of the wallet names it), so its number need not be remembered.

// The seed from which the addresses of stake accounts made from SOL are derived (with the wallet's address as base,
// and the stake program as owner), followed by "-" and the account's number.  Changing it changes nothing for existing
// accounts (they are found without it), but the next number would start again from 0.
const STAKE_ACCOUNT_SEED = "shinobi-immortals-stake";

// The largest number that a stake account made from SOL may have, so that its seed fits in the 32 bytes allowed
// (STAKE_ACCOUNT_SEED, "-", and up to 8 digits)
const MAX_STAKE_ACCOUNT_NUMBER = 99999999;

// The size of a stake account's data (the stake program's StakeStateV2)
const STAKE_ACCOUNT_SIZE = 200;

// The stake program's instruction code (the u32 enum discriminant of its bincode encoded instructions) for Initialize
const STAKE_INSTRUCTION_INITIALIZE = 0;


// Returns the seed of the stake account made from SOL with number index (see "Stake accounts made from SOL" above)
function get_stake_account_seed(index)
{
    index = Number(index);
    if (!Number.isInteger(index) || (index < 0) || (index > MAX_STAKE_ACCOUNT_NUMBER)) {
        throw new Error("Invalid stake account number: " + index);
    }

    return STAKE_ACCOUNT_SEED + "-" + index;
}


// Returns the address of the stake account made from SOL with number index of the wallet at wallet_address (see "Stake
// accounts made from SOL" above)
function get_stake_account_address(wallet_address, index)
{
    return create_address_with_seed(to_address(wallet_address), get_stake_account_seed(index),
                                    g_stake_program_address);
}


// Returns the stake program's Initialize instruction, which makes the stake account at stake_address (which must
// belong to the stake program, have STAKE_ACCOUNT_SIZE bytes of data, all zero, and be rent exempt) an initialized
// stake account, with staker_address as its stake authority, withdrawer_address as its withdraw authority, and no
// lockup.  Nobody need sign it.
function make_initialize_stake_instruction(stake_address, staker_address, withdrawer_address)
{
    let accounts = [
        // The stake account
        account_meta(stake_address, false, true),
        // The rent sysvar, with which the account is checked to be rent exempt
        account_meta(g_rent_sysvar_address, false, false)
    ];

    // The data is the instruction code, the authorities (Authorized: the staker, then the withdrawer), and the lockup
    // (Lockup: unix_timestamp, epoch, and custodian), which is all zeros for no lockup
    let data = [ ...u32_to_le_bytes(STAKE_INSTRUCTION_INITIALIZE),
                 ...address_to_bytes(staker_address),
                 ...address_to_bytes(withdrawer_address),
                 ...u64_to_le_bytes(0),
                 ...u64_to_le_bytes(0),
                 ...new Uint8Array(32) ];

    return { programAddress : g_stake_program_address, accounts : accounts, data : Uint8Array.from(data) };
}


// Returns the instructions that create the stake account made from SOL with number index of the wallet at
// wallet_address, holding stake_lamports to delegate plus rent_exempt_minimum (the rent exempt minimum of
// STAKE_ACCOUNT_SIZE bytes, which the stake program keeps back from the delegation), with the wallet as its stake and
// withdraw authorities and no lockup: the system program's CreateAccountWithSeed, paid for by the wallet (which must
// sign, as the base of the address), and the stake program's Initialize.  The amounts may be BigInts, numbers, or
// decimal strings.  The account must not exist yet; anything at its address, even lamports sent there, makes
// CreateAccountWithSeed fail.
function make_create_stake_account_instructions(wallet_address, index, stake_lamports, rent_exempt_minimum)
{
    let stake_address = get_stake_account_address(wallet_address, index);

    return [
        make_create_account_with_seed_instruction(wallet_address, wallet_address, get_stake_account_seed(index),
                                                  BigInt(stake_lamports) + BigInt(rent_exempt_minimum),
                                                  STAKE_ACCOUNT_SIZE, g_stake_program_address),
        make_initialize_stake_instruction(stake_address, wallet_address, wallet_address)
    ];
}


// Returns, as a BigInt number of lamports, how much must be transferred to a stake account before Bind would accept it,
// or 0 if it already holds enough.  Bind delegates an undelegated or deactivated stake account to Shinobi Systems, and
// deactivates one that is delegated to another validator so that it can be delegated to Shinobi Systems later; either
// way it must hold at least the stake program's minimum delegation, beyond its rent exempt reserve.  If it does not,
// Bind fails: with the stake program's error 12 (InsufficientDelegation) if it is not actively delegated, and with the
// Shinobi Immortals program's error 1049 (StakeTooSmall) if it is actively delegated to another validator.  A stake
// account that is actively delegated to Shinobi Systems is left as it is by Bind, so it can hold any amount.
//
// The stake account is given by:
//     lamports : all that it holds,
//     rent_exempt_reserve : its own rent exempt reserve, from its data (not the current rent exempt minimum),
//     delegated_vote_address : the vote account that it is delegated to, or null if it has never been delegated,
//     deactivation_epoch : its delegation's deactivation epoch; ignored if delegated_vote_address is null
// minimum_delegation is what RpcConnection.get_stake_minimum_delegation returns, and vote_address is the cluster's
// Shinobi Systems vote account (see g_shinobi_systems_vote_address, the default).  The amounts and the epoch may be
// BigInts or decimal strings.
function compute_bind_stake_shortfall({ lamports, rent_exempt_reserve, delegated_vote_address, deactivation_epoch },
                                      minimum_delegation, vote_address)
{
    // An active delegation is one whose deactivation epoch is the largest u64
    if ((delegated_vote_address != null) &&
        (delegated_vote_address == (vote_address ?? g_shinobi_systems_vote_address)) &&
        (BigInt(deactivation_epoch) == 0xffffffffffffffffn)) {
        return 0n;
    }

    let needed = BigInt(rent_exempt_reserve) + BigInt(minimum_delegation);

    return (BigInt(lamports) < needed) ? (needed - BigInt(lamports)) : 0n;
}


// Byte encoding and decoding -----------------------------------------------------------------------------------------


function buffer_le_u64(buffer, offset)
{
    let ret = BigInt(0);

    for (let i = 8; i > 0; i -= 1) {
        ret = ret * 256n;
        ret += BigInt((buffer[offset + (i - 1)] & 0xFF));
    }

    return ret;
}


function buffer_le_s64(buffer, offset)
{
    return BigInt.asIntN(64, buffer_le_u64(buffer, offset));
}


// Reads a little-endian u32.  JavaScript bitwise operators work on signed 32-bit values (and take shift counts modulo
// 32), so the most significant byte is shifted by 24, and the final ">>> 0" turns the signed result into an unsigned
// one, so that values >= 2^31 are not negative.
function buffer_le_u32(buffer, offset)
{
    return ((((buffer[offset + 0] & 0xFF) <<  0) |
             ((buffer[offset + 1] & 0xFF) <<  8) |
             ((buffer[offset + 2] & 0xFF) << 16) |
             ((buffer[offset + 3] & 0xFF) << 24)) >>> 0);
}


function buffer_le_u16(buffer, offset)
{
    return (((buffer[offset + 0] & 0xFF) << 0) |
            ((buffer[offset + 1] & 0xFF) << 8));
}


function buffer_sha256(buffer, offset)
{
    return bytes_to_hex(buffer.subarray(offset, offset + 32));
}


function buffer_address(buffer, offset)
{
    return base58_encode(buffer.subarray(offset, offset + 32));
}


function buffer_string(buffer, offset, length)
{
    let result = new TextDecoder("utf-8").decode(buffer.slice(offset, offset + length));

    // To remove extra nulls, or add a null if one wasn't present
    let index = result.indexOf('\0');

    if (index >= 0) {
        return result.substring(0, index);
    }
    else {
        return result + '\0';
    }
}


// Returns the 4 little-endian bytes of a u32.  ">>>" (unsigned shift) is used so that values >= 2^31 are handled
// correctly.
function u32_to_le_bytes(u)
{
    return [ (u >>>  0) & 0xFF,
             (u >>>  8) & 0xFF,
             (u >>> 16) & 0xFF,
             (u >>> 24) & 0xFF ];
}


// Returns the 8 little-endian bytes of a u64.  u may be a BigInt, a number, or a decimal string (use a string or a
// BigInt for values that do not fit in 53 bits).  Throws if u is negative or does not fit in 64 bits.
function u64_to_le_bytes(u)
{
    let value = BigInt(u);

    if ((value < 0n) || (value > 0xFFFFFFFFFFFFFFFFn)) {
        throw new Error("Value out of u64 range: " + u);
    }

    let ret = [ ];

    for (let i = 0; i < 8; i += 1) {
        ret.push(Number(value & 0xFFn));
        value >>= 8n;
    }

    return ret;
}


function u16_to_le_bytes(u)
{
    return [ (u >>  0) & 0xFF,
             (u >>  8) & 0xFF ];
}


// Returns the 32 bytes of a SHA-256, given as a 64 character hex string or as 32 bytes (an array, Uint8Array, or
// Buffer).  Throws if it is neither.
function sha256_to_bytes(sha256)
{
    if (typeof(sha256) == "string") {
        if (!/^[0-9a-fA-F]{64}$/.test(sha256)) {
            throw new Error("Invalid SHA-256 hex string: " + sha256);
        }
        return [ ...hex_to_bytes(sha256) ];
    }

    if ((sha256 == null) || (sha256.length != 32)) {
        throw new Error("A SHA-256 must be 32 bytes");
    }

    return [ ...sha256 ];
}


// Returns the bytes of a fixed size C string field of length bytes: the UTF-8 encoding of str, padded with zero bytes
// to length.  A string that fills the field has no terminating zero, as in the program.  Throws if the UTF-8 encoding
// of str is longer than length.
function c_string_to_bytes(str, length)
{
    let bytes = [ ...utf8_to_bytes(str) ];

    if (bytes.length > length) {
        throw new Error("String is longer than " + length + " bytes: " + str);
    }

    while (bytes.length < length) {
        bytes.push(0);
    }

    return bytes;
}


// Exports ------------------------------------------------------------------------------------------------------------

export {
    LAMPORTS_PER_SOL,
    base58_encode,
    base58_decode,
    to_address,
    address_to_bytes,
    utf8_to_bytes,
    bytes_to_hex,
    hex_to_bytes,
    sha256,
    is_on_curve,
    sha512,
    ed25519_verify,
    create_program_address,
    find_pda,
    AccountRole,
    account_meta,
    make_instruction,
    g_system_program_address,
    g_self_program_address,
    g_metaplex_program_address,
    g_spl_token_program_address,
    g_spl_associated_token_program_address,
    g_stake_program_address,
    g_config_program_address,
    g_validator_info_address,
    g_program_authority_address,
    g_program_state_address,
    g_shinobi_systems_vote_address,
    g_ki_mint_address,
    g_ki_metadata_address,
    g_bid_marker_mint_address,
    g_bid_marker_metadata_address,
    g_reference_stake_address,
    g_rent_sysvar_address,
    g_clock_sysvar_address,
    g_stake_history_sysvar_address,
    g_stake_config_address,
    g_epoch_rewards_sysvar_address,
    INSTRUCTION_INITIALIZE,
    INSTRUCTION_SET_ADMIN,
    INSTRUCTION_CREATE_BLOCK,
    INSTRUCTION_ADD_ENTRIES_TO_BLOCK,
    INSTRUCTION_SET_METADATA_BYTES,
    INSTRUCTION_UNVEIL_ENTRIES,
    INSTRUCTION_ADD_WHITELIST_ENTRIES,
    INSTRUCTION_DELETE_WHITELIST,
    INSTRUCTION_WITHDRAW_EXCESS,
    INSTRUCTION_BUY,
    INSTRUCTION_REFUND,
    INSTRUCTION_BID,
    INSTRUCTION_CLAIM_LOSING,
    INSTRUCTION_BIND,
    INSTRUCTION_RELEASE,
    INSTRUCTION_THAW,
    INSTRUCTION_HARVEST,
    INSTRUCTION_LEVEL_UP,
    INSTRUCTION_SETTLE_WINNING_BID,
    INSTRUCTION_DELEGATE,
    INSTRUCTION_UPDATE_EPOCHS_BOUND,
    INSTRUCTION_MEASURE_REWARD_RATE,
    INSTRUCTION_REAUTHORIZE,
    ACCOUNT_TYPE_AUTHORITY,
    WithdrawExcessAccountType,
    get_metaplex_metadata_address,
    get_block_address,
    get_whitelist_address,
    get_entry_mint_address,
    get_entry_address,
    get_entry_token_address,
    get_associated_token_address,
    get_bid_marker_token_address,
    get_bid_address,
    entry_address_of,
    block_address_of,
    decode_program_state,
    decode_authority,
    decode_block,
    decode_entry,
    SUMMARY_FORMAT_VERSION,
    make_summary,
    make_summary_incremental,
    decode_summary,
    KI_HARVEST_RETENTION_ONE,
    compute_ki_harvest,
    compute_retained_ki_harvest,
    compute_ki_harvest_retention,
    compute_effective_stake_earnings,
    compute_price,
    compute_minimum_bid,
    REWARD_RATE_ONE,
    REWARD_RATE_MIN,
    REWARD_RATE_MAX,
    compute_measured_reward_rate,
    compute_updated_reward_rate,
    compute_reward_rate_bps,
    level_up_reward_bps,
    LEVEL_CREDIT_WINDOW_SECONDS,
    LEVEL_CREDIT_WINDOWS_PER_YEAR,
    LEVEL_CREDIT_SCALE,
    LEVEL_1_CREDITS,
    MAX_LEVEL,
    compute_level_credit_window,
    compute_level_requirement,
    compute_level_credits,
    compute_level_credits_ki_needed,
    compute_level_up,
    compute_levelling_forecast,
    excess_of,
    make_initialize_instruction,
    make_set_admin_instruction,
    MAX_GROUPS,
    MAX_BLOCKS_PER_GROUP,
    MAX_BLOCK_ENTRIES,
    make_create_block_instruction,
    make_add_entries_to_block_instruction,
    make_set_metadata_bytes_instruction,
    make_unveil_entries_instruction,
    MAX_WHITELIST_ADD_ENTRIES,
    make_add_whitelist_entries_instruction,
    make_delete_whitelist_instruction,
    make_withdraw_excess_instruction,
    make_buy_instruction,
    make_refund_instruction,
    make_bid_instruction,
    make_claim_losing_instruction,
    make_bind_instruction,
    make_release_instruction,
    make_thaw_instruction,
    make_harvest_instruction,
    make_level_up_instruction,
    make_settle_winning_bid_instruction,
    make_delegate_instruction,
    make_update_epochs_bound_instruction,
    make_measure_reward_rate_instruction,
    make_reauthorize_instruction,
    g_recent_blockhashes_sysvar_address,
    NONCE_ACCOUNT_SEED,
    MAX_NONCE_ACCOUNTS,
    get_nonce_account_seed,
    NONCE_ACCOUNT_SIZE,
    NONCE_VERSION_LEGACY,
    NONCE_VERSION_CURRENT,
    create_address_with_seed,
    get_nonce_account_address,
    decode_nonce_account,
    make_transfer_instruction,
    make_compute_budget_instructions,
    COMPUTE_BUDGET_PROGRAM_ADDRESS,
    make_create_account_with_seed_instruction,
    make_allocate_with_seed_instruction,
    make_initialize_nonce_account_instruction,
    make_advance_nonce_account_instruction,
    make_withdraw_nonce_account_instruction,
    STAKE_ACCOUNT_SEED,
    MAX_STAKE_ACCOUNT_NUMBER,
    STAKE_ACCOUNT_SIZE,
    get_stake_account_seed,
    get_stake_account_address,
    make_initialize_stake_instruction,
    make_create_stake_account_instructions,
    compute_bind_stake_shortfall,
    buffer_le_u64,
    buffer_le_s64,
    buffer_le_u32,
    buffer_le_u16,
    buffer_sha256,
    buffer_address,
    buffer_string,
    u32_to_le_bytes,
    u64_to_le_bytes,
    u16_to_le_bytes,
    sha256_to_bytes,
    c_string_to_bytes
};
