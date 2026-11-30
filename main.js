// main.js: the Duck.ai plugin. Duck.ai is reached through its public page, with no account and no key; its terms forbid
// automated querying, so the routes this plugin brings serve the web command alone and nothing here avoids a limit.
//
//   start(params)        the settings
//   onProvide(ask)       one ask of the host ({id, slot, call, params}); returns at once, the answer comes as ops
//   onCapability(event)  one event of the host: the browser's (loaded, emit, done, refused, gone), the dialog's answer, a timer
//
// Files: lib/account.js (the notice and the account), lib/routes.js, lib/turn.js (one model call), lib/stream.js (the reader
// of the site's answer), lib/limits.js (a limit or a challenge), lib/page_script.js (the text that runs in the page),
// lib/words.js (the plugin's sentences).

import * as account from "./lib/account.js";
import * as routes from "./lib/routes.js";
import * as turn from "./lib/turn.js";

export function start(params) {
  turn.configure(params && params.config);
}

export function stop() {}

/** Answers an ask nothing here knows how to read, so no ask is left waiting. */
function answerNothing(ask) {
  bvn.call("provide.answer", { id: ask.id });
}

export function onProvide(ask) {
  if (ask.slot === "llm_style") {
    if (ask.call === "turn") {
      turn.begin(ask);
    } else if (ask.call === "stop") {
      turn.stop(ask.params && ask.params.turn);
    }
    return undefined;
  }
  if (ask.slot === "route_source") {
    if (ask.call === "routes") {
      routes.onRoutes(ask);
    } else {
      answerNothing(ask);
    }
    return undefined;
  }
  if (ask.slot === "account") {
    account.onAsk(ask);
    return undefined;
  }
  answerNothing(ask);
  return undefined;
}

export function onCapability(event) {
  if (event.event === "dialog.answered") {
    account.onDialogAnswered(event);
    return undefined;
  }
  turn.onEvent(event);
  return undefined;
}
