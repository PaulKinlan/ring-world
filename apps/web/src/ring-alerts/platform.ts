// The browser's side of notifications behind one small interface (task web-ring-alerts,
// #4907), so the logic can be tested without a browser: permission, the push subscription,
// the app badge and the install prompt.
import type { SubscriptionJson } from './client.ts';

export type PermissionState3 = 'default' | 'granted' | 'denied';

export interface PushPlatform {
  /** Notifications, a service worker and push are all here. */
  supported(): boolean;
  permission(): PermissionState3;
  /** Shows the browser's own prompt. Call only from a press. */
  requestPermission(): Promise<PermissionState3>;
  /** This browser's push subscription, if it has one. */
  subscription(): Promise<SubscriptionJson | null>;
  subscribe(publicKey: string): Promise<SubscriptionJson | null>;
  unsubscribe(): Promise<void>;
  clearBadge(): void;
  /** True once the browser has said the game can be installed. */
  canInstall(): boolean;
  /** Shows the browser's install prompt. True when the player accepted. */
  promptInstall(): Promise<boolean>;
  stop(): void;
}

function decodeKey(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function toJson(sub: PushSubscription | null): SubscriptionJson | null {
  const json = sub?.toJSON();
  const p256dh = json?.keys?.p256dh;
  const auth = json?.keys?.auth;
  if (!json?.endpoint || !p256dh || !auth) return null;
  return { endpoint: json.endpoint, keys: { p256dh, auth } };
}

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice?: Promise<{ readonly outcome?: string }>;
}

/** The real thing. Every call is safe where the browser lacks the feature. */
export function browserPushPlatform(win: Window & typeof globalThis = window): PushPlatform {
  const nav = win.navigator;
  let installEvent: InstallPromptEvent | undefined;
  const onInstallable = (e: Event): void => {
    // Keep the browser's own banner back: the offer is made once, after a place is watched.
    e.preventDefault();
    installEvent = e as InstallPromptEvent;
  };
  const onInstalled = (): void => {
    installEvent = undefined;
  };
  win.addEventListener('beforeinstallprompt', onInstallable);
  win.addEventListener('appinstalled', onInstalled);

  const registration = async (): Promise<ServiceWorkerRegistration | null> => {
    try {
      // `ready` never settles where no service worker is registered (the dev server).
      const reg = await nav.serviceWorker?.getRegistration();
      return reg?.active ? reg : null;
    } catch {
      return null;
    }
  };

  return {
    supported() {
      return 'Notification' in win && 'serviceWorker' in nav && 'PushManager' in win;
    },
    permission() {
      return 'Notification' in win ? win.Notification.permission : 'denied';
    },
    async requestPermission() {
      if (!('Notification' in win)) return 'denied';
      try {
        return await win.Notification.requestPermission();
      } catch {
        return 'denied';
      }
    },
    async subscription() {
      try {
        return toJson((await (await registration())?.pushManager.getSubscription()) ?? null);
      } catch {
        return null;
      }
    },
    async subscribe(publicKey) {
      try {
        const reg = await registration();
        if (!reg) return null;
        return toJson(
          await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: decodeKey(publicKey),
          }),
        );
      } catch {
        return null;
      }
    },
    async unsubscribe() {
      try {
        await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
      } catch {
        // Nothing to undo.
      }
    },
    clearBadge() {
      try {
        void (nav as Navigator & { clearAppBadge?: () => Promise<void> })
          .clearAppBadge?.()
          ?.catch(() => {});
      } catch {
        // No badge here.
      }
    },
    canInstall() {
      return installEvent !== undefined;
    },
    async promptInstall() {
      const event = installEvent;
      if (!event) return false;
      installEvent = undefined;
      try {
        await event.prompt();
        return (await event.userChoice)?.outcome === 'accepted';
      } catch {
        return false;
      }
    },
    stop() {
      win.removeEventListener('beforeinstallprompt', onInstallable);
      win.removeEventListener('appinstalled', onInstalled);
    },
  };
}
