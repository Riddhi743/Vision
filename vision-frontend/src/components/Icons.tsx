/*
 * Icons: the small drawings on the home screen's Quick Actions tiles and Recent
 * Features rows. All are line drawings in the console's colours: cyan lines, a pale
 * highlight, and one gold accent each. Colours come from deck.css through the
 * class names (ic-line, ic-soft, ic-fill, ic-gold, ic-goldfill, ic-bright).
 */

export type QuickId = "search" | "data" | "tool" | "files";

export function QuickIcon({ id }: { id: QuickId }) {
  return (
    <svg className="deck-ic" aria-hidden="true" viewBox="0 0 48 48" fill="none" strokeLinecap="round" strokeLinejoin="round">
      {id === "search" && (
        <>
          {/* a globe seen through a lens */}
          <circle className="ic-fill ic-line" cx="21" cy="21" r="13" />
          <ellipse className="ic-soft" cx="21" cy="21" rx="5.500" ry="13" />
          <path className="ic-soft" d="M8 21h26M10.500 14h21M10.500 28h21" />
          <circle className="ic-bright" cx="21" cy="21" r="16.500" strokeDasharray="2 5" />
          <path className="ic-gold" d="M31 31l10 10" strokeWidth="3.400" />
          <path className="ic-line" d="M29.500 29.500l2.500 2.500" />
          <circle className="ic-goldfill" cx="30" cy="11" r="1.600" />
          <path className="ic-bright" d="M40 6v5M37.500 8.500h5" />
        </>
      )}
      {id === "data" && (
        <>
          {/* bars on a base line with a rising trend over them */}
          <path className="ic-soft" d="M6 12h36M6 21h36M6 30h36" strokeDasharray="1.500 4" />
          <rect className="ic-fill ic-line" x="8" y="27" width="6" height="13" rx="1" />
          <rect className="ic-fill ic-line" x="17" y="21" width="6" height="19" rx="1" />
          <rect className="ic-fill ic-line" x="26" y="24" width="6" height="16" rx="1" />
          <rect className="ic-fill ic-line" x="35" y="14" width="6" height="26" rx="1" />
          <path className="ic-bright" d="M5 40h38" />
          <path className="ic-gold" d="M11 21l9-7 9 4 9-11" strokeWidth="1.800" />
          <circle className="ic-goldfill" cx="11" cy="21" r="1.900" />
          <circle className="ic-goldfill" cx="20" cy="14" r="1.900" />
          <circle className="ic-goldfill" cx="29" cy="18" r="1.900" />
          <path className="ic-gold" d="M33.500 7H38v4.500" strokeWidth="1.800" />
        </>
      )}
      {id === "tool" && (
        <>
          {/* a cog with a start mark in its hub */}
          <circle className="ic-line" cx="24" cy="24" r="17" strokeWidth="5" strokeDasharray="5.340 5.340" />
          <circle className="ic-fill ic-line" cx="24" cy="24" r="13.500" />
          <circle className="ic-soft" cx="24" cy="24" r="9.500" strokeDasharray="1.500 3" />
          <path className="ic-goldfill ic-gold" d="M20.500 17.500l11 6.500-11 6.500z" />
          <path className="ic-bright" d="M3 24h3M42 24h3M24 3v3M24 42v3" />
        </>
      )}
      {id === "files" && (
        <>
          {/* an open folder with two sheets standing in it */}
          <path className="ic-line" d="M5 38V11a2 2 0 0 1 2-2h10l4 4h18a2 2 0 0 1 2 2v4" />
          <path className="ic-fill ic-soft" d="M14 26V15h14l4 4v7" />
          <path className="ic-soft" d="M28 15v4h4M17.500 20h7M17.500 23.500h10" />
          <path className="ic-fill ic-line" d="M5 38l5-16a2 2 0 0 1 2-1.500h30a1.500 1.500 0 0 1 1.400 2L39 37.500a2 2 0 0 1-2 1.500H6a1 1 0 0 1-1-1z" />
          <path className="ic-gold" d="M16 31h9" strokeWidth="1.800" />
          <circle className="ic-goldfill" cx="29" cy="31" r="1.700" />
          <path className="ic-bright" d="M40 5v4M38 7h4" />
        </>
      )}
    </svg>
  );
}

