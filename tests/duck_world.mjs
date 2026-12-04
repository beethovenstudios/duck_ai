// The rig of the Duck.ai cases: the plugin's own folder loaded in the run mode, its fixtures and its sentences. The Node side of
// what the C++ cases of the plugin held in their own host double.
// SPDX-License-Identifier: Apache-2.0

import { spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beethoven } from "./beethoven.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** The plugin's own folder: the repository's root. */
export const pluginFolder = join(here, "..").replaceAll("\\", "/");

/** The text of the committed stream @p name (under tests/fixtures). */
export const fixture = (name) => readFileSync(join(here, "fixtures", name), "utf8");

/** The text of the plugin's own book of sentences. */
export const book = () => readFileSync(join(pluginFolder, "prompts", "system", "duck_ai.en.xml"), "utf8");

/** The sentence of the plugin's own section @p id: the text of its first paragraph; empty when there is none. */
export function sentence(id) {
  const text = book();
  const open = text.indexOf(`id="${id}"`);
  const from = open < 0 ? -1 : text.indexOf("<p>", open);
  const to = from < 0 ? -1 : text.indexOf("</p>", from);
  return to < 0 ? "" : text.slice(from + 3, to);
}

/** The words each language pack of the plugin holds under @p key: [language, text] pairs (text undefined: the pack lacks the key). */
export const packWords = (key) => readdirSync(join(pluginFolder, "localization")).map((lang) => [lang, JSON.parse(readFileSync(join(pluginFolder, "localization", lang, "web.json"), "utf8")).web?.[key]]);

/** The plugin's models file, read. */
export const models = () => JSON.parse(readFileSync(join(pluginFolder, "models.json"), "utf8")).models;

/** An engine with the plugin loaded and nothing else played; answers the engine. A load that fails leaves no engine behind. */
export async function loadPlugin() {
  const engine = await beethoven();
  try {
    await engine.load({ folder: pluginFolder });
    return engine;
  } catch (failure) {
    engine.stop();
    throw failure;
  }
}

/** The turn a case posts is the web role's: the run mode's own subject (command and role "plugin_run") holds no network, and the page
 *  a turn opens is a network call of its subject. The frame names the command and role the case plays, as the run mode allows. */
function asWebTurn(line) {
  const frame = JSON.parse(line);
  if (frame.do !== "post") return line;
  return JSON.stringify({ command: "web", role: "user", ...frame });
}

/** The run mode over a child process, like the helper's own transport, but with the line writer kept so a case can say what the
 *  helper has no word for: the news of a page (`do browser`). */
function wireOverProcess() {
  const program = process.env.BVN_BEETHOVEN || "beethoven-server";
  const child = spawn(program, ["--plugin-run"], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  let closed = false;
  child.stdin.on("error", () => {}); // the engine leaving first is no fault of the case
  return {
    send: (line) => { if (!closed) child.stdin.write(asWebTurn(line) + "\n"); },
    onLine: (callback) => lines.on("line", callback),
    close: () => { closed = true; child.stdin.end(); },
    kill: () => child.kill(),
  };
}

/** How long a case waits for the plugin before it fails: the helper's own bound. */
const BOUND_MS = Number(process.env.BVN_RUN_BOUND_MS ?? 20000);

/** Answers once @p predicate holds; it is asked again each time @p watchers is told. A guard bounds the wait, never a clock the
 *  case waits out. */
function until(watchers, predicate, what, onLate, ms = BOUND_MS) {
  return new Promise((resolve, reject) => {
    if (predicate()) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      onLate(); // a wrong world fails the case and lets the engine go: nothing keeps the test process alive
      reject(new Error(`${what} did not happen within ${ms} ms`));
    }, ms);
    timer.unref();
    watchers.push(() => {
      if (!predicate()) return false;
      clearTimeout(timer);
      resolve();
      return true;
    });
  });
}

/**
 * The plugin loaded with a browser played by the case: the pages it opens, the scripts it runs in them and the pages it closes
 * are kept, and the case sends the page's news (`loaded`, `emit`, `done`, `gone`). @p kv seeds the plugin's key-value area before
 * it loads. Answers { engine, browser, dialogs, page, ... }.
 */
export async function startDuck({ kv = {}, helper = true } = {}) {
  const wire = wireOverProcess();
  const engine = await beethoven({ transport: wire });
  const watchers = [];
  const told = () => { for (let at = watchers.length - 1; at >= 0; at -= 1) if (watchers[at]()) watchers.splice(at, 1); };
  const browser = { opens: [], scripts: [], closes: [], admits: [] };
  engine.onExit("browser", (frame) => {
    const kept = { open: browser.opens, script: browser.scripts, close: browser.closes, admit: browser.admits }[frame.op];
    kept?.push(frame);
    queueMicrotask(told);
    return { ok: true };
  });
  try {
    await engine.load({ folder: pluginFolder, helper });
    // The plugin's key-value area exists once it is loaded: what the person answered earlier is seeded then.
    for (const [key, value] of Object.entries(kv)) engine.kvSeed("duck_ai", key, value);
  } catch (failure) {
    engine.stop();
    throw failure;
  }
  const say = (frame) => wire.send(JSON.stringify({ do: "browser", ...frame }));
  return {
    engine,
    browser,
    /** The questions the plugin posted (the engine's own notices, in order). */
    dialogs: engine.dialogs,
    /** Answers once the plugin has opened @p count pages / run @p count scripts / closed @p count pages / asked @p count dialogs. */
    opened: (count) => until(watchers, () => browser.opens.length >= count, `${count} page(s) opened`, () => engine.stop()),
    ran: (count) => until(watchers, () => browser.scripts.length >= count, `${count} script(s) run`, () => engine.stop()),
    closed: (count) => until(watchers, () => browser.closes.length >= count, `${count} page(s) closed`, () => engine.stop()),
    asked: (count) => engine.awaitDialogs(count),
    /** The page news the browser would send. */
    loaded: (session, status = 200) => say({ session, loaded: { status, url: "https://duck.ai/" } }),
    emit: (session, run, text) => say({ session, emit: { run, text } }),
    done: (session, run, error = "") => say({ session, done: { run, error } }),
    gone: (session, reason) => say({ session, gone: reason }),
    stop: () => engine.stop(),
  };
}
