The hub is itself a system named `hub`. Its contract is `packages/sdk/src/hub.ts`; the hub implements it in its own
process and imports it into its catalog at boot like any system's (`packages/hub/src/boot/hub-manifest.ts`), with its
context files (`packages/hub/context/`) and its fns sorted into API groups (`boot/hub-groups.ts`). Everything below is
read from that manifest.

<!-- generate: hub-counts -->

Many of the hub's fns stand for a web endpoint: their args are the endpoint's body and their result its response, so a
read fn and its web endpoint are one operation with one shape (the SDK's `HUB_READ_ENDPOINTS`, `ADMIN_ENDPOINTS` and
the other `*_ENDPOINTS` maps; [the web API](#3-the-web-api-browser) names the fn beside each endpoint).

**Who may run them.** A fn tagged `admin` runs only for an admin, and nobody else is shown it in searches, prompts or
lists (`packages/hub/src/access/scope.ts`); it is never exposed through a hub MCP. Every other fn follows the access
rules like any system's.

**Whether they ask.** A fn tagged `read` runs without asking unless a policy says otherwise. A fn tagged `own` changes
only what the calling system makes for a run, so a system's call of it runs without asking. Any other fn waits for the
person's approval unless a policy allows it.

**Who sees them.** A fn's visibility says who it is shown to: the model, people, both, or neither (code only, such as
the fns the widgets system calls). A fn shown only to people, or to neither, never reaches the model.

### When the chat model sees them

The chat agents are fns of the hub's `llm` kind. Each starts with the fns its payload lists; everything else reaches
the model when the session loads it, the message names it (by qualified name or `@` mention), the enricher suggests
it, the contextor picks it, or a result exposes it. Hub fns are indexed and suggested like any system's.

<!-- generate: hub-agents -->

The hub's own context items are injected into the chat agents, and each brings the fns it explains:

<!-- generate: hub-injected -->

In the static mode the model always gets the same fixed calls, and the selected fns are shown as cards. The search,
load and drop fns whose jobs the fixed calls do are never shown in it:

<!-- generate: hub-static -->

### The fns, by API group

"Asks first" is whether a run waits for the person's approval when no policy matches; "Shown to" is the fn's
visibility. Args are the fn's gin type, shortened to its field names when long.

<!-- generate: hub-fns -->
