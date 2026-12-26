import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { getRiverCenterZ } from '../game/terrainMath';
import type { HudSnapshot, WeaponStance } from '../game/types';

interface GameHudProps {
  hud: HudSnapshot;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onRestart: () => void;
  onSelectStance: (stance: WeaponStance) => void;
  onHeal: () => void;
  onPrimaryAttack: () => void;
  onDodge: () => void;
  onToggleLock: () => void;
  onVirtualMove: (x: number, z: number) => void;
}

const STATE_LABEL_ZH: Record<string, string> = {
  graze: '覓食中',
  patrol: '巡邏中',
  idle: '警戒中',
  alert: '發現目標',
  flee: '受驚逃竄',
  stalk: '潛行靠近',
  orbit: '繞側包夾',
  chase: '追擊中',
  telegraph: '蓄力攻擊！',
  attack: '發動攻擊',
  recover: '空檔硬直',
};

function RadarMinimap({ hud }: { hud: HudSnapshot }) {
  const size = 104;
  const center = size / 2;
  const range = 62; // meters radius shown on minimap
  const scale = center / range;

  // Build local river centerline path in radar space
  const riverPts: string[] = [];
  for (let i = -8; i <= 8; i++) {
    const wx = hud.playerX + i * 9;
    const wz = getRiverCenterZ(wx);
    const rx = center + (wx - hud.playerX) * scale;
    const ry = center + (wz - hud.playerZ) * scale;
    riverPts.push(`${rx.toFixed(1)},${ry.toFixed(1)}`);
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="rounded-full shrink-0"
      aria-label="原谷雷達地圖"
      style={{
        background: 'rgba(18, 23, 16, 0.78)',
        border: '1.5px solid rgba(227, 157, 59, 0.42)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.38)',
      }}
    >
      <defs>
        <clipPath id="radar-clip">
          <circle cx={center} cy={center} r={center - 2} />
        </clipPath>
      </defs>
      <g clipPath="url(#radar-clip)">
        {/* Subtle range rings */}
        <circle cx={center} cy={center} r={center * 0.45} fill="none" stroke="rgba(235,220,185,0.12)" strokeWidth="1" />
        <circle cx={center} cy={center} r={center * 0.85} fill="none" stroke="rgba(235,220,185,0.08)" strokeWidth="1" />
        {/* Real terrain river contour */}
        <polyline
          points={riverPts.join(' ')}
          fill="none"
          stroke="rgba(86, 152, 148, 0.55)"
          strokeWidth="9"
          strokeLinecap="round"
        />
        {/* Dinosaur markers */}
        {hud.radar.map((d) => {
          const rx = center + (d.x - hud.playerX) * scale;
          const ry = center + (d.z - hud.playerZ) * scale;
          if (Math.hypot(rx - center, ry - center) > center - 3) return null;
          const r = d.isBoss ? 4.4 : d.hostile ? 2.9 : 2.3;
          const fill = d.isBoss ? '#e84d2e' : d.hostile ? '#e69b35' : '#96c97f';
          return (
            <circle
              key={d.id}
              cx={rx}
              cy={ry}
              r={r}
              fill={fill}
              stroke="#121611"
              strokeWidth="0.9"
            />
          );
        })}
        {/* Player arrow rotated by camera/facing yaw */}
        <g transform={`translate(${center}, ${center}) rotate(${(-hud.playerYaw * 180) / Math.PI + 180})`}>
          <polygon points="0,-5.5 3.6,4.5 0,2 -3.6,4.5" fill="#f7f0e0" stroke="#11160f" strokeWidth="0.8" />
        </g>
      </g>
    </svg>
  );
}

