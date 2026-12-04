// The notice, the account and the routes of the Duck.ai plugin, over the plugin loaded in the run mode: the status the panel
// shows, the login ask that asks the notice, the routes offered once it was answered yes, and where no helper can start.
// SPDX-License-Identifier: Apache-2.0
//
// The plugin keeps the person's answer in its own key-value area (`notice_answer`, with `notice_version`, the version of the
// notice's text the answer was given for). A case that needs a kept yes seeds both after the load.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { models, packWords, pluginFolder, sentence, startDuck } from "./duck_world.mjs";

/** What a person who answered yes to the current notice has kept. */
const ACCEPTED = { notice_answer: "yes", notice_version: "2" };

/** Runs @p body over a plugin started with @p options and stops it, whatever the body did. */
async function withDuck(options, body) {
  const duck = await startDuck(options);
  try {
    return await body(duck);
  } finally {
    duck.stop();
  }
}

/** The status ask's answer. */
const status = (duck) => duck.engine.ask("account", "status", { wait_ms: 1000 }).then((answer) => answer.body);

/** The routes the plugin offers now. */
const routes = (duck) => duck.engine.ask("route_source", "routes", { wait_ms: 2000 }).then((answer) => answer.body.routes);

// The notice is owed until the user answers yes: the account says so in a sentence of its own and offers the login action, which
// is how the panel shows it.
test("DuckAi.TheStatusSaysTheNoticeIsOwedAndOffersTheLoginAction", async () => {
  const owed = await withDuck({}, status);
  assert.equal(owed.login, true, JSON.stringify(owed));
  assert.equal(owed.install, false);
  assert.equal(owed.refresh, false);
  assert.equal(owed.state, "consent_owed", JSON.stringify(owed));
  assert.equal(owed.display_name, "web_duck_ai__display_name");
  assert.deepEqual(owed.notice, [{ key: "web_duck_ai__needs_notice" }], JSON.stringify(owed));

  // After a yes the login action is gone, the account is ready and the notice is another key.
  const ready = await withDuck({ kv: ACCEPTED }, status);
  assert.equal(ready.login, false, JSON.stringify(ready));
  assert.equal(ready.state, "ready", JSON.stringify(ready));
  assert.deepEqual(ready.notice, [{ key: "web_duck_ai__ready" }], JSON.stringify(ready));

  // Where no helper can start, the account says why in a notice of its own.
  const without = await withDuck({ kv: ACCEPTED, helper: false }, status);
  assert.deepEqual(without.notice, [{ key: "web_duck_ai__no_browser" }], JSON.stringify(without));

  // The account's name and the notices the status names are keys of the plugin's own packs, held in every language the packs hold;
  // the English words say what each state means.
  const words = { web_duck_ai__display_name: "Duck.ai", web_duck_ai__needs_notice: "notice", web_duck_ai__no_browser: "browser helper", web_duck_ai__ready: "on for the web command" };
  const named = new Set([owed.display_name, ...[owed, ready, without].flatMap((one) => one.notice.map((entry) => entry.key))]);
  assert.deepEqual([...named].sort(), Object.keys(words).sort(), "the status names a key the packs are not checked for");
  for (const [key, part] of Object.entries(words)) {
    const packs = packWords(key);
    assert.ok(packs.length > 0, "the plugin holds no pack");
    for (const [lang, text] of packs) assert.equal(typeof text, "string", `${lang} pack lacks ${key}`);
    assert.ok(packs.find(([lang]) => lang === "en")[1].includes(part), `${key}: ${packs.find(([lang]) => lang === "en")[1]}`);
  }
});

