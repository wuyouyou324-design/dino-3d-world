interface TitleScreenProps {
  bestScore: number;
  onStart: () => void;
}

export function TitleScreen({ bestScore, onStart }: TitleScreenProps) {
  return (
    <div
      className="fixed inset-0 z-20 flex flex-col justify-between pointer-events-none"
      style={{
        background:
          'linear-gradient(95deg, rgba(10,14,9,0.72) 0%, rgba(10,14,9,0.34) 38%, rgba(10,14,9,0.06) 72%), linear-gradient(180deg, rgba(10,14,9,0.36) 0%, rgba(10,14,9,0.04) 45%, rgba(10,14,9,0.62) 100%)',
      }}
    >
      {/* Top quiet brand line — zero SaaS pills or eyebrow badges */}
      <div className="px-6 pt-6 sm:px-10 sm:pt-8 flex items-center justify-between">
        <div className="text-xs tracking-[0.22em] text-[#e6dbc3]/85 hud-text-shadow uppercase">
          Primal Valley · Open World Action
        </div>
        {bestScore > 0 && (
          <div className="text-xs tracking-[0.12em] text-[#f3ead8]/85 tabular-nums hud-text-shadow">
            最高狩獵分 {bestScore}
          </div>
        )}
      </div>

      {/* Left-weighted asymmetric title lockup over sky/valley negative space */}
      <div className="px-6 sm:px-12 lg:px-16 pb-10 sm:pb-14 max-w-xl">
        <div className="mb-4 flex items-center gap-3.5">
          {/* Bespoke inline SVG prehistoric claw & horizon emblem */}
          <svg
            viewBox="0 0 64 64"
            className="w-12 h-12 sm:w-14 sm:h-14 shrink-0"
            aria-hidden="true"
          >
            <circle
              cx="32"
              cy="32"
              r="29"
              fill="rgba(22, 24, 18, 0.78)"
              stroke="#d98a2b"
              strokeWidth="2.2"
            />
            <path
              d="M16 42 Q32 24 48 42"
              fill="none"
              stroke="#e8dcc0"
              strokeWidth="1.8"
              strokeOpacity="0.65"
            />
            <path
              d="M32 14 C35 22 36 31 32 45 C28 31 29 22 32 14 Z"
              fill="#e39d3b"
            />
            <path
              d="M20 22 C24 27 26 34 26 44 C22 36 19 29 20 22 Z"
              fill="#f3ead8"
            />
            <path
              d="M44 22 C40 27 38 34 38 44 C42 36 45 29 44 22 Z"
              fill="#f3ead8"
            />
          </svg>
          <div>
            <h1 className="font-serif-tc text-4xl sm:text-6xl font-bold tracking-[0.08em] text-[#f7f0e0] leading-none hud-text-shadow">
              蒼穹原谷
            </h1>
            <p className="font-display text-sm sm:text-base tracking-[0.28em] text-[#e3a346] mt-1.5 hud-text-shadow">
              PRIMAL VALLEY
            </p>
          </div>
        </div>

        <p className="text-sm sm:text-base text-[#ebe2cf]/92 leading-relaxed max-w-md mb-7 hud-text-shadow">
          踏入廣袤的史前河谷，在即時陷落的泥濘獸跡間探索五種恐龍生態，以骨矛與飛矛迎戰霸王龍。
        </p>

        <div className="pointer-events-auto flex items-center gap-4">
          <button
            type="button"
            data-start="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStart();
            }}
            className="px-8 py-3.5 text-sm sm:text-base font-bold tracking-[0.12em] text-[#17120c] bg-[#e39d3b] hover:bg-[#f0ad4d] active:scale-[0.98] transition-all rounded-sm cursor-pointer shadow-[0_8px_24px_rgba(0,0,0,0.42)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#f7f0e0] whitespace-nowrap"
          >
            進入原谷
          </button>
        </div>
      </div>

      {/* Single flat, borderless control hint in bottom safe margin */}
      <div className="px-6 pb-5 sm:px-12 lg:px-16 text-xs text-[#e6dcc6]/80 tracking-[0.06em] hud-text-shadow">
        WASD 移動 · Shift 衝刺 · Space 跳躍 · 左鍵／J 攻擊 · 右鍵／K 重擊 · C 閃避 · 1／2 切換武器 · Q／E 轉視角 · Enter 開始
      </div>
    </div>
  );
}
