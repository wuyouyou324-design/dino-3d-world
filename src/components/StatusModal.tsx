import type { GamePhase, RunSummary } from '../game/types';

interface StatusModalProps {
  phase: GamePhase;
  summary: RunSummary | null;
  onResume: () => void;
  onRestart: () => void;
  onTitle: () => void;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function StatusModal({ phase, summary, onResume, onRestart, onTitle }: StatusModalProps) {
  if (phase === 'paused') {
    return (
      <div
        className="fixed inset-0 z-30 flex items-center justify-center p-6"
        style={{ background: 'rgba(10, 14, 10, 0.56)' }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pause-title"
      >
        <div className="hud-panel-amber rounded-sm p-7 sm:p-8 w-full max-w-sm text-center">
          <h2 id="pause-title" className="font-serif-tc text-2xl font-bold tracking-[0.1em] text-[#f7f0e0] mb-2">
            遊戲暫停
          </h2>
          <p className="text-xs text-[#d6cab0]/80 mb-6">按 Esc 或 P 可繼續狩獵</p>
          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              onClick={onResume}
              className="w-full py-3 text-sm font-bold tracking-[0.08em] text-[#17120c] bg-[#e39d3b] hover:bg-[#f0ad4d] rounded-sm cursor-pointer"
            >
              繼續遊戲
            </button>
            <button
              type="button"
              onClick={onRestart}
              className="w-full py-2.5 text-sm font-medium text-[#f3ead8] hud-panel hover:border-[#e39d3b]/60 rounded-sm cursor-pointer"
            >
              重新開始
            </button>
            <button
              type="button"
              onClick={onTitle}
              className="w-full py-2 text-xs text-[#c8bba0]/85 hover:text-[#f7f0e0] cursor-pointer"
            >
              返回標題畫面
            </button>
          </div>
        </div>
      </div>
    );
  }

  if ((phase === 'victory' || phase === 'gameover') && summary) {
    const isWin = phase === 'victory';
    return (
      <div
        className="fixed inset-0 z-30 flex items-center justify-center p-6"
        style={{ background: 'rgba(10, 14, 10, 0.62)' }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="outcome-title"
      >
        <div className="hud-panel-amber rounded-sm p-7 sm:p-9 w-full max-w-md text-center">
          <h2
            id="outcome-title"
            className={`font-serif-tc text-3xl font-bold tracking-[0.1em] mb-1.5 ${
              isWin ? 'text-[#f2be5c]' : 'text-[#e86d52]'
            }`}
          >
            {isWin ? '原谷制霸' : '狩獵失敗'}
          </h2>
          <p className="text-xs text-[#d6cab0]/85 mb-6">
            {isWin ? '你已擊倒所有霸王龍，成為蒼穹原谷的主宰。' : '史前掠食者過於兇猛，重整武器再次挑戰吧。'}
          </p>

          <div className="grid grid-cols-3 gap-2.5 mb-7 text-center">
            <div className="hud-panel py-3 px-2 rounded-sm">
              <div className="text-[10px] tracking-[0.12em] text-[#c8bba0]/75 mb-0.5">總分數</div>
              <div className="text-lg font-bold tabular-nums text-[#f7f0e0]">{summary.score}</div>
            </div>
            <div className="hud-panel py-3 px-2 rounded-sm">
              <div className="text-[10px] tracking-[0.12em] text-[#c8bba0]/75 mb-0.5">霸王龍</div>
              <div className="text-lg font-bold tabular-nums text-[#f0ad4d]">
                {summary.apexDefeated}/{summary.apexTotal}
              </div>
            </div>
            <div className="hud-panel py-3 px-2 rounded-sm">
              <div className="text-[10px] tracking-[0.12em] text-[#c8bba0]/75 mb-0.5">耗時</div>
              <div className="text-lg font-bold tabular-nums text-[#f7f0e0]">
                {formatTime(summary.clearTime)}
              </div>
            </div>
          </div>

          <div className="text-xs text-[#c8bba0]/80 mb-6 tabular-nums">
            共狩獵 {summary.huntedCount} 頭恐龍 · 承受傷害 {summary.damageTaken} · 最高紀錄 {summary.bestScore}
          </div>

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              data-start="true"
              onClick={onRestart}
              className="w-full py-3 text-sm font-bold tracking-[0.08em] text-[#17120c] bg-[#e39d3b] hover:bg-[#f0ad4d] rounded-sm cursor-pointer"
            >
              {isWin ? '再次狩獵' : '重新挑戰'}
            </button>
            <button
              type="button"
              onClick={onTitle}
              className="w-full py-2 text-xs text-[#c8bba0]/85 hover:text-[#f7f0e0] cursor-pointer"
            >
              返回標題畫面
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
