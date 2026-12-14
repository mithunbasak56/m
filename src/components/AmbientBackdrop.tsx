import React, { useState } from 'react';

const BACKDROP_SRC = '/src/assets/images/accounting_workspace_backdrop_1796829386589.jpg';

export const AmbientBackdrop: React.FC = () => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 -z-10 overflow-hidden pointer-events-none select-none no-print bg-gradient-to-br from-sky-100 via-teal-50 to-amber-100"
    >
      {!imgFailed && (
        <img
          src={BACKDROP_SRC}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover scale-110 blur-xl saturate-150 opacity-85"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-br from-sky-100/55 via-white/45 to-amber-50/55 backdrop-blur-[2px]" />
    </div>
  );
};
