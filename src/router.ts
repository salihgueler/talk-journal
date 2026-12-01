import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'sessions' }
  | { name: 'record'; talkId: string }
  | { name: 'talk'; talkId: string };

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'sessions') return { name: 'sessions' };
  if (parts[0] === 'record' && parts[1]) return { name: 'record', talkId: decodeURIComponent(parts[1]) };
  if (parts[0] === 'talk' && parts[1]) return { name: 'talk', talkId: decodeURIComponent(parts[1]) };
  return { name: 'home' };
}

export function href(route: Route): string {
  if (route.name === 'record') return `#/record/${encodeURIComponent(route.talkId)}`;
  if (route.name === 'talk') return `#/talk/${encodeURIComponent(route.talkId)}`;
  if (route.name === 'sessions') return '#/sessions';
  return '#/';
}

export function go(route: Route) {
  window.location.hash = href(route);
}

export function routeKey(route: Route): string {
  return route.name === 'home' || route.name === 'sessions' ? route.name : `${route.name}:${route.talkId}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parse(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parse(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
