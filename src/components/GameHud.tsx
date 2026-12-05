import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Droplet,
  Eye,
  Globe,
  Grab,
  LogOut,
  Mouse,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { ResolvedConfig } from '../config/gameConfig';
import { getEquippedGrabStyle } from '../config/cosmetics';
import { getInkActor, getOffTurnGrabActor, isValidGrabTarget } from '../engine/gameLogic';
import { AnswerChoicePrompt, LobbyChatMessage, MatchState } from '../engine/gameTypes';
import { GrabBeatdownInfo } from '../scene/sceneConstants';
import { getGrab2dStyle, triggerGrab2dEffect } from '../vfx/grabEffects2d';
import { inferToastVariant } from '../lib/toastVariant';
import { RoomChat } from './RoomChat';
import {
  SakugaButton,
  SakugaButtonHandle,
  SakugaInput,
  SakugaInputHandle,
  SakugaToast,
  SakugaToastHandle,
  SakugaToastVariant,
} from './SakugaBridge';

export type DragAbilityMode = 'none' | 'grab' | 'ink';

interface PowerIconButtonProps {
  label: string;
  description: string;
  disabled: boolean;
  active?: boolean;
  onClick: () => void;
  icon: React.ReactNode;
}

const PowerIconButton: React.FC<PowerIconButtonProps> = React.memo(({
  label,
  description,
  disabled,
  active = false,
  onClick,
  icon,
}) => {
  const [showHint, setShowHint] = useState(false);
  const timerRef = useRef<number | null>(null);

  const startTimer = () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setShowHint(true);
    }, 1000);
  };

  const cancelTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setShowHint(false);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <div
      className="relative inline-flex"
      onMouseEnter={startTimer}
      onMouseLeave={cancelTimer}
      onFocus={startTimer}
      onBlur={cancelTimer}
    >
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          cancelTimer();
          onClick();
        }}
        className={`w-10 h-10 rounded-xl border-[2.6px] flex items-center justify-center transition-all ${disabled
          ? 'border-[#b9b4d4] bg-[#eceaf7] text-[#9b96b8] opacity-65 shadow-none cursor-not-allowed'
          : active
            ? 'border-[#1d1a4a] bg-[#ff5fa8] text-white shadow-[3px_3px_0_#1d1a4a] cursor-pointer'
            : 'border-[#1d1a4a] bg-white text-[#1d1a4a] shadow-[3px_3px_0_#b8b3ff] hover:bg-[#f6f4fe] active:translate-x-[1px] active:translate-y-[1px] cursor-pointer'
          }`}
      >
        {icon}
      </button>

      {showHint && (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-full right-0 mb-2.5 z-20 sk-panel-sm px-2.5 py-1.5 text-[11px] font-bold text-[#1d1a4a] whitespace-nowrap"
        >
          {description}
        </div>
      )}
    </div>
  );
});

interface GameHudProps {
  matchState: MatchState;
  localPlayerId: string;
  isHost?: boolean;
  isSpectator?: boolean;
  spectatorCount?: number;
  roomCode?: string;
  config: ResolvedConfig;
  answerInput: string;
  onAnswerInputChange: (val: string) => void;
  onSubmitAnswer: () => void;
  answerChoice?: AnswerChoicePrompt | null;
  onChooseAnswer?: (promptId: string, option: number) => void;
  onEarlyTypePenalty: () => void;
  chatMessages: LobbyChatMessage[];
  onSendChat: (text: string) => void;
  chatDisabled: boolean;
  onToggleMutePlayer?: (targetId: string) => void;
  onToggleCensorSkin?: (targetId: string) => void;
  cameraHintDismissed: boolean;
  dragMode: DragAbilityMode;
  grabActorId: string | null;
  inkActorId: string | null;
  grabBeatdown: GrabBeatdownInfo | null;
  onToggleDragMode: (mode: 'grab' | 'ink') => void;
  onCompleteGrab?: (targetId: string) => void;
  onCompleteInk?: (targetId: string) => void;
  highlightedTargetId?: string | null;
  onHighlightedTargetChange?: (targetId: string | null) => void;
  spectateTargetId?: string;
  onSpectateTargetChange?: (targetId: string) => void;
  shortcutsDisabled?: boolean;
  onSkipTurn: () => void;
  onQuitToLobby: () => void;
  onQuitToHome: () => void;
  toastQueue: { id: number; text: string; variant?: SakugaToastVariant }[];
  muted: boolean;
  onToggleMute: () => void;
}

