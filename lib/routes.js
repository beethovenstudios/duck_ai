// routes.js: the routes the plugin brings. One route for each model of models.json, none until the notice was accepted
// and a helper can start. Each route takes the served form (the plugin is handed the tools and serves none: the site searches
// by itself), keeps no conversation, and serves the roles models.json names for it and no other.

import { routesOn } from "./account.js";

let cached = null;

/** The models of models.json: [{id, label, register, roles}]; none when the file cannot be read. */
export function models() {
  if (cached === null) {
    cached = [];
    const read = bvn.call("asset.read", { path: "models.json" });
    if (read && read.ok && read.result && typeof read.result.text === "string") {
      try {
        const parsed = JSON.parse(read.result.text);
        cached = Array.isArray(parsed.models) ? parsed.models : [];
      } catch (failure) {
        console.warn("duck_ai: models.json is not JSON: " + failure);
      }
    }
  }
  return cached;
}

/** The route of one model. */
function routeOf(model) {
  return {
    register: model.register,
    key: "plugin:duck_ai/" + model.register,
    api_style: "duck_ai",
    model: model.id,
    label: typeof model.label === "string" ? model.label : "",
    checked: true,
    prepaid: true,
    keeps_conversation: false,
    roles: Array.isArray(model.roles) ? model.roles : [],
    concurrent_requests: 1,
  };
}

/** The `routes` ask. */
export function onRoutes(ask) {
  const routes = routesOn() ? models().map(routeOf) : [];
  bvn.call("provide.answer", { id: ask.id, routes });
}
