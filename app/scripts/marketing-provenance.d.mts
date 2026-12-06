/** Hex SHA-256 of a byte buffer or string. */
export declare const sha256: (bytes: string | Uint8Array) => string

/** Fingerprint runtime sources and every capture input, never working-tree dates. */
export declare function captureSourceFingerprint(root: string): string

/** Rejects a capture receipt whose source fingerprint no longer matches. */
export declare function assertCurrentCapture(root: string, receipt: { sourceSha256: string }): void
