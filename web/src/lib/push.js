import { api } from './api.js';

const KEY = 'kb.push';

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function pushEnabledFor(matchId) {
  return localStorage.getItem(`${KEY}.${matchId}`) === '1' && Notification.permission === 'granted';
}

function urlBase64ToUint8Array(base64) {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export async function enablePush(matchId) {
  if (!pushSupported()) throw new Error('This browser does not support push notifications.');
  const { enabled, publicKey } = await api('/push/key');
  if (!enabled) throw new Error('Push notifications are not configured on the server.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser settings.');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
  await api('/push/subscribe', { method: 'POST', body: { matchId, subscription: sub.toJSON() } });
  localStorage.setItem(`${KEY}.${matchId}`, '1');
}

export async function disablePush(matchId) {
  localStorage.removeItem(`${KEY}.${matchId}`);
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    await api('/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe();
  }
}
