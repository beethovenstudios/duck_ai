// account.js: the plugin's account. It has no login: its one action is the notice. Until the user answers the notice with a
// yes, the account says so and offers the login action; the action asks the notice, keeps the answer in the plugin's own
// key-value area, and answers `login_opened` on a yes, so the panel reloads the routes with no restart.

const ANSWER_KEY = "notice_answer";
const VERSION_KEY = "notice_version";
const DIALOG_KEY = "notice";
/** The version of the notice's text a yes is kept for. A yes kept for an older text is not a yes: the notice is asked again. */
const NOTICE_VERSION = "2";
/** The account's name, and the notice of each state, as keys of the plugin's own packs. */
const NAME_KEY = "web_duck_ai__display_name";
/** The state the account answers and the notice key that says what it means, one entry for each. */
const STATES = {
  consent_owed: "web_duck_ai__needs_notice",
  not_installed: "web_duck_ai__no_browser",
  ready: "web_duck_ai__ready",
};

/** The text kept under @p key; empty when none is. */
function kept(key) {
  const read = bvn.call("kv.get", { key });
  return read && read.ok && read.result && read.result.found === true && typeof read.result.value === "string"
    ? read.result.value
    : "";
}

/** The user's answer to the notice: "yes", "no" or "" while it is owed. A yes kept for another version of the notice is owed. */
export function noticeAnswer() {
  const answer = kept(ANSWER_KEY);
  if (answer === "yes") {
    return kept(VERSION_KEY) === NOTICE_VERSION ? "yes" : "";
  }
  return answer;
}

/** Keeps the answer @p choice with the version of the notice it answered. */
function keep(choice) {
  const answer = choice === "yes" ? "yes" : "no";
  bvn.call("kv.put", { key: ANSWER_KEY, value: answer });
  bvn.call("kv.put", { key: VERSION_KEY, value: NOTICE_VERSION });
  return answer;
}

/** Whether a helper can start on this machine. */
export function helperPresent() {
  const read = bvn.call("browser.present", {});
  return Boolean(read && read.ok && read.result && read.result.present === true);
}

/** Whether the routes are on: the notice was accepted and a helper can start. */
export function routesOn() {
  return noticeAnswer() === "yes" && helperPresent();
}

/** The one login ask waiting for the notice's answer: {ask}, or null. */
let pending = null;

function answer(id, body) {
  bvn.call("provide.answer", Object.assign({ id }, body));
}

/** The `status` ask: the state (the notice that is owed, the absence of a helper, or ready) and the notice that says what it means. */
function status(ask) {
  const owed = noticeAnswer() !== "yes";
  let state = "ready";
  if (owed) {
    state = "consent_owed";
  } else if (!helperPresent()) {
    state = "not_installed";
  }
  answer(ask.id, { state, display_name: NAME_KEY, notice: [{ key: STATES[state] }], install: false, login: owed, refresh: false, update: false, version: "" });
}

/** The `login` ask: asks the notice; the answer comes with the event `dialog.answered`. */
function login(ask) {
  if (noticeAnswer() === "yes") {
    answer(ask.id, { code: "login_opened", detail: "" });
    return;
  }
  const asked = bvn.call("dialog.ask", {
    key: DIALOG_KEY,
    title: "duck_ai.notice.title",
    body: "duck_ai.notice.body",
    choices: [
      { id: "yes", label: "duck_ai.notice.yes" },
      { id: "no", label: "duck_ai.notice.no" },
    ],
  });
  if (!asked || !asked.ok) {
    answer(ask.id, { code: "login_failed", detail: "the notice could not be asked" });
    return;
  }
  if (asked.result && typeof asked.result.answered === "string" && asked.result.answered !== "") {
    settle(ask.id, asked.result.answered);
    return;
  }
  pending = { ask: ask.id };
}

/** Keeps the choice and ends the login ask @p id with the outcome the choice means. */
function settle(id, choice) {
  if (keep(choice) === "yes") {
    answer(id, { code: "login_opened", detail: "" });
  } else {
    answer(id, { code: "login_failed", detail: "the notice was declined" });
  }
}

/** One ask of the slot `account`. */
export function onAsk(ask) {
  switch (ask.call) {
    case "status":
      status(ask);
      return;
    case "login":
      login(ask);
      return;
    case "install_argv":
      answer(ask.id, { argv: [] });
      return;
    case "update_argv":
      answer(ask.id, {});
      return;
    case "import_target":
      answer(ask.id, { reason: "Duck.ai has no address a CLI can call" });
      return;
    case "refresh":
      answer(ask.id, { code: "nothing_to_refresh", detail: "" });
      return;
    case "stop":
      return;
    default:
      answer(ask.id, {});
  }
}

/** The event `dialog.answered`: ends the login ask the notice was asked for. True when the event was the notice's. */
export function onDialogAnswered(event) {
  if (event.key !== DIALOG_KEY) {
    return false;
  }
  if (pending !== null) {
    const id = pending.ask;
    pending = null;
    settle(id, event.choice);
  } else {
    keep(event.choice);
  }
  return true;
}
