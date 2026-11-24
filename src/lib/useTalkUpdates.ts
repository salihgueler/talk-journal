import { useEffect, useRef } from 'react';
import { api } from 'cdk-blocks';

type Status = 'recording' | 'summarizing' | 'ready' | 'failed';

/**
 * Calls `onUpdate` when the summary job reports a status change. Realtime is
 * best effort, so a slow poll backs it up while a summary is being written.
 */
export function useTalkUpdates(onUpdate: (talkId: string, status: Status) => void, pollWhile = false) {
  const handler = useRef(onUpdate);
  handler.current = onUpdate;

  useEffect(() => {
    let closed = false;
    let unsubscribe: (() => void) | undefined;
    (async () => {
      try {
        const channel = await api.watchTalks();
        if (closed) return;
        const sub = channel.subscribe((msg) => handler.current(msg.talkId, msg.status));
        unsubscribe = () => sub.unsubscribe();
        await sub.established;
      } catch {
        // No live updates; the poll below covers the summary case.
      }
    })();
    return () => {
      closed = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!pollWhile) return;
    const id = window.setInterval(() => handler.current('', 'summarizing'), 5000);
    return () => window.clearInterval(id);
  }, [pollWhile]);
}
