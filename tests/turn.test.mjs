// One model call of the Duck.ai plugin: a turn opens a page, runs the page script once the page has loaded, reads what the page
// emits and ends with the reply; a limit, a challenge, a stale proof, a stop, a gone page and the search the site holds for
// approval.
// SPDX-License-Identifier: Apache-2.0
//
// The case plays the browser: the pages the plugin opens and the scripts it runs in them are kept by the rig (tests/duck_world.mjs)
// and the case sends the page's news in the order it chooses (`loaded`, `emit`, `done`, `gone`). What the page script and the
// plugin say to each other is the plugin's own: the page emits JSON text, either `{"head": {"status": <number>, "retry_after_s"?:
// <number>}}` once, first, or `{"chunk": "<the stream's text as it arrived>"}` for each piece, and the run ends with `done`. The run's
// script holds the turn's payload on one line that begins `const PAYLOAD = ` and ends `;`. The cases marked "premise" rest on the
// page sending its chat request through window.fetch; they change if the reading of the site says otherwise.

import { test } from "node:test";
import assert from "node:assert/strict";

import { fixture, models, sentence, startDuck } from "./duck_world.mjs";

const REPLY = fixture("reply.sse.txt");
const CONT = fixture("gemma_continuation.sse.txt");
const RESUMED = fixture("gemma_resumed.sse.txt");
const LIMIT = fixture("limit_429.txt");
const CHALLENGE = fixture("challenge_418.txt");

/** A turn of the web role for the plugin's first model, over @p messages (the system text and "hello" when none is given). */
function turnOf(messages, extra = {}) {
  const model = models()[0];
  return {
    provider: "duck_ai", route: model.register, model: model.id, role: "web", job_id: "j1", use: "call",
    messages: messages ?? [
      { role: "system", content: "SYSTEM TEXT", text: "SYSTEM TEXT", segments: [] },
      { role: "user", content: "hello", text: "hello", segments: [] },
    ],
    ...extra,
  };
}

/** Runs @p body over a plugin whose notice was answered yes, and stops it whatever the body did. */
async function withDuck(body) {
  const duck = await startDuck({ kv: { notice_answer: "yes", notice_version: "2" } });
  // A case that ends with its turn still open leaves the post to be refused when the engine goes: that refusal is not its subject.
  const post = duck.engine.post;
  duck.engine.post = (turn) => {
    const posted = post(turn);
    posted.catch(() => {});
    return posted;
  };
  try {
    return await body(duck);
  } finally {
    duck.stop();
  }
}

/** Posts @p turn and plays the page up to the first script's start: answers { done (the turn's end), session }. */
async function opening(duck, turn = turnOf()) {
  const done = duck.engine.post(turn);
  await duck.opened(1);
  const session = duck.browser.opens[0].session;
  duck.loaded(session);
  await duck.ran(1);
  return { done, session };
}

const head = (duck, session, run, status, extra = {}) => duck.emit(session, run, JSON.stringify({ head: { status, ...extra } }));
const chunk = (duck, session, run, text) => duck.emit(session, run, JSON.stringify({ chunk: text }));

