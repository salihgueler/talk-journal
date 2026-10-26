/** Formatting and parsing shared by the pages. */

export function clock(totalSec: number): string {
  const sec = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m).padStart(2, '0');
  return h ? `${h}:${mm}:${String(s).padStart(2, '0')}` : `${mm}:${String(s).padStart(2, '0')}`;
}

export function duration(totalSec: number): string {
  const min = Math.round(totalSec / 60);
  if (totalSec < 60) return `${Math.round(totalSec)} sec`;
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

export function when(ms: number): string {
  const d = new Date(ms);
  return `${dayFmt.format(d)} · ${timeFmt.format(d)}`;
}

export interface ParsedSummary {
  overview: string;
  takeaways: string[];
  questions: string[];
}

/**
 * The summarizer is asked for three headed sections. Local models drift from
 * the format, so anything that doesn't parse falls back to the overview.
 */
export function parseSummary(text: string): ParsedSummary {
  const result: ParsedSummary = { overview: '', takeaways: [], questions: [] };
  let section: 'overview' | 'takeaways' | 'questions' = 'overview';
  const overview: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^#+\s*/, '').replace(/\*\*/g, '');
    if (!line) continue;
    const heading = line.toLowerCase().replace(/[:\s]+$/, '');
    if (heading === 'summary') { section = 'overview'; continue; }
    if (heading === 'takeaways' || heading === 'key takeaways') { section = 'takeaways'; continue; }
    if (heading === 'open questions' || heading === 'questions') { section = 'questions'; continue; }
    const item = line.replace(/^([-*•]|\d+[.)])\s+/, '');
    if (section === 'overview') overview.push(item);
    else if (section === 'takeaways') result.takeaways.push(item);
    else result.questions.push(item);
  }
  result.overview = overview.join(' ');
  return result;
}
