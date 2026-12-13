import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { ReadableStream } from "node:stream/web";
import { test } from "node:test";
import vm from "node:vm";

// Run: node --experimental-vm-modules --test tests/content-persistence.test.mjs
// The actual content module is exercised against isolated storage doubles.
const source = stripTypeScriptTypes(await readFile(new URL("../src/lib/content.ts", import.meta.url), "utf8"));
const defaults = {
  hero: { kicker: "שורה מקורית", title: "כותרת מקורית", subtitle: "פסקה מקורית", stats: [] },
  about: { image: "/old.jpg", text: "אודות" },
  programs: { items: [{ id: "p", price: "100", name: "מסלול" }] },
  certificates: { items: [{ id: "c", image: "/uploads/c.jpg" }] },
  contact: { socials: [{ label: "Instagram", href: "https://example.com/" }], email: "old@example.com" },
  faq: { items: [{ answer: "תשובה מקורית" }] },
};
const plain = (x) => JSON.parse(JSON.stringify(x));
async function setup({ hosted = true, token = hosted, initial = null } = {}) {
  let file = JSON.stringify(defaults);
  let blob = initial === null ? null : JSON.stringify(initial);
  const state = { reads: 0, writes: 0, failed: false, skipWrite: false, failAfterWrite: false, cacheFlags: [] };
  const logs = [];
  const context = vm.createContext({
    Response, ErrorOptions: undefined,
    process: { cwd: () => "/test", env: { VERCEL: hosted ? "1" : undefined, BLOB_READ_WRITE_TOKEN: token ? "fake" : undefined } },
    console: { error: (...x) => logs.push(x) },
  });
  const deps = {
    "node:fs": { promises: { readFile: async () => file, writeFile: async (_p, value) => { file = value; } } },
    "node:path": { default: path },
    "@vercel/blob": {
      async get(_name, options) {
        state.reads++; state.cacheFlags.push(options.useCache);
        if (state.failed) throw new Error("read failed");
        if (blob === null) return null;
        const value = blob;
        return { statusCode: 200, stream: new ReadableStream({
          start(controller) { controller.enqueue(new TextEncoder().encode(value)); controller.close(); },
        }) };
      },
      async put(_name, value) {
        state.writes++;
        if (!state.skipWrite) blob = value;
        if (state.failAfterWrite) state.failed = true;
      },
    },
  };
  const content = new vm.SourceTextModule(source, { context });
  await content.link((name) => new vm.SyntheticModule(Object.keys(deps[name]), function () {
    for (const [key, value] of Object.entries(deps[name])) this.setExport(key, value);
  }, { context }));
  await content.evaluate();
  return { ...content.namespace, state, logs, raw: () => blob };
}
test("legacy visual contents stay put before the first edited save, then all sections persist", async () => {
  const old = plain(defaults);
  old.hero.kicker = "שורה ישנה שהוסתרה באתר";
  old.hero.subtitle = "פסקה שמורה קיימת";
  old.programs.items[0].price = "80";
  const s = await setup({ initial: old });
  const before = plain(await s.getContent({ forEditing: true }));
  assert.equal(before.hero.kicker, defaults.hero.kicker);
  assert.equal(before.hero.subtitle, old.hero.subtitle);
  assert.equal(before.programs.items[0].price, "100");
  assert.equal(s.state.writes, 0);
  const next = plain(before);
  next.hero.kicker = "מגיל 12 | באזור ירושלים ובאונליין";
  next.hero.subtitle = "פסקת בדיקה";
  next.programs.items[0].price = "149";
  next.certificates.items[0].image = "/new-certificate.png";
  next.about.image = "/new-about.png";
  next.contact.socials = [];
  next.faq.items[0].answer = "תשובת בדיקה";
  await s.writeContent(next);
  assert.deepEqual(plain(await s.getContent({ forEditing: true })), next);
  assert.deepEqual(plain(await s.getContent()), next);
  assert.equal(JSON.parse(s.raw())._adminContentVersion, 1);
  assert.equal(s.state.cacheFlags.every(x => x === false), true);
});
test("storage read failure keeps public page available but blocks editor and overwrites", async () => {
  const s = await setup({ initial: defaults });
  s.state.failed = true;
  assert.deepEqual(plain(await s.getContent()), defaults);
  assert.equal(s.logs.length, 1);
  await assert.rejects(s.getContent({ forEditing: true }), /Could not read/);
  await assert.rejects(s.writeContent(defaults), /Could not read/);
  assert.equal(s.state.writes, 0);
});
test("a provider acknowledging a write without retaining it cannot return success", async () => {
  const s = await setup({ initial: defaults });
  s.state.skipWrite = true;
  await assert.rejects(s.writeContent(defaults), /Could not verify/);
});
test("a connection failure at readback cannot return success", async () => {
  const s = await setup({ initial: defaults });
  s.state.failAfterWrite = true;
  await assert.rejects(s.writeContent(defaults), /Could not read/);
});
test("an empty store can initialize and local editing stays independent", async () => {
  const s = await setup();
  assert.deepEqual(plain(await s.getContent({ forEditing: true })), defaults);
  await s.writeContent(defaults);
  const local = await setup({ hosted: false });
  const next = plain(defaults);
  next.hero.kicker = "שינוי מקומי";
  await local.writeContent(next);
  assert.deepEqual(plain(await local.getContent({ forEditing: true })), next);
  assert.equal(local.state.reads, 0);
});
test("a deployed editor without persistent storage cannot accept edits", async () => {
  const s = await setup({ hosted: true, token: false });
  await assert.rejects(s.getContent({ forEditing: true }), /not connected/);
  await assert.rejects(s.writeContent(defaults), /BLOB_REQUIRED/);
  assert.deepEqual(plain(await s.getContent()), defaults);
});