/** The turn's payload the plugin put in a run's script: the line `const PAYLOAD = <json>;`; null when there is none. */
function payloadOf(script) {
  const mark = "const PAYLOAD = ";
  const at = script.indexOf(mark);
  if (at < 0) return null;
  const end = script.indexOf("\n", at);
  let line = script.slice(at + mark.length, end < 0 ? undefined : end).trimEnd();
  while (line.endsWith(";")) line = line.slice(0, -1);
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** The text of the turn's pieces, joined. */
const spoken = (ended) => ended.pieces.join("");

/** Plays one more turn on an open plugin: the page loads, sends @p pieces as the stream's chunks and ends its run; answers the
 *  turn's end once its session is closed. */
async function playTurn(duck, pieces) {
  const at = duck.browser.opens.length;
  const scripts = duck.browser.scripts.length;
  const done = duck.engine.post(turnOf());
  await duck.opened(at + 1);
  const session = duck.browser.opens[at].session;
  duck.loaded(session);
  await duck.ran(scripts + 1);
  head(duck, session, 1, 200);
  for (const piece of pieces) chunk(duck, session, 1, piece);
  duck.done(session, 1);
  const ended = await done;
  await duck.closed(at + 1);
  return ended;
}

// The site's lines as the page forwards them.
const assistant = (message) => "data: " + JSON.stringify({ action: "success", role: "assistant", model: "m", message }) + "\n\n";
const result = (urls) => "data: " + JSON.stringify({ action: "success", role: "tool-invocation", state: "result", toolCallId: "c",
  result: "TOOL-RESULT-TEXT", data: { version: 1, urls } }) + "\n\n";
const call = (query) => "data: " + JSON.stringify({ action: "success", role: "tool-invocation", state: "call", toolCallId: "c",
  toolName: "WebSearch", toolArguments: JSON.stringify({ query }) }) + "\n\n";
const site = (n) => `https://site${n}.test/page`;
const DONE = "data: [DONE]\n\n";

// A turn opens a page for the turn, runs the page script once the page has loaded, and ends with the reply the stream carried,
// each piece sent as it came; a title and a ping are heartbeats with no text; the session is closed at the end. The same reading
// holds for every way the stream may arrive: split anywhere, with a line the plugin does not know, with the site's error, with its
// tool objects, with its citations and the sources the site named.
test("DuckAi.ATurnStreamsTheReply", async () => {
  await withDuck(async (duck) => {
    const cut = Math.floor(REPLY.length / 3);
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    chunk(duck, session, 1, REPLY.slice(0, cut));
    chunk(duck, session, 1, REPLY.slice(cut));
    duck.done(session, 1);
    const ended = await done;

    assert.equal(duck.browser.opens.length, 1, "a page is opened for a turn in flight");
    assert.equal(duck.browser.opens[0].url, "https://duck.ai");
    assert.equal(duck.browser.scripts.length, 1, "the page script runs once, after the page has loaded");
    assert.equal(duck.browser.scripts[0].session, session);
    assert.equal(spoken(ended), "Hello, world");
    assert.equal(ended.body.content, "Hello, world");
    assert.equal(ended.body.finish_reason, "stop");
    assert.ok(!ended.body.error);
    await duck.closed(1);
    assert.equal(duck.browser.closes.length, 1, "the session is closed when the turn ends");

    // A chunk that ends in the middle of a line is held until the rest comes: any split of the stream reads the same.
    for (const at of [7, 40, Math.floor(REPLY.length / 2), REPLY.length - 3]) {
      const split = await playTurn(duck, [REPLY.slice(0, at), REPLY.slice(at)]);
      assert.equal(split.body.content, "Hello, world", `a cut at ${at} reads differently`);
      assert.ok(!split.body.error, `a cut at ${at}: ${JSON.stringify(split.body)}`);
    }

    // A line the plugin does not know is passed over, and the lines around it still read.
    const unknown = await playTurn(duck, [assistant("a"), 'data: {"action":"newthing","x":1}\n\n', "retry: 1000\n\n", assistant("b"), DONE]);
    assert.equal(unknown.body.content, "ab");
    assert.equal(unknown.body.finish_reason, "stop");

    // An error line of the site carries its own code, which the turn names when it ends on it.
    const refused = await playTurn(duck, [assistant("Part"), 'data: {"action":"error","type":"ERR_INVALID_VQD"}\n\n']);
    assert.ok(refused.body.error.includes("ERR_INVALID_VQD"), JSON.stringify(refused.body));

    // A marker `<citation src="N"></citation>` becomes `[N]`, N counting the turn's URLs from 1 across every search in arrival
    // order (two searches: five and four); the text ends with the cited sources, numbered as cited, each its URL where the site
    // named no title, under the plugin's own word for the list; an uncited URL is not listed. A marker may arrive split.
    const word = sentence("duck_ai.sources");
    assert.notEqual(word, "", "the plugin's book has no word for the list of sources");
    const cited = await playTurn(duck, [
      call("one"), result([site(1), site(2), site(3), site(4), site(5)]), call("two"), result([site(6), site(7), site(8), site(9)]),
      assistant('Alpha <citation src="1"></citation> beta <citation src="2"></cita'), assistant('tion> gamma <citation src="'),
      assistant('9"></citation>.'), DONE,
    ]);
    const text = cited.body.content;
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

    // A marker whose number has no URL is dropped from the text, with one line of the plugin's log that names the number; the
    // markers with a URL beside it stay.
    duck.engine.logStart();
    const dropped = await playTurn(duck, [result([site(1), site(2)]), assistant('X <citation src="1"></citation> Y <citation src="5"></citation> Z'), DONE]);
    const droppedText = dropped.body.content;
    assert.ok(!droppedText.includes("<citation"), droppedText);
    assert.ok(!droppedText.includes("[5]"), `a marker with no URL was kept: ${droppedText}`);
    assert.ok(droppedText.includes("[1]"), droppedText);
    assert.ok(!droppedText.includes("site2.test"));
    const warned = (await duck.engine.logTake()).filter((line) => line.includes("[WARN ") && line.includes("cites source 5"));
    assert.equal(warned.length, 1, warned.join(" | "));

    // A `role: "source"` object gives its URL a title and a site: a cited URL with one is listed by them, then its address. Over
    // the recorded stream of the resumed answer: the citations 1, 3 and 3 list the first and the third URL; the second is never
    // cited, so it is not listed.
    const resumed = await playTurn(duck, [RESUMED]);
    const titled = resumed.body.content;
    assert.ok(!titled.includes("<citation"), titled);
    assert.ok(titled.includes("Anthropic mathematician proves Riemann hypothesis"), titled);
    assert.ok(titled.includes("Scientific American"), titled);
    assert.ok(titled.includes("proof of the Riemann hypothesis"), titled);
    assert.ok(titled.includes("Wikipedia"), titled);
    assert.ok(!titled.includes("npr.org"), `the second URL is never cited: ${titled}`);
    assert.ok(!titled.includes("Jensen Huang"), titled);
    assert.ok(titled.includes("https://www.scientificamerican.com"), `a URL with a title is listed by the title and its address: ${titled}`);
    assert.ok(titled.indexOf("[1] ") >= 0 && titled.lastIndexOf("[3] ") > titled.indexOf("[1] "), titled);
    assert.equal(resumed.body.finish_reason, "stop");
  });
});

// The site's own tool objects (the call and its result, with whatever text they carry) never become text: the reply's text is the
// assistant's alone.
test("DuckAi.TheSitesOwnToolObjectsNeverBecomeText", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    for (const piece of [call("SECRET-QUERY"), result([site(1), site(2)]), assistant("Answer"), DONE]) chunk(duck, session, 1, piece);
    duck.done(session, 1);
    const ended = await done;
    assert.equal(ended.body.content, "Answer");
    assert.equal(spoken(ended), "Answer");
    for (const tool of ["SECRET-QUERY", "TOOL-RESULT-TEXT", "WebSearch", "site1.test"]) {
      assert.ok(!ended.body.content.includes(tool), `${tool} reached the text`);
    }
    assert.equal(ended.body.finish_reason, "stop");
  });
});

