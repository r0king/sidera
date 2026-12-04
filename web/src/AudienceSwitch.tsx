// "AI can see this": one switch per audience, built for more than one. Today only the AI has a switch on the
// page. When sharing exists, a "Can be shared" switch is one line: <AudienceSwitch audience="share" ... />.
// Off means the audience is in the node's `hiddenFrom`; the area rule (a hidden area hides what is in it) is the server's.
import type { Audience, GraphNode, Op } from '../../shared/types.ts';
import { Switch } from './simple/parts.tsx';

interface Copy {
  label: string;
  areaLabel: string;
  /** What the line under the switch says while the node is visible to this audience. */
  shown: string;
  /** ... and while it is hidden. */
  hidden: string;
  /** The reason shown when the area hides the node, so the switch cannot be turned on. */
  because: (area: string) => string;
  /** For History. */
  hid: (title: string) => string;
  unhid: (title: string) => string;
}

const COPY: Record<Audience, Copy> = {
  ai: {
    label: 'AI can see this',
    areaLabel: 'AI can see this area',
    shown: 'Turn off to hide its title, notes and log from Claude. What you type in a talk still goes to Claude.',
    hidden: 'Hidden from the AI: Claude never sees its title, notes or log. What you type in a talk still goes to Claude.',
    because: (area) => `Hidden because ${area} is hidden from the AI`,
    hid: (t) => `Hid ${t} from the AI`,
    unhid: (t) => `Let the AI see ${t} again`,
  },
  share: {
    label: 'Can be shared',
    areaLabel: 'This area can be shared',
    shown: 'Turn off to keep it out of anything you share.',
    hidden: 'Kept out of anything you share.',
    because: (area) => `Hidden because ${area} is not shared`,
    hid: (t) => `Kept ${t} out of sharing`,
    unhid: (t) => `Allowed sharing of ${t}`,
  },
};

type Run = (summary: string, ops: Op[]) => Promise<boolean>;

export function AudienceSwitch({ audience, node, areaTitle, run, busy }: { audience: Audience; node: GraphNode; areaTitle: string | null; run: Run; busy: boolean }) {
  const copy = COPY[audience];
  const isArea = node.kind === 'area';
  const own = (node.hiddenFrom ?? []).includes(audience);
  const effective = (node.hiddenEffective ?? []).includes(audience);
  // Hidden by the area while the node itself is not: nothing to switch here, the area decides.
  const inherited = effective && !own && !isArea;
  const q = `"${node.title}"`;
  const hint = isArea ? `Everything in ${node.title} follows this.` : inherited ? copy.because(areaTitle ?? 'its area') : null;
  const toggle = (visible: boolean) => {
    const next = visible ? (node.hiddenFrom ?? []).filter((a) => a !== audience) : [...(node.hiddenFrom ?? []), audience].sort();
    void run(visible ? copy.unhid(q) : copy.hid(q), [{ op: 'updateNode', id: node.id, patch: { hiddenFrom: next as Audience[] } }]);
  };
  const label = isArea ? copy.areaLabel : copy.label;
  return (
    <div className={`audience ${effective ? 'is-hidden' : ''}`} data-testid={`audience-${audience}`} data-hidden={effective ? 'true' : 'false'}>
      <div className="aud-row">
        <div className="aud-text">
          <span className="aud-label">{label}</span>
          {hint && (
            <span className="aud-hint" data-testid={`audience-${audience}-hint`}>
              {hint}
            </span>
          )}
        </div>
        <Switch checked={!effective} disabled={busy || inherited} label={label} onChange={toggle} />
      </div>
      <p className="aud-line">{effective ? copy.hidden : copy.shown}</p>
    </div>
  );
}
