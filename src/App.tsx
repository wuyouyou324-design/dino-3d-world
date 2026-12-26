import { useEffect, useRef, useState } from 'react';
import { GameHud } from './components/GameHud';
import { StatusModal } from './components/StatusModal';
import { TitleScreen } from './components/TitleScreen';
import { PrimalValleyEngine } from './game/engine';
import type { GamePhase, HudSnapshot, RunSummary } from './game/types';

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PrimalValleyEngine | null>(null);
  const [phase, setPhase] = useState<GamePhase>('title');
  const [hud, setHud] = useState<HudSnapshot | null>(null);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const params = new URLSearchParams(window.location.search);
    const autoStart = params.get('autostart') === '1';

    try {
      const engine = new PrimalValleyEngine(
        el,
        {
          onHudUpdate: (snap) => setHud(snap),
          onPhaseChange: (nextPhase, runSummary) => {
            setPhase(nextPhase);
            if (runSummary) setSummary(runSummary);
          },
        },
        autoStart
      );
      engineRef.current = engine;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '無法初始化 3D 繪圖引擎。');
    }

    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, []);

  if (errorMsg) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[#121612] text-[#f3ead8] p-6">
        <div className="hud-panel-amber p-6 rounded-sm max-w-sm text-center">
          <h1 className="font-serif-tc text-xl font-bold mb-2">無法啟動 3D 畫面</h1>
          <p className="text-xs text-[#d6cab0]/85">{errorMsg}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#121612]">
      {/* Dedicated isolated WebGL mount node outside sibling React HUD overlays */}
      <div ref={mountRef} className="w-full h-full" />

      {phase === 'title' && (
        <TitleScreen
          bestScore={hud?.bestScore ?? 0}
          onStart={() => engineRef.current?.startGame()}
        />
      )}

      {phase === 'playing' && hud && (
        <GameHud
          hud={hud}
          onToggleMute={() => engineRef.current?.toggleMute()}
          onTogglePause={() => engineRef.current?.togglePause()}
          onRestart={() => engineRef.current?.restartGame()}
          onSelectStance={(s) => engineRef.current?.setStance(s)}
          onHeal={() => engineRef.current?.triggerHeal()}
          onPrimaryAttack={() => engineRef.current?.triggerPrimaryAction()}
          onDodge={() => engineRef.current?.triggerDodge()}
          onToggleLock={() => engineRef.current?.toggleLockOn(true)}
          onVirtualMove={(x, z) => engineRef.current?.setVirtualMove(x, z)}
        />
      )}

      {(phase === 'paused' || phase === 'victory' || phase === 'gameover') && (
        <StatusModal
          phase={phase}
          summary={summary}
          onResume={() => engineRef.current?.togglePause()}
          onRestart={() => engineRef.current?.restartGame()}
          onTitle={() => engineRef.current?.returnToTitle()}
        />
      )}
    </div>
  );
}
