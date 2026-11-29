const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ButtonReports, HeadsetButton } = require("../../src/helpers/headsetButton");

const call = "1234:5678:000b:0005:02";
const media = "1234:5678:000c:0001:01";
const state = (collection, value, handle = "ab") => ["state", handle, collection, value].join(" ");

test("held and released media buttons fire once per real press", () => {
  const r = new ButtonReports();
  const pressed = state(media, "000c:00cd");
  assert.deepEqual(r.consume(pressed), [media + "/000c:00cd"]);
  assert.deepEqual(r.consume(pressed), []);
  assert.deepEqual(r.consume(state(media, "zero")), []);
  assert.deepEqual(r.consume(pressed), [media + "/000c:00cd"]);
});

test("only an otherwise empty telephony headset report qualifies for pulse learning", () => {
  const r = new ButtonReports();
  assert.deepEqual(r.consume(state(media, "zero")), []);
  assert.deepEqual(r.consume(state(call, "zero")), [call + "/pulse"]);
  assert.deepEqual(r.consume(state(call, "000b:0020")), [call + "/000b:0020"]);
  assert.deepEqual(r.consume(state(call, "zero")), []);
  assert.deepEqual(r.consume(state(call, "other", "ff")), []);
  assert.deepEqual(r.consume(state(call, "zero", "ff")), []);
  assert.deepEqual(r.consume(state("1234:5678:000b:0001:02", "zero")), []);
});

test("an explicitly bound pulse recovers after a named button or status, without firing on its release", () => {
  let now = 2000;
  const decoder = new ButtonReports(() => now);
  const bound = call + "/pulse";
  for (const nonzero of ["000b:0020", "other"]) {
    decoder.consume(state(call, nonzero), bound);
    now += 1500; // even a long-held named control cannot trigger on release
    assert.deepEqual(decoder.consume(state(call, "zero"), bound), []);
    now += 50;
    assert.deepEqual(decoder.consume(state(call, "zero"), bound), []);
    now += 800;
    assert.deepEqual(decoder.consume(state(call, "zero")), []); // generic learning stays conservative
    assert.deepEqual(decoder.consume(state(call, "zero"), media + "/pulse"), []);
    assert.deepEqual(decoder.consume(state(call, "zero"), bound), [bound]);
  }
});

test("reconnect ignores initial status while devices and report IDs keep separate state", () => {
  let time = 2000;
  const r = new ButtonReports(() => time);
  r.consume("device ac");
  assert.deepEqual(r.consume(state(call, "zero", "ac")), []);
  assert.deepEqual(r.consume(state(call, "zero", "ad")), [call + "/pulse"]);
  time += 1500;
  assert.deepEqual(r.consume(state(call, "zero", "ac")), [call + "/pulse"]);
  r.consume(state(call, "000b:0020", "ad"));
  const otherReport = call.slice(0, -2) + "03";
  assert.deepEqual(r.consume(state(otherReport, "zero", "ad")), [otherReport + "/pulse"]);
});

test("learning requires two matching presses and confirmation; cancel and failure preserve the old binding", async () => {
  let time = 1000,
    toggles = 0,
    saved = "",
    fail = false;
  const old = media + "/000c:00cd";
  const button = new HeadsetButton({
    binding: old,
    now: () => time,
    changed: () => {},
    toggle: () => toggles++,
    save: async (binding) => {
      if (fail) throw Error("write failed");
      saved = binding;
    },
  });
  button.start = () => {};
  const tap = () => {
    time += 1100;
    button.report(state(call, "zero"));
  };
  await button.action("learn");
  tap();
  assert.equal(button.phase, "repeat");
  button.report(state(call, "zero")); // duplicate in the same tap
  assert.equal(button.phase, "repeat");
  tap();
  assert.equal(button.phase, "confirm");
  tap();
  assert.equal(toggles, 0);
  await button.action("cancel");
  assert.equal(button.binding, old);
  await button.action("learn");
  tap();
  tap();
  fail = true;
  await button.action("use");
  assert.equal(button.binding, old);
  assert.match(button.status().notice, /save/);
  fail = false;
  await button.action("learn");
  tap();
  tap();
  await button.action("use");
  assert.equal(saved, call + "/pulse");
  assert.equal(button.binding, saved);
  tap();
  tap();
  assert.equal(toggles, 2);
  button.report(state("aaaa:bbbb:000b:0005:02", "zero"));
  assert.equal(toggles, 2);
  await button.action("clear");
  assert.equal(saved, "");
  tap();
  assert.equal(toggles, 2);
});