// The login action asks the one question; the words of it are sections of the plugin's own id; a yes is kept and answers
// `login_opened`, a no is kept and opens nothing.
test("DuckAi.TheLoginAskAsksTheNoticeAndAYesAnswersLoginOpened", async () => {
  const yes = await withDuck({}, async (duck) => {
    const login = duck.engine.ask("account", "login", { login_id: "x", program: "" });
    await duck.asked(1);
    assert.equal(duck.dialogs.length, 1, "the question was not asked once");
    const asked = duck.dialogs[0];
    assert.equal(asked.title, sentence("duck_ai.notice.title"));
    assert.equal(asked.body, sentence("duck_ai.notice.body"));
    assert.deepEqual(asked.choices.map((choice) => choice.id), ["yes", "no"]);
    assert.deepEqual(asked.choices.map((choice) => choice.label), [sentence("duck_ai.notice.yes"), sentence("duck_ai.notice.no")]);
    // The notice says the four facts: the public page with no account, the prompts going to the site under its terms, the terms'
    // ban on automated querying, and that nothing here avoids a limit; every word of the question is a section of the plugin's own
    // prompt file, none missing.
    for (const section of ["duck_ai.notice.title", "duck_ai.notice.body", "duck_ai.notice.yes", "duck_ai.notice.no"]) {
      assert.notEqual(sentence(section), "", `${section} is missing`);
    }
    for (const fact of ["no account", "privacy terms", "automated", "limit"]) {
      assert.ok(`${asked.title} ${asked.body}`.includes(fact), `the notice does not say: ${fact}`);
    }
    duck.engine.answerDialog(asked.id, "yes");
    const outcome = (await login).body;
    const kept = { answer: await duck.engine.kvRead("duck_ai", "notice_answer"), version: await duck.engine.kvRead("duck_ai", "notice_version") };
    return { outcome, kept };
  });
  assert.equal(yes.outcome.code, "login_opened", JSON.stringify(yes.outcome));
  assert.equal(yes.kept.answer.value, "yes");
  assert.equal(yes.kept.version.value, "2", "the answer is kept with the version of the notice it answered");

  const no = await withDuck({}, async (duck) => {
    const login = duck.engine.ask("account", "login", { login_id: "x", program: "" });
    await duck.asked(1);
    duck.engine.answerDialog(duck.dialogs[0].id, "no");
    return { outcome: (await login).body, kept: await duck.engine.kvRead("duck_ai", "notice_answer") };
  });
  assert.equal(no.kept.value, "no");
  assert.notEqual(no.outcome.code, "login_opened");
});

// Until the notice is answered yes the plugin brings no route; the ask is answered, with none. After a yes it brings one route
// for each model of its models file, each named as the file names it.
test("DuckAi.RoutesAreOfferedOnlyAfterTheNoticeIsAccepted", async () => {
  const none = await withDuck({}, routes);
  assert.ok(Array.isArray(none), "the routes ask was not answered with a list");
  assert.equal(none.length, 0);

  const offered = await withDuck({ kv: ACCEPTED }, routes);
  const wanted = models();
  assert.equal(offered.length, wanted.length, "one route for each model of models.json");
  wanted.forEach((model, at) => {
    assert.equal(offered[at].register, model.register);
    assert.equal(offered[at].key, `plugin:duck_ai/${model.register}`);
    assert.equal(offered[at].api_style, "duck_ai");
    assert.equal(offered[at].model, model.id);
    assert.equal(offered[at].checked, true);
    assert.equal(offered[at].keeps_conversation, false);
    assert.equal(offered[at].label, model.label, "the route answers the model's label from models.json");
    assert.ok(!offered[at].setting, "a route made from the model list names no setting");
  });
});

// A yes in the login ask makes the routes appear with no restart: the same instance answers the next routes ask with them.
test("DuckAi.AfterAYesTheRoutesAppearWithNoRestart", async () => {
  const seen = await withDuck({}, async (duck) => {
    const before = await routes(duck);
    const login = duck.engine.ask("account", "login", { login_id: "x", program: "" });
    await duck.asked(1);
    duck.engine.answerDialog(duck.dialogs[0].id, "yes");
    await login;
    return { before, after: await routes(duck) };
  });
  assert.equal(seen.before.length, 0);
  assert.ok(seen.after.length > 0, "the routes did not appear after the yes");
});

// Where the helper cannot start the plugin brings no route and its account says why, in a sentence that is not the notice's.
test("DuckAi.WhereTheHelperCannotStartNoRouteIsOffered", async () => {
  const without = await withDuck({ kv: ACCEPTED, helper: false }, async (duck) => ({ routes: await routes(duck), status: await status(duck) }));
  assert.equal(without.routes.length, 0);
  assert.equal(without.status.state, "not_installed", JSON.stringify(without.status));
  assert.deepEqual(without.status.notice, [{ key: "web_duck_ai__no_browser" }]);

  const withHelper = await withDuck({ kv: ACCEPTED }, status);
  assert.equal(withHelper.state, "ready");
  assert.notDeepEqual(without.status.notice, withHelper.notice);
});

