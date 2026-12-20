import React from 'react';

/** Zarte handgezeichnete Gänseblümchen- & Mohnblüten-Doodles im Schulheft-Stil */
export const DaisyDoodle: React.FC<{ className?: string }> = ({ className = 'h-9 w-9' }) => (
  <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
    {/* Blätter */}
    <path d="M18 48 C10 42, 10 34, 22 38" fill="#82B68E" stroke="#3B6E4C" strokeWidth="2" strokeLinecap="round" />
    <path d="M46 48 C54 42, 54 34, 42 38" fill="#82B68E" stroke="#3B6E4C" strokeWidth="2" strokeLinecap="round" />
    {/* Blütenblätter */}
    {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
      <ellipse
        key={deg}
        cx="32"
        cy="17"
        rx="5.5"
        ry="10"
        fill="#FFFDF6"
        stroke="#CBB99B"
        strokeWidth="1.8"
        transform={`rotate(${deg} 32 30)`}
      />
    ))}
    {/* Sonnengelbe Mitte */}
    <circle cx="32" cy="30" r="8" fill="#F2BE49" stroke="#C58B1E" strokeWidth="2" />
    <circle cx="29.5" cy="28" r="1.4" fill="#FFF7D6" />
  </svg>
);

export const PoppyBranchDoodle: React.FC<{ className?: string }> = ({ className = 'h-14 w-24' }) => (
  <svg viewBox="0 0 120 72" fill="none" className={className} aria-hidden="true">
    {/* Geschwungener Stiel */}
    <path d="M14 58 C34 46, 58 46, 98 28" stroke="#538664" strokeWidth="2.3" strokeLinecap="round" />
    {/* Kleine Blättchen */}
    <path d="M36 49 C30 38, 42 34, 47 45" fill="#9AC7A2" stroke="#457856" strokeWidth="1.7" />
    <path d="M62 43 C66 54, 78 52, 74 40" fill="#9AC7A2" stroke="#457856" strokeWidth="1.7" />
    {/* Korallenrote Mohnblüte */}
    <g transform="translate(88 26)">
      <circle cx="-8" cy="-4" r="8" fill="#E87D64" stroke="#B44D36" strokeWidth="1.7" />
      <circle cx="7" cy="-6" r="8" fill="#EE9179" stroke="#B44D36" strokeWidth="1.7" />
      <circle cx="6" cy="7" r="8" fill="#E87D64" stroke="#B44D36" strokeWidth="1.7" />
      <circle cx="-7" cy="6" r="8" fill="#EE9179" stroke="#B44D36" strokeWidth="1.7" />
      <circle cx="0" cy="0" r="4.5" fill="#F4C752" stroke="#9B6E14" strokeWidth="1.6" />
    </g>
    {/* Kleines blaues Vergissmeinnicht */}
    <g transform="translate(26 36)">
      {[0, 72, 144, 216, 288].map((deg) => (
        <circle
          key={deg}
          cx="0"
          cy="-6.5"
          r="4.2"
          fill="#85B6DC"
          stroke="#43749C"
          strokeWidth="1.4"
          transform={`rotate(${deg})`}
        />
      ))}
      <circle cx="0" cy="0" r="3" fill="#F5CA59" />
    </g>
  </svg>
);

export const MeadowCornerDoodle: React.FC<{ className?: string }> = ({ className = 'h-12 w-20' }) => (
  <svg viewBox="0 0 100 60" fill="none" className={className} aria-hidden="true">
    <path d="M12 50 C26 34, 48 28, 82 32" stroke="#538664" strokeWidth="2.2" strokeLinecap="round" />
    <path d="M40 34 C38 22, 50 20, 52 31" fill="#A2CCA8" stroke="#457856" strokeWidth="1.6" />
    {/* Fliederblüte */}
    <g transform="translate(76 30)">
      {[0, 60, 120, 180, 240, 300].map((deg) => (
        <ellipse
          key={deg}
          cx="0"
          cy="-7.5"
          rx="3.8"
          ry="6"
          fill="#C5ADE0"
          stroke="#7A5DA0"
          strokeWidth="1.4"
          transform={`rotate(${deg})`}
        />
      ))}
      <circle cx="0" cy="0" r="4" fill="#F4C752" stroke="#A67A19" strokeWidth="1.4" />
    </g>
    {/* Kleines gelbes Blümchen */}
    <g transform="translate(26 42)">
      {[0, 72, 144, 216, 288].map((deg) => (
        <circle
          key={deg}
          cx="0"
          cy="-5"
          r="3.4"
          fill="#F9D56E"
          stroke="#C28D1F"
          strokeWidth="1.2"
          transform={`rotate(${deg})`}
        />
      ))}
      <circle cx="0" cy="0" r="2.2" fill="#E37A5F" />
    </g>
  </svg>
);

export const PencilStripe: React.FC = () => (
  <div className="flex h-1.5 w-full overflow-hidden">
    <div className="flex-1 bg-[#5E9E75]" />
    <div className="flex-1 bg-[#EBB844]" />
    <div className="flex-1 bg-[#E0735B]" />
    <div className="flex-1 bg-[#5B8FB9]" />
    <div className="flex-1 bg-[#A78BBE]" />
  </div>
);
