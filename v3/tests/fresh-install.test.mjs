// SPDX-License-Identifier: GPL-3.0-or-later
// Real published package/engine/archive, synthetic flash, no physical radio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Installer } from '../lib/engine.mjs';
import { verifyArchive } from '../lib/archive.mjs';
import { readFirmware } from '../lib/firmware.mjs';
import { inspectProgramming, planProgrammingReset } from '../lib/programming.mjs';
import { PROGRAMMING_RESET_RANGES, PROGRAMMING_TRANSITIONS, NATIVE_SCHEMA } from '../lib/programming-registry.mjs';
import { APP_START, SECTOR, equal, filled, sha256 } from '../lib/bytes.mjs';
import { DM32_CODEC, prepareDm32Codec } from '../lib/policy.mjs';
import { syntheticCodec } from './codec-fixture.mjs';
import { MemoryFile, MemoryJournal } from './helpers.mjs';

const pin = JSON.parse(await readFile(new URL('../../dependencies.json', import.meta.url), 'utf8')).test_firmware;
const bytes = new Uint8Array(await readFile(new URL('../../' + pin.path, import.meta.url)));
assert.equal(await sha256(bytes), pin.sha256);
const target = await readFirmware(bytes);
class Radio {
  simulated = true; writes = []; failAt = Infinity; resets = 0;
  program = filled(DM32_CODEC.end, 0x27);
  data = filled(0x1000000, 7);
  constructor() { this.program.set(syntheticCodec(), DM32_CODEC.start); }
  get chips() { return { program: { jedec: 'c84014', size: this.program.length }, data: { jedec: 'ef4018', size: this.data.length } }; }
  async read(memory, address, length) { return this[memory].slice(address, address + length); }
  async writeMigration(plan, progress) {
    for (const s of plan) assert(equal(this[s.memory].subarray(s.address, s.address + SECTOR), s.before));
    for (let index = 0; index < plan.length; index++) {
      const { memory, address, data } = plan[index];
      if (index === this.failAt) {
        this[memory].fill(255, address, address + SECTOR); this[memory].set(data.subarray(0, SECTOR / 2), address);
        throw new Error('Synthetic interruption');
      }
      this[memory].set(data, address); this.writes.push({ memory, address });
      await progress({ activity: 'write', done: index + 1, total: plan.length, memory, address, length: SECTOR });
    }
  }
  async applyPlan(plan, progress) { return this.writeMigration(plan, progress); }
  async restartVerified() { this.resets++; }
}
async function setup() {
  const radio = new Radio(), journal = new MemoryJournal(), engine = new Installer({ journal });
  await engine.attach(radio); return { radio, engine, journal };
}
const inReset = address => PROGRAMMING_RESET_RANGES.some(r => address >= r.start && address < r.end);

