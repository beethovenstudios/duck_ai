// The web role's models: a Duck.ai route serves it, and chat is not served by one. The plugin's own files are read as text; no
// frame is sent.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const folder = join(dirname(fileURLToPath(import.meta.url)), "..");

// The Duck.ai routes answer the operator of the web seat and no other agent: the plugin's models file names `web/operator` as a
// route's one role (never the web judge, which shares the seat), and each `[duck-ai-*]` section of its config/models.ini rates
// its name for `web` and not for `chat`.
test("WebModels.TheWebRoleIsServedByADuckAiRouteAndChatIsNot", () => {
  const models = JSON.parse(readFileSync(join(folder, "models.json"), "utf8"));
  assert.ok(Array.isArray(models.models) && models.models.length > 0, "the plugin's models file names no model");
  for (const model of models.models) {
    assert.deepEqual(model.roles, ["web/operator"], `a route's roles are not ["web/operator"]: ${JSON.stringify(model)}`);
  }

  // A section's name is on its header line and its ratings on its `fitness` line: read each Duck.ai section's own.
  let rated = 0;
  let inDuckSection = false;
  let section = "";
  for (const line of readFileSync(join(folder, "config", "models.ini"), "utf8").split(/\r?\n/)) {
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