// premise: the page's own request carries the stream's ids. The payload the plugin builds names none of them, and the page script
// is the one that reads them from the request the page made.
test("DuckAi.TheStreamsIdsAreThePagesOwn", async () => {
  await withDuck(async (duck) => {
    await opening(duck);
    const script = duck.browser.scripts[0].script;
    const payload = payloadOf(script);
    assert.notEqual(payload, null);
    const text = JSON.stringify(payload);
    for (const id of ["messageId", "conversationId", "publicKey"]) {
      assert.ok(!text.includes(id), `${id} is the page's to make, not a table's`);
    }
    assert.ok(script.includes("durableStream"), "the page script does not read the page's own request");
    assert.equal(payload.model, models()[0].id);
  });
});

// A limit ends the turn with its retry time and the plugin's own sentence; nothing is retried.
test("DuckAi.ALimitEndsTheTurnWithItsRetryTime", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 429, { retry_after_s: 120 });
    chunk(duck, session, 1, LIMIT);
    duck.done(session, 1);
    const ended = await done;
    assert.ok(ended.body.error);
    assert.ok(ended.body.limit, JSON.stringify(ended.body));
    assert.equal(ended.body.retry_after_s, 120);
    assert.ok(ended.body.error.includes(sentence("duck_ai.limit")), `the limit is not told in the plugin's own words: ${ended.body.error}`);
    assert.equal(duck.browser.scripts.length, 1, "a limit was retried");
    assert.equal(duck.browser.opens.length, 1);
  });
});

// A challenge is told in the plugin's words and never retried.
test("DuckAi.AChallengeIsToldAndNotRetried", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 418);
    chunk(duck, session, 1, CHALLENGE);
    duck.done(session, 1);
    const ended = await done;
    assert.ok(ended.body.error);
    assert.ok(!ended.body.limit, "a challenge is not a limit");
    assert.ok(ended.body.error.includes(sentence("duck_ai.challenge")), `the challenge is not told in the plugin's own words: ${ended.body.error}`);
    assert.equal(duck.browser.scripts.length, 1, "a challenge was retried");
  });
});