// With no route at all the account still shows its notice: the status of a plugin with no route is answered.
test("DuckAi.WithNoRouteTheEndpointsPanelStillShowsThePluginsNotice", async () => {
  const shown = await withDuck({ helper: false }, status);
  assert.deepEqual(shown.notice, [{ key: "web_duck_ai__needs_notice" }], JSON.stringify(shown));
  assert.equal(shown.display_name, "web_duck_ai__display_name");
});

// A Duck.ai route takes the served form (the route answer's default: no `tool_form` member), serves the operator of the web seat
// and no other role, and the models are the ones seen to search, Gemma first.
test("DuckAi.TheRoutesAreServed", async () => {
  const offered = await withDuck({ kv: ACCEPTED }, routes);
  const wanted = models();
  assert.ok(offered.length >= 2);
  assert.equal(offered.length, wanted.length);
  offered.forEach((route, at) => {
    assert.equal("tool_form" in route, false, "a served route names no form: it is the default");
    assert.deepEqual(route.roles, ["web/operator"], "the operator of the web seat alone");
    assert.deepEqual(wanted[at].roles, ["web/operator"]);
  });
  assert.equal(wanted[0].id, "tinfoil/gemma4-31b", "Gemma is first");
  assert.equal(wanted[0].label, "Gemma 4 31B");
  const ids = wanted.map((model) => model.id);
  assert.ok(ids.includes("gpt-6-luna"));
  assert.ok(!ids.includes("gpt-4o-mini"), "a model never seen to search is not listed");

  // Each `[duck-ai-*]` section of the plugin's config/models.ini rates its name for `web` and not for `chat`: a section's name is
  // on its header line and its ratings on its `fitness` line.
  let rated = 0;
  let inDuckSection = false;
  let section = "";
  for (const line of readFileSync(join(pluginFolder, "config", "models.ini"), "utf8").split(/\r?\n/)) {
    if (line.startsWith("[")) {
      section = line;
      inDuckSection = line.startsWith("[duck-ai-");
      if (inDuckSection) rated += 1;
      continue;
    }
    if (!inDuckSection || !line.startsWith("fitness")) continue;
    assert.ok(line.includes("web:"), `${section} is not rated for web: ${line}`);
    assert.ok(!line.includes("chat:"), `${section} is rated for chat: ${line}`);
  }
  assert.ok(rated > 0, "models.ini names no Duck.ai route");
});

// The notice now also says a Gemma route's searches leave Tinfoil for DuckDuckGo's search, and its yes is the standing consent. A
// yes kept before the notice said so has no version of it: it is not a yes. The notice is owed, no route is offered, and the
// login ask asks it; the new yes is kept with the version.
test("DuckAi.ANoticeAnsweredBeforeItNamedTheSearchIsAskedAgain", async () => {
  const body = sentence("duck_ai.notice.body");
  assert.ok(body.includes("Tinfoil"), "the notice does not say where a Gemma route's searches leave from");
  assert.ok(body.includes("DuckDuckGo"), "the notice does not say where they go");

  const seen = await withDuck({ kv: { notice_answer: "yes" } }, async (duck) => {
    const owed = await status(duck);
    const before = await routes(duck);
    const login = duck.engine.ask("account", "login", { login_id: "x", program: "" });
    await duck.asked(1);
    duck.engine.answerDialog(duck.dialogs[0].id, "yes");
    await login;
    return { owed, before, asked: duck.dialogs.length, version: await duck.engine.kvRead("duck_ai", "notice_version"), after: await routes(duck) };
  });
  assert.equal(seen.owed.login, true, `the old yes still stands: ${JSON.stringify(seen.owed)}`);
  assert.equal(seen.before.length, 0, "a route was offered on a yes to the older notice");
  assert.equal(seen.asked, 1, "the notice was not asked again");
  assert.equal(seen.version.value, "2");
  assert.ok(seen.after.length > 0, "the new yes did not bring the routes");
});
