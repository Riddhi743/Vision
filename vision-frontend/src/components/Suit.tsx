/*
 * Suit: the armoured figure in the card under the menu, drawn as a hologram.
 *
 * It hovers over a projector plate on two boot jets, with power running from the core
 * in its chest out along the arms and legs, a scan line passing over it, a lock frame
 * round the helmet, call-out lines, small meters and motes of light rising from the plate.
 * All of the movement is CSS (see .deck-suit in deck.css); the core and the jets also
 * grow with the voice through the --level variable set on the page.
 *
 * One side of the armour is drawn and then mirrored, so the two halves always match.
 */

function Half() {
  return (
    <>
      {/* armour plates */}
      <path
        className="is-plate"
        d="M60 14L50 16l-4 10 2 12 6 6 6 1M33 55l-13 3-4 12 6 8 11-6zM60 52H44l-10 6 2 16 8 14 16 4M19 78l-2 22 8 4 5-24zM17 110l-3 24 10 4 4-26zM14 137l-1 11 6 4 5-6v-6zM45 90l1 18 14 4M44 108l-4 12 12 6 8-4M40 122l-2 38 12 4 5-36zM38 162l-1 12 13 2 1-11zM38 176l2 36 10 2V178zM40 214l-6 10h18l-1-10z"
      />
      {/* second layer: raised panels on top of the plates */}
      <path className="is-panel" d="M41 164l4-2 4 2-1 8h-6zM22 60l8-1.500 1 9-7 4-4-5zM44 56l10 2 4 8-8 2-6-4zM18.500 114l6 1.500-1.500 14-6-1.500z" />
      {/* seams, vents and joints */}
      <path
        className="is-seam"
        d="M47 20l-5-10 4 14M51 22l9 2M50 30l2 8 4 4M55 45v5l5 1M50 52l4 4h6M44 52l4 14 12 4M48 66l-4 22M40 60l5 1.500M39.500 64l5 1.500M40.500 68l4 1.500M47 98h13M46 104h13M48 92l-1 14M53 93v16M21 84l6 2M20 92l6 2M17.500 120l7 2M19 131l4 1M15 146v4M17.500 148v4M20.500 147v3M41 132l11 3M43 150l6 1.500M46 130l-2 28M41 186l8 1M42 200l7 1M45 178v32M36 220h14M36 62l8 4"
      />
      <circle className="is-joint" cx="22" cy="107" r="3" />
      <circle className="is-joint" cx="46" cy="124" r="2.600" />
      <circle className="is-joint" cx="46.500" cy="30" r="1.700" />
      <circle className="is-glow" cx="24" cy="61" r="1.200" />
      <circle className="is-glow is-palm" cx="18.500" cy="146" r="1.900" />
      {/* power running out from the core */}
      <path className="is-flow" d="M56 68L42 62 25 66l-3 34-3 34" />
      <path className="is-flow is-late" d="M57 76l-6 32-5 16-2 36 1 50" />
      {/* boot jet */}
      <path className="is-flame" d="M38.500 225l4.500 13 4.500-13z" />
      <path className="is-flame is-hot" d="M41 225l2 7 2-7z" />
    </>
  );
}

export function Suit() {
  return (
    <svg className="deck-suit" aria-hidden="true" viewBox="0 0 120 244" fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round">
      <defs>
        <linearGradient id="deck-suit-cone" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#2ab4ff" stopOpacity="0.34" />
          <stop offset="1" stopColor="#2ab4ff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M16 232L2 30h116L104 232z" fill="url(#deck-suit-cone)" stroke="none" />

      {/* projector plate */}
      <g className="is-plateau">
        <ellipse className="is-wave" cx="60" cy="232" rx="46" ry="7.500" />
        <ellipse cx="60" cy="232" rx="46" ry="7.500" />
        <ellipse className="is-spin" cx="60" cy="232" rx="36" ry="5.800" />
        <ellipse className="is-spin is-back" cx="60" cy="232" rx="27" ry="4.300" />
        <ellipse cx="60" cy="232" rx="17" ry="2.700" fill="currentColor" fillOpacity="0.28" />
      </g>
      {/* motes rising off the plate */}
      {[18, 34, 49, 71, 88, 101].map((x, i) => (
        <circle key={x} className="is-mote" cx={x} cy="230" r={i % 2 ? 0.700 : 1} style={{ animationDelay: `${-i * 0.9}s`, animationDuration: `${4.5 + (i % 3)}s` }} />
      ))}

      {/* the figure, hovering */}
      <g className="is-float">
        <Half />
        <g transform="translate(120 0) scale(-1 1)">
          <Half />
        </g>
        <path className="is-seam" d="M60 14v8M60 76v14M60 112v10M57 40h6" />
        <path className="is-visor" d="M50.500 28h19" />
        <path className="is-ring" d="M60 58.500l8.300 4.800v9.500L60 77.500l-8.300-4.700v-9.500z" />
        <path className="is-core" d="M60 61l6 3.500v7L60 75l-6-3.500v-7z" />
      </g>

      {/* lock frame round the helmet */}
      <path className="is-lock" d="M40 12V6h6M74 6h6v6M80 40v6h-6M46 46h-6v-6" />
      {/* call-outs */}
      <path className="is-seam" d="M67 66h17l5-6h25M38 166H22l-5 6H4" />
      <circle className="is-blink" cx="114" cy="60" r="1.300" />
      <circle className="is-blink is-late" cx="4" cy="172" r="1.300" />
      <path className="is-seam" d="M98 55h14M102 51h10M4 177h12M4 181h8" />
      {/* meters */}
      {[0, 1, 2, 3].map((k) => (
        <rect key={k} className="is-meter" x={4 + k * 3.500} y="84" width="2" height="12" style={{ animationDelay: `${-k * 0.37}s` }} />
      ))}
      {[0, 1, 2, 3].map((k) => (
        <rect key={k} className="is-meter" x={103 + k * 3.500} y="120" width="2" height="12" style={{ animationDelay: `${-k * 0.29 - 0.6}s` }} />
      ))}
      <path className="is-scan" d="M6 0h108" />
    </svg>
  );
}
