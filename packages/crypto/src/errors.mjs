// SPDX-FileCopyrightText: 2026 Inceptless <support@inceptless.com>
// SPDX-License-Identifier: Apache-2.0
/** Every rejection carries a stable code. Nothing in this package signals failure by returning a value. */
export class CryptoError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "CryptoError";
    this.code = code;
  }
}
export const fail = (code, message) => { throw new CryptoError(code, message); };
