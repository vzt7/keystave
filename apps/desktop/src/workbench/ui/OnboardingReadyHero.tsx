// Brand Ecosystem Bridge × Halftone Dot-Matrix Hero for Step 3 onboarding completion.
import { useId, type CSSProperties } from "react";
import { Icon } from "#components/icon";
import { type ReadyHeroTarget } from "../agent/firstRunOnboardingModel.ts";
import { AgentBrandLogo } from "./AgentBrandLogo.tsx";

const KEYSTAVE_KEY_PATH =
  "M357.79 415.71Q357.79 438.74 358.00 455.22Q358.21 471.70 359.48 481.42Q355.89 481.00 351.66 481.00Q347.43 481.00 342.15 481.00Q336.87 481.00 332.64 481.00Q328.42 481.00 324.83 481.42Q325.67 468.32 326.09 454.69Q326.52 441.07 326.52 423.53L326.52 394.79Q326.52 377.26 326.09 363.63Q325.67 350.00 324.83 336.27Q328.42 336.69 332.64 337.01Q336.87 337.32 342.15 337.32Q347.43 337.32 351.66 337.01Q355.89 336.69 359.48 336.27Q358.42 342.61 358.10 355.28Q357.79 367.96 357.79 383.38L357.79 403.67Q364.97 395.22 373.21 385.18Q381.45 375.14 389.06 365.64Q396.66 356.13 402.79 348.21Q408.92 340.28 411.67 336.27Q414.62 336.69 417.58 337.01Q420.54 337.32 423.50 337.32Q426.46 337.32 429.52 337.01Q432.58 336.69 436.17 336.27Q432.58 339.86 425.19 347.89Q417.79 355.92 409.45 365.21Q401.10 374.51 393.49 383.28Q385.89 392.05 381.66 397.12Q388.42 407.47 396.66 419.94Q404.90 432.40 413.04 444.34Q421.17 456.28 428.15 466.32Q435.12 476.35 439.34 481.42Q433.22 481.00 428.36 481.00Q423.50 481.00 418.85 481.00Q414.20 481.00 409.66 481.00Q405.12 481.00 400.47 481.42Q389.69 465.36 379.34 448.78Q368.98 432.19 358.21 415.71L357.79 415.71ZM475.32 394.79Q475.32 377.26 474.90 363.63Q474.48 350.00 473.63 336.27Q483.14 336.48 492.44 336.90Q501.73 337.32 511.24 337.32Q526.88 337.32 539.03 337.01Q551.18 336.69 555.40 336.27Q554.56 339.65 554.56 345.14Q554.56 348.52 554.77 350.42Q554.98 352.33 555.40 354.65Q549.27 354.23 541.98 353.80Q534.69 353.38 527.83 352.96Q520.96 352.54 515.47 352.33Q509.97 352.11 507.65 352.11Q506.80 363.74 506.70 375.14Q506.59 386.55 506.59 398.18Q520.33 397.96 531.42 397.54Q542.51 397.12 554.56 396.48Q553.92 400.08 553.71 401.98Q553.50 403.88 553.50 405.99Q553.50 407.68 553.82 409.48Q554.13 411.27 554.56 414.66Q530.47 412.75 506.59 412.75Q506.59 419.52 506.49 426.28Q506.38 433.04 506.38 439.80Q506.38 453.53 507.02 466.21Q519.06 466.21 531.10 465.58Q543.15 464.94 555.40 463.46Q554.98 465.79 554.77 467.69Q554.56 469.59 554.56 472.97Q554.56 476.35 554.77 478.25Q554.98 480.15 555.40 481.42Q549.70 481.21 541.35 481.11Q533.00 481.00 518.43 481.00Q505.54 481.00 497.51 481.00Q489.69 481.00 484.94 481.00Q480.18 481.00 477.75 481.11Q475.32 481.21 473.63 481.42Q474.48 468.32 474.90 454.69Q475.32 441.07 475.32 423.53L475.32 394.79ZM647.41 399.65Q651.63 393.53 655.86 385.81Q660.09 378.10 664.10 369.65Q668.11 361.20 671.92 352.64Q675.72 344.09 679.31 336.27Q681.64 336.69 684.07 337.01Q686.50 337.32 689.03 337.32Q691.57 337.32 694.00 337.01Q696.43 336.69 699.17 336.27Q695.58 342.18 690.19 351.80Q684.81 361.41 678.68 372.61Q672.55 383.81 666.32 395.53Q660.09 407.26 655.02 417.19Q655.02 422.26 654.80 427.44Q654.59 432.62 654.59 437.90Q654.59 448.67 654.91 459.24Q655.23 469.80 656.71 481.42Q652.27 481.00 647.73 481.00Q643.18 481.00 638.75 481.00Q634.31 481.00 629.77 481.00Q625.22 481.00 620.79 481.42Q621.21 471.70 622.27 461.56Q623.32 451.42 623.32 441.28Q623.32 436.42 623.22 431.45Q623.11 426.49 622.90 421.63Q617.62 411.06 610.75 398.07Q603.88 385.08 597.44 372.82Q590.99 360.57 585.61 350.64Q580.22 340.70 577.68 336.27Q582.54 336.69 587.19 337.01Q591.84 337.32 596.70 337.32Q601.56 337.32 606.10 337.01Q610.64 336.69 615.50 336.27Q619.10 344.09 623.64 353.59Q628.18 363.10 632.62 372.19Q637.06 381.27 640.86 388.67Q644.66 396.06 646.99 399.65L647.41 399.65Z";