export function FeatureArt({ kind }: { kind: "video" | "site" }) {
  return (
    <svg className="deck-ic deck-art" aria-hidden="true" viewBox="0 0 92 56" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <linearGradient id={`deck-art-${kind}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#0d3f92" />
          <stop offset="0.55" stopColor="#051a40" />
          <stop offset="1" stopColor="#0a2f74" />
        </linearGradient>
      </defs>
      <rect x="0.500" y="0.500" width="91" height="55" rx="7" fill={`url(#deck-art-${kind})`} className="ic-soft" />
      {kind === "video" && (
        <>
          {/* a film frame with sprocket holes, a play ring, and a timeline with a playhead */}
          <path className="ic-soft" d="M12 5v29M80 5v29" />
          {[8, 14.500, 21, 27.500].map((y) => (
            <g key={y}>
              <rect className="ic-fill ic-soft" x="4.500" y={y} width="4" height="3.500" rx="0.800" />
              <rect className="ic-fill ic-soft" x="83.500" y={y} width="4" height="3.500" rx="0.800" />
            </g>
          ))}
          <path className="ic-soft" d="M17 28l10-9 8 6 9-10 12 9 6-4 13 8" />
          <circle className="ic-bright" cx="46" cy="19.500" r="10.500" strokeDasharray="2 3.500" />
          <circle className="ic-fill ic-line" cx="46" cy="19.500" r="8" />
          <path className="ic-goldfill ic-gold" d="M43.500 15.500l7 4-7 4z" />
          <path className="ic-soft" d="M6 39h80" />
          <rect className="ic-fill ic-line" x="8" y="42" width="24" height="5" rx="1.500" />
          <rect className="ic-goldfill ic-gold" x="34" y="42" width="18" height="5" rx="1.500" fillOpacity="0.55" />
          <rect className="ic-fill ic-line" x="54" y="42" width="30" height="5" rx="1.500" />
          <path className="ic-soft" d="M10 51.500v-1M13 52v-2M16 51.500v-1M19 52.500v-3M22 51.500v-1M25 52v-2M28 51.500v-1M58 52v-2M61 52.500v-3M64 51.500v-1M67 52v-2M70 51.500v-1M73 52.500v-3M76 51.500v-1" />
          <path className="ic-bright" d="M43 39.500v13.500M41 39.500h4l-2 2.500z" strokeWidth="1.300" />
        </>
      )}
      {kind === "site" && (
        <>
          {/* a browser window: address bar, headline, button, picture, and a pointer */}
          <path className="ic-soft" d="M1 13h90" />
          <circle className="ic-goldfill" cx="7.500" cy="7" r="1.600" />
          <circle className="ic-fill ic-line" cx="13" cy="7" r="1.600" />
          <circle className="ic-fill ic-line" cx="18.500" cy="7" r="1.600" />
          <rect className="ic-fill ic-soft" x="26" y="4" width="46" height="6" rx="3" />
          <path className="ic-soft" d="M30 7h14M79 5.500l3 1.500-3 1.500M86 5.500v3" />
          <path className="ic-bright" d="M8 21h30" strokeWidth="2.600" />
          <path className="ic-line" d="M8 27h24" strokeWidth="1.800" />
          <path className="ic-soft" d="M8 32.500h34M8 36.500h27" />
          <rect className="ic-goldfill ic-gold" x="8" y="42" width="20" height="7.500" rx="3.750" fillOpacity="0.6" />
          <rect className="ic-soft" x="31" y="42" width="14" height="7.500" rx="3.750" />
          <rect className="ic-fill ic-line" x="52" y="19" width="33" height="26" rx="3" />
          <path className="ic-line" d="M53 40l9-9 7 6 5-4 10 8" />
          <circle className="ic-goldfill" cx="77.500" cy="25.500" r="2.500" />
          <path className="ic-soft" d="M52 49.500h14M70 49.500h15" />
          <path className="ic-bright" d="M44 28l9 4.500-3.800 1.200L48 37.500z" fill="#c8f4ff" strokeWidth="0.800" />
        </>
      )}
    </svg>
  );
}
