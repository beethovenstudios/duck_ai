// turn.js: one model call. A turn opens a page of the site for the turn, runs the page script once the page has loaded, reads
// what the page script emits and ends with the reply. The turn is carried by the host's events (loaded, emit, done, gone,
// timer), never by a waiting call: every entry returns at once.
//
//   begin(ask)            the `turn` ask: opens the page; the proof's timer is set.
//   onEvent(event)        a browser event or a timer: moves the turn it names.
//   stop(turn)            the `stop` ask: closes the session and tells nothing more (the host has given the turn up).
//
// A turn sends the site the turn's last user message alone: no system text, no earlier turns and no tool list (the tools the
// host hands over are served by nobody here: the site searches by itself). A limit or a challenge ends the turn and is told;
// nothing is retried round it. A proof the site calls stale is made again once, and only when no text of the reply has gone
// to the caller. A stream that stops on a pending approval for the site's web search is answered by a second run of the
// page script, which presses the page's own approval control; the page sends its resume request itself and the turn reads
// that stream as its answer. Any other pending action ends the turn with the plugin's words naming it.

import { createReader } from "./stream.js";
import { readHead, readCode } from "./limits.js";
import * as pageScript from "./page_script.js";
import { section } from "./words.js";

const SITE = "https://duck.ai";
const STALE_PROOF = "ERR_INVALID_VQD";
const TIMER_PREFIX = "proof:";

/** The turns in flight, by the id of the ask, and the turn each session belongs to. */
const turns = new Map();
const bySession = new Map();

/** How long the proof may take, in milliseconds; set from the plugin's settings at start. */
let proofMs = 60000;

export function configure(config) {
  if (config && Number.isFinite(config.proof_timeout_ms) && config.proof_timeout_ms > 0) {
    proofMs = config.proof_timeout_ms;
  }
}

/** The words of a message: its content with its segments in place. */
function textOf(message) {
  if (typeof message.content === "string") {
    return message.content;
  }
  return typeof message.text === "string" ? message.text : "";
}

/** The words of the last user message of @p messages; empty when there is none. */
export function lastUserText(messages) {
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    if (messages[at].role === "user") {
      return textOf(messages[at]);
    }
  }
  return "";
}

function tell(op, params) {
  const answered = bvn.call(op, params);
  return answered || { ok: false };
}

/** Ends turn @p t with @p response and closes its session. */
function finish(t, response) {
  if (t.ended) {
    return;
  }
  t.ended = true;
  const body = Object.assign({ model: t.model, prompt_tokens: -1, completion_tokens: -1, cost_usd: 0 }, response);
  tell("turn.end", { id: t.id, response: body });
  release(t);
}

/** Ends turn @p t with the error @p error (and the reply it has so far). */
function fail(t, outcome) {
  const response = { content: t.text, error: outcome.error, finish_reason: "error" };
  if (outcome.type === "limit") {
    response.limit = "rate";
    if (typeof outcome.retry_after_s === "number") {
      response.retry_after_s = outcome.retry_after_s;
    }
  }
  finish(t, response);
}

/** Closes the session of @p t and forgets the turn. */
function release(t) {
  turns.delete(t.id);
  if (t.session !== "") {
    bySession.delete(t.session);
    tell("browser.close", { session: t.session });
    t.session = "";
  }
  tell("timer.cancel", { id: TIMER_PREFIX + t.id });
}

/** Runs the page script of @p t: the page makes its chat request and the hook sends the turn's messages in it. */
function runPage(t) {
  const started = tell("browser.run", { session: t.session, script: pageScript.run(t.payload) });
  if (!started.ok || !started.result) {
    fail(t, { type: "error", error: "the page script could not be run" });
    return;
  }
  t.run = started.result.run;
  t.reader = createReader();
}

/** Runs the page script that presses the page's approval control, in the page of the turn: the page then sends its resume
 *  request, which the hook reads like the first. */
function runApproval(t) {
  const started = tell("browser.run", { session: t.session, script: pageScript.approve() });
  if (!started.ok || !started.result) {
    fail(t, { type: "error", error: "the page script could not be run" });
    return;
  }
  t.run = started.result.run;
  t.reader = createReader();
}

/** What the site waits for, as one phrase: the type of the action and the tool it names. */
function describe(action) {
  const named = action && typeof action.toolName === "string" ? " " + action.toolName : "";
  return String(action && action.kind) + named;
}

/** The site stopped and waits: the approval of its web search is given on the page once the stream has ended; anything else
 *  ends the turn naming what was asked. */
function onContinuation(t, actions) {
  const other = actions.find((action) => !(action && action.kind === "approval" && action.toolName === "WebSearch"));
  if (other !== undefined || actions.length === 0) {
    fail(t, { type: "error", error: section("duck_ai.pending_other") + " " + (other === undefined ? "nothing" : describe(other)) });
    return;
  }
  t.approve = true;
}

