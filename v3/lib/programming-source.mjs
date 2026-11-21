// SPDX-License-Identifier: GPL-3.0-or-later
// Reviewed source images, identified by complete application content and erased
// application padding. Release labels and files supplied as migration scripts
// cannot authorize a programming transition.
import { assert, sha256 } from './bytes.mjs';
import { NATIVE_SCHEMA, PROGRAMMING_SOURCES } from './programming-registry.mjs';
export async function identifyProgrammingSource({ application, targetManifest, sources = PROGRAMMING_SOURCES }) {
  assert(application instanceof Uint8Array, 'A complete application-slot snapshot is required.');
  const candidates = [...sources];
  if (targetManifest?.programming?.schema === NATIVE_SCHEMA)
    candidates.push({ schema: NATIVE_SCHEMA, applicationBytes: targetManifest.applicationBytes,
      applicationSha256: targetManifest.applicationSha256 });
  for (const identity of candidates) {
    const { applicationBytes: length, applicationSha256 } = identity;
    if (!Number.isSafeInteger(length) || length < 1 || length > application.length ||
      !application.subarray(length).every(byte => byte === 255)) continue;
    if (await sha256(application.subarray(0, length)) === applicationSha256)
      return { schema: identity.schema, applicationBytes: length, applicationSha256 };
  }
  return null;
}