const KEYSTAVE_STAVE_PATH =
  "M265.98 572.79Q259.22 554.62 240.42 554.62Q230.70 554.62 224.57 560.33Q218.44 566.03 218.44 573.64Q218.44 581.45 223.20 586.42Q227.95 591.38 235.13 595.40Q242.32 599.41 250.56 603.11Q258.80 606.81 265.98 612.20Q273.16 617.58 277.92 625.30Q282.67 633.01 282.67 645.05Q282.67 655.62 278.66 664.38Q274.64 673.15 267.25 679.39Q259.85 685.62 249.61 688.89Q239.36 692.17 226.68 692.17Q215.27 692.17 206.29 689.74Q197.31 687.31 192.66 683.72Q194.78 676.32 196.26 670.20Q197.73 664.07 198.79 656.88L202.81 656.88Q203.65 661.53 205.98 665.65Q208.30 669.77 211.89 672.94Q215.48 676.11 220.55 677.91Q225.63 679.70 231.96 679.70Q244.64 679.70 250.66 673.36Q256.68 667.03 256.68 658.15Q256.68 650.12 252.04 645.05Q247.39 639.98 240.42 636.07Q233.44 632.16 225.20 628.47Q216.96 624.77 209.99 619.49Q203.02 614.20 198.37 606.49Q193.72 598.78 193.72 586.74Q193.72 575.75 197.63 567.30Q201.54 558.85 208.09 553.14Q214.64 547.44 223.20 544.48Q231.75 541.52 241.26 541.52Q252.67 541.52 261.23 544.27Q269.78 547.01 275.91 551.87Q274.01 556.73 272.64 561.28Q271.26 565.82 269.15 572.79L265.98 572.79ZM347.37 578.71Q347.37 572.58 347.26 567.51Q347.16 562.44 346.73 560.11Q343.56 560.11 338.92 560.33Q334.27 560.54 328.98 560.85Q323.70 561.17 318.21 561.70Q312.72 562.23 308.07 562.86Q308.49 560.54 308.81 558.21Q309.12 555.89 309.12 553.56Q309.12 551.24 308.81 548.92Q308.49 546.59 308.07 544.27Q315.25 544.48 321.06 544.69Q326.87 544.90 332.89 545.01Q338.92 545.11 345.99 545.22Q353.07 545.32 363.00 545.32Q372.93 545.32 380.01 545.22Q387.09 545.11 393.01 545.01Q398.92 544.90 404.52 544.69Q410.12 544.48 416.67 544.27Q416.25 546.59 415.93 548.92Q415.61 551.24 415.61 553.56Q415.61 555.89 415.93 558.21Q416.25 560.54 416.67 562.86Q412.44 562.23 407.16 561.70Q401.88 561.17 396.70 560.85Q391.53 560.54 386.88 560.33Q382.23 560.11 379.06 560.11Q378.85 561.17 378.74 563.07Q378.64 564.97 378.64 567.51L378.64 578.71L378.64 631.53Q378.64 649.07 379.06 662.69Q379.48 676.32 380.33 689.42Q376.74 689.00 372.51 689.00Q368.28 689.00 363.00 689.00Q357.72 689.00 353.49 689.00Q349.27 689.00 345.68 689.42Q346.52 676.32 346.94 662.69Q347.37 649.07 347.37 631.53L347.37 578.71ZM487.20 583.99Q481.71 596.67 476.85 609.03Q471.99 621.39 467.34 634.28L506.01 634.28Q501.36 621.39 496.82 609.03Q492.27 596.67 487.20 583.99ZM562.00 689.42Q556.93 689.00 552.38 689.00Q547.84 689.00 543.40 689.00Q538.97 689.00 534.42 689.00Q529.88 689.00 525.44 689.42Q522.06 679.07 518.47 668.29Q514.88 657.52 510.87 646.74Q504.10 646.53 497.34 646.43Q490.58 646.32 483.82 646.32Q478.33 646.32 472.83 646.43Q467.34 646.53 461.85 646.74Q457.62 657.52 454.03 668.29Q450.44 679.07 447.48 689.42Q444.94 689.00 442.51 689.00Q440.08 689.00 437.55 689.00Q435.01 689.00 432.48 689.00Q429.94 689.00 426.98 689.42Q429.52 683.93 433.75 674.21Q437.97 664.49 443.04 652.24Q448.11 639.98 453.92 625.93Q459.73 611.88 465.54 597.51Q471.36 583.14 476.95 569.20Q482.55 555.25 487.20 543.21Q489.31 543.63 491.22 543.95Q493.12 544.27 495.23 544.27Q497.34 544.27 499.25 543.95Q501.15 543.63 503.26 543.21Q510.02 561.17 517.73 581.67Q525.44 602.16 533.26 621.92Q541.08 641.67 548.48 659.42Q555.87 677.17 562.00 689.42ZM648.26 650.33Q659.25 623.50 669.60 596.35Q679.95 569.20 688.19 544.27Q693.48 545.32 697.49 545.32Q701.51 545.32 706.79 544.27Q701.51 556.73 694.11 574.27Q686.72 591.81 678.69 611.46Q670.66 631.11 662.84 651.39Q655.02 671.67 648.90 689.42Q644.67 689.00 639.60 689.00Q634.53 689.00 630.30 689.42Q627.13 680.97 622.59 668.93Q618.05 656.88 612.87 643.36Q607.69 629.84 601.99 615.68Q596.28 601.53 591.00 588.32Q585.72 575.12 581.07 563.71Q576.42 552.30 573.04 544.27Q577.90 544.69 582.66 545.01Q587.41 545.32 592.06 545.32Q596.71 545.32 601.36 545.01Q606.00 544.69 610.65 544.27Q614.24 556.10 618.79 569.20Q623.33 582.30 628.19 595.93Q633.05 609.56 638.23 623.29Q643.40 637.02 648.26 650.33ZM751.26 602.79Q751.26 585.26 750.84 571.63Q750.41 558.00 749.57 544.27Q759.08 544.48 768.37 544.90Q777.67 545.32 787.18 545.32Q802.81 545.32 814.96 545.01Q827.11 544.69 831.34 544.27Q830.49 547.65 830.49 553.14Q830.49 556.52 830.70 558.42Q830.91 560.33 831.34 562.65Q825.21 562.23 817.92 561.80Q810.63 561.38 803.76 560.96Q796.90 560.54 791.40 560.33Q785.91 560.11 783.58 560.11Q782.74 571.74 782.63 583.14Q782.53 594.55 782.53 606.18Q796.26 605.96 807.35 605.54Q818.45 605.12 830.49 604.48Q829.86 608.08 829.65 609.98Q829.43 611.88 829.43 613.99Q829.43 615.68 829.75 617.48Q830.07 619.27 830.49 622.66Q806.40 620.75 782.53 620.75Q782.53 627.52 782.42 634.28Q782.32 641.04 782.32 647.80Q782.32 661.53 782.95 674.21Q794.99 674.21 807.04 673.58Q819.08 672.94 831.34 671.46Q830.91 673.79 830.70 675.69Q830.49 677.59 830.49 680.97Q830.49 684.35 830.70 686.25Q830.91 688.15 831.34 689.42Q825.63 689.21 817.29 689.11Q808.94 689.00 794.36 689.00Q781.47 689.00 773.44 689.00Q765.63 689.00 760.87 689.00Q756.12 689.00 753.69 689.11Q751.26 689.21 749.57 689.42Q750.41 676.32 750.84 662.69Q751.26 649.07 751.26 631.53L751.26 602.79Z";

