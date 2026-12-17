import type { ChatMessage } from '../shared/types';

// Twitch can render the same message after IRC, sometimes with a generated DOM ID.
export class ChatBadgeFallback {
  private byId = new Map<string, (badges: ChatMessage['badges']) => void>();
  private byText = new Map<string, (badges: ChatMessage['badges']) => void>();

  observe(msg: ChatMessage, signature: string): void {
    if (msg.badges.length) {
      const finish = this.byId.get(msg.id) ?? this.byText.get(signature);
      finish?.(msg.badges);
    }
  }

  track(msg: ChatMessage, signature: string): void {
    if (!msg.badgeKeys?.length || msg.badges.length) return;
    msg.pendingBadges = new Promise(resolve => {
      const finish = (badges: ChatMessage['badges']) => {
        clearTimeout(timer);
        this.byId.delete(msg.id);
        if (this.byText.get(signature) === finish) this.byText.delete(signature);
        resolve(badges);
      };
      const timer = setTimeout(() => finish([]), 3000);
      this.byId.set(msg.id, finish);
      this.byText.set(signature, finish);
    });
  }
}
