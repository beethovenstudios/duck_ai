// limits.js: what the site's answer says about a limit or a check. Nothing here avoids either: a limit or a challenge ends
// the turn with the plugin's own sentence, and nothing is retried round it.

import { section } from "./words.js";

/**
 * What the head of an answer means: {type: "ok"} for a 2xx; for HTTP 429 {type: "limit", error, retry_after_s?}; for HTTP
 * 418 {type: "challenge", error}; any other status is {type: "error", error}, the error holding what the site said with
 * it (`head.said`, the opening of its body) when the page read it.
 */
export function readHead(head) {
  const status = Number(head && head.status);
  if (status >= 200 && status < 300) {
    return { type: "ok" };
  }
  if (status === 429) {
    const out = { type: "limit", error: section("duck_ai.limit") };
    if (typeof head.retry_after_s === "number" && head.retry_after_s >= 0) {
      out.retry_after_s = head.retry_after_s;
    }
    return out;
  }
  if (status === 418) {
    return { type: "challenge", error: section("duck_ai.challenge") };
  }
  // What the site said with the status, when the page read it: the reason a request was refused.
  const said = typeof head.said === "string" && head.said !== "" ? ": " + head.said : "";
  return { type: "error", error: "Duck.ai answered HTTP " + (Number.isFinite(status) ? status : "nothing") + said };
}

/** What a stream error code means, in the plugin's words. */
export function readCode(code) {
  if (code === "ERR_CHALLENGE") {
    return { type: "challenge", error: section("duck_ai.challenge") };
  }
  if (code === "ERR_RATE_LIMIT" || code === "ERR_TOO_MANY_REQUESTS") {
    return { type: "limit", error: section("duck_ai.limit") };
  }
  return { type: "error", error: "Duck.ai answered the error " + code };
}
