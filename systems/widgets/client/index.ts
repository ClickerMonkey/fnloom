/**
 * The widgets system's client, typed by the contract: every chart family a result can be drawn with (the hub's visual
 * registry, `hub/visuals`, drawn with the ECharts this bundle carries); a `make_widget` proposal drawn as its card with
 * Save, and a saved widget's result (any fn of the `widget` kind) with the app's result view and the widget's chip row,
 * keeping a look picked in its Settings (both through the result-renderer slot, so the chat and the fn page draw them
 * under their own run line); "Make a widget" in a plain result table's 3-dot menu (`resultItems`, which asks the agent
 * to propose one); and the saved widgets' page (`/s/widgets/saved`). The chat loads this module from the hub.
 */
// typescript-eslint can't see the types of .vue modules from .ts files (as for packages/web/src/main.ts); vue-tsc
// checks this file, so the renderers' props are still checked against the contract
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { HUB_VISUALS, client } from '@fnloom/sdk';
import { widgets } from '../shared/index.ts';
import { CHART_ENTRIES } from './charts/index.ts';
import { saveWidgetRequest } from './chips.ts';
import ProposalCard from './ProposalCard.vue';
import SavedWidget from './SavedWidget.vue';
import WidgetsPage from './WidgetsPage.vue';

export default client(widgets, {
  results: { fns: { make_widget: ProposalCard }, kinds: { widget: SavedWidget } },
  pages: { WidgetsPage },
  visuals: { [HUB_VISUALS]: CHART_ENTRIES },
  resultItems: {
    make_widget: {
      label: 'Make a widget', icon: 'grid',
      // the rows of a write can't be a widget's source
      offered: (view) => !view.readOnly,
      async run(view, ask) { await ask(saveWidgetRequest(view.fn, view.args), true); },
    },
  },
});