interface HalftoneDot {
  key: string;
  cx: string;
  cy: string;
  r: string;
  fill: string;
  fillOpacity?: string;
  active: boolean;
  delayMs?: number;
}

const BACKDROP_DOTS: readonly HalftoneDot[] = (() => {
  const dots: HalftoneDot[] = [];
  const cols = 24;
  const rows = 7;
  const pitch = 13.5;
  const ox = (336 - (cols - 1) * pitch) / 2;
  const oy = (92 - (rows - 1) * pitch) / 2;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = ox + col * pitch;
      const cy = oy + row * pitch;
      if (Math.hypot((cx - 144) / 38, (cy - 46) / 24) < 1) continue;
      const dist = Math.hypot((cx - 148) / 158, (cy - 46) / 44);
      const fade = Math.max(0, 1 - dist);
      if (fade <= 0.08) continue;
      dots.push({
        key: `bg-${col}-${row}`,
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: (0.65 + fade * 0.65).toFixed(2),
        fill: "#FAF9F5",
        fillOpacity: (0.03 + fade * 0.1).toFixed(3),
        active: false,
      });
    }
  }
  return dots;
})();

const ACTIVE_CHECK_COORDS = new Set([
  "1,3",
  "2,4",
  "3,5",
  "4,4",
  "5,3",
  "6,2",
  "7,1",
  "8,0",
]);

