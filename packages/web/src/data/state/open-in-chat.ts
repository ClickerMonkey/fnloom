/**
 * Opening a fn's run in a new chat: the chat is made, the fn runs there as the person's run, and the page moves to it.
 * The fn page uses it for a fn whose kind a system draws (a saved widget, with its chips, pager and row actions); the
 * widgets system's own page does the same through its page host (`host.openChat`).
 */
import type { QualifiedName } from '@fnloom/core';
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { fnLabel } from '../../chat/logic/labels.ts';
import { openChat } from '../../chat/state/open-chat.ts';
import { useStores } from '../../state/stores.ts';

/** Run fns in a new chat; `opening` is the fn on its way. */
export function useChatOpener() {
  const { chat, toasts } = useStores();
  const router = useRouter();
  const opening = ref('');
  async function open(fn: QualifiedName): Promise<void> {
    opening.value = fn;
    try {
      await openChat({ chat, push: (to) => router.push(to) }, { title: fnLabel(fn), run: { fn, args: {} } });
    } catch (error) {
      toasts.error("Couldn't open it in a chat", error instanceof Error ? error.message : String(error));
    } finally {
      opening.value = '';
    }
  }
  return { opening, open };
}