function VirtualJoystick({ onMove }: { onMove: (x: number, z: number) => void }) {
  const baseRef = useRef<HTMLDivElement | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const [knob, setKnob] = useState<{ x: number; y: number; active: boolean }>({
    x: 0,
    y: 0,
    active: false,
  });

  const maxRadius = 38;

  const updateFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const el = baseRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxRadius) {
        const s = maxRadius / dist;
        dx *= s;
        dy *= s;
      }
      const normX = dx / maxRadius;
      const normY = dy / maxRadius;
      const deadzone = 0.08;
      const mag = Math.hypot(normX, normY);
      if (mag < deadzone) {
        onMove(0, 0);
      } else {
        onMove(normX, -normY);
      }
      setKnob({ x: dx, y: dy, active: true });
    },
    [onMove]
  );

  const release = useCallback(() => {
    pointerIdRef.current = null;
    setKnob({ x: 0, y: 0, active: false });
    onMove(0, 0);
  }, [onMove]);

  return (
    <div
      ref={baseRef}
      role="application"
      aria-label="移動搖桿"
      onPointerDown={(e) => {
        if (pointerIdRef.current !== null) return;
        pointerIdRef.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        updateFromClient(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => {
        if (pointerIdRef.current !== e.pointerId) return;
        updateFromClient(e.clientX, e.clientY);
      }}
      onPointerUp={(e) => {
        if (pointerIdRef.current !== e.pointerId) return;
        release();
      }}
      onPointerCancel={(e) => {
        if (pointerIdRef.current !== e.pointerId) return;
        release();
      }}
      className="relative w-28 h-28 rounded-full touch-none select-none pointer-events-auto flex items-center justify-center"
      style={{
        background: 'rgba(16, 20, 15, 0.72)',
        border: `1.5px solid ${knob.active ? 'rgba(227, 157, 59, 0.78)' : 'rgba(227, 157, 59, 0.42)'}`,
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.38), inset 0 0 18px rgba(0, 0, 0, 0.42)',
      }}
    >
      {/* Subtle cardinal guide ticks */}
      <span className="w-1 h-2 bg-[#f3ead8]/28 rounded-full absolute top-2 left-1/2 -translate-x-1/2" />
      <span className="w-1 h-2 bg-[#f3ead8]/28 rounded-full absolute bottom-2 left-1/2 -translate-x-1/2" />
      <span className="w-2 h-1 bg-[#f3ead8]/28 rounded-full absolute left-2 top-1/2 -translate-y-1/2" />
      <span className="w-2 h-1 bg-[#f3ead8]/28 rounded-full absolute right-2 top-1/2 -translate-y-1/2" />

      {/* Center ring */}
      <span
        className="w-14 h-14 rounded-full pointer-events-none"
        style={{ border: '1px solid rgba(235, 220, 185, 0.14)' }}
      />

      {/* Responsive analog thumb knob */}
      <div
        className="absolute w-12 h-12 rounded-full pointer-events-none transition-transform"
        style={{
          transform: `translate(${knob.x}px, ${knob.y}px)`,
          transitionDuration: knob.active ? '0ms' : '140ms',
          background: knob.active
            ? 'radial-gradient(circle at 35% 32%, #ffd07a, #d98d2b 72%, #8e5614 100%)'
            : 'radial-gradient(circle at 35% 32%, #e8dec8, #a99b7f 72%, #5c5342 100%)',
          border: '1.5px solid rgba(255, 244, 214, 0.65)',
          boxShadow: '0 4px 12px rgba(0, 0, 0, 0.5)',
        }}
      />
    </div>
  );
}

