// The stream's reader (lib/stream.js): the committed stream, a split chunk, an unknown line, an error line, the site's own tool
// objects, citations and their sources.
// SPDX-License-Identifier: Apache-2.0
//
// The reader runs in the plugin's VM; each case pushes pieces through it with the plugin's test module (tests/stream_run.js)
// over the run mode's module frame.

import { test } from "node:test";
import assert from "node:assert/strict";

import { book, fixture, loadPlugin, sentence } from "./duck_world.mjs";

/** The events and the log lines of the reader over @p pieces, each piece pushed in turn. */
async function readerOver(pieces) {
  const engine = await loadPlugin();
  // A module runs with no host of its own: each host call it makes reaches the case as a `module_op` exit. The plugin's asset read
  // is answered with the plugin's own book.
  engine.onExit("module_op", (frame) =>
    frame.op === "asset.read" ? { ok: true, result: { text: book() }, error_token: "" } : { ok: false, result: null, error_token: "unavailable" });
  try {
    const answer = await engine.module("./tests/stream_run.js", "read", [pieces]);
    assert.equal(answer.error, undefined, answer.error);
    return answer.value;
  } finally {
    engine.stop();
  }
}

/** The text of the delta events of @p events, joined. */
const deltas = (events) => events.filter((e) => e.type === "delta").map((e) => e.text ?? "").join("");

const assistant = (message) => "data: " + JSON.stringify({ action: "success", role: "assistant", model: "m", message }) + "\n\n";
const result = (urls) => "data: " + JSON.stringify({ action: "success", role: "tool-invocation", state: "result", toolCallId: "c",
  result: "TOOL-RESULT-TEXT", data: { version: 1, urls } }) + "\n\n";
const call = (query) => "data: " + JSON.stringify({ action: "success", role: "tool-invocation", state: "call", toolCallId: "c",
  toolName: "WebSearch", toolArguments: JSON.stringify({ query }) }) + "\n\n";
const site = (n) => `https://site${n}.test/page`;
const DONE = "data: [DONE]\n\n";

// The reader over the committed stream: the assistant's pieces are deltas in order, the title and the ping are heartbeats, the end
// is `done`, and the comment line says nothing.
test("DuckAiStream.TheReaderReadsTheCommittedStream", async () => {
  const { events } = await readerOver([fixture("reply.sse.txt")]);
  assert.equal(deltas(events), "Hello, world");
  assert.ok(events.length > 0);
  assert.equal(events.at(-1).type, "done");
  assert.equal(events.filter((e) => e.type === "done").length, 1);
  assert.ok(events.some((e) => e.type === "heartbeat"));
});

// A chunk that ends in the middle of a line is held until the rest comes: any split of the stream reads the same.
test("DuckAiStream.AChunkSplitAcrossTwoEmitsReadsTheSame", async () => {
  const reply = fixture("reply.sse.txt");
  const whole = (await readerOver([reply])).events;
  assert.ok(whole.length > 0, "the reader read nothing of the stream");
  for (const cut of [7, 40, Math.floor(reply.length / 2), reply.length - 3]) {
    const split = (await readerOver([reply.slice(0, cut), reply.slice(cut)])).events;
    assert.deepEqual(split, whole, `a cut at ${cut} reads differently`);
  }
});

// A line the reader does not know is passed over, and the lines around it still read.
test("DuckAiStream.AnUnknownLineIsPassedOver", async () => {
  const { events } = await readerOver([
    assistant("a"), 'data: {"action":"newthing","x":1}\n\n', "retry: 1000\n\n", assistant("b"), DONE,
  ]);
  assert.equal(deltas(events), "ab");
  assert.ok(events.length > 0, "the reader answered no event");
  assert.equal(events.at(-1).type, "done");
});

// An error line of the site is an event with its own code, which the turn reads.
test("DuckAiStream.AnErrorLineCarriesItsCode", async () => {
  const { events } = await readerOver(['data: {"action":"error","type":"ERR_INVALID_VQD"}\n\n']);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "error");
  assert.equal(events[0].code, "ERR_INVALID_VQD");
});

// The site's own tool objects (the call and its result, with whatever text they carry) never become text: the reply's text is the
// assistant's alone.
test("DuckAiStream.TheSitesOwnToolObjectsNeverBecomeText", async () => {
  const { events } = await readerOver([call("SECRET-QUERY"), result([site(1), site(2)]), assistant("Answer"), DONE]);
  const text = deltas(events);
  assert.equal(text, "Answer");
  for (const tool of ["SECRET-QUERY", "TOOL-RESULT-TEXT", "WebSearch", "site1.test"]) {
    assert.ok(!text.includes(tool), `${tool} reached the text`);
  }
  assert.equal(events.at(-1).type, "done");
});

