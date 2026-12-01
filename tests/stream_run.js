// The plugin's own test module, run in the plugin's VM through the run mode's module frame: it pushes pieces through the
// stream reader (lib/stream.js) in order and answers the events of every push, so a case reads the reader without a turn.
// SPDX-License-Identifier: Apache-2.0
//
// The module runs in the plugin's own VM with the VM's own `console`, which writes the host's log, so the one line the reader logs
// is kept by wrapping console.warn. The VM's `bvn.call("asset.read")` is the real one: the run mode asks the case, which answers
// it with the plugin's book (tests/stream.test.mjs).

import { createReader } from "../lib/stream.js";

/** The events of every push of @p pieces (an array of strings), in order, and what the reader logged with console.warn. */
export function read(pieces) {
  const warned = [];
  const warn = console.warn;
  console.warn = (message) => { warned.push(String(message)); };
  const reader = createReader();
  const events = [];
  for (const piece of pieces) {
    for (const event of reader.push(piece)) events.push(event);
  }
  console.warn = warn;
  return { events, warned };
}
