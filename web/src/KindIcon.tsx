// One small line icon per node kind, drawn on a 24-unit grid with the same round 1.6 stroke as the
// tab icons, so lists, cards and search read at a glance. An unknown kind gets a plain dot.
// To add one: a path string under the kind's name in KIND_PATHS.

export const KIND_PATHS: Record<string, string> = {
  // a ringed planet
  area: 'M12 7.6a5 5 0 1 0 0 10 5 5 0 1 0 0-10zM16.1 8.1A9.6 3 -24 1 1 5.9 12.6',
  // stacked layers: a sub-category inside an area
  group: 'M12 3.5l8.5 4.3-8.5 4.3-8.5-4.3zM3.5 12l8.5 4.3 8.5-4.3M3.5 16.2l8.5 4.3 8.5-4.3',
  goal: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM12 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z',
  habit: 'M4.5 12a7.5 7.5 0 0 1 13-5.1M19.5 12a7.5 7.5 0 0 1-13 5.1M17.5 3.5v3.4h-3.4M6.5 20.5v-3.4h3.4',
  project: 'M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2.2h7.2a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM3.5 10.5h17',
  person: 'M12 4a3.6 3.6 0 1 0 0 7.2A3.6 3.6 0 0 0 12 4zM5 20a7 7 0 0 1 14 0',
  organisation: 'M4.5 20.5V6.5l7-3v17M11.5 9.5h8v11M3 20.5h18M7.5 8.5v.01M7.5 12v.01M7.5 15.5v.01M15.5 13v.01M15.5 16.5v.01',
  product: 'M12 3.2l7.8 4.4v8.8L12 20.8l-7.8-4.4V7.6zM4.2 7.6L12 12l7.8-4.4M12 12v8.8',
  place: 'M12 21s-6.5-5.8-6.5-11a6.5 6.5 0 0 1 13 0c0 5.2-6.5 11-6.5 11zM12 7.6a2.4 2.4 0 1 0 0 4.8 2.4 2.4 0 0 0 0-4.8z',
  event: 'M5.5 5.5h13a1.5 1.5 0 0 1 1.5 1.5v11.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5V7a1.5 1.5 0 0 1 1.5-1.5zM4 10h16M8.5 3.5v4M15.5 3.5v4M12 13l.9 1.8 2 .3-1.45 1.4.35 2-1.8-.95-1.8.95.35-2-1.45-1.4 2-.3z',
  issue: 'M10.4 4.6a1.85 1.85 0 0 1 3.2 0l7 12.2a1.85 1.85 0 0 1-1.6 2.7H5a1.85 1.85 0 0 1-1.6-2.7zM12 9.5v4M12 16.6v.01',
  decision: 'M12 3v18M12 5.5h6l2.5 2.5-2.5 2.5h-6M12 12.5H6l-2.5 2.5L6 17.5h6M9 21h6',
  task: 'M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.3 12.2l2.6 2.6 4.9-5.4',
  topic: 'M9.5 4l-2 16M16.5 4l-2 16M4.5 9h16M3.5 15h16',
  trait: 'M7 4.5h10l3.5 4.5L12 20 3.5 9zM3.5 9h17M10 4.5L8.5 9l3.5 11 3.5-11L14 4.5',
  pattern: 'M3 9c1.5-2.7 3-2.7 4.5 0s3 2.7 4.5 0 3-2.7 4.5 0 3 2.7 4.5 0M3 15c1.5-2.7 3-2.7 4.5 0s3 2.7 4.5 0 3-2.7 4.5 0 3 2.7 4.5 0',
  insight: 'M9.5 17.5h5M10.3 20.5h3.4M12 3.5a5.8 5.8 0 0 0-3.4 10.5c.6.5.9 1.1.9 1.8v.2h5v-.2c0-.7.3-1.3.9-1.8A5.8 5.8 0 0 0 12 3.5z',
  practice: 'M6.5 7.5v9M3.5 9.5v5M17.5 7.5v9M20.5 9.5v5M6.5 12h11',
  playbook: 'M4.5 5.5a2 2 0 0 1 2-2h13v14.5h-13a2 2 0 0 0-2 2zM4.5 20a2 2 0 0 0 2 1h13v-3M9 8h6.5M9 11.5h4',
  note: 'M6.5 3.5h7.5l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5h-10.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5zM13.5 3.5V8.5h5M8.5 13h7M8.5 16.5h4.5',
};

const DOT = 'M12 7.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z';

export function kindPath(kind: string): string {
  return KIND_PATHS[kind] ?? DOT;
}

export function KindIcon({ kind, size = 16, className }: { kind: string; size?: number; className?: string }) {
  return (
    <svg
      className={`kind-icon${className ? ' ' + className : ''}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={kindPath(kind)} />
    </svg>
  );
}