// A marker `<citation src="N"></citation>` becomes `[N]`, N counting the turn's URLs from 1 across every search in arrival order
// (here two searches: five and four); the text ends with the cited sources, numbered as cited, each its URL where the site named
// no title, under the plugin's own word for the list; an uncited URL is not listed. A marker may arrive split across messages.
test("DuckAiStream.ACitationBecomesItsNumberAndTheCitedSourcesEndTheText", async () => {
  const word = sentence("duck_ai.sources");
  assert.notEqual(word, "", "the plugin's book has no word for the list of sources");
  const { events } = await readerOver([
    call("one"), result([site(1), site(2), site(3), site(4), site(5)]), call("two"), result([site(6), site(7), site(8), site(9)]),
    assistant('Alpha <citation src="1"></citation> beta <citation src="2"></cita'), assistant('tion> gamma <citation src="'),
    assistant('9"></citation>.'), DONE,
  ]);
  const text = deltas(events);
  assert.ok(text.startsWith("Alpha [1] beta [2] gamma [9]."), text);
  assert.ok(!text.includes("<citation"), text);
  const list = text.indexOf(word);
  assert.ok(list >= 0, `the list has no heading of the plugin's word: ${text}`);
  const tail = text.slice(list);
  const first = tail.indexOf("[1] https://site1.test/page");
  const second = tail.indexOf("[2] https://site2.test/page");
  const ninth = tail.indexOf("[9] https://site9.test/page");
  assert.ok(first >= 0 && second >= 0 && ninth >= 0, tail);
  assert.ok(first < second && second < ninth, tail);
  for (const uncited of ["site3.test", "site4.test", "site5.test", "site6.test", "site7.test", "site8.test"]) {
    assert.ok(!text.includes(uncited), `${uncited} is listed and never cited`);
  }
  assert.equal(events.at(-1).type, "done", "the list comes before the end");
  assert.equal(events.filter((e) => e.type === "done").length, 1);
});

// A marker whose number has no URL is dropped from the text, with one line of the plugin's log that names the number; the markers
// with a URL beside it stay.
test("DuckAiStream.ACitationWithNoSourceIsDropped", async () => {
  const { events, warned } = await readerOver([
    result([site(1), site(2)]), assistant('X <citation src="1"></citation> Y <citation src="5"></citation> Z'), DONE,
  ]);
  const text = deltas(events);
  assert.ok(!text.includes("<citation"), text);
  assert.ok(!text.includes("[5]"), `a marker with no URL was kept: ${text}`);
  assert.ok(text.includes("[1]"), text);
  assert.ok(!text.includes("site2.test"));
  assert.equal(warned.length, 1, JSON.stringify(warned));
  assert.ok(warned[0].includes("5"), JSON.stringify(warned));
});

// A `role: "source"` object gives its URL a title and a site: a cited URL with one is listed by them (the title, and the site where
// there is one), then its address, so the person can follow it. Over the recorded stream of the resumed answer: the citations 1, 3
// and 3 list the first and the third URL; the second is never cited, so it is not listed.
test("DuckAiStream.ASourceObjectGivesItsUrlATitle", async () => {
  const { events } = await readerOver([fixture("gemma_resumed.sse.txt")]);
  const text = deltas(events);
  assert.ok(!text.includes("<citation"), text);
  assert.ok(text.includes("Anthropic mathematician proves Riemann hypothesis"), text);
  assert.ok(text.includes("Scientific American"), text);
  assert.ok(text.includes("proof of the Riemann hypothesis"), text);
  assert.ok(text.includes("Wikipedia"), text);
  assert.ok(!text.includes("npr.org"), `the second URL is never cited: ${text}`);
  assert.ok(!text.includes("Jensen Huang"), text);
  assert.ok(text.includes("https://www.scientificamerican.com"), `a URL with a title is listed by the title and its address: ${text}`);
  const first = text.indexOf("[1] ");
  const third = text.lastIndexOf("[3] ");
  assert.ok(first >= 0 && third >= 0, text);
  assert.ok(first < third);
  assert.equal(events.at(-1).type, "done");
});
