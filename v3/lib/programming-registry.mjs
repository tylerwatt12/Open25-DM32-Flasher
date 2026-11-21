// SPDX-License-Identifier: GPL-3.0-or-later
// Sole flasher owner of reviewed programming identities, transitions and scopes.
// Firmware packages declare a schema, never executable migration instructions.
export const CLASSIC_R13_SCHEMA = 'classic-r13-rfkv-explicit-tg-v1';
export const NATIVE_SCHEMA = 'rfkv-p25-contact-v1';
const ranges = values => Object.freeze(values.map(([start, end]) => Object.freeze({ start, end })));
export const PROGRAMMING_WRITE_RANGES = ranges([[0x700000, 0x710000], [0x79b000, 0x7ae000], [0x7af000, 0x7cf000]]);
export const PROGRAMMING_RANGES = ranges([[0x700000, 0x710000], [0x719000, 0x71b000],
  // Include the last RX-list page, even though migration never changes lists.
  [0x79b000, 0x7af000], [0x7af000, 0x7cf000]]);
// Native codeplug + RFKV/retired continuation pages, settings ring and journal.
// The DM32 firmware's board map/codeplug reader define these ranges. Erased
// storage is initialized by firmware; the flasher never duplicates its defaults.
export const PROGRAMMING_RESET_RANGES = ranges([[0x700000, 0x710000], [0x711000, 0x71b000], [0x79b000, 0x7cf000]]);
export const PROGRAMMING_SOURCES = Object.freeze([
  Object.freeze({ schema: CLASSIC_R13_SCHEMA, applicationBytes: 315648,
    applicationSha256: 'fc2ccc27576e5d002bc51ecf547bc81960fc329b51f511dcf547f4ed9dd53347' }),
]);
export const PROGRAMMING_TRANSITIONS = Object.freeze([
  Object.freeze({ from: CLASSIC_R13_SCHEMA, to: NATIVE_SCHEMA, action: 'migrate',
    quirks: Object.freeze(['explicit-p25-group-to-contact', 'flatten-rfkv-continuations']) }),
  Object.freeze({ from: NATIVE_SCHEMA, to: NATIVE_SCHEMA, action: 'preserve', quirks: Object.freeze([]) }),
  Object.freeze({ from: 'blank', to: NATIVE_SCHEMA, action: 'preserve', quirks: Object.freeze([]) }),
  Object.freeze({ from: '*', to: NATIVE_SCHEMA, action: 'reset',
    quirks: Object.freeze(['discard-programming-settings-and-journal', 'verified-full-backup-required']) }),
]);
