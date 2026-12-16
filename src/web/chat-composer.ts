import { sendChatMessage, TwitchClientError, type TwitchAuthState } from './twitch-client';
import { byId } from './shell';

// The channel is set only once live metadata resolves. Never post to a VOD.
export class ChatComposer {
  private readonly footer = byId('chat-footer');
  private readonly form = byId('chat-form') as HTMLFormElement;
  private readonly input = byId('chat-input') as HTMLInputElement;
  private readonly send = byId('chat-send') as HTMLButtonElement;
  private readonly login = byId('chat-login') as HTMLAnchorElement;
  private readonly status = byId('chat-status');
  private channelId = '';
  private version = 0;
  private busy = false;
  private allowed = false;
  private auth: TwitchAuthState = { authenticated:false, user:null };

  constructor() {
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      void this.submit();
    });
    this.input.addEventListener('input', () => {
      this.status.textContent = '';
      this.update();
    });
  }

  setAuth(auth: TwitchAuthState) {
    if (this.auth.user?.id !== auth.user?.id) this.reset();
    this.auth = auth;
    this.allowed = !!(auth.authenticated && auth.canChat);
    this.update();
  }

  setLive(channel = '', id = '') {
    this.reset();
    this.channelId = id;
    this.login.href = '/api/auth/login?chat=' + encodeURIComponent(channel);
    this.input.placeholder = 'Scrivi in chat…';
    this.input.setAttribute('aria-label', 'Messaggio in diretta su ' + channel);
    this.update();
  }

  private reset() {
    this.version++;
    this.input.value = '';
    this.status.textContent = '';
    this.busy = false;
  }

  private update() {
    this.footer.hidden = !this.channelId;
    this.login.hidden = this.allowed;
    this.login.textContent = this.auth.authenticated ? 'Autorizza la chat su Twitch' : 'Accedi con Twitch per scrivere';
    this.form.hidden = !this.allowed;
    this.input.readOnly = this.busy;
    this.send.disabled = this.busy || !this.input.value.trim();
  }

  private async submit() {
    const message = this.input.value.trim();
    if (!this.allowed || !this.channelId || !message || this.busy || message.length > 500) return;
    const version = this.version;
    this.busy = true;
    this.status.textContent = 'Invio…';
    this.update();
    try {
      await sendChatMessage(this.channelId, message);
      if (version !== this.version) return;
      this.input.value = '';
      this.status.textContent = 'Inviato in diretta';
    } catch (error) {
      if (version !== this.version) return;
      if (error instanceof TwitchClientError && error.statusCode === 401) this.allowed = false;
      this.status.textContent = error instanceof TwitchClientError
        ? error.message : 'Invio non confermato. Controlla la chat prima di riprovare.';
    } finally {
      if (version === this.version) {
        this.busy = false;
        this.update();
      }
    }
  }
}