test('registry supplies bounded reset and preserve transitions without interpreting foreign journal/programming', () => {
  assert(PROGRAMMING_TRANSITIONS.some(t => t.to === NATIVE_SCHEMA && t.action === 'reset'));
  const data = filled(0x1000000, 7), original = data.slice();
  const plan = planProgrammingReset({ data, targetSchema: NATIVE_SCHEMA });
  assert(equal(data, original));
  assert.throws(() => planProgrammingReset({ data, targetSchema: 'future' }), /no reviewed/);
  for (const change of plan.changes) {
    assert(inReset(change.address)); assert(change.after.every(b => b === 255));
    data.set(change.after, change.address);
  }
  for (let address = 0; address < data.length; address += SECTOR)
    assert(equal(data.subarray(address, address + SECTOR), inReset(address) ? filled(SECTOR) : original.subarray(address, address + SECTOR)));
  assert.equal(inspectProgramming({ data }).schema, 'blank');
});
test('unknown/foreign programming offers review, remains write-locked, and requires explicit reset plus new recovery file', async () => {
  const { radio, engine } = await setup();
  await assert.rejects(engine.selectFirmware(bytes), error => error.code === 'programming_format');
  await engine.selectFirmware(bytes, { programming: 'review' });
  assert.equal(engine.state.programming.blocked, true);
  await assert.rejects(engine.install({ firstInstall: true }), /Start new programming/);
  await engine.selectFirmware(bytes, { programming: 'reset' });
  assert.equal(engine.state.programming.reset, true);
  await assert.rejects(engine.install({ firstInstall: true }), /recovery ZIP/);
  const occupied = new MemoryFile(); occupied.bytes = Uint8Array.of(1);
  await assert.rejects(engine.install({ firstInstall: true, recoveryHandle: occupied }), /recovery ZIP/);
  assert.equal(radio.writes.length, 0);
});
test('fresh install saves matching complete original images and changes only reviewed data/app scopes', async () => {
  const { radio, engine } = await setup(), originalProgram = radio.program.slice(), originalData = radio.data.slice();
  await engine.selectFirmware(bytes, { programming: 'reset' });
  const file = new MemoryFile(), receipt = await engine.install({ firstInstall: false, recoveryHandle: file });
  const saved = await verifyArchive(file.bytes);
  assert(equal(saved.images.program, originalProgram)); assert(equal(saved.images.data, originalData));
  assert.equal(receipt.programming.reset, true); assert.equal(receipt.sectorReadbackVerified, true);
  assert.equal(receipt.codec.preserved, true);
  assert(equal(radio.program.subarray(0, APP_START), originalProgram.subarray(0, APP_START)));
  assert(equal(radio.program.subarray(DM32_CODEC.start), originalProgram.subarray(DM32_CODEC.start)));
  assert(equal(radio.program.subarray(APP_START, APP_START + target.application.length), target.application));
  assert.equal(inspectProgramming({ data: radio.data }).schema, 'blank');
  for (let address = 0; address < radio.data.length; address += SECTOR)
    if (!inReset(address)) assert(equal(radio.data.subarray(address, address + SECTOR), originalData.subarray(address, address + SECTOR)));
  assert.deepEqual(radio.writes.at(-1), { memory: 'program', address: APP_START });
});
test('actual private OEM backup installs published r14 with native codec preparation and exact full recovery', { skip: !process.env.DM32_OEM_BACKUP }, async () => {
  const original = await verifyArchive(new Uint8Array(await readFile(process.env.DM32_OEM_BACKUP)));
  const radio = new Radio(); radio.program = original.images.program.slice(); radio.data = original.images.data.slice();
  const prepared = await prepareDm32Codec(radio.program), file = new MemoryFile();
  assert(prepared.prepared, 'This fixture must contain a native OEM codec rather than an already prepared slot.');
  const engine = new Installer({ journal: new MemoryJournal() }); await engine.attach(radio);
  await engine.selectFirmware(bytes, { programming: 'reset' });
  const receipt = await engine.install({ firstInstall: true, recoveryHandle: file });
  const saved = await verifyArchive(file.bytes);
  assert(equal(saved.images.program, original.images.program)); assert(equal(saved.images.data, original.images.data));
  assert(receipt.codec.prepared); assert.equal(receipt.codec.profile, prepared.tag);
  assert(equal(radio.program.subarray(DM32_CODEC.start), prepared.slot));
  assert(equal(radio.program.subarray(0, APP_START), original.images.program.subarray(0, APP_START)));
  for (let a = 0; a < radio.data.length; a += SECTOR)
    if (!inReset(a)) assert(equal(radio.data.subarray(a, a + SECTOR), original.images.data.subarray(a, a + SECTOR)));
  // A cut while preparing the native codec must also have exact rollback.
  const interrupted = new Radio(); interrupted.program = original.images.program.slice(); interrupted.data = original.images.data.slice();
  interrupted.failAt = planProgrammingReset({ data: interrupted.data, targetSchema: NATIVE_SCHEMA }).changes.length;
  const installer = new Installer({ journal: new MemoryJournal() }), recoveryFile = new MemoryFile();
  await installer.attach(interrupted); await installer.selectFirmware(bytes, { programming: 'reset' });
  await assert.rejects(installer.install({ firstInstall: true, recoveryHandle: recoveryFile }), /Synthetic interruption/);
  interrupted.failAt = Infinity;
  const restore = new Installer({ journal: new MemoryJournal() }); await restore.attach(interrupted);
  await restore.restore(recoveryFile.bytes, true, recoveryFile.name);
  assert(equal(interrupted.program, original.images.program)); assert(equal(interrupted.data, original.images.data));
});
test('failed full recovery saves or reopened content leave both chips unwritten', async () => {
  for (const failure of ['save', 'reopen']) {
    const { radio, engine } = await setup(), file = new MemoryFile();
    await engine.selectFirmware(bytes, { programming: 'reset' });
    if (failure === 'save') file.createWritable = async () => { throw new Error('Disk full'); };
    else { const get = file.getFile.bind(file); file.getFile = async () => file.bytes.length ? new Blob([Uint8Array.of(1)]) : get(); }
    await assert.rejects(engine.install({ firstInstall: true, recoveryHandle: file }), /Disk full|differs/);
    assert.equal(radio.writes.length, 0);
  }
});
test('changed settings or firmware invalidate fresh-install review before any write', async () => {
  for (const [memory, address] of [['data', 0x711000], ['program', APP_START]]) {
    const { radio, engine } = await setup(); await engine.selectFirmware(bytes, { programming: 'reset' });
    radio[memory][address] ^= 1;
    await assert.rejects(engine.install({ firstInstall: true, recoveryHandle: new MemoryFile() }), /changed after review/);
    assert.equal(radio.writes.length, 0);
  }
});
test('fresh installation refuses missing codec or unstable full backup before writes', async () => {
  for (const failure of ['codec', 'backup']) {
    const { radio, engine } = await setup(), file = new MemoryFile();
    if (failure === 'codec') radio.program.fill(255, DM32_CODEC.start);
    await engine.selectFirmware(bytes, { programming: 'reset' });
    if (failure === 'backup') {
      const read = radio.read.bind(radio); let passes = 0;
      radio.read = async (memory, address, length) => { const result = await read(memory, address, length);
        if (memory === 'data' && address === 0 && length === radio.data.length && ++passes === 2) result[0] ^= 1;
        return result; };
    }
    await assert.rejects(engine.install({ firstInstall: true, recoveryHandle: file }));
    assert.equal(radio.writes.length, 0); assert.equal(file.bytes.length, 0);
  }
});
test('changed programming while saving full recovery stops before writes', async () => {
  const { radio, engine } = await setup(), file = new MemoryFile();
  await engine.selectFirmware(bytes, { programming: 'reset' });
  const create = file.createWritable.bind(file);
  file.createWritable = async () => { const stream = await create(); const close = stream.close; stream.close = async () => { await close(); radio.data[0x71a000] ^= 1; }; return stream; };
  await assert.rejects(engine.install({ firstInstall: true, recoveryHandle: file }), /changed while saving/);
  assert.equal(radio.writes.length, 0);
});
test('interruptions in reset data, application body and entry restore exact original full images', async () => {
  const resetCount = PROGRAMMING_RESET_RANGES.reduce((n, r) => n + (r.end - r.start) / SECTOR, 0);
  const appCount = (DM32_CODEC.start - APP_START) / SECTOR;
  for (const failAt of [0, 16, resetCount - 1, resetCount + 10, resetCount + appCount - 1]) {
    const { radio, engine } = await setup(), file = new MemoryFile();
    const originalProgram = radio.program.slice(), originalData = radio.data.slice();
    await engine.selectFirmware(bytes, { programming: 'reset' }); radio.failAt = failAt;
    await assert.rejects(engine.install({ firstInstall: true, recoveryHandle: file }), /Synthetic interruption/);
    assert.equal(radio.resets, 0);
    const saved = await verifyArchive(file.bytes);
    assert(equal(saved.images.program, originalProgram)); assert(equal(saved.images.data, originalData));
    radio.failAt = Infinity;
    const recovery = new Installer({ journal: new MemoryJournal() }); await recovery.attach(radio);
    await assert.rejects(recovery.restore(file.bytes, false), /physical radio/);
    await recovery.restore(file.bytes, true, file.name);
    assert(equal(radio.program, originalProgram), String(failAt)); assert(equal(radio.data, originalData), String(failAt));
  }
});
