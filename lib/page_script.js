// page_script.js: the two texts that run inside the site's page. Each is written here as a function, so it is read and
// checked as code, and is sent as that function's source.
//
//   hook(model)   the script every document of the session gets before the page's own scripts. It makes the turn's model
//                 the page's default, so the page opens on it and builds that model's own request, and it wraps window.fetch. The
//                 page's own chat request (POST /duckchat/v1/chat, built by the page with its proof in the headers) goes out
//                 as the page built it, and the answer is read from a clone, chunk by chunk, while the page gets its own copy.
//   approve()     the script of the run that follows a stream stopped on a pending approval of the site's web search: it presses
//                 the page's own approval control; the page then sends its resume request, which the hook reads like the first.
//   run(payload)  the script of one run. It names the turn's payload on one line (`const PAYLOAD = <json>;`), then makes the
//                 page send: it types the turn's message into the page's chat box and presses the box's own send button.
//
// What the page script tells the plugin, one text at a time through bvnEmit: `{"head": {"status", "retry_after_s"?}}` first,
// then `{"chunk": "<the stream's text as it arrived>"}`; the run ends when the stream ends.

const hookBody = function (model) {
  // The page opens on the turn's model, as on a model the person picked as the default: the page then builds that
  // model's own request (an encrypted model's included), which a model swapped into another model's request is not.
  if (model) {
    try {
      window.localStorage.setItem("defaultDuckaiModel", JSON.stringify(model));
    } catch (failure) {
      // expected: storage refused leaves the page's own default, and the request still names the turn's model.
    }
  }
  const realFetch = window.fetch;
  const chatUrl = /\/duckchat\/v1\/chat(\?|$)/;
  window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : input && input.url ? input.url : "";
    const method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    const emit = window.__bvnOut;
    if (!chatUrl.test(url) || method !== "POST" || !init || typeof init.body !== "string" || !emit) {
      return realFetch.apply(this, arguments);
    }
    // The request goes out as the page built it: the turn's message typed into the page's own chat box, on the model the
    // page opened on. A model the site encrypts carries the message in a form only the page makes, so nothing in the
    // request is changed here; a later request is the page's own resume of a stopped answer, read the same way.
    // The request as the page built it, for the trace log.
    emit(JSON.stringify({ page_request: init.body }));
    return realFetch.call(this, input, init).then(
      (response) => {
        const retry = Number(response.headers.get("retry-after"));
        const head = { status: response.status };
        if (Number.isFinite(retry) && retry >= 0 && response.headers.get("retry-after") !== null) {
          head.retry_after_s = retry;
        }
        // An answer that is no success says why in its body: its opening goes with the head, so the turn's error names
        // what the site refused, and nothing is streamed after it.
        if (response.status < 200 || response.status >= 300) {
          const told = () => {
            emit(JSON.stringify({ head }));
            window.__bvnFinish();
            return response;
          };
          return response.clone().text().then((text) => {
            head.said = String(text).slice(0, 400);
            return told();
          }, told);
        }
        emit(JSON.stringify({ head }));
        const reader = response.clone().body.getReader();
        const decoder = new TextDecoder();
        const pump = () =>
          reader.read().then((step) => {
            if (step.done) {
              window.__bvnFinish();
              return undefined;
            }
            emit(JSON.stringify({ chunk: decoder.decode(step.value, { stream: true }) }));
            return pump();
          });
        pump().catch(() => window.__bvnFinish());
        return response;
      },
      (failure) => {
        emit(JSON.stringify({ head: { status: 0 } }));
        window.__bvnFinish();
        throw failure;
      },
    );
  };
};