export const GameHud: React.FC<GameHudProps> = React.memo(({
  matchState,
  localPlayerId,
  isHost = false,
  isSpectator = false,
  roomCode,
  config,
  answerInput,
  onAnswerInputChange,
  onSubmitAnswer,
  answerChoice,
  onChooseAnswer,
  onEarlyTypePenalty,
  chatMessages,
  onSendChat,
  chatDisabled,
  onToggleMutePlayer,
  onToggleCensorSkin,
  cameraHintDismissed,
  dragMode,
  grabActorId,
  inkActorId,
  grabBeatdown,
  onToggleDragMode,
  onCompleteGrab,
  onCompleteInk,
  highlightedTargetId,
  onHighlightedTargetChange,
  spectateTargetId,
  onSpectateTargetChange,
  shortcutsDisabled = false,
  onSkipTurn,
  onQuitToLobby,
  onQuitToHome,
  toastQueue,
  muted,
  onToggleMute,
}) => {
  const inputRef = useRef<SakugaInputHandle>(null);
  const firstAnswerChoiceRef = useRef<HTMLButtonElement>(null);
  const submitBtnRef = useRef<SakugaButtonHandle>(null);
  const toastRef = useRef<SakugaToastHandle>(null);
  const lastToastIdRef = useRef(0);
  const [showQuitDialog, setShowQuitDialog] = useState(false);
  const [quitClosing, setQuitClosing] = useState(false);
  const quitCloseTimerRef = useRef<number | null>(null);
  const [internalSpectateTargetId, setInternalSpectateTargetId] = useState<string>('auto');
  const [internalHighlightedTargetId, setInternalHighlightedTargetId] = useState<string | null>(
    null,
  );

  const effectiveSpectateTargetId = spectateTargetId ?? internalSpectateTargetId;
  const setSpectateTarget = useCallback(
    (nextId: string) => {
      setInternalSpectateTargetId(nextId);
      onSpectateTargetChange?.(nextId);
    },
    [onSpectateTargetChange],
  );

  const effectiveHighlightedTargetId =
    highlightedTargetId !== undefined ? highlightedTargetId : internalHighlightedTargetId;
  const setHighlightedTarget = useCallback(
    (nextId: string | null) => {
      setInternalHighlightedTargetId(nextId);
      onHighlightedTargetChange?.(nextId);
    },
    [onHighlightedTargetChange],
  );

  const openQuitDialog = useCallback(() => {
    if (quitCloseTimerRef.current !== null) {
      window.clearTimeout(quitCloseTimerRef.current);
      quitCloseTimerRef.current = null;
    }
    setQuitClosing(false);
    setShowQuitDialog(true);
  }, []);

  const closeQuitDialog = useCallback((afterClose?: () => void) => {
    setQuitClosing(true);
    if (quitCloseTimerRef.current !== null) window.clearTimeout(quitCloseTimerRef.current);
    quitCloseTimerRef.current = window.setTimeout(() => {
      setShowQuitDialog(false);
      setQuitClosing(false);
      quitCloseTimerRef.current = null;
      afterClose?.();
    }, 180);
  }, []);

  const isFloorEnd = matchState.phase === 'floorEnd';
  const [floorEndVisible, setFloorEndVisible] = useState(isFloorEnd);
  const [floorEndExiting, setFloorEndExiting] = useState(false);
  const floorEndSnapshotRef = useRef({
    floor: matchState.floor,
    lastFloorEndReason: matchState.lastFloorEndReason,
  });
  if (isFloorEnd) {
    floorEndSnapshotRef.current = {
      floor: matchState.floor,
      lastFloorEndReason: matchState.lastFloorEndReason,
    };
  }
  useEffect(() => {
    if (isFloorEnd) {
      setFloorEndExiting(false);
      setFloorEndVisible(true);
      return;
    }
    if (!floorEndVisible) return;
    setFloorEndExiting(true);
    const t = window.setTimeout(() => {
      setFloorEndVisible(false);
      setFloorEndExiting(false);
    }, 200);
    return () => window.clearTimeout(t);
  }, [isFloorEnd, floorEndVisible]);

  useEffect(() => {
    return () => {
      if (quitCloseTimerRef.current !== null) window.clearTimeout(quitCloseTimerRef.current);
    };
  }, []);

  const activePlayer = matchState.players[matchState.activePlayerIndex];
  const isMyTurn =
    !isSpectator &&
    matchState.phase === 'turn' &&
    Boolean(activePlayer?.alive && activePlayer.id === localPlayerId);
  const choicePrompt = isMyTurn && !showQuitDialog ? answerChoice : null;
  const choicePromptId = choicePrompt?.id;
  useEffect(() => {
    if (choicePromptId && !shortcutsDisabled && !document.activeElement?.closest('[data-room-chat]')) {
      firstAnswerChoiceRef.current?.focus();
    }
  }, [choicePromptId, shortcutsDisabled]);

  const localPlayer = useMemo(
    () =>
      isSpectator ? null : matchState.players.find((p) => p.id === localPlayerId) ?? null,
    [isSpectator, matchState.players, localPlayerId],
  );
  const inkedRemaining = localPlayer?.inkRemaining ?? 0;

  const otherAliveCount = useMemo(() => {
    if (!activePlayer) return 0;
    let c = 0;
    for (let i = 0; i < matchState.players.length; i++) {
      const p = matchState.players[i];
      if (p.alive && p.id !== activePlayer.id) c++;
    }
    return c;
  }, [matchState.players, activePlayer]);

  const handleGrabClick = useCallback(() => onToggleDragMode('grab'), [onToggleDragMode]);
  const handleInkClick = useCallback(() => onToggleDragMode('ink'), [onToggleDragMode]);
  const grabIcon = useMemo(() => <Grab className="w-4 h-4" />, []);
  const inkIcon = useMemo(() => <Droplet className="w-4 h-4" />, []);
  const skipIcon = useMemo(() => <SkipForward className="w-4 h-4" />, []);

  useEffect(() => {
    const latest = toastQueue[toastQueue.length - 1];
    if (latest && latest.id !== lastToastIdRef.current) {
      lastToastIdRef.current = latest.id;
      toastRef.current?.show(latest.text, latest.variant ?? inferToastVariant(latest.text));
    }
  }, [toastQueue]);

  const offTurnGrabActor = isSpectator
    ? null
    : getOffTurnGrabActor(matchState, config, localPlayerId);
  const grabTargeting = dragMode === 'grab' && Boolean(grabActorId);
  const grabBeatActive = grabBeatdown !== null && grabBeatdown.remainingMs > 0;

  const canTypeAnswer = Boolean(localPlayer?.alive);
  useEffect(() => {
    if (!canTypeAnswer || showQuitDialog || choicePromptId || shortcutsDisabled || dragMode !== 'none') return;
    const focused = document.activeElement;
    // Leave the existing answer field (including its ink cover) and any active editor alone.
    if (focused?.closest('[data-answer-field], [data-room-chat], [role="dialog"], input, textarea, select, [contenteditable]')) return;
    if (isMyTurn || focused === document.body) inputRef.current?.focus();
  }, [canTypeAnswer, isMyTurn, showQuitDialog, choicePromptId, shortcutsDisabled, dragMode]);

  const prevClaimCountRef = useRef(matchState.claimedAnswers.length);
  useEffect(() => {
    if (matchState.claimedAnswers.length > prevClaimCountRef.current) {
      submitBtnRef.current?.done(1.2);
    }
    prevClaimCountRef.current = matchState.claimedAnswers.length;
  }, [matchState.claimedAnswers.length]);
  const grabBannerRef = useRef<HTMLDivElement>(null);
  const prevGrabBeatKeyRef = useRef<string | null>(null);
  const activeGrabActor =
    grabBeatActive && grabBeatdown
      ? matchState.players.find((p) => p.id === grabBeatdown.actorId) ?? null
      : grabTargeting && grabActorId
        ? matchState.players.find((p) => p.id === grabActorId) ?? null
        : offTurnGrabActor;
  const activeGrabTarget =
    grabBeatActive && grabBeatdown
      ? matchState.players.find((p) => p.id === grabBeatdown.targetId) ?? null
      : null;
  const grabStyleId = grabBeatdown?.styleId ?? (activeGrabActor ? getEquippedGrabStyle(activeGrabActor) : undefined);
  const grab2dStyle = getGrab2dStyle(grabStyleId);

  useEffect(() => {
    const key =
      grabBeatActive && grabBeatdown
        ? `${grabBeatdown.actorId}:${grabBeatdown.targetId}:${grabBeatdown.styleId ?? ''}`
        : null;
    if (key && key !== prevGrabBeatKeyRef.current) {
      triggerGrab2dEffect(grabStyleId, grabBannerRef.current);
    }
    prevGrabBeatKeyRef.current = key;
  }, [grabBeatActive, grabBeatdown, grabStyleId]);

  const grabCanCancel = grabTargeting && activeGrabActor?.id === localPlayerId;
  const grabDisabled = grabBeatActive || (!grabCanCancel && !offTurnGrabActor);

  const eligibleInkActor = isSpectator
    ? null
    : getInkActor(matchState, config, localPlayerId);
  const inkTargeting = dragMode === 'ink' && Boolean(inkActorId);
  const activeInkActor =
    inkTargeting && inkActorId
      ? matchState.players.find((p) => p.id === inkActorId) ?? null
      : eligibleInkActor;
  const inkTargetPoolCount = useMemo(() => {
    if (!activeInkActor) return 0;
    let count = 0;
    for (let i = 0; i < matchState.players.length; i++) {
      const p = matchState.players[i];
      if (!p.alive || p.id === activeInkActor.id) continue;
      count++;
    }
    return count;
  }, [matchState.players, activeInkActor]);

  const inkDisabled = (!inkTargeting && !eligibleInkActor) || inkTargetPoolCount === 0;

  const skipDisabled =
    !isMyTurn ||
    !activePlayer ||
    otherAliveCount === 0 ||
    activePlayer.power < config.abilityCosts.skip;

  const eligibleTargets = useMemo(() => {
    if (isSpectator || grabBeatActive) return [];
    if (grabTargeting && activeGrabActor && activeGrabActor.id === localPlayerId) {
      return matchState.players.filter((p) => isValidGrabTarget(activeGrabActor.id, p));
    }
    if (inkTargeting && activeInkActor && activeInkActor.id === localPlayerId) {
      return matchState.players.filter((p) => p.alive && p.id !== activeInkActor.id);
    }
    return [];
  }, [
    isSpectator,
    grabBeatActive,
    grabTargeting,
    activeGrabActor,
    inkTargeting,
    activeInkActor,
    localPlayerId,
    matchState.players,
  ]);

  useEffect(() => {
    if (eligibleTargets.length === 0) {
      if (effectiveHighlightedTargetId !== null) {
        setHighlightedTarget(null);
      }
      return;
    }
    if (
      !effectiveHighlightedTargetId ||
      !eligibleTargets.some((t) => t.id === effectiveHighlightedTargetId)
    ) {
      setHighlightedTarget(eligibleTargets[0].id);
    }
  }, [eligibleTargets, effectiveHighlightedTargetId, setHighlightedTarget]);

  const spectatorViewIds = useMemo(() => {
    if (!isSpectator) return [];
    return ['auto', ...matchState.players.map((p) => p.id), 'overview'];
  }, [isSpectator, matchState.players]);

  useEffect(() => {
    if (!isSpectator) return;
    if (
      effectiveSpectateTargetId !== 'auto' &&
      effectiveSpectateTargetId !== 'overview' &&
      !matchState.players.some((p) => p.id === effectiveSpectateTargetId)
    ) {
      setSpectateTarget('auto');
    }
  }, [isSpectator, effectiveSpectateTargetId, matchState.players, setSpectateTarget]);

  const cycleSpectateView = useCallback(
    (delta: 1 | -1) => {
      if (spectatorViewIds.length === 0) return;
      const idx = spectatorViewIds.indexOf(effectiveSpectateTargetId);
      const baseIdx = idx >= 0 ? idx : 0;
      const nextIdx = (baseIdx + delta + spectatorViewIds.length) % spectatorViewIds.length;
      setSpectateTarget(spectatorViewIds[nextIdx]);
    },
    [spectatorViewIds, effectiveSpectateTargetId, setSpectateTarget],
  );

  const watchedPlayer = useMemo(() => {
    if (!isSpectator) return null;
    if (effectiveSpectateTargetId === 'auto') {
      return (
        activePlayer ??
        matchState.players.find((p) => p.alive) ??
        matchState.players[0] ??
        null
      );
    }
    if (effectiveSpectateTargetId === 'overview') return null;
    return matchState.players.find((p) => p.id === effectiveSpectateTargetId) ?? null;
  }, [isSpectator, effectiveSpectateTargetId, activePlayer, matchState.players]);

  useEffect(() => {
    if (shortcutsDisabled) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement | null)?.closest?.('[data-room-chat]')) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (showQuitDialog) {
          closeQuitDialog();
        } else if (!isSpectator && grabTargeting && activeGrabActor?.id === localPlayerId) {
          onToggleDragMode('grab');
        } else if (!isSpectator && inkTargeting && activeInkActor?.id === localPlayerId) {
          onToggleDragMode('ink');
        } else {
          openQuitDialog();
        }
        return;
      }

      if (showQuitDialog || matchState.phase === 'victory') return;
      if (choicePromptId && (e.key === 'Tab' || e.key === 'Enter') &&
        (e.target as HTMLElement | null)?.closest?.('#answer-choices')) return;

      if (e.key === 'Tab') {
        if (!isSpectator && eligibleTargets.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const idx = eligibleTargets.findIndex(
            (t) => t.id === effectiveHighlightedTargetId,
          );
          const delta = e.shiftKey ? -1 : 1;
          const baseIdx = idx >= 0 ? idx : 0;
          const nextIdx = (baseIdx + delta + eligibleTargets.length) % eligibleTargets.length;
          setHighlightedTarget(eligibleTargets[nextIdx].id);
          return;
        }
        if (isSpectator && spectatorViewIds.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          cycleSpectateView(e.shiftKey ? -1 : 1);
          return;
        }
        return;
      }

      if (isSpectator && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        cycleSpectateView(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }

      if (e.key === 'Enter') {
        if (!isSpectator && eligibleTargets.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const chosen =
            effectiveHighlightedTargetId &&
              eligibleTargets.some((t) => t.id === effectiveHighlightedTargetId)
              ? effectiveHighlightedTargetId
              : eligibleTargets[0].id;
          if (grabTargeting) {
            onCompleteGrab?.(chosen);
          } else if (inkTargeting) {
            onCompleteInk?.(chosen);
          }
          return;
        }

        if (!isSpectator && isMyTurn && matchState.phase === 'turn') {
          const targetEl = e.target as HTMLElement | null;
          const tag = targetEl?.tagName?.toUpperCase() ?? '';
          if (tag === 'BUTTON' || tag === 'A') return;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SAKUGA-CENSOR') return;
          e.preventDefault();
          if (answerInput.trim()) {
            onSubmitAnswer();
          } else {
            inputRef.current?.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, { capture: true });
  }, [
    shortcutsDisabled,
    showQuitDialog,
    closeQuitDialog,
    openQuitDialog,
    choicePromptId,
    isSpectator,
    grabTargeting,
    activeGrabActor?.id,
    inkTargeting,
    activeInkActor?.id,
    localPlayerId,
    onToggleDragMode,
    matchState.phase,
    eligibleTargets,
    effectiveHighlightedTargetId,
    setHighlightedTarget,
    spectatorViewIds.length,
    cycleSpectateView,
    onCompleteGrab,
    onCompleteInk,
    isMyTurn,
    answerInput,
    onSubmitAnswer,
  ]);

  return (
    <div className="fixed inset-0 z-[5] pointer-events-none flex flex-col justify-between p-3 md:p-5">
      {/* TOP HUD ROW */}
      <div className="relative flex items-start justify-end gap-3">
        {matchState.currentQuestion && (
          <div
            key={`q-floor-${matchState.floor}`}
            className="pointer-events-auto sk-panel sk-card-swap px-5 py-3.5 max-w-xl w-full mx-auto"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-extrabold">
              <span className="tracking-wide uppercase text-[#5a4fd8]">
                Tầng {matchState.floor} · {matchState.currentQuestion.category}
              </span>
              {/* <span className="font-num text-[#5a4fd8]">
                Đáp án: {matchState.claimedAnswers.length}/{matchState.requiredAnswers}
              </span> */}
              {/* {isSpectator ? (
                <span className="font-num text-[#5a4fd8] inline-flex items-center gap-1">
                  <Eye className="w-3.5 h-3.5" />
                  Khán giả{spectatorCount > 0 ? ` · ${spectatorCount} đang xem` : ''}
                </span>
              ) : (
                localPlayer && (
                  <span className="font-num text-[#756fa6]">
                    {!localPlayer.healedThisFloor
                      ? `Hồi HP ${Math.min(localPlayer.power, config.powerBarMax)}/${config.powerBarMax}`
                      : `Hồi HP mới ở Tầng ${
                          (Math.floor(matchState.floor / config.healResetIntervalFloors) + 1) *
                          config.healResetIntervalFloors
                        }`}
                  </span>
                )
              )} */}
            </div>

            <h2 className="font-display text-xl md:text-2xl font-black italic text-[#1d1a4a] leading-tight mt-1">
              {matchState.currentQuestion.prompt}
            </h2>
            {/* <div className="mt-2 flex items-center gap-2 text-[11px] font-extrabold text-[#5a4fd8]">
              <progress
                aria-label="Thời gian còn lại của tầng"
                className="h-2 min-w-0 flex-1 accent-[#5a4fd8]"
                value={floorSecondsLeft}
                max={matchState.floorDuration}
              />
              <span role="timer" aria-label="Thời gian tầng" className="font-num tabular-nums">
                {Math.ceil(floorSecondsLeft)}s / {matchState.floorDuration}s
              </span>
            </div> */}
          </div>
        )}

        <div className="pointer-events-auto flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleMute}
            className="sk-panel-sm px-2.5 py-2 cursor-pointer hover:bg-[#f6f4fe] transition-colors"
            aria-label={muted ? 'Bật âm thanh' : 'Tắt âm thanh'}
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          <SakugaButton variant="secondary" onClick={openQuitDialog}>
            Menu
          </SakugaButton>
        </div>
      </div>

      {/* EVENT FEED SAKUGA TOAST */}
      <div className="fixed left-5 bottom-28 z-20 pointer-events-none">
        <SakugaToast ref={toastRef} duration={2.8} />
      </div>

      {/* FLOOR END TRANSITION CALLOUT */}
      {floorEndVisible && (
        <div className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[6] pointer-events-none">
          <div
            className={`sk-panel px-7 py-4 text-center ${floorEndExiting ? 'sk-callout-exit' : 'sk-callout-enter'
              }`}
          >
            <div className="font-display text-2xl font-black italic text-[#ff5fa8]">
              LÊN TẦNG
            </div>
          </div>
        </div>
      )}

      {/* BOTTOM TURN CONSOLE DOCK */}
      {activePlayer && matchState.phase !== 'victory' && (
        <div className="pointer-events-none mx-auto w-full max-w-4xl flex flex-col items-center gap-2 [&>*]:pointer-events-auto">
          <div className="!pointer-events-none flex w-full items-end justify-between gap-2">
            <RoomChat inMatch messages={chatMessages} onSend={onSendChat}
              disabledReason={isSpectator || !localPlayer || chatDisabled ? 'Chỉ xem tin nhắn…' : localPlayer.muted ? 'Bạn đang bị tắt tiếng' : undefined} />
            <p aria-hidden={cameraHintDismissed} className={`flex max-w-[48%] items-center gap-1.5 sk-panel-sm px-2.5 py-1.5 text-[11px] font-bold text-[#1d1a4a] transition-opacity duration-500 motion-reduce:transition-none ${cameraHintDismissed ? 'opacity-0' : 'opacity-100'}`}>
              <Mouse aria-hidden="true" className="w-4 h-4 shrink-0" /> Kéo chuột để xoay · Cuộn để thu phóng
            </p>
          </div>
          {config.powerUpsEnabled &&
            grabBeatActive &&
            activeGrabActor &&
            activeGrabTarget &&
            grabBeatdown && (
              <div
                ref={grabBannerRef}
                className={`sk-panel-sm sk-banner-enter px-4 py-1.5 flex items-center gap-2 ${grab2dStyle.borderClass} ${grab2dStyle.bgClass}`}
              >
                <span className="text-xs font-black text-[#1d1a4a]">
                  {activeGrabActor.name} · {grab2dStyle.activeBannerPrefix} ({Math.ceil(grabBeatdown.remainingMs / 1000)}s)
                </span>
                <span className={`text-xs font-bold ${grab2dStyle.accentTextClass}`}>
                  {grab2dStyle.activeActionText} {activeGrabTarget.name}!
                </span>
              </div>
            )}

          {config.powerUpsEnabled && grabTargeting && activeGrabActor && !grabBeatActive && (
            <div
              className={`sk-panel-sm sk-banner-enter px-4 py-2 flex flex-col gap-1.5 w-full ${grab2dStyle.borderClass} ${grab2dStyle.bgClass}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-black text-[#1d1a4a]">
                    {activeGrabActor.name} · {grab2dStyle.targetHintPrefix}
                  </span>
                  <span className={`text-xs font-bold ${grab2dStyle.accentTextClass}`}>
                    {grab2dStyle.targetActionText} ({config.grabDurationSeconds}s)!
                  </span>
                </div>
                {activeGrabActor.id === localPlayerId && (
                  <button
                    type="button"
                    onClick={() => onToggleDragMode('grab')}
                    title="Hủy chọn mục tiêu (Esc)"
                    className="px-2 py-0.5 rounded-lg border-2 border-[#1d1a4a] bg-white text-[11px] font-black text-[#1d1a4a] hover:bg-[#ffe3ef] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Hủy
                  </button>
                )}
              </div>

              {activeGrabActor.id === localPlayerId && eligibleTargets.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {eligibleTargets.map((target) => {
                    const isFocused = effectiveHighlightedTargetId === target.id;
                    return (
                      <button
                        key={target.id}
                        type="button"
                        onMouseEnter={() => setHighlightedTarget(target.id)}
                        onClick={() => onCompleteGrab?.(target.id)}
                        className={`px-2.5 py-1 rounded-lg border-2 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${isFocused
                          ? 'border-[#1d1a4a] bg-[#ff5fa8] text-white shadow-[2px_2px_0_#1d1a4a]'
                          : 'border-[#1d1a4a]/40 bg-white text-[#1d1a4a] hover:border-[#1d1a4a]'
                          }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-[#1d1a4a] shrink-0"
                          style={{ backgroundColor: target.color }}
                        />
                        <span>{target.name}</span>
                      </button>
                    );
                  })}
                  <span className="text-[11px] font-bold text-[#6c66a3] ml-auto">
                    Tab: Đổi mục tiêu · Enter: Xác nhận · Esc: Hủy
                  </span>
                </div>
              )}
            </div>
          )}

          {config.powerUpsEnabled && inkTargeting && activeInkActor && (
            <div className="sk-panel-sm sk-banner-enter px-4 py-2 flex flex-col gap-1.5 w-full border-[#00b7ff] bg-[#eefaff]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-black text-[#1d1a4a]">
                    {activeInkActor.name} · NÉM MỰC
                  </span>
                  <span className="text-xs font-bold text-[#0077b6]">
                    Nhấp chọn mục tiêu đang phát sáng đỏ ({config.inkDurationSeconds}s)!
                  </span>
                </div>
                {activeInkActor.id === localPlayerId && (
                  <button
                    type="button"
                    onClick={() => onToggleDragMode('ink')}
                    title="Hủy chọn mục tiêu (Esc)"
                    className="px-2 py-0.5 rounded-lg border-2 border-[#1d1a4a] bg-white text-[11px] font-black text-[#1d1a4a] hover:bg-[#ffe3ef] cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Hủy
                  </button>
                )}
              </div>

              {activeInkActor.id === localPlayerId && eligibleTargets.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {eligibleTargets.map((target) => {
                    const isFocused = effectiveHighlightedTargetId === target.id;
                    return (
                      <button
                        key={target.id}
                        type="button"
                        onMouseEnter={() => setHighlightedTarget(target.id)}
                        onClick={() => onCompleteInk?.(target.id)}
                        className={`px-2.5 py-1 rounded-lg border-2 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${isFocused
                          ? 'border-[#1d1a4a] bg-[#00b7ff] text-white shadow-[2px_2px_0_#1d1a4a]'
                          : 'border-[#1d1a4a]/40 bg-white text-[#1d1a4a] hover:border-[#1d1a4a]'
                          }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-[#1d1a4a] shrink-0"
                          style={{ backgroundColor: target.color }}
                        />
                        <span>{target.name}</span>
                      </button>
                    );
                  })}
                  <span className="text-[11px] font-bold text-[#0077b6] ml-auto">
                    Tab: Đổi mục tiêu · Enter: Xác nhận · Esc: Hủy
                  </span>
                </div>
              )}
            </div>
          )}

          {isSpectator ? (
            <div
              className="w-full sk-panel px-4 py-3 space-y-2.5"
              aria-label="Bảng điều khiển khán giả"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Eye className="w-4 h-4 text-[#5a4fd8] shrink-0" />
                  <span className="font-black text-[#1d1a4a] truncate">
                    {effectiveSpectateTargetId === 'overview'
                      ? 'Góc nhìn Toàn cảnh tháp'
                      : watchedPlayer
                        ? `${effectiveSpectateTargetId === 'auto' ? 'Tự động theo dõi' : 'Đang xem'}: ${watchedPlayer.name}`
                        : 'Đang theo dõi trận đấu'}
                  </span>
                  {watchedPlayer && effectiveSpectateTargetId !== 'overview' && (
                    <span className="font-num font-bold text-[#5a4fd8] whitespace-nowrap">
                      · HP {watchedPlayer.health}/{config.maxHealth} · NL{' '}
                      {Math.round(watchedPlayer.power)} ·{' '}
                      {watchedPlayer.alive ? 'Còn sống' : 'Đã rớt'}
                    </span>
                  )}
                </div>
                <span className="text-[11px] font-bold text-[#756fa6] whitespace-nowrap">
                  Tab / ← →: Đổi góc nhìn · Esc: Menu
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Góc nhìn trước"
                  onClick={() => cycleSpectateView(-1)}
                  className="w-8 h-8 rounded-xl border-2 border-[#1d1a4a] bg-white hover:bg-[#f2f0fa] text-[#1d1a4a] flex items-center justify-center cursor-pointer shrink-0"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => setSpectateTarget('auto')}
                  className={`px-3 py-1.5 rounded-xl border-2 text-xs font-extrabold cursor-pointer whitespace-nowrap transition-colors ${effectiveSpectateTargetId === 'auto'
                    ? 'border-[#1d1a4a] bg-[#8f8df7] text-white shadow-[2px_3px_0_#1d1a4a]'
                    : 'border-[#1d1a4a]/40 bg-white text-[#1d1a4a] hover:border-[#1d1a4a]'
                    }`}
                >
                  Tự động
                </button>

                {matchState.players.map((p) => {
                  const selected = effectiveSpectateTargetId === p.id;
                  const isTurn = activePlayer?.id === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setSpectateTarget(p.id)}
                      className={`px-3 py-1.5 rounded-xl border-2 text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap transition-colors ${selected
                        ? 'border-[#1d1a4a] bg-[#ff5fa8] text-white shadow-[2px_3px_0_#1d1a4a]'
                        : !p.alive
                          ? 'border-[#d3cff0] bg-[#f5f3fc] text-[#8580b0] hover:border-[#1d1a4a]'
                          : 'border-[#1d1a4a]/40 bg-white text-[#1d1a4a] hover:border-[#1d1a4a]'
                        }`}
                    >
                      <span
                        className="w-2.5 h-2.5 rounded-full border border-[#1d1a4a] shrink-0"
                        style={{ backgroundColor: p.skinCensored ? '#ffffff' : p.color }}
                      />
                      <span>{p.name}</span>
                      {!p.alive ? (
                        <span className="text-[10px] opacity-80">(Rớt)</span>
                      ) : isTurn ? (
                        <span className="text-[10px] opacity-90">· Nồi</span>
                      ) : null}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setSpectateTarget('overview')}
                  className={`px-3 py-1.5 rounded-xl border-2 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${effectiveSpectateTargetId === 'overview'
                    ? 'border-[#1d1a4a] bg-[#1d1a4a] text-white shadow-[2px_3px_0_#8f8df7]'
                    : 'border-[#1d1a4a]/40 bg-white text-[#1d1a4a] hover:border-[#1d1a4a]'
                    }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  Toàn cảnh
                </button>

                <button
                  type="button"
                  aria-label="Góc nhìn tiếp theo"
                  onClick={() => cycleSpectateView(1)}
                  className="w-8 h-8 rounded-xl border-2 border-[#1d1a4a] bg-white hover:bg-[#f2f0fa] text-[#1d1a4a] flex items-center justify-center cursor-pointer shrink-0"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  data-stage-transition=""
                  onClick={onQuitToHome}
                  className="ml-auto px-3 py-1.5 rounded-xl border-2 border-[#1d1a4a] bg-[#fff0f6] hover:bg-[#ffe0ec] text-xs font-extrabold text-[#c81e5a] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Rời xem
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`w-full sk-panel px-5 py-3.5 transition-colors ${matchState.phase === 'turn' ? 'sk-turn-panel-active' : ''
                }`}
              style={{ '--turn-color': activePlayer.color } as React.CSSProperties}
            >
              {choicePrompt && (
                <div id="answer-choices" role="group" aria-labelledby="answer-choice-label" className="mb-3">
                  <p id="answer-choice-label" className="mb-1.5 text-sm font-extrabold text-[#1d1a4a]">Bạn muốn chọn đáp án nào?</p>
                  <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto sk-scroll">
                    {choicePrompt.options.map((label, option) => (
                      <button key={option} ref={option === 0 ? firstAnswerChoiceRef : undefined} type="button"
                        onClick={() => onChooseAnswer?.(choicePrompt.id, option)}
                        className="rounded-full border-2 border-[#1d1a4a] bg-[#edeaff] px-3 py-1 text-sm font-bold text-[#1d1a4a] hover:bg-white cursor-pointer">
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="flex flex-col sm:flex-row items-center gap-3 w-full">
                <div className="flex-1 min-w-0 flex items-center gap-2 w-full">
                  <div className="flex-1 min-w-0" data-answer-field>
                    <SakugaInput
                      ref={inputRef}
                      value={answerInput}
                      placeholder=""
                      label="Đáp án"
                      disabled={!canTypeAnswer}
                      inkedRemaining={inkedRemaining}
                      inkStyleId={localPlayer?.inkStyleId}
                      prematureLock={!isMyTurn}
                      onChange={(value) => {
                        if (!isMyTurn && config.earlyTypePenaltyEnabled && value.trim() && value !== answerInput) onEarlyTypePenalty();
                        onAnswerInputChange(value);
                      }}
                      onSubmit={onSubmitAnswer}
                      style={{ '--sk-input-width': '100%' } as React.CSSProperties}
                    />
                  </div>
                  <SakugaButton
                    ref={submitBtnRef}
                    disabled={!isMyTurn || !answerInput.trim()}
                    onClick={onSubmitAnswer}
                  >
                    Chuyền Nồi
                  </SakugaButton>
                </div>

                {config.powerUpsEnabled && (
                  <div className="shrink-0 flex items-center justify-center sm:justify-end gap-2">
                    <div className="relative inline-flex">
                      <PowerIconButton
                        label="Túm"
                        description={
                          grabBeatActive && grabBeatdown
                            ? `Đang đấm (${Math.ceil(grabBeatdown.remainingMs / 1000)}s)`
                            : grabTargeting
                              ? `Chọn một người chơi đang phát sáng đỏ để đấm ${config.grabDurationSeconds}s!`
                              : offTurnGrabActor
                                ? `Túm (${config.abilityCosts.grab}): Chọn mục tiêu để lao tới đấm đá trong ${config.grabDurationSeconds}s`
                                : `Túm (${config.abilityCosts.grab}): Cần ${config.abilityCosts.grab} năng lượng ngoài lượt`
                        }
                        disabled={grabDisabled}
                        active={dragMode === 'grab' || grabBeatActive}
                        onClick={handleGrabClick}
                        icon={grabIcon}
                      />
                      {grabBeatActive && grabBeatdown && (
                        <span className="pointer-events-none absolute -top-2 -right-2 px-1.5 py-0.5 rounded-full bg-[#1d1a4a] text-white font-num text-[10px] font-black border-2 border-white">
                          {Math.ceil(grabBeatdown.remainingMs / 1000)}s
                        </span>
                      )}
                    </div>
                    <PowerIconButton
                      label="Mực"
                      description={
                        inkTargeting
                          ? `Chọn một người chơi đang phát sáng đỏ để ném bóng mực che ô nhập (${config.inkDurationSeconds}s)!`
                          : eligibleInkActor
                            ? `Mực (${config.abilityCosts.ink}): Ném bóng mực che ô nhập mục tiêu trong ${config.inkDurationSeconds}s`
                            : `Mực (${config.abilityCosts.ink}): Cần ${config.abilityCosts.ink} điểm năng lượng`
                      }
                      disabled={inkDisabled}
                      active={inkTargeting}
                      onClick={handleInkClick}
                      icon={inkIcon}
                    />
                    <PowerIconButton
                      label="Bỏ lượt"
                      description={`Bỏ lượt (${config.abilityCosts.skip}): Chuyền nồi sang người tiếp theo`}
                      disabled={skipDisabled}
                      onClick={onSkipTurn}
                      icon={skipIcon}
                    />
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Quit / Pause Dialog */}
      {showQuitDialog && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Menu Trận Đấu"
          className={`fixed inset-0 z-30 sk-dialog-backdrop pointer-events-auto flex items-center justify-center p-4 ${quitClosing ? 'sk-backdrop-exit' : 'sk-backdrop-enter'
            }`}
          onClick={() => closeQuitDialog()}
        >
          <div
            className={`sk-panel p-6 max-w-sm w-full max-h-[90dvh] overflow-y-auto sk-scroll text-center space-y-4 ${quitClosing ? 'sk-hud-exit' : 'sk-hud-enter'
              }`}
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-display text-xl font-black italic text-[#1d1a4a]">
                {isSpectator ? 'Menu Khán Giả' : 'Menu Trận Đấu'}
              </h3>
              <p className="text-xs font-bold text-[#756fa6] mt-1">
                {roomCode ? `Phòng #${roomCode} · ` : ''}
                {isSpectator
                  ? 'Đang theo dõi trực tiếp'
                  : isHost
                    ? 'Chủ phòng · Có thể quay về phòng chờ'
                    : 'Đang leo tháp'}
              </p>
            </div>

            <div className="text-[11px] font-bold text-[#5a5588] bg-[#f7f5fe] border-2 border-[#e0dcf8] rounded-xl px-3 py-2 space-y-0.5">
              {isSpectator ? (
                <div>Tab / ← →: Chuyển góc nhìn · Esc: Đóng/Mở Menu</div>
              ) : (
                <>
                  <div>Enter: Gửi đáp án / Xác nhận mục tiêu</div>
                  <div>Tab: Đổi mục tiêu Túm & Mực · Esc: Hủy / Menu</div>
                </>
              )}
            </div>

            {isHost && !isSpectator && onToggleMutePlayer && onToggleCensorSkin && (
              <section aria-label="Quản lý người chơi" className="sk-panel-soft p-3 text-left">
                <h4 className="text-sm font-black text-[#1d1a4a]">Quản lý người chơi</h4>
                <ul className="mt-1 divide-y divide-[#ddd8f5]">
                  {matchState.players.filter((player) => player.id !== localPlayerId).map((player) => (
                    <li key={player.id} className="flex flex-wrap items-center justify-between gap-1.5 py-1.5 text-xs font-bold">
                      <span className="min-w-0 break-all">{player.name}</span>
                      <div className="flex flex-wrap gap-1">
                        <button type="button" onClick={() => onToggleMutePlayer(player.id)}
                          aria-label={`${player.muted ? 'Mở chat' : 'Tắt chat'}: ${player.name}`}
                          className="cursor-pointer rounded-lg border-2 border-[#1d1a4a] bg-white px-2 py-1 hover:bg-[#edeaff]">
                          {player.muted ? 'Mở chat' : 'Tắt chat'}
                        </button>
                        <button type="button" onClick={() => onToggleCensorSkin(player.id)}
                          aria-label={`${player.skinCensored ? 'Hiện skin' : 'Ẩn skin'}: ${player.name}`}
                          className="cursor-pointer rounded-lg border-2 border-[#1d1a4a] bg-white px-2 py-1 hover:bg-[#edeaff]">
                          {player.skinCensored ? 'Hiện skin' : 'Ẩn skin'}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <SakugaButton variant="secondary" onClick={() => closeQuitDialog()}>
                Tiếp tục (Esc)
              </SakugaButton>
              {isHost && !isSpectator && (
                <SakugaButton
                  variant="secondary"
                  stageTransition
                  onClick={() => closeQuitDialog(onQuitToLobby)}
                >
                  Phòng chờ
                </SakugaButton>
              )}
              <SakugaButton stageTransition onClick={() => closeQuitDialog(onQuitToHome)}>
                Trang chủ
              </SakugaButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
