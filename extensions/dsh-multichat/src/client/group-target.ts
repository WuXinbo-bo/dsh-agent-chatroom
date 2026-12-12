import type { ConversationViewBuilder, ConversationViewDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';

/**
 * The group surface reads its room over the plugin's own HTTP surface rather
 * than from Session events, so its Conversation target contributes no Nodes.
 *
 * Registering the target is load-bearing in two ways: the shell only renders a
 * View area for a conversation whose target set is non-empty, and
 * `isActive` reports the target as visible activity, which is what moves a
 * conversation that has no chat history of its own out of the blank phase so
 * the group View can occupy it.
 */
export const GROUP_TARGET: ConversationViewDefinition<never, true> = {
  target: 'dsh-multichat',
  create(): ConversationViewBuilder<never, true> {
    return {
      empty: true,
      replace: () => true,
      apply: () => true,
    };
  },
  isActive: () => true,
};
