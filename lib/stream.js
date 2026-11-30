// stream.js: the reader of the site's answer. The page hands the plugin the stream's text in pieces as it arrives; a piece
// may end in the middle of a line, so the reader holds the unfinished line until the rest comes. Each push answers the
// events its complete lines make:
//
//   {type: "delta", text}          a piece of the answer's text, its citations already resolved
//   {type: "heartbeat"}            the site is alive and says nothing to show: a title, a ping, a status chunk, a search
//   {type: "continuation", actions}  the site stopped and waits for something: what it waits for, as the site wrote it
//   {type: "done"}                 the end of the stream; the cited sources are the last deltas before it
//   {type: "error", code}          the site's own error, with its code (for example ERR_INVALID_VQD)
//
// The site's own tool objects (a search's call and its result) never become text. The URLs a search result names are
// collected in arrival order across every search of the turn; an answer cites one by its number, counting from 1, in a
// marker `<citation src="N"></citation>` (N one number or a comma list), which the reader writes as `[N]`. The text ends
// with the cited sources, numbered as cited: each by the title (and site) a `source` object gave it, else by its address.
// A marker whose number names no URL is dropped, with one line of the plugin's log. A comment line, a field line the reader
// does not know, and an object it does not know make no event.

import { section } from "./words.js";

const MARKER_OPEN = "<citation";
const MARKER_CLOSE = "</citation>";

/** A reader with nothing held. */
export function createReader() {
  let held = "";
  /** The text of the answer not yet written out: it may end in the middle of a marker. */
  let pending = "";
  /** The URLs of the turn's searches, in arrival order. */
  const urls = [];
  /** What the site said of a URL: {title, site}. */
  const sources = new Map();
  /** The numbers cited, in the order of their first citation. */
  const cited = [];
  const unknown = new Set();

  /** The numbers a marker's src names; empty when it names none. */
  function numbersOf(marker) {
    const found = /src\s*=\s*"([^"]*)"/.exec(marker);
    return found === null ? [] : found[1].split(",").map((part) => Number(part.trim())).filter((n) => Number.isInteger(n));
  }

  /** The text a marker is written as; a number with no URL is left out and logged once. */
  function resolve(marker) {
    let out = "";
    for (const n of numbersOf(marker)) {
      if (n >= 1 && n <= urls.length) {
        if (!cited.includes(n)) {
          cited.push(n);
        }
        out += "[" + n + "]";
      } else if (!unknown.has(n)) {
        unknown.add(n);
        console.warn("duck_ai: the answer cites source " + n + ", which the site gave no address for");
      }
    }
    return out;
  }

  /** The text of `pending` that can be written out now, with markers resolved; the rest stays held, unless @p last. */
  function release(last) {
    let out = "";
    for (;;) {
      const lt = pending.indexOf("<");
      if (lt < 0) {
        out += pending;
        pending = "";
        break;
      }
      out += pending.slice(0, lt);
      pending = pending.slice(lt);
      if (pending.startsWith(MARKER_OPEN)) {
        const end = pending.indexOf(MARKER_CLOSE);
        if (end < 0) {
          break;
        }
        out += resolve(pending.slice(0, end));
        pending = pending.slice(end + MARKER_CLOSE.length);
      } else if (MARKER_OPEN.startsWith(pending)) {
        break;
      } else {
        out += "<";
        pending = pending.slice(1);
      }
    }
    if (last) {
      out += pending;
      pending = "";
    }
    return out;
  }

  /** The cited sources as text: the plugin's word for the list, then one line for each, numbered as cited: its title (and
   *  site) where the site gave one, and always its address, so the person can follow it. */
  function sourceList() {
    if (cited.length === 0) {
      return "";
    }
    const lines = cited.map((n) => {
      const said = sources.get(urls[n - 1]);
      if (said === undefined || typeof said.title !== "string" || said.title === "") {
        return "[" + n + "] " + urls[n - 1];
      }
      return "[" + n + "] " + said.title + (typeof said.site === "string" && said.site !== "" ? " (" + said.site + ")" : "") +
        ": " + urls[n - 1];
    });
    return "\n\n" + section("duck_ai.sources") + "\n" + lines.join("\n");
  }

  /** The events of one object the site sent. */
  function readObject(object) {
    if (object === null || typeof object !== "object") {
      return [];
    }
    if (object.action === "error" || (typeof object.type === "string" && object.type.startsWith("ERR_"))) {
      return [{ type: "error", code: String(object.type || object.code || "error") }];
    }
    if (object.role === "tool-invocation") {
      if (object.state === "result" && object.data && Array.isArray(object.data.urls)) {
        for (const url of object.data.urls) {
          if (typeof url === "string") {
            urls.push(url);
          }
        }
      }
      return [{ type: "heartbeat" }];
    }
    if (object.role === "source") {
      const said = object.source;
      if (said && typeof said.url === "string") {
        sources.set(said.url, { title: said.title, site: said.site });
      }
      return [];
    }
    if (object.role === "continuation") {
      return [{ type: "continuation", actions: Array.isArray(object.pendingActions) ? object.pendingActions : [] }];
    }
    if (typeof object.message === "string" && object.message !== "" && (object.role === undefined || object.role === "assistant")) {
      pending += object.message;
      const text = release(false);
      return text === "" ? [{ type: "heartbeat" }] : [{ type: "delta", text }];
    }
    if (object.action === "title" || object.action === "status") {
      return [{ type: "heartbeat" }];
    }
    return [];
  }

  /** The events of one complete line. */
  function readLine(line) {
    if (!line.startsWith("data:")) {
      return [];
    }
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      const events = [];
      const tail = release(true) + sourceList();
      if (tail !== "") {
        events.push({ type: "delta", text: tail });
      }
      events.push({ type: "done" });
      return events;
    }
    if (data === "[PING]" || data.startsWith("[CHAT_TITLE:")) {
      return [{ type: "heartbeat" }];
    }
    let object = null;
    try {
      object = JSON.parse(data);
    } catch (failure) {
      return [];
    }
    return readObject(object);
  }

  return {
    /** Takes the next piece of the stream's text; answers the events its complete lines make. */
    push(text) {
      held += String(text);
      const lines = held.split("\n");
      held = lines.pop();
      const events = [];
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        for (const event of readLine(line)) {
          events.push(event);
        }
      }
      return events;
    },
  };
}
