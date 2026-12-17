import { useSyncExternalStore } from 'react';
import { subscribeActivity, currentActivity, type Activity } from '../services/backendBridge';

const NONE: Activity = { save: 0, replan: 0, sync: 0 };

/** The changes on their way to the server right now, by kind (backendBridge counts them). */
export function useActivity(): Activity {
  return useSyncExternalStore(subscribeActivity, currentActivity, () => NONE);
}