const HALO_CHECK_COORDS = new Set([
  "1,4",
  "2,5",
  "3,6",
  "4,5",
  "5,4",
  "6,3",
  "7,2",
  "8,1",
  "7,0",
]);

const CHECK_DOTS: readonly HalftoneDot[] = (() => {
  const dots: HalftoneDot[] = [];
  const cols = 10;
  const rows = 7;
  const pitch = 5.6;
  const ox = 74 - ((cols - 1) * pitch) / 2;
  const oy = 34 - ((rows - 1) * pitch) / 2;

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cx = (ox + col * pitch).toFixed(1);
      const cy = (oy + row * pitch).toFixed(1);
      const key = `${col},${row}`;
      const dist = Math.hypot((col - 4.5) / 4.8, (row - 3) / 3.4);
      const edgeFade = Math.max(0, 1 - dist * 0.92);

      if (ACTIVE_CHECK_COORDS.has(key)) {
        dots.push({
          key: `chk-${col}-${row}`,
          cx,
          cy,
          r: "1.95",
          fill: (col === 3 && row === 5) || (col === 8 && row === 0) ? "#a7f3d0" : "#34d399",
          active: true,
          delayMs: 440 + (col - 1) * 90,
        });
      } else if (HALO_CHECK_COORDS.has(key)) {
        dots.push({
          key: `halo-${col}-${row}`,
          cx,
          cy,
          r: "1.15",
          fill: "#34d399",
          fillOpacity: "0.22",
          active: false,
        });
      } else if (edgeFade > 0.06) {
        dots.push({
          key: `fld-${col}-${row}`,
          cx,
          cy,
          r: (0.65 + edgeFade * 0.45).toFixed(2),
          fill: "#FAF9F5",
          fillOpacity: (0.04 + edgeFade * 0.1).toFixed(3),
          active: false,
        });
      }
    }
  }
  return dots;
})();