/** The reader's events of one piece of the stream. */
function read(t, text) {
  for (const event of t.reader.push(text)) {
    if (t.ended) {
      return;
    }
    if (event.type === "delta") {
      t.text += event.text;
      tell("turn.delta", { id: t.id, text: event.text });
    } else if (event.type === "heartbeat") {
      tell("turn.delta", { id: t.id, heartbeat: { note: "duck_ai" } });
    } else if (event.type === "done") {
      finish(t, { content: t.text, finish_reason: "stop" });
      return;
    } else if (event.type === "continuation") {
      onContinuation(t, event.actions);
      if (t.ended) {
        return;
      }
    } else if (event.type === "error") {
      onStreamError(t, event.code);
      return;
    }
  }
}

/** The site's own error: a stale proof is made again once when no text has been sent; any other error ends the turn. */
function onStreamError(t, code) {
  if (code === STALE_PROOF && t.text === "" && !t.retried) {
    t.retried = true;
    runPage(t);
    return;
  }
  const outcome = readCode(code);
  fail(t, code === STALE_PROOF ? { type: "error", error: "Duck.ai refused the proof of the request (" + code + ")" } : outcome);
}

/** The `turn` ask. */
export function begin(ask) {
  const params = ask.params || {};
  const t = {
    id: ask.id,
    model: params.model,
    payload: {
      model: params.model,
      messages: [{ role: "user", content: lastUserText(Array.isArray(params.messages) ? params.messages : []) }],
    },
    session: "",
    run: 0,
    reader: null,
    text: "",
    retried: false,
    approve: false,
    approved: false,
    ended: false,
  };
  turns.set(t.id, t);
  const opened = tell("browser.open", { turn: t.id, url: SITE, init_script: pageScript.hook(t.payload.model) });
  if (!opened.ok || !opened.result || typeof opened.result.session !== "string") {
    fail(t, { type: "error", error: "the page could not be opened" });
    return;
  }
  t.session = opened.result.session;
  bySession.set(t.session, t);
  tell("timer.set", { id: TIMER_PREFIX + t.id, ms: proofMs });
}

/** The `stop` ask. */
export function stop(turn) {
  const t = turns.get(turn);
  if (t === undefined) {
    return;
  }
  t.ended = true;
  release(t);
}

/** One event of the browser capability or a timer; true when it was one this module handles. */
export function onEvent(event) {
  if (event.event === "timer") {
    const id = typeof event.id === "string" && event.id.startsWith(TIMER_PREFIX) ? event.id.slice(TIMER_PREFIX.length) : "";
    const late = turns.get(id);
    if (late !== undefined) {
      fail(late, { type: "error", error: "Duck.ai gave no answer in time" });
    }
    return id !== "";
  }
  const t = bySession.get(event.session);
  if (t === undefined || t.ended) {
    return String(event.event).startsWith("browser.");
  }
  switch (event.event) {
    case "browser.loaded": {
      const status = Number(event.status);
      if (status >= 200 && status < 300) {
        runPage(t);
      } else {
        fail(t, { type: "error", error: "Duck.ai's page answered HTTP " + status });
      }
      return true;
    }
    case "browser.emit":
      onEmit(t, event);
      return true;
    case "browser.done":
      if (event.run === t.run) {
        onDone(t, event);
      }
      return true;
    case "browser.gone":
      fail(t, { type: "error", error: "the page session ended (" + String(event.reason) + ")" });
      return true;
    case "browser.refused":
      if (typeof event.url === "string" && event.url.includes("/duckchat/")) {
        fail(t, { type: "error", error: "the page's request to the site was refused" });
      }
      return true;
    default:
      return false;
  }
}

/** An emit of the page script: the head of the answer, or a piece of the stream. */
function onEmit(t, event) {
  if (event.run !== t.run) {
    return;
  }
  let said = null;
  try {
    said = JSON.parse(String(event.text));
  } catch (failure) {
    console.warn("duck_ai: an emit that is not JSON was passed over");
    return;
  }
  if (said && typeof said.page_request === "string") {
    console.trace("duck_ai: the page's own chat request: " + said.page_request);
  } else if (said && said.head) {
    const outcome = readHead(said.head);
    if (outcome.type !== "ok") {
      fail(t, outcome);
    }
  } else if (said && typeof said.chunk === "string") {
    read(t, said.chunk);
  }
}

/** The end of the run that is the turn's current one, with no end of the stream before it. */
function onDone(t, event) {
  if (typeof event.error === "string" && event.error !== "") {
    fail(t, { type: "error", error: t.approved ? section("duck_ai.approval_missing") + " (" + event.error + ")" : event.error });
  } else if (t.approve && !t.approved) {
    t.approved = true;
    t.approve = false;
    runApproval(t);
  } else if (t.text !== "") {
    finish(t, { content: t.text, finish_reason: "stop" });
  } else {
    fail(t, { type: "error", error: "Duck.ai's answer was empty" });
  }
}