const runBody = async function (bvnEmit, payload) {
  // The turn's message, as the host handed it (its secrets already stood in for): typed into the chat box as a person
  // would, so the page builds the whole request for it.
  const last = payload.messages[payload.messages.length - 1];
  const message = last && typeof last.content === "string" ? last.content : "";
  const isVisible = (element) => element.getBoundingClientRect().width > 0;
  // The chat box is never a search box and never inside the sidebar.
  const isChatBox = (element) => {
    const said = ((element.getAttribute("aria-label") || "") + " " + (element.getAttribute("placeholder") || "") + " " + (element.getAttribute("role") || "") + " " + (element.getAttribute("type") || "")).toLowerCase();
    return isVisible(element) && !said.includes("search") && !element.closest("nav, aside, [role=search], [role=navigation]");
  };
  const findBox = () => [...document.querySelectorAll("textarea, [contenteditable=true], [role=textbox], input[type=text], input:not([type])")].find(isChatBox);
  // The send button is the chat box's own, named Ask or Send, and is often disabled until the box has text.
  const nameOf = (button) => (button.getAttribute("aria-label") || button.getAttribute("title") || button.textContent || "").trim();
  const sendButtons = (box) => {
    let scope = box.closest("form") || box.parentElement;
    for (let up = 0; scope && up < 8; up += 1, scope = scope.parentElement) {
      const found = [...scope.querySelectorAll("button, [role=button]")].filter((button) => /^(ask|send)\b/i.test(nameOf(button)) && !button.closest("nav, aside, [role=navigation]"));
      if (found.length > 0) {
        return found;
      }
    }
    return [];
  };
  // Waits, on the page's own changes, for what @p find answers (bound: 30 s); null when nothing came.
  const waitFor = (find) =>
    new Promise((resolve) => {
      if (find()) {
        resolve(find());
        return;
      }
      const watch = new MutationObserver(() => {
        if (find()) {
          watch.disconnect();
          resolve(find());
        }
      });
      watch.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "disabled", "aria-disabled"] });
      setTimeout(() => {
        watch.disconnect();
        resolve(null);
      }, 30000);
    });

  const box = await waitFor(findBox);
  if (!box) {
    throw new Error("no chat box appeared");
  }
  // The request itself is the page's: its durableStream (messageId, conversationId, publicKey) and its proof headers are made
  // by the page when the chat box is sent, and are never named or sent from here.
  window.__bvnOut = bvnEmit;
  const finished = new Promise((resolve) => {
    window.__bvnFinish = resolve;
  });
  box.focus();
  if (box.tagName === "TEXTAREA" || box.tagName === "INPUT") {
    const prototype = box.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(box, message);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    document.execCommand("insertText", false, message);
  }
  const send = await waitFor(() => sendButtons(box).find((button) => isVisible(button) && !button.disabled && button.getAttribute("aria-disabled") !== "true"));
  if (!send) {
    throw new Error("no send button");
  }
  send.click();
  await finished;
};

const approveBody = async function (bvnEmit) {
  const isVisible = (element) => element.getBoundingClientRect().width > 0;
  const wordsOf = (button) => (button.textContent || "").trim();
  // The approval is the first of two sibling buttons that each carry words of their own, drawn outside the sidebar and outside
  // the chat form (the page writes the approving choice first and the declining one after it); the newest such pair is the
  // prompt the stream stopped on. Nothing here depends on the words the page uses.
  const findApproval = () => {
    let found = null;
    for (const parent of document.querySelectorAll("*")) {
      const buttons = [...parent.children].filter((child) => child.matches("button, [role=button]"));
      const usable = (button) => isVisible(button) && wordsOf(button) !== "" && !button.disabled && !button.closest("nav, aside, form, [role=navigation]");
      if (buttons.length === 2 && buttons.every(usable)) {
        found = buttons[0];
      }
    }
    return found;
  };
  const waitFor = (find) =>
    new Promise((resolve) => {
      if (find()) {
        resolve(find());
        return;
      }
      const watch = new MutationObserver(() => {
        if (find()) {
          watch.disconnect();
          resolve(find());
        }
      });
      watch.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
      setTimeout(() => {
        watch.disconnect();
        resolve(null);
      }, 30000);
    });
  const control = await waitFor(findApproval);
  if (!control) {
    throw new Error("no approval control appeared");
  }
  // The resume request is the page's own: this run only reads it.
  window.__bvnOut = bvnEmit;
  const finished = new Promise((resolve) => {
    window.__bvnFinish = resolve;
  });
  control.click();
  await finished;
};

/** The init script of a session for the turn's @p model: the text of hookBody, called at once with it. */
export function hook(model) {
  return "(" + hookBody.toString() + ")(" + JSON.stringify(model || "") + ");";
}

/** The run script for @p payload ({model, messages: [{role, content}]}): the payload on one line, then the page's work. */
export function run(payload) {
  return "const PAYLOAD = " + JSON.stringify(payload) + ";\nawait (" + runBody.toString() + ")(bvnEmit, PAYLOAD);\n";
}

/** The run script that gives the site's search its approval: the page's approval control is pressed and the resumed answer is read. */
export function approve() {
  return "/* approval of the site's search */\nawait (" + approveBody.toString() + ")(bvnEmit);\n";
}