export interface OnboardingReadyHeroProps {
  targets: readonly ReadyHeroTarget[];
}

/** Step 3 brand ecosystem bridge with Keystave banner-inspired halftone dot-matrix completion seal. */
export function OnboardingReadyHero({ targets }: OnboardingReadyHeroProps) {
  const uid = useId().replace(/:/g, "");
  const ksBgId = `${uid}-ks-bg`;
  const ksRimId = `${uid}-ks-rim`;
  const ksShadowId = `${uid}-ks-sh`;
  const fieldGlowId = `${uid}-field-glow`;
  const railFadeId = `${uid}-rail-fade`;
  const beamClipId = `${uid}-beam-clip`;
  const beamGradId = `${uid}-beam-grad`;
  const dotCushionId = `${uid}-dot-cushion`;
  const dotGlowId = `${uid}-dot-glow`;

  return (
    <div className="ks-onb-ready-hero" data-ready-hero="bridge-dotmatrix" aria-hidden="true">
      <svg className="ks-onb-ready-dotfield" viewBox="0 0 336 92" fill="none">
        <defs>
          <radialGradient id={fieldGlowId} cx="144" cy="46" r="142" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#10b981" stopOpacity="0.12" />
            <stop offset="55%" stopColor="#38bdf8" stopOpacity="0.025" />
            <stop offset="100%" stopColor="#08080a" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx="144" cy="46" rx="142" ry="44" fill={`url(#${fieldGlowId})`} />
        {BACKDROP_DOTS.map((dot) => (
          <circle
            key={dot.key}
            cx={dot.cx}
            cy={dot.cy}
            r={dot.r}
            fill={dot.fill}
            fillOpacity={dot.fillOpacity}
          />
        ))}
      </svg>

      <span className="ks-onb-ready-brand-tile">
        <svg className="ks-onb-ready-brand-svg" width="52" height="52" viewBox="36 36 440 440" fill="none">
          <defs>
            <linearGradient id={ksBgId} x1="256" y1="50" x2="256" y2="462" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#252421" />
              <stop offset="55%" stopColor="#151513" />
              <stop offset="100%" stopColor="#0F0F0E" />
            </linearGradient>
            <linearGradient id={ksRimId} x1="256" y1="50" x2="256" y2="462" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FAF9F5" stopOpacity="0.24" />
              <stop offset="30%" stopColor="#FAF9F5" stopOpacity="0.065" />
              <stop offset="100%" stopColor="#FAF9F5" stopOpacity="0.03" />
            </linearGradient>
            <filter id={ksShadowId} x="-10%" y="-8%" width="120%" height="124%">
              <feDropShadow dx="0" dy="10" stdDeviation="12" floodColor="#000000" floodOpacity="0.58" />
            </filter>
          </defs>
          <rect x="50" y="50" width="412" height="412" rx="92" fill={`url(#${ksBgId})`} filter={`url(#${ksShadowId})`} />
          <rect x="51" y="51" width="410" height="410" rx="91" stroke={`url(#${ksRimId})`} strokeWidth="2" />
          <g transform="translate(50 50) scale(0.40234375)">
            <path d={KEYSTAVE_KEY_PATH} fill="#FAF9F5" />
            <path d={KEYSTAVE_STAVE_PATH} fill="#FAF9F5" />
          </g>
        </svg>
      </span>

      <span className="ks-onb-ready-bridge">
        <svg className="ks-onb-ready-bridge-svg" width="148" height="68" viewBox="0 0 148 68" fill="none">
          <defs>
            <linearGradient id={railFadeId} x1="6" y1="34" x2="142" y2="34" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FAF9F5" stopOpacity="0.16" />
              <stop offset="28%" stopColor="#FAF9F5" stopOpacity="0.12" />
              <stop offset="42%" stopColor="#FAF9F5" stopOpacity="0.02" />
              <stop offset="58%" stopColor="#FAF9F5" stopOpacity="0.02" />
              <stop offset="72%" stopColor="#FAF9F5" stopOpacity="0.12" />
              <stop offset="100%" stopColor="#FAF9F5" stopOpacity="0.16" />
            </linearGradient>
            <clipPath id={beamClipId}>
              <rect x="6" y="0" width="136" height="68" />
            </clipPath>
            <linearGradient id={beamGradId} x1="0" y1="34" x2="64" y2="34" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0" />
              <stop offset="50%" stopColor="#6ee7b7" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
            </linearGradient>
            <radialGradient id={dotCushionId} cx="74" cy="34" r="32" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#08080a" stopOpacity="0.92" />
              <stop offset="70%" stopColor="#08080a" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#08080a" stopOpacity="0" />
            </radialGradient>
            <radialGradient id={dotGlowId} cx="74" cy="34" r="30" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.24" />
              <stop offset="62%" stopColor="#10b981" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#08080a" stopOpacity="0" />
            </radialGradient>
          </defs>
          <line x1="6" y1="34" x2="142" y2="34" stroke={`url(#${railFadeId})`} strokeWidth="1" />
          <g clipPath={`url(#${beamClipId})`}>
            <rect className="ks-onb-ready-beam" x="42" y="33" width="64" height="2" rx="1" fill={`url(#${beamGradId})`} />
          </g>
          <ellipse cx="74" cy="34" rx="34" ry="24" fill={`url(#${dotCushionId})`} />
          <ellipse className="ks-onb-ready-dot-glow" cx="74" cy="34" rx="32" ry="23" fill={`url(#${dotGlowId})`} />
          {CHECK_DOTS.map((dot) =>
            dot.active ? (
              <circle
                key={dot.key}
                className="ks-onb-ready-dot-active"
                cx={dot.cx}
                cy={dot.cy}
                r={dot.r}
                fill={dot.fill}
                style={{ "--ks-dot-delay": `${dot.delayMs}ms` } as CSSProperties}
              />
            ) : (
              <circle
                key={dot.key}
                cx={dot.cx}
                cy={dot.cy}
                r={dot.r}
                fill={dot.fill}
                fillOpacity={dot.fillOpacity}
              />
            ),
          )}
        </svg>
      </span>

      <span className="ks-onb-ready-targets" data-target-count={targets.length}>
        {targets.map((target, idx) => (
          <span
            key={`${target.kind}-${target.id}`}
            className={`ks-onb-ready-target-tile${targets.length > 1 ? " is-stacked" : ""}`}
            data-ready-target={target.id}
            style={
              {
                zIndex: targets.length - idx,
                "--ks-target-delay": `${160 + idx * 100}ms`,
              } as CSSProperties
            }
          >
            {target.kind === "builtin" ? (
              <Icon name="robot" className="ks-onb-ready-builtin-icon" />
            ) : (
              <AgentBrandLogo clientId={target.id} className="ks-onb-ready-brand-logo" />
            )}
          </span>
        ))}
      </span>
    </div>
  );
}