// A request the site refuses with another status ends the turn naming the status and what the site said with it (the opening of
// its body, which the page reads into the head): W10 on Windows ended "Duck.ai answered HTTP 400" and nothing said why.
test("DuckAi.ARefusedRequestNamesWhatTheSiteSaid", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 400, { said: "unknown model" });
    duck.done(session, 1);
    const ended = await done;
    assert.ok(ended.body.error.includes("HTTP 400"), ended.body.error);
    assert.ok(ended.body.error.includes("unknown model"), `the site's words are not in the error: ${ended.body.error}`);
    assert.equal(duck.browser.scripts.length, 1, "a refused request was retried");
  });
});

// A proof the site calls stale, before any text was sent, is made again once: a second run in the same session, and the turn ends
// with what that run carries.
test("DuckAi.AStaleProofIsRetriedOnce", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    chunk(duck, session, 1, 'data: {"action":"error","type":"ERR_INVALID_VQD"}\n\n');
    duck.done(session, 1);
    await duck.ran(2);
    head(duck, session, 2, 200);
    chunk(duck, session, 2, REPLY);
    duck.done(session, 2);
    const ended = await done;
    assert.equal(duck.browser.scripts.length, 2, "the proof was not made again");
    assert.equal(duck.browser.opens.length, 1, "a second page was opened");
    assert.equal(ended.body.content, "Hello, world");
    assert.ok(!ended.body.error);
  });
});

// A proof refused after some text was sent cannot be sent again as if new: the turn ends with the text it has and the error.
test("DuckAi.AProofRefusedAfterTextWasSentIsNotRetried", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    chunk(duck, session, 1, 'data: {"action":"success","role":"assistant","message":"Part"}\n\n');
    chunk(duck, session, 1, 'data: {"action":"error","type":"ERR_INVALID_VQD"}\n\n');
    duck.done(session, 1);
    const ended = await done;
    assert.equal(duck.browser.scripts.length, 1, "a reply half sent was sent again");
    assert.ok(ended.body.error);
    assert.equal(ended.body.content, "Part");
  });
});

// A stop of the turn closes the session and tells nothing more: the host has given the turn up.
test("DuckAi.AStopClosesTheSession", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    chunk(duck, session, 1, 'data: {"action":"success","role":"assistant","message":"Part"}\n\n');
    const ask = await done.asked;
    // The stopped turn tells nothing more, so its own post is never answered: the case does not wait for it.
    done.catch(() => {});
    duck.engine.stop_turn(ask).catch(() => {}); // the stop's own ask is cancelled with the turn: the case reads the page closing
    await duck.closed(1);
    assert.equal(duck.browser.closes.length, 1);
    assert.equal(duck.browser.closes[0].session, session);
  });
});

// The session that is gone before the page script ran, or the page that was refused, ends the turn with an error.
test("DuckAi.ASessionGoneEndsTheTurnWithAnError", async () => {
  await withDuck(async (duck) => {
    const done = duck.engine.post(turnOf());
    await duck.opened(1);
    duck.gone(duck.browser.opens[0].session, "renderer");
    const ended = await done;
    assert.ok(ended.body.error);
  });
});

// The text of a message reaches the page as the host handed it: what the outbound guard stood in for a secret is what is sent, and
// the plugin adds no other copy of a message (a pin: the guard is the host's, before the plugin).
test("DuckAi.TheSecretInAMessageNeverReachesThePage", async () => {
  await withDuck(async (duck) => {
    await opening(duck, turnOf([{
      role: "user", content: "key is [[SECRET_1]]", text: "key is [[SECRET_1]]",
      segments: [{ id: "s", subject_file: "f", text: "[[SECRET_1]]", place: "before" }],
    }]));
    const script = duck.browser.scripts[0].script;
    assert.ok(script.includes("[[SECRET_1]]"));
    assert.ok(!script.includes("sk-live"));
    const payload = JSON.stringify(payloadOf(script));
    assert.equal(payload.split("[[SECRET_1]]").length - 1, 1, `a segment was sent beside the message that holds it: ${payload}`);
  });
});

// The site reports no token counts and charges nothing: the call is recorded with unknown counts and no cost.
test("DuckAi.TheCallIsRecordedWithUnknownCounts", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    chunk(duck, session, 1, REPLY);
    duck.done(session, 1);
    const ended = await done;
    assert.equal(ended.body.prompt_tokens, -1);
    assert.equal(ended.body.completion_tokens, -1);
    assert.equal(ended.body.cost_usd, 0);
    assert.equal(ended.body.model, models()[0].id);
  });
});