export function GameHud({
  hud,
  onToggleMute,
  onTogglePause,
  onRestart,
  onSelectStance,
  onHeal,
  onPrimaryAttack,
  onDodge,
  onToggleLock,
  onVirtualMove,
}: GameHudProps) {
  // Delayed trailing damage ghost bar for player HP
  const ghostHpRef = useRef(hud.hp);
  useEffect(() => {
    if (hud.hp > ghostHpRef.current) {
      ghostHpRef.current = hud.hp;
      return;
    }
    const timer = window.setTimeout(() => {
      ghostHpRef.current = hud.hp;
    }, 320);
    return () => window.clearTimeout(timer);
  }, [hud.hp]);

  const hpPct = Math.max(0, Math.min(100, (hud.hp / hud.maxHp) * 100));
  const ghostPct = Math.max(hpPct, Math.min(100, (ghostHpRef.current / hud.maxHp) * 100));
  const staminaPct = Math.max(0, Math.min(100, (hud.stamina / hud.maxStamina) * 100));

  return (
    <div className="fixed inset-0 z-10 pointer-events-none">
      {/* Subtle critical low-HP peripheral vignette */}
      {hud.isLowHp && (
        <div
          className="fixed inset-0 pointer-events-none"
          style={{
            boxShadow: 'inset 0 0 110px rgba(185, 38, 22, 0.55)',
          }}
        />
      )}

      {/* Amber weak-spot lock-on diamond reticle */}
      {hud.weakSpotReticle && (
        <div
          className="fixed pointer-events-none flex flex-col items-center gap-1"
          style={{
            left: `${hud.weakSpotReticle.x}px`,
            top: `${hud.weakSpotReticle.y}px`,
            transform: 'translate(-50%, -50%)',
          }}
        >
          <div className="relative w-10 h-10 flex items-center justify-center">
            <span className="absolute inset-0 rotate-45 border-2 border-[#ffc857] shadow-[0_0_10px_rgba(255,192,70,0.65)]" />
            <span className="w-1.5 h-1.5 rounded-full bg-[#ffe699]" />
          </div>
          <span className="text-[10px] font-bold tracking-[0.08em] text-[#ffe28a] hud-text-shadow whitespace-nowrap">
            弱點 · {hud.weakSpotReticle.labelZh}
          </span>
        </div>
      )}

      {/* Projected 3D floating damage & heal numbers */}
      {hud.popups.map((p) => (
        <div
          key={p.id}
          className={`fixed flex flex-col items-center font-bold tabular-nums pointer-events-none hud-text-shadow ${
            p.isHeal
              ? 'text-lg text-[#7ee387]'
              : p.isPlayerHurt
                ? 'text-xl text-[#ff6b52]'
                : p.isWeakSpot
                  ? 'text-[26px] text-[#ffe066]'
                  : p.crit
                    ? 'text-2xl text-[#ffd059]'
                    : 'text-base text-[#f7f0e0]'
          }`}
          style={{
            left: `${p.x}px`,
            top: `${p.y}px`,
            transform: 'translate(-50%, -50%)',
          }}
        >
          {p.isWeakSpot && (
            <span className="text-[9px] tracking-[0.14em] text-[#fff0a8] -mb-1">弱點</span>
          )}
          <span>{p.isHeal ? `+${p.value}` : p.isPlayerHurt ? `-${p.value}` : p.value}</span>
        </div>
      ))}

      {/* Subtle center crosshair strictly when aiming javelin throw */}
      {hud.stance === 'javelin' && (
        <svg
          viewBox="0 0 32 32"
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-7 h-7 opacity-85 pointer-events-none"
          aria-hidden="true"
        >
          <circle cx="16" cy="16" r="6" fill="none" stroke="#f7f0e0" strokeWidth="1.5" />
          <line x1="16" y1="3" x2="16" y2="8" stroke="#e39d3b" strokeWidth="1.6" />
          <line x1="16" y1="24" x2="16" y2="29" stroke="#e39d3b" strokeWidth="1.6" />
          <line x1="3" y1="16" x2="8" y2="16" stroke="#e39d3b" strokeWidth="1.6" />
          <line x1="24" y1="16" x2="29" y2="16" stroke="#e39d3b" strokeWidth="1.6" />
        </svg>
      )}

      {/* TOP-LEFT CLUSTER: Vitality, Stamina, Tonic & Weapon Stance */}
      <div className="fixed top-3 left-3 sm:top-5 sm:left-5 flex flex-col gap-1.5 sm:gap-2.5 max-w-[220px] sm:max-w-[400px]">
        <div className="hud-panel w-fit px-2.5 py-1.5 sm:px-3.5 sm:py-2.5 rounded-sm">
          <div className="flex items-baseline justify-between mb-1">
            <span className="text-[10px] tracking-[0.16em] text-[#d8cbb2]/80">生命</span>
            <span className="text-xs sm:text-sm font-bold tabular-nums text-[#f7f0e0]">
              {hud.hp}
              <span className="text-[10px] sm:text-[11px] font-normal text-[#c8bba0]/75">/{hud.maxHp}</span>
            </span>
          </div>
          <div className="relative h-2 sm:h-2.5 w-32 sm:w-48 bg-[#1f241c] overflow-hidden rounded-[1px]">
            <div
              className="absolute inset-y-0 left-0 bg-[#f0ad4d]/65 transition-all duration-300"
              style={{ width: `${ghostPct}%` }}
            />
            <div
              className="absolute inset-y-0 left-0 bg-[#c9472e] transition-all duration-100"
              style={{ width: `${hpPct}%` }}
            />
          </div>

          <div className="mt-1.5 sm:mt-2 h-1.5 w-32 sm:w-48 bg-[#1f241c] overflow-hidden rounded-[1px]">
            <div
              className="h-full bg-[#c9b06b] transition-all duration-75"
              style={{ width: `${staminaPct}%` }}
            />
          </div>
        </div>

        {/* Interactive weapon & healing slots */}
        <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onSelectStance('spear');
            }}
            className={`px-2.5 py-1.5 text-[11px] font-medium rounded-sm cursor-pointer transition-colors whitespace-nowrap ${
              hud.stance === 'spear' ? 'hud-panel-amber text-[#f7f0e0]' : 'hud-panel text-[#c9bda6]/80 hover:text-[#f7f0e0]'
            }`}
            aria-label="切換近戰長矛 [1]"
          >
            [1] 長矛
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onSelectStance('javelin');
            }}
            className={`px-2.5 py-1.5 text-[11px] font-medium rounded-sm cursor-pointer transition-colors whitespace-nowrap tabular-nums ${
              hud.stance === 'javelin' ? 'hud-panel-amber text-[#f7f0e0]' : 'hud-panel text-[#c9bda6]/80 hover:text-[#f7f0e0]'
            }`}
            aria-label="切換投擲飛矛 [2]"
          >
            [2] 飛矛 {hud.javelins}/{hud.maxJavelins}
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onHeal();
            }}
            disabled={hud.tonics <= 0}
            className="px-2.5 py-1.5 text-[11px] font-medium rounded-sm hud-panel text-[#89db8f] disabled:opacity-45 cursor-pointer tabular-nums whitespace-nowrap"
            aria-label="使用回復草藥 [R]"
          >
            [R] 藥 {hud.tonics}
          </button>
          <button
            type="button"
            tabIndex={-1}
            onClick={(e) => {
              e.currentTarget.blur();
              onToggleLock();
            }}
            className={`px-2.5 py-1.5 text-[11px] font-medium rounded-sm cursor-pointer transition-colors whitespace-nowrap ${
              hud.lockedTargetId !== null
                ? 'hud-panel-amber text-[#ffe28a]'
                : 'hud-panel text-[#c9bda6]/85 hover:text-[#f7f0e0]'
            }`}
            aria-label="切換目標鎖定 [Tab]"
          >
            [Tab] {hud.lockedTargetId !== null ? '已鎖定' : '鎖定'}
          </button>
        </div>
      </div>

      {/* TOP-CENTER: Engaged Dinosaur Target Bar & Event Banner */}
      <div className="fixed top-[128px] sm:top-4 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2 max-w-[92vw]">
        {hud.target && (
          <div className="hud-panel px-4 py-2 rounded-sm min-w-[240px] sm:min-w-[300px]">
            <div className="flex items-baseline justify-between gap-4 mb-1">
              <div className="flex items-baseline gap-2">
                <span className="font-serif-tc text-sm sm:text-base font-bold text-[#f7f0e0]">
                  {hud.target.nameZh}
                </span>
                <span className="text-[11px] text-[#e3a346]">
                  {hud.target.temperamentLabelZh}
                </span>
              </div>
              <span className="text-[11px] text-[#d5c8ad]/80 tabular-nums">
                {STATE_LABEL_ZH[hud.target.state] || hud.target.state} · {hud.target.distance}m
              </span>
            </div>
            <div className="h-2 w-full bg-[#1e221b] overflow-hidden rounded-[1px]">
              <div
                className="h-full transition-all duration-100"
                style={{
                  width: `${Math.max(0, (hud.target.hp / hud.target.maxHp) * 100)}%`,
                  backgroundColor: hud.target.species === 'trex' ? '#d94826' : '#d98a2b',
                }}
              />
            </div>
          </div>
        )}

        {hud.bannerText && (
          <div className="text-xs sm:text-sm font-medium tracking-[0.06em] text-[#f7f0e0] hud-text-shadow px-3 py-1 bg-[#141913]/65 rounded-sm">
            {hud.bannerText}
          </div>
        )}
      </div>

      {/* TOP-RIGHT CLUSTER: Utility Buttons, Objective Tally & Live Radar */}
      <div className="fixed top-3 right-3 sm:top-5 sm:right-5 flex flex-col items-end gap-2">
        <div className="flex flex-col-reverse sm:flex-row items-end sm:items-center gap-1.5 sm:gap-2">
          <div className="hud-panel px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-sm text-right">
            <div className="text-[9px] sm:text-[10px] tracking-[0.14em] text-[#c8bba0]/75">
              霸王龍目標
            </div>
            <div className="text-xs sm:text-sm font-bold tabular-nums text-[#f0ad4d]">
              {hud.apexTotal - hud.apexRemaining}/{hud.apexTotal}
              <span className="text-[10px] sm:text-[11px] font-normal text-[#f3ead8]/75 ml-1.5 sm:ml-2">
                {hud.score} 分
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1 pointer-events-auto">
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleMute();
              }}
              aria-label={hud.muted ? '取消靜音 [M]' : '靜音 [M]'}
              className="w-9 h-9 hud-panel rounded-sm flex items-center justify-center text-[#f3ead8] hover:text-[#f0ad4d] cursor-pointer"
            >
              {hud.muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onTogglePause();
              }}
              aria-label="暫停 [P]"
              className="w-9 h-9 hud-panel rounded-sm flex items-center justify-center text-[#f3ead8] hover:text-[#f0ad4d] cursor-pointer"
            >
              <Pause className="w-4 h-4" />
            </button>
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.blur();
                onRestart();
              }}
              aria-label="重新開始"
              className="w-9 h-9 hud-panel rounded-sm flex items-center justify-center text-[#f3ead8] hover:text-[#f0ad4d] cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="hidden sm:block">
          <RadarMinimap hud={hud} />
        </div>
      </div>

      {/* BOTTOM-CENTER: Quiet borderless key hint */}
      <div
        className={`hidden md:block fixed bottom-4 left-1/2 -translate-x-1/2 text-[11px] tracking-[0.06em] text-[#ede3ce]/85 hud-text-shadow transition-opacity duration-700 whitespace-nowrap ${
          hud.hasMoved ? 'opacity-40' : 'opacity-90'
        }`}
      >
        WASD 移動 · 滑鼠拖曳／Q・E 轉向 · Tab 鎖定 · 左鍵／J 攻擊 · 右鍵／K 重擊 · C 閃避 · Space 跳躍 · V 遠近視角
      </div>

      {/* MOBILE TOUCH CONTROLS (hidden on desktop) */}
      <div className="md:hidden fixed bottom-5 left-5 right-5 flex items-end justify-between pointer-events-none">
        <VirtualJoystick onMove={onVirtualMove} />

        <div className="flex items-center gap-2 pointer-events-auto">
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              onToggleLock();
            }}
            className={`w-12 h-12 rounded-full text-[11px] font-bold active:scale-95 transition-transform touch-none select-none ${
              hud.lockedTargetId !== null ? 'hud-panel-amber text-[#ffe28a]' : 'hud-panel text-[#f3ead8]'
            }`}
          >
            鎖定
          </button>
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              onDodge();
            }}
            className="w-13 h-13 hud-panel rounded-full text-xs font-bold text-[#f3ead8] active:scale-95 transition-transform touch-none select-none"
          >
            閃避
          </button>
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              onPrimaryAttack();
            }}
            className="w-16 h-16 rounded-full text-sm font-bold text-[#17120c] bg-[#e39d3b] border border-[#ffd894]/70 shadow-lg active:scale-95 transition-transform touch-none select-none"
          >
            攻擊
          </button>
        </div>
      </div>
    </div>
  );
}