// A turn sends the site the turn's last user message alone: no system text, no earlier turns, and no tool list (the served tools
// are handed to the plugin and served by nobody here).
test("DuckAi.ATurnSendsTheLastUserMessageAlone", async () => {
  await withDuck(async (duck) => {
    await opening(duck, turnOf([
      { role: "system", content: "SYSTEM TEXT", text: "SYSTEM TEXT", segments: [] },
      { role: "user", content: "first question", text: "first question", segments: [] },
      { role: "assistant", content: "first answer", text: "first answer", segments: [] },
      { role: "user", content: "the goal as written", text: "the goal as written", segments: [] },
    ], { tools: [{ name: "open_page", description: "SERVED-TOOL", parameters: {} }] }));
    const payload = payloadOf(duck.browser.scripts[0].script);
    assert.notEqual(payload, null, "the run's script holds no payload line");
    assert.equal(payload.messages.length, 1, JSON.stringify(payload.messages));
    assert.equal(payload.messages[0].role, "user");
    assert.equal(payload.messages[0].content, "the goal as written");
    const text = JSON.stringify(payload);
    for (const absent of ["SYSTEM TEXT", "first question", "first answer", "SERVED-TOOL", "open_page"]) {
      assert.ok(!text.includes(absent), `${absent} reached the site: ${text}`);
    }
    assert.ok(!("tools" in payload), "no tool list is sent");
  });
});

// A stream that ends on a continuation whose pending action is an approval for WebSearch is answered on the page: a second run of
// the page script presses the page's own approval control, found by the page's structure and not by its words (the page may be in
// another language: no label of the English page is in the script), the page sends its resume request itself and the turn's text
// is what that stream says: the text with its citations resolved and its cited sources. The session opened once, and nothing the
// continuation holds is text.
test("DuckAi.ASearchApprovalIsGivenOnThePageAndTheResumedAnswerRead", async () => {
  await withDuck(async (duck) => {
    const { done, session } = await opening(duck);
    head(duck, session, 1, 200);
    chunk(duck, session, 1, CONT);
    duck.done(session, 1);
    await duck.ran(2);
    const cut = Math.floor(RESUMED.length / 3);
    head(duck, session, 2, 200);
    chunk(duck, session, 2, RESUMED.slice(0, cut));
    chunk(duck, session, 2, RESUMED.slice(cut));
    duck.done(session, 2);
    const ended = await done;

    assert.equal(duck.browser.scripts.length, 2, "the approval was not given: the turn ended at the continuation");
    assert.equal(duck.browser.scripts[1].session, session, "the approval is given in the page of the turn");
    assert.equal(duck.browser.opens.length, 1);
    const approval = duck.browser.scripts[1].script;
    assert.ok(approval.toLowerCase().includes("approv"), "the second run is not the approval's");
    for (const label of ["Enable Web Search", "No Thanks", "enable web search", "no thanks"]) {
      assert.ok(!approval.includes(label), `the control is found by the page's structure, not by its words: ${label}`);
    }
    assert.ok(!ended.body.error, JSON.stringify(ended.body));
    assert.equal(ended.body.finish_reason, "stop");
    const content = ended.body.content;
    assert.ok(content.includes("Riemann"), content);
    assert.ok(!content.includes("<citation"), content);
    assert.ok(!content.includes("TOKEN"), "the continuation's token is not text");
    assert.ok(content.includes("[1]") && content.includes("[3]"), content);
    await duck.closed(1);
    assert.equal(duck.browser.closes.length, 1);
  });
});

// A continuation whose pending action is anything but the approval of a web search ends the turn with an error in the plugin's
// words that names what the site asked; the page is not touched again and no text is made of the continuation.
test("DuckAi.AnyOtherPendingActionEndsTheTurnNamingIt", async () => {
  const asked = [['"toolName":"WebSearch"', '"toolName":"ImageGeneration"'], ['"kind":"approval"', '"kind":"question"']];
  const named = ["ImageGeneration", "question"];
  for (let at = 0; at < asked.length; at += 1) {
    await withDuck(async (duck) => {
      const other = CONT.split(asked[at][0]).join(asked[at][1]);
      const { done, session } = await opening(duck);
      head(duck, session, 1, 200);
      chunk(duck, session, 1, other);
      duck.done(session, 1);
      const ended = await done;
      assert.equal(duck.browser.scripts.length, 1, "the page was touched again");
      assert.ok(ended.body.error.includes(named[at]), JSON.stringify(ended.body));
      assert.ok(!ended.body.content, JSON.stringify(ended.body));
      await duck.closed(1);
      assert.equal(duck.browser.closes.length, 1);
    });
  }
});
