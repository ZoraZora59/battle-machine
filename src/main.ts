import { createGameSession } from '@engine/gameLoop';
import { OnlineClient } from './net/onlineClient';
import { createAudioController } from '@render/audio';
import { createCanvasRenderer } from '@render/canvasRenderer';
import { drawAimCrosshair } from '@render/worldRenderer';
import {
  ALL_PARTS,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PRESET_BLUEPRINTS,
  PVE_STAGES,
  buildAiPvpBlueprint,
  canAffordAnyBlueprintUpgrade,
  cloneBlueprint,
  defaultStorage,
  extractRoomCode,
  formatDailyDateKey,
  getAchievementById,
  getDailyChallengeSpec,
  getPartUnlockCost,
  isPartUnlockedByContext,
  resolvePveBlueprint,
  resolvePvpBlueprint,
  type AiDifficulty,
  type AudioEventType,
  type BgmTrackId,
  type BossRushGrade,
  type DailyChallengeSpec,
  type EmblemConfig,
  type GameConfig,
  type GameSnapshot,
  type MatchEndReason,
  type OnlineSeat,
  type ProgressionReport,
  type ProgressionRewardResult,
  type PveStageId,
  type PvpArenaId,
  type PvpRuleMode,
  type RoomStatePayload,
  type SaveData,
  type ScreenRoute,
  type TeamSide,
  type UserPreferences,
  type VehicleBlueprint,
} from '@shared/index';
import { ArcadeHubView } from '@ui/arcadeHubView';
import { BattleHudView } from '@ui/battleHud';
import { CareerModal, showAchievementToast } from '@ui/careerModal';
import { EmblemEditorView } from '@ui/emblemEditor';
import { GarageView } from '@ui/garageView';
import { InputManager } from '@ui/input';
import { ModeSelectView } from '@ui/modeSelectView';
import '@ui/styles.css';
import { TitleScreenView } from '@ui/titleScreen';

const ART_PRELOAD_URLS = [
  '/assets/art/title-bg.png',
  '/assets/art/bg-ruins.png',
  '/assets/art/bg-foundry.png',
  '/assets/art/bg-fortress.png',
  '/assets/art/bg-glacier.png',
  '/assets/art/bg-orbital.png',
  '/assets/art/bg-arena.png',
  '/assets/art/bg-arena-furnace.png',
  '/assets/art/bg-arena-dock.png',
  '/assets/art/bg-arena-frost.png',
  '/assets/art/bg-arena-sky.png',
];

const ROUTE_TITLES: Record<ScreenRoute, string> = {
  title: 'Battle Machine · 钢铁战车大擂台',
  mode_select: '模式选择 | Battle Machine',
  garage: '战车车库 | Battle Machine',
  emblem: '徽章工坊 | Battle Machine',
  stage_select: 'PVE 闯关 | Battle Machine',
  arena_select: 'PVP 大擂台 | Battle Machine',
  arcade_hub: '街机挑战 | Battle Machine',
  battle: '战斗中 | Battle Machine',
  result: '结算 | Battle Machine',
};

function getUnlockedPartIdSet(save: SaveData): Set<string> {
  const ctx = {
    unlockedPartIds: save.unlockedPartIds,
    clearedStageIds: save.clearedStageIds,
    pvpWins: save.pvpRecord.wins,
    sandboxAllUnlocked: save.sandboxAllUnlocked,
    unlockedAchievementIds: save.unlockedAchievementIds,
  };
  return new Set(ALL_PARTS.filter((p) => isPartUnlockedByContext(p, ctx)).map((p) => p.id));
}

function hasGarageActionAvailable(save: SaveData): boolean {
  if (canAffordAnyBlueprintUpgrade(defaultStorage.getActiveBlueprint(), save)) {
    return true;
  }
  const ctx = {
    unlockedPartIds: save.unlockedPartIds,
    clearedStageIds: save.clearedStageIds,
    pvpWins: save.pvpRecord.wins,
    sandboxAllUnlocked: save.sandboxAllUnlocked,
    unlockedAchievementIds: save.unlockedAchievementIds,
  };
  return ALL_PARTS.some((p) => {
    if (isPartUnlockedByContext(p, ctx)) return false;
    const cost = getPartUnlockCost(p);
    return cost > 0 && save.scrap >= cost;
  });
}

function getNextStageId(current?: PveStageId): PveStageId | null {
  if (!current) return null;
  const idx = PVE_STAGES.findIndex((s) => s.id === current);
  if (idx < 0 || idx >= PVE_STAGES.length - 1) return null;
  return PVE_STAGES[idx + 1]!.id;
}

function computeBossRushGrade(durationSec: number): BossRushGrade {
  if (durationSec <= 150) return 'S+';
  if (durationSec <= 220) return 'S';
  if (durationSec <= 300) return 'A';
  if (durationSec <= 420) return 'B';
  return 'C';
}

function clearRoomQueryParam(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room');
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
}

function applyRenderPreferences(snap: GameSnapshot, prefs: UserPreferences): GameSnapshot {
  if (prefs.screenShake && !prefs.reducedFlash) return snap;
  return {
    ...snap,
    cameraShake: prefs.screenShake ? snap.cameraShake : 0,
    ...(prefs.reducedFlash
      ? {
          entities: snap.entities.map((e) => ({
            ...e,
            hitFlash: Math.min(0.25, e.hitFlash),
            muzzleFlash: Math.min(0.35, e.muzzleFlash),
          })),
        }
      : {}),
  };
}

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const renderer = createCanvasRenderer();
  const audio = createAudioController();
  const session = createGameSession();

  let save = defaultStorage.load();
  audio.setMuted(save.muted);
  audio.setVolumes(save.bgmVolume, save.sfxVolume);
  root.dataset.reducedFlash = String(save.preferences.reducedFlash);
  const syncRendererPrefs = (prefs: UserPreferences) => {
    (renderer as { setPreferences?: (p: Partial<UserPreferences>) => void }).setPreferences?.(prefs);
  };
  syncRendererPrefs(save.preferences);

  void renderer.preloadAssets(ART_PRELOAD_URLS).catch(() => {
    // Renderer draws procedural industrial fallbacks if art fails to load.
  });

  // Global toast stack container (top-right, pointer-events: none)
  const toastContainer = document.createElement('div');
  toastContainer.className = 'bm-toast-stack';
  toastContainer.setAttribute('aria-live', 'polite');

  // Persistent battle canvas stage (shown only during 'battle' / 'result').
  const battleStage = document.createElement('div');
  battleStage.className = 'screen-layer battle-stage';
  battleStage.hidden = true;

  const battleCanvas = document.createElement('canvas');
  battleCanvas.className = 'battle-canvas';
  battleCanvas.width = LOGICAL_WIDTH;
  battleCanvas.height = LOGICAL_HEIGHT;
  battleCanvas.setAttribute('aria-label', 'Battle Machine 战斗画布');
  battleStage.appendChild(battleCanvas);
  const battleCtx = battleCanvas.getContext('2d');
  renderer.init(battleCanvas);

  let currentRoute: ScreenRoute = 'title';
  let garageReturnRoute: ScreenRoute = 'title';
  let emblemReturnRoute: ScreenRoute = 'garage';
  let pendingEmblemTarget: VehicleBlueprint | null = null;
  let testRangeDraftBackup: VehicleBlueprint | null = null;
  let lastBgmTrack: BgmTrackId | null = null;
  let activeConfig: GameConfig | null = null;
  let activeDailySpec: DailyChallengeSpec | null = null;
  let isLocal2P = false;
  let isOnlineMatch = false;
  let rematchRequested = false;
  let onlineSeat: OnlineSeat | null = null;
  let onlineMenuOpen = false;
  let onlinePingMs: number | null = null;
  let lastRoom: RoomStatePayload | null = null;
  let resultRecorded = false;
  let bossBgmActivated = false;
  let uiEventSeq = 1;

  const playSfx = (type: AudioEventType) => {
    audio.play({ id: uiEventSeq++, type });
  };
  const playUiSfx = (type: 'ui_click' | 'ui_equip' | 'ui_unlock') => playSfx(type);

  const setBgm = (track: BgmTrackId) => {
    if (lastBgmTrack === track) return;
    lastBgmTrack = track;
    audio.playBgm(track);
  };

  const announceProgression = (res: ProgressionRewardResult) => {
    if (res.leveledUp) {
      playSfx('level_up');
      showAchievementToast(toastContainer, {
        icon: 'crown',
        title: `军衔晋升 Lv.${res.newLevel}!`,
        variant: 'gold',
      });
    }
    for (const achId of res.newlyUnlockedAchievementIds) {
      const def = getAchievementById(achId);
      if (!def) continue;
      playSfx('achievement_unlock');
      showAchievementToast(toastContainer, {
        icon: def.icon,
        title: `战勋 · ${def.title}`,
        rewardScrap: def.rewardScrap,
        variant: 'gold',
      });
    }
    if (res.completedContractIds.length > 0) {
      showAchievementToast(toastContainer, {
        icon: 'crosshair',
        title: `悬赏完成 ×${res.completedContractIds.length}`,
        variant: 'cyan',
      });
    }
  };

  const toggleMute = () => {
    const nextMuted = audio.toggleMute();
    save = defaultStorage.setMuted(nextMuted);
    titleView.updateState({ muted: nextMuted });
    garageView?.updateMute(nextMuted);
    emblemView?.updateMute(nextMuted);
    stageSelectView?.updateMute(nextMuted);
    arenaSelectView?.updateMute(nextMuted);
    arcadeHubView?.updateMute(nextMuted);
    battleHud.setMuted(nextMuted);
  };

  const updateVolumes = (bgmVolume: number, sfxVolume: number) => {
    audio.setVolumes(bgmVolume, sfxVolume);
    save = defaultStorage.setVolumes(bgmVolume, sfxVolume);
    titleView.updateState({ bgmVolume: save.bgmVolume, sfxVolume: save.sfxVolume });
    battleHud.setVolumes(save.bgmVolume, save.sfxVolume);
  };

  const updatePreferences = (partial: Partial<UserPreferences>) => {
    save = defaultStorage.setPreferences(partial);
    root.dataset.reducedFlash = String(save.preferences.reducedFlash);
    syncRendererPrefs(save.preferences);
    battleHud.setShowDpsMeter(save.preferences.showDpsMeter);
    titleView.updateState({ preferences: save.preferences });
    playUiSfx('ui_click');
  };

  const syncSandbox = (enabled: boolean): SaveData => {
    save = defaultStorage.setSandboxAllUnlocked(enabled);
    titleView.updateState({ sandboxAllUnlocked: enabled });
    return save;
  };

  const syncTitleProgress = () => {
    const today = formatDailyDateKey();
    titleView.updateState({
      scrap: save.scrap,
      muted: audio.isMuted(),
      sandboxAllUnlocked: save.sandboxAllUnlocked,
      bgmVolume: save.bgmVolume,
      sfxVolume: save.sfxVolume,
      clearedStageCount: save.clearedStageIds.length,
      pvpRecord: save.pvpRecord,
      pilotXp: save.pilotXp,
      tutorialCompleted: save.tutorialCompleted,
      dailyCompletedToday: save.dailyCompletedDates.includes(today),
      pendingRewardCount: defaultStorage.getPendingRewardCount(),
      hasGarageAction: hasGarageActionAvailable(save),
      preferences: save.preferences,
      leftBlueprint: resolvePveBlueprint(defaultStorage.getActiveBlueprint(), save.partUpgrades),
      rightBlueprint: defaultStorage.getP2Blueprint(),
    });
  };

  const careerModal = new CareerModal(save, {
    onClaimContract: (id) => {
      const res = defaultStorage.claimContract(id);
      if (!res.ok) return;
      save = res.save;
      playUiSfx('ui_unlock');
      showAchievementToast(toastContainer, {
        icon: 'crosshair',
        title: '悬赏奖励已领取',
        rewardScrap: res.rewardScrap,
        variant: 'amber',
      });
      if (res.leveledUp) {
        playSfx('level_up');
        showAchievementToast(toastContainer, {
          icon: 'crown',
          title: `军衔晋升 Lv.${save.pilotLevel}!`,
          variant: 'gold',
        });
      }
      careerModal.updateSave(save);
      syncTitleProgress();
    },
    onClaimAchievement: (id) => {
      const def = getAchievementById(id);
      const res = defaultStorage.claimAchievement(id);
      if (!res.ok) return;
      save = res.save;
      playUiSfx('ui_unlock');
      showAchievementToast(toastContainer, {
        icon: def?.icon ?? 'star',
        title: def ? `战勋 · ${def.title}` : '战勋已领取',
        rewardScrap: res.rewardScrap,
        variant: 'gold',
      });
      if (res.leveledUp) {
        playSfx('level_up');
        showAchievementToast(toastContainer, {
          icon: 'crown',
          title: `军衔晋升 Lv.${save.pilotLevel}!`,
          variant: 'gold',
        });
      }
      careerModal.updateSave(save);
      syncTitleProgress();
    },
    onUiClick: () => playUiSfx('ui_click'),
  });

  const onlineClient = new OnlineClient({
    onConnectionChange: (status) => {
      if (status === 'connecting') {
        arenaSelectView?.setOnlineState({ connecting: true, statusText: '连接中...', isError: false });
      } else if (status === 'connected') {
        arenaSelectView?.setOnlineState({ connecting: false, statusText: '', isError: false });
      } else {
        arenaSelectView?.setOnlineState({ connecting: false });
      }
    },
    onError: (code, message) => {
      if (
        code === 'ROOM_NOT_FOUND' ||
        code === 'ROOM_FULL' ||
        code === 'INVALID_CODE' ||
        code === 'CONNECT_FAILED'
      ) {
        clearRoomQueryParam();
      }
      arenaSelectView?.setOnlineState({ connecting: false, statusText: message, isError: true });
    },
    onRoomClosed: (_reason, message) => {
      clearRoomQueryParam();
      lastRoom = null;
      rematchRequested = false;
      if (currentRoute === 'result') {
        battleHud.updateOnlineRematchState(null, onlineSeat);
        return;
      }
      if (isOnlineMatch) {
        battleHud.closePause();
        battleHud.closeResult();
        isOnlineMatch = false;
        onlineMenuOpen = false;
        navigate('arena_select');
        arenaSelectView?.enterOnlineMode();
      }
      arenaSelectView?.setOnlineState({
        room: null,
        seat: null,
        connecting: false,
        statusText: message || '房间已关闭',
        isError: true,
      });
    },
    onPingUpdate: (ms) => {
      onlinePingMs = ms;
    },
    onRoomState: (room, seat) => {
      lastRoom = room;
      onlineSeat = seat;
      if (room) {
        const url = new URL(window.location.href);
        if (url.searchParams.get('room') !== room.code) {
          url.searchParams.set('room', room.code);
          window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        }
      } else {
        clearRoomQueryParam();
      }

      arenaSelectView?.setOnlineState({
        room,
        seat,
        connecting: false,
        statusText: '',
        isError: false,
      });

      if (currentRoute === 'result') {
        const bothAgreedToLobby =
          Boolean(room) &&
          room!.status === 'lobby' &&
          rematchRequested &&
          (room!.rematchReadySeats?.length ?? 0) === 0;
        if (bothAgreedToLobby) {
          rematchRequested = false;
          isOnlineMatch = false;
          onlineMenuOpen = false;
          battleHud.closeResult();
          battleHud.closePause();
          navigate('arena_select');
          arenaSelectView?.setOnlineState({
            room,
            seat,
            connecting: false,
            statusText: '',
            isError: false,
          });
        } else {
          battleHud.updateOnlineRematchState(room, seat);
        }
        return;
      }

      if (room && room.status === 'lobby' && isOnlineMatch && currentRoute === 'battle') {
        battleHud.closePause();
        battleHud.closeResult();
        isOnlineMatch = false;
        onlineMenuOpen = false;
        rematchRequested = false;
        navigate('arena_select');
        arenaSelectView?.setOnlineState({
          room,
          seat,
          connecting: false,
          statusText: '',
          isError: false,
        });
        return;
      }

      if (!room && isOnlineMatch) {
        battleHud.closePause();
        battleHud.closeResult();
        isOnlineMatch = false;
        onlineMenuOpen = false;
        rematchRequested = false;
        navigate('arena_select');
        arenaSelectView?.enterOnlineMode();
        arenaSelectView?.setOnlineState({
          room: null,
          seat: null,
          connecting: false,
          statusText: '连接已断开',
          isError: true,
        });
      }
    },
    onMatchStart: (_match, seat) => {
      onlineSeat = seat;
      isOnlineMatch = true;
      isLocal2P = false;
      onlineMenuOpen = false;
      rematchRequested = false;
      resultRecorded = false;
      bossBgmActivated = false;
      battleHud.closePause();
      battleHud.closeResult();
      battleHud.reset();
      renderer.clearVfx();
      if (battleCtx) {
        battleCtx.clearRect(0, 0, battleCanvas.width, battleCanvas.height);
      }
      input.setBattleMode('pvp');
      navigate('battle');
      setBgm('pvp');
    },
    onFrameEvents: (vfx, audioEvts) => {
      if (vfx.length > 0) renderer.pushVfxEvents(vfx);
      if (audioEvts.length > 0) audio.playBatch(audioEvts);
    },
    onMatchEnd: (snap, winner, endReason) => {
      if (!isOnlineMatch) return;
      handleOnlineMatchFinished(snap, winner, endReason);
    },
  });

  const input = new InputManager({
    onFirstGesture: async () => {
      await audio.unlock();
      if (lastBgmTrack) {
        audio.playBgm(lastBgmTrack);
      }
      return true;
    },
    onNeutralize: () => {
      if (isOnlineMatch && currentRoute === 'battle') {
        onlineClient.pushNeutralInput?.();
      }
    },
    onTogglePause: () => {
      if (currentRoute !== 'battle') return;
      if (isOnlineMatch) {
        onlineMenuOpen = !onlineMenuOpen;
        if (onlineMenuOpen) {
          input.reset();
          onlineClient.pushNeutralInput?.();
          battleHud.openPause(true);
        } else {
          battleHud.closePause();
        }
        return;
      }
      if (session.isFinished()) return;
      const nowPaused = session.togglePause();
      if (nowPaused) {
        input.reset();
        battleHud.openPause(false);
      } else {
        battleHud.closePause();
      }
    },
    onQuickRestart: () => {
      if (isOnlineMatch) return;
      if (currentRoute !== 'battle' && currentRoute !== 'result') return;
      if (activeConfig) {
        battleHud.closePause();
        battleHud.closeResult();
        startBattle(activeConfig);
      }
    },
    onToggleMute: () => {
      toggleMute();
    },
  });
  input.attach(battleCanvas);

  let garageView: GarageView | null = null;
  let emblemView: EmblemEditorView | null = null;
  let stageSelectView: ModeSelectView | null = null;
  let arenaSelectView: ModeSelectView | null = null;
  let arcadeHubView: ArcadeHubView | null = null;

  const leaveOnlineRoomAndReturn = (targetRoute: ScreenRoute) => {
    battleHud.closePause();
    battleHud.closeResult();
    isOnlineMatch = false;
    onlineMenuOpen = false;
    rematchRequested = false;
    onlineClient.cancelConnect?.();
    onlineClient.leaveRoom();
    clearRoomQueryParam();
    navigate(targetRoute);
  };

  const getActiveBlueprintWithEmblem = (): VehicleBlueprint => {
    const bp = defaultStorage.getActiveBlueprint() ?? PRESET_BLUEPRINTS[0]!;
    const em = defaultStorage.getActiveEmblem();
    const copy = cloneBlueprint(bp);
    if (em) {
      copy.emblem = { ...em, pixelGrid: [...em.pixelGrid] };
    }
    return copy;
  };

  const battleHud = new BattleHudView(
    renderer,
    save.muted,
    { bgmVolume: save.bgmVolume, sfxVolume: save.sfxVolume },
    {
      onResume: () => {
        if (isOnlineMatch) {
          onlineMenuOpen = false;
        } else {
          session.resume();
        }
        input.reset();
      },
      onRestart: () => {
        if (isOnlineMatch) return;
        if (activeConfig) startBattle(activeConfig);
      },
      onRematch: () => {
        rematchRequested = true;
        onlineClient.rematch();
      },
      onLeaveRoom: () => {
        leaveOnlineRoomAndReturn('arena_select');
        arenaSelectView?.enterOnlineMode();
      },
      onNextStage: () => {
        const next = getNextStageId(activeConfig?.pveStageId);
        if (next && activeConfig) {
          startBattle({
            ...activeConfig,
            pveStageId: next,
          });
        } else {
          navigate('stage_select');
        }
      },
      onGoGarage: () => {
        battleHud.closePause();
        battleHud.closeResult();
        session.reset();
        const mode = activeConfig?.mode;
        if (mode === 'test_range') {
          navigate('garage');
          return;
        }
        garageReturnRoute =
          mode === 'pvp'
            ? 'arena_select'
            : mode === 'endless' || mode === 'boss_rush'
              ? 'arcade_hub'
              : 'stage_select';
        navigate('garage');
      },
      onGoMenu: () => {
        battleHud.closePause();
        battleHud.closeResult();
        testRangeDraftBackup = null;
        if (isOnlineMatch) {
          leaveOnlineRoomAndReturn('title');
          return;
        }
        session.reset();
        navigate('title');
      },
      onTogglePause: () => {
        if (currentRoute !== 'battle') return;
        if (isOnlineMatch) {
          onlineMenuOpen = !onlineMenuOpen;
          if (onlineMenuOpen) {
            input.reset();
            onlineClient.pushNeutralInput?.();
            battleHud.openPause(true);
          } else {
            battleHud.closePause();
          }
          return;
        }
        if (session.isFinished()) return;
        const nowPaused = session.togglePause();
        if (nowPaused) {
          input.reset();
          battleHud.openPause(false);
        } else {
          battleHud.closePause();
        }
      },
      onToggleMute: () => toggleMute(),
      onChangeVolumes: (bgm, sfx) => updateVolumes(bgm, sfx),
      onSelectChip: (chipId) => {
        if (session.selectChip?.(chipId)) {
          playSfx('chip_pick');
          battleHud.closeChipDraft();
        }
      },
      onRerollChipDraft: () => {
        if (session.rerollChipDraft?.()) {
          playUiSfx('ui_click');
        }
      },
      onSkipTutorial: () => {
        playUiSfx('ui_click');
        battleHud.closePause();
        battleHud.closeResult();
        save = defaultStorage.completeTutorial();
        session.reset();
        navigate('title');
      },
      onTestRangeAction: (action) => {
        playUiSfx('ui_click');
        session.triggerTestRangeAction?.(action);
      },
    },
  );
  battleHud.setShowDpsMeter(save.preferences.showDpsMeter);

  const startTutorial = () => {
    playUiSfx('ui_click');
    activeDailySpec = null;
    startBattle({
      mode: 'tutorial',
      playerBlueprint: resolvePveBlueprint(getActiveBlueprintWithEmblem(), save.partUpgrades),
      sandboxMode: save.sandboxAllUnlocked,
      skipCountdown: true,
    });
  };

  const todayInitial = formatDailyDateKey();
  const titleView = new TitleScreenView(
    renderer,
    {
      scrap: save.scrap,
      muted: save.muted,
      sandboxAllUnlocked: save.sandboxAllUnlocked,
      bgmVolume: save.bgmVolume,
      sfxVolume: save.sfxVolume,
      clearedStageCount: save.clearedStageIds.length,
      pvpRecord: save.pvpRecord,
      pilotXp: save.pilotXp,
      tutorialCompleted: save.tutorialCompleted,
      dailyCompletedToday: save.dailyCompletedDates.includes(todayInitial),
      pendingRewardCount: defaultStorage.getPendingRewardCount(),
      hasGarageAction: hasGarageActionAvailable(save),
      preferences: save.preferences,
      leftBlueprint: resolvePveBlueprint(
        defaultStorage.getActiveBlueprint() ?? PRESET_BLUEPRINTS[0]!,
        save.partUpgrades,
      ),
      rightBlueprint: defaultStorage.getP2Blueprint() ?? PRESET_BLUEPRINTS[1]!,
    },
    {
      onNavigatePve: () => {
        playUiSfx('ui_click');
        navigate('stage_select');
      },
      onNavigateArcade: () => {
        playUiSfx('ui_click');
        navigate('arcade_hub');
      },
      onNavigatePvp: () => {
        playUiSfx('ui_click');
        navigate('arena_select');
      },
      onNavigateGarage: () => {
        playUiSfx('ui_click');
        garageReturnRoute = 'title';
        navigate('garage');
      },
      onNavigateEmblem: () => {
        playUiSfx('ui_click');
        pendingEmblemTarget = null;
        emblemReturnRoute = 'title';
        navigate('emblem');
      },
      onOpenCareer: () => {
        playUiSfx('ui_click');
        save = defaultStorage.load();
        careerModal.open(save);
      },
      onStartTutorial: () => startTutorial(),
      onToggleMute: () => toggleMute(),
      onToggleSandbox: (enabled) => {
        syncSandbox(enabled);
        playUiSfx('ui_click');
      },
      onChangeVolumes: (bgm, sfx) => updateVolumes(bgm, sfx),
      onChangePreferences: (partial) => updatePreferences(partial),
      onResetSave: () => {
        save = defaultStorage.reset();
        audio.setMuted(save.muted);
        audio.setVolumes(save.bgmVolume, save.sfxVolume);
        root.dataset.reducedFlash = String(save.preferences.reducedFlash);
        syncRendererPrefs(save.preferences);
        battleHud.setShowDpsMeter(save.preferences.showDpsMeter);
        syncTitleProgress();
        showAchievementToast(toastContainer, {
          icon: 'gear',
          title: '存档已重置',
          variant: 'cyan',
        });
        playUiSfx('ui_click');
      },
    },
  );

  const ensureGarage = (): GarageView => {
    if (!garageView) {
      garageView = new GarageView(renderer, save, {
        onBack: () => {
          testRangeDraftBackup = null;
          navigate(garageReturnRoute);
        },
        onOpenEmblem: (bp) => {
          pendingEmblemTarget = cloneBlueprint(bp);
          emblemReturnRoute = 'garage';
          navigate('emblem');
        },
        onTestRange: (draft, effective) => {
          testRangeDraftBackup = cloneBlueprint(draft);
          activeDailySpec = null;
          startBattle({
            mode: 'test_range',
            playerBlueprint: cloneBlueprint(effective),
            sandboxMode: save.sandboxAllUnlocked,
            skipCountdown: true,
          });
        },
        onDeploy: () => {
          testRangeDraftBackup = null;
          navigate(
            garageReturnRoute === 'arena_select'
              ? 'arena_select'
              : garageReturnRoute === 'arcade_hub'
                ? 'arcade_hub'
                : 'stage_select',
          );
        },
        onSaveBlueprint: (bp) => {
          save = defaultStorage.saveBlueprint(bp);
          syncTitleProgress();
          return save;
        },
        onDuplicateBlueprint: (id) => {
          const bp = defaultStorage.duplicateBlueprint(id);
          save = defaultStorage.load();
          return { bp, save };
        },
        onDeleteBlueprint: (id) => {
          const res = defaultStorage.deleteBlueprint(id);
          save = res.save;
          syncTitleProgress();
          return save;
        },
        onSelectBlueprint: (id) => {
          save = defaultStorage.setActiveBlueprint(id);
          syncTitleProgress();
          return save;
        },
        onUnlockPart: (partId) => {
          const res = defaultStorage.unlockPart(partId);
          save = res.save;
          syncTitleProgress();
          return { ok: res.ok, save };
        },
        onUpgradePart: (partId) => {
          const res = defaultStorage.upgradePart(partId);
          save = res.save;
          syncTitleProgress();
          return { ok: res.ok, newLevel: res.level, save };
        },
        onSetPartLevelSandbox: (partId, level) => {
          save = defaultStorage.setPartLevelSandbox(partId, level);
          syncTitleProgress();
          return save;
        },
        onUpdatePvpUpgrades: (blueprintId, upgrades) => {
          const res = defaultStorage.updateBlueprintPvpUpgrades(blueprintId, upgrades);
          save = res.save;
          const updated =
            save.blueprints.find((b) => b.id === res.blueprintId) ??
            defaultStorage.getActiveBlueprint();
          syncTitleProgress();
          return { bp: updated, save };
        },
        onToggleSandbox: (enabled) => syncSandbox(enabled),
        onToggleMute: () => toggleMute(),
        onPlaySfx: (type) => playSfx(type),
        onUiClick: () => playUiSfx('ui_click'),
        onUiEquip: () => playUiSfx('ui_equip'),
        onUiUnlock: () => playUiSfx('ui_unlock'),
      });
    } else if (testRangeDraftBackup) {
      const backup = testRangeDraftBackup;
      testRangeDraftBackup = null;
      garageView.updateSave(save, audio.isMuted(), false);
      garageView.restoreDraft(backup);
    } else {
      garageView.updateSave(save, audio.isMuted(), true);
    }
    garageView.setMode(garageReturnRoute === 'arena_select' ? 'pvp' : 'pve');
    garageView.setDeployLabel(
      garageReturnRoute === 'arena_select'
        ? '返回擂台'
        : garageReturnRoute === 'arcade_hub'
          ? '返回街机'
          : '出战',
    );
    return garageView;
  };

  const ensureEmblem = (): EmblemEditorView => {
    const vehicle = pendingEmblemTarget
      ? cloneBlueprint(pendingEmblemTarget)
      : getActiveBlueprintWithEmblem();
    if (!emblemView) {
      emblemView = new EmblemEditorView(renderer, save, vehicle, audio.isMuted(), {
        onBack: () => {
          pendingEmblemTarget = null;
          navigate(emblemReturnRoute);
        },
        onSaveEmblem: (em: EmblemConfig) => {
          save = defaultStorage.saveEmblem(em);
          return save;
        },
        onDeleteEmblem: (id: string) => {
          const res = defaultStorage.deleteEmblem(id);
          save = res.save;
          return save;
        },
        onEquipToVehicle: (em: EmblemConfig) => {
          save = defaultStorage.saveEmblem(em);
          const target = pendingEmblemTarget
            ? cloneBlueprint(pendingEmblemTarget)
            : cloneBlueprint(defaultStorage.getActiveBlueprint());
          target.emblem = { ...em, pixelGrid: [...em.pixelGrid] };
          save = defaultStorage.saveBlueprint(target);
          pendingEmblemTarget = cloneBlueprint(defaultStorage.getActiveBlueprint());
          syncTitleProgress();
          return save;
        },
        onToggleMute: () => toggleMute(),
        onUiClick: () => playUiSfx('ui_click'),
        onUiEquip: () => playUiSfx('ui_equip'),
      });
    } else {
      emblemView.updateTargetVehicle(vehicle, save, true);
      emblemView.updateMute(audio.isMuted());
    }
    return emblemView;
  };

  const ensureArcadeHub = (): ArcadeHubView => {
    if (!arcadeHubView) {
      arcadeHubView = new ArcadeHubView(renderer, save, audio.isMuted(), {
        onBack: () => navigate('title'),
        onOpenGarage: () => {
          garageReturnRoute = 'arcade_hub';
          navigate('garage');
        },
        onToggleMute: () => toggleMute(),
        onSelectBlueprint: (id) => {
          save = defaultStorage.setActiveBlueprint(id);
          syncTitleProgress();
          return save;
        },
        onSelectEmblem: (id) => {
          save = defaultStorage.setActiveEmblem(id);
          return save;
        },
        onStartEndless: (bp) => {
          activeDailySpec = null;
          startBattle({
            mode: 'endless',
            playerBlueprint: bp,
            sandboxMode: save.sandboxAllUnlocked,
            enableChipDraft: true,
          });
        },
        onStartBossRush: (bp) => {
          activeDailySpec = null;
          startBattle({
            mode: 'boss_rush',
            playerBlueprint: bp,
            sandboxMode: save.sandboxAllUnlocked,
            enableChipDraft: true,
          });
        },
        onStartDaily: (bp, spec) => {
          activeDailySpec = spec;
          startBattle({
            mode: 'endless',
            pveStageId: spec.arenaTheme,
            playerBlueprint: bp,
            sandboxMode: save.sandboxAllUnlocked,
            enableChipDraft: true,
            seed: spec.seed,
            dailyMutators: spec.mutators,
            dailyDateKey: spec.dateKey,
          });
        },
        onUiClick: () => playUiSfx('ui_click'),
      });
    } else {
      arcadeHubView.updateSave(save, audio.isMuted());
    }
    return arcadeHubView;
  };

  const createSelectCallbacks = (backRoute: ScreenRoute, sourceRoute: ScreenRoute) => ({
    onBack: () => navigate(backRoute),
    onOpenGarage: () => {
      garageReturnRoute = sourceRoute;
      navigate('garage');
    },
    onOpenEmblem: () => {
      pendingEmblemTarget = null;
      emblemReturnRoute = sourceRoute;
      navigate('emblem');
    },
    onToggleMute: () => toggleMute(),
    onSelectBlueprint: (id: string) => {
      save = defaultStorage.setActiveBlueprint(id);
      syncTitleProgress();
      return save;
    },
    onSelectP2Blueprint: (id: string) => {
      save = defaultStorage.setP2Blueprint(id);
      syncTitleProgress();
      return save;
    },
    onSelectEmblem: (id: string) => {
      save = defaultStorage.setActiveEmblem(id);
      return save;
    },
    onSelectAiDifficulty: (diff: AiDifficulty) => {
      save = defaultStorage.setAiDifficulty(diff);
      return save;
    },
    onStartPve: (stageId: PveStageId, bp: VehicleBlueprint, pveDifficulty: AiDifficulty) => {
      activeDailySpec = null;
      startBattle({
        mode: 'pve',
        pveStageId: stageId,
        pveDifficulty,
        playerBlueprint: resolvePveBlueprint(bp, save.partUpgrades),
        sandboxMode: save.sandboxAllUnlocked,
        enableChipDraft: true,
      });
    },
    onStartPvp: (opts: {
      arenaId: PvpArenaId;
      opponentType: 'ai' | 'local2p';
      aiDifficulty: AiDifficulty;
      bestOf: 1 | 3;
      ruleMode: PvpRuleMode;
      p1Blueprint: VehicleBlueprint;
      p2Blueprint: VehicleBlueprint;
    }) => {
      activeDailySpec = null;
      const p1Bp = resolvePvpBlueprint(opts.p1Blueprint);
      const p2Bp =
        opts.opponentType === 'ai'
          ? buildAiPvpBlueprint(opts.p2Blueprint, opts.aiDifficulty)
          : resolvePvpBlueprint(opts.p2Blueprint);
      startBattle({
        mode: 'pvp',
        pvpArenaId: opts.arenaId,
        pvpOpponentType: opts.opponentType,
        aiDifficulty: opts.aiDifficulty,
        pvpBestOf: opts.bestOf,
        pvpRuleMode: opts.ruleMode,
        playerBlueprint: p1Bp,
        opponentBlueprint: p2Bp,
        sandboxMode: save.sandboxAllUnlocked,
      });
    },
    onOnlineCreateRoom: (arenaId: PvpArenaId, bp: VehicleBlueprint, ruleMode: PvpRuleMode, bestOf: 1 | 3) => {
      void onlineClient.createRoom(arenaId, bp, ruleMode, bestOf).catch(() => {});
    },
    onOnlineJoinRoom: (code: string, bp: VehicleBlueprint) => {
      void onlineClient.joinRoom(code, bp).catch(() => {});
    },
    onOnlineLeaveRoom: () => {
      onlineClient.cancelConnect?.();
      onlineClient.leaveRoom();
      clearRoomQueryParam();
    },
    onOnlineSetArena: (arenaId: PvpArenaId) => {
      onlineClient.setArena(arenaId);
    },
    onOnlineSetRuleMode: (ruleMode: PvpRuleMode) => {
      onlineClient.setRuleMode(ruleMode);
    },
    onOnlineSetBestOf: (bestOf: 1 | 3) => {
      onlineClient.setBestOf(bestOf);
    },
    onOnlineSetReady: (ready: boolean) => {
      onlineClient.setReady(ready);
    },
    onOnlineUpdateBlueprint: (bp: VehicleBlueprint) => {
      onlineClient.updateBlueprint(bp);
    },
    onUiClick: () => playUiSfx('ui_click'),
  });

  const ensureStageSelect = (): ModeSelectView => {
    if (!stageSelectView) {
      stageSelectView = new ModeSelectView(
        'pve',
        renderer,
        save,
        audio.isMuted(),
        createSelectCallbacks('title', 'stage_select'),
      );
    } else {
      stageSelectView.updateSave(save, audio.isMuted());
    }
    return stageSelectView;
  };

  const ensureArenaSelect = (): ModeSelectView => {
    if (!arenaSelectView) {
      arenaSelectView = new ModeSelectView(
        'pvp',
        renderer,
        save,
        audio.isMuted(),
        createSelectCallbacks('title', 'arena_select'),
      );
    } else {
      arenaSelectView.updateSave(save, audio.isMuted());
    }
    return arenaSelectView;
  };

  const hideAllScreens = () => {
    battleStage.hidden = true;
    battleHud.element.remove();
    titleView.element.remove();
    garageView?.element.remove();
    emblemView?.element.remove();
    stageSelectView?.element.remove();
    arenaSelectView?.element.remove();
    arcadeHubView?.element.remove();
  };

  const resizeBattleCanvas = () => {
    const stageRect = battleStage.getBoundingClientRect();
    const availW = Math.max(320, stageRect.width || window.innerWidth);
    const availH = Math.max(180, stageRect.height || window.innerHeight);
    const targetAspect = LOGICAL_WIDTH / LOGICAL_HEIGHT;
    let fitW = availW;
    let fitH = availW / targetAspect;
    if (fitH > availH) {
      fitH = availH;
      fitW = availH * targetAspect;
    }
    const left = (availW - fitW) / 2;
    const top = (availH - fitH) / 2;
    battleCanvas.style.width = `${Math.round(fitW)}px`;
    battleCanvas.style.height = `${Math.round(fitH)}px`;
    renderer.resize(Math.round(fitW), Math.round(fitH));
    battleHud.fitToCanvas({ left, top, width: fitW, height: fitH });
  };

  if (typeof ResizeObserver !== 'undefined') {
    const stageObserver = new ResizeObserver(() => {
      if (currentRoute === 'battle' || currentRoute === 'result') {
        resizeBattleCanvas();
      }
    });
    stageObserver.observe(battleStage);
  }

  const navigate = (route: ScreenRoute) => {
    currentRoute = route;
    document.title = ROUTE_TITLES[route];
    save = defaultStorage.load();
    hideAllScreens();

    const activeBattle = route === 'battle' || route === 'result';
    input.setMode({
      battleActive: route === 'battle',
      resultActive: route === 'result' && !isOnlineMatch,
      local2P: activeBattle && isLocal2P && !isOnlineMatch,
      isPvp: activeBattle ? (activeConfig?.mode === 'pvp' || isOnlineMatch) : true,
    });
    input.reset();

    switch (route) {
      case 'title':
      case 'mode_select':
        syncTitleProgress();
        root.appendChild(titleView.element);
        setBgm('title');
        break;
      case 'garage':
        root.appendChild(ensureGarage().element);
        setBgm('garage');
        break;
      case 'emblem':
        root.appendChild(ensureEmblem().element);
        setBgm('garage');
        break;
      case 'stage_select':
        root.appendChild(ensureStageSelect().element);
        setBgm('garage');
        break;
      case 'arena_select':
        root.appendChild(ensureArenaSelect().element);
        setBgm('garage');
        break;
      case 'arcade_hub':
        root.appendChild(ensureArcadeHub().element);
        setBgm('garage');
        break;
      case 'battle':
      case 'result':
        battleStage.hidden = false;
        root.appendChild(battleHud.element);
        battleHud.setMuted(audio.isMuted());
        battleHud.setVolumes(save.bgmVolume, save.sfxVolume);
        battleHud.setShowDpsMeter(save.preferences.showDpsMeter);
        resizeBattleCanvas();
        break;
    }
  };

  const resolveBgmForConfig = (config: GameConfig): BgmTrackId => {
    switch (config.mode) {
      case 'pvp':
        return 'pvp';
      case 'endless':
        return config.dailyDateKey ? (config.pveStageId ?? 'endless') : 'endless';
      case 'boss_rush':
        return 'boss';
      case 'tutorial':
      case 'test_range':
        return 'tutorial';
      case 'pve':
      default:
        return config.pveStageId ?? 'ruins';
    }
  };

  const startBattle = (config: GameConfig) => {
    activeConfig = {
      ...config,
      playerBlueprint: cloneBlueprint(config.playerBlueprint),
      opponentBlueprint: config.opponentBlueprint ? cloneBlueprint(config.opponentBlueprint) : undefined,
    };
    isOnlineMatch = false;
    onlineMenuOpen = false;
    rematchRequested = false;
    isLocal2P = config.mode === 'pvp' && config.pvpOpponentType === 'local2p';
    resultRecorded = false;
    bossBgmActivated = false;

    battleHud.reset();
    renderer.clearVfx();
    const initialSnap = session.start(activeConfig);
    input.setBattleMode(activeConfig.mode);
    resizeBattleCanvas();

    navigate('battle');
    battleHud.update(initialSnap, isLocal2P);
    setBgm(resolveBgmForConfig(activeConfig));
  };

  const buildProgressionReport = (
    snapshot: GameSnapshot,
    won: boolean,
    scrapEarned: number,
    dailyDateKey?: string,
    bossRushGrade?: BossRushGrade,
  ): ProgressionReport => ({
    mode: snapshot.mode,
    won,
    stageId: snapshot.stageId,
    arenaId: snapshot.arenaId,
    durationSec: snapshot.stats.durationSec,
    damageDealt: snapshot.stats.damageDealt,
    enemiesDestroyed: snapshot.stats.enemiesDestroyed,
    bossDefeated: snapshot.stats.bossDefeated,
    cratesBroken: snapshot.stats.cratesBroken,
    usedSecretDoor: snapshot.stats.usedSecretDoor,
    maxCombo: snapshot.stats.maxCombo,
    perfectParries: snapshot.stats.perfectParries,
    flippedOpponents: snapshot.stats.flippedOpponents,
    overdrivesUsed: snapshot.stats.overdrivesUsed,
    elitesKilled: snapshot.stats.elitesKilled,
    chipsPicked: snapshot.stats.chipsPicked,
    waveReached: snapshot.stats.waveReached ?? snapshot.waveNumber,
    score: snapshot.stats.score,
    grade: bossRushGrade,
    dailyDateKey,
    scrapEarned,
  });

  const handleOnlineMatchFinished = (
    snapshot: GameSnapshot,
    winner: TeamSide | 'draw',
    endReason: MatchEndReason,
  ) => {
    if (resultRecorded) return;
    resultRecorded = true;
    onlineMenuOpen = false;
    battleHud.closePause();
    currentRoute = 'result';
    document.title = ROUTE_TITLES.result;
    input.setMode({ battleActive: false, local2P: false, resultActive: false, isPvp: true });
    input.reset();

    const mySeat: OnlineSeat = onlineSeat ?? 'p1';
    const myTeam: TeamSide = mySeat === 'p1' ? 'player' : 'p2';
    const outcome = winner === 'draw' ? 'draw' : winner === myTeam ? 'win' : 'loss';
    const isShortDisconnect = endReason === 'disconnect' && snapshot.stats.durationSec < 10;
    const isValidMatch = snapshot.stats.durationSec >= 1 && !isShortDisconnect;
    const myPickups =
      mySeat === 'p1' ? snapshot.stats.pickupsCollected : (snapshot.stats.p2PickupsCollected ?? 0);
    const partyBonus =
      isValidMatch && snapshot.rules.pvpRuleMode === 'party' && myPickups >= 3 ? 15 : 0;
    const scrapEarned = !isValidMatch
      ? 0
      : (outcome === 'win' ? 90 : outcome === 'draw' ? 40 : 25) + partyBonus;

    let newlyUnlockedNames: string[] = [];
    let progression: ProgressionRewardResult | null = null;
    if (isValidMatch) {
      const beforeUnlocked = getUnlockedPartIdSet(defaultStorage.load());
      save = defaultStorage.recordPvpResult(outcome, scrapEarned);
      progression = defaultStorage.applyMatchProgression(
        buildProgressionReport(snapshot, outcome === 'win', scrapEarned),
      );
      save = progression.save;
      announceProgression(progression);
      const afterUnlocked = getUnlockedPartIdSet(save);
      newlyUnlockedNames = ALL_PARTS.filter(
        (p) => !beforeUnlocked.has(p.id) && afterUnlocked.has(p.id),
      ).map((p) => p.name);
    }

    setBgm(outcome === 'loss' ? 'defeat' : 'victory');
    syncTitleProgress();
    battleHud.openResult({
      snapshot,
      isLocal2P: false,
      hasNextStage: false,
      newlyUnlockedNames,
      online: { seat: mySeat, pingMs: onlinePingMs },
      scrapEarnedOverride: scrapEarned,
      initialRoom: lastRoom,
      progression,
    });
  };

  const handleMatchFinished = (snapshot: GameSnapshot) => {
    if (resultRecorded) return;
    resultRecorded = true;
    currentRoute = 'result';
    document.title = ROUTE_TITLES.result;
    input.setMode({
      battleActive: false,
      local2P: false,
      resultActive: true,
      isPvp: snapshot.mode === 'pvp',
    });
    input.reset();

    const beforeUnlocked = getUnlockedPartIdSet(defaultStorage.load());
    let progression: ProgressionRewardResult | null = null;
    let scrapOverride: number | undefined;
    const won = snapshot.winner === 'player';

    if (snapshot.mode === 'tutorial') {
      if (won) {
        const reward = Math.max(200, snapshot.stats.scrapEarned);
        scrapOverride = reward;
        save = defaultStorage.completeTutorial();
        save = defaultStorage.addScrap(reward);
        progression = defaultStorage.applyMatchProgression(
          buildProgressionReport(snapshot, true, reward),
        );
        save = progression.save;
        announceProgression(progression);
        setBgm('victory');
      } else {
        setBgm('defeat');
      }
    } else if (snapshot.mode === 'endless') {
      const wave = snapshot.stats.waveReached ?? snapshot.waveNumber ?? 1;
      const score = Math.round(snapshot.stats.score ?? 0);
      let totalScrap = snapshot.stats.scrapEarned;
      const dailyKey = activeConfig?.dailyDateKey;
      if (dailyKey) {
        const spec = activeDailySpec ?? getDailyChallengeSpec(dailyKey);
        const alreadyDone = save.dailyCompletedDates.includes(dailyKey);
        const bonus = !alreadyDone && wave >= 3 ? spec.rewardScrap : 0;
        totalScrap += bonus;
        save = defaultStorage.recordDailyCompletion(dailyKey, score, totalScrap);
        scrapOverride = totalScrap;
      } else {
        save = defaultStorage.recordEndlessRun(wave, score, totalScrap);
      }
      progression = defaultStorage.applyMatchProgression(
        buildProgressionReport(
          snapshot,
          dailyKey ? wave >= 3 : wave >= 5,
          totalScrap,
          dailyKey && wave >= 3 ? dailyKey : undefined,
        ),
      );
      save = progression.save;
      announceProgression(progression);
      setBgm(wave >= 5 ? 'victory' : 'defeat');
    } else if (snapshot.mode === 'boss_rush') {
      const rushGrade = computeBossRushGrade(snapshot.stats.durationSec);
      if (won) {
        save = defaultStorage.recordBossRushClear(
          snapshot.stats.durationSec,
          rushGrade,
          snapshot.stats.scrapEarned,
        );
        setBgm('victory');
      } else {
        if (snapshot.stats.scrapEarned > 0) {
          save = defaultStorage.addScrap(snapshot.stats.scrapEarned);
        }
        setBgm('defeat');
      }
      progression = defaultStorage.applyMatchProgression(
        buildProgressionReport(snapshot, won, snapshot.stats.scrapEarned, undefined, won ? rushGrade : undefined),
      );
      save = progression.save;
      announceProgression(progression);
    } else if (snapshot.mode === 'pve') {
      if (won && snapshot.stageId) {
        save = defaultStorage.recordStageClear(
          snapshot.stageId,
          snapshot.stats.durationSec,
          snapshot.stats.scrapEarned,
          snapshot.stats.grade,
          snapshot.stats.score,
        );
        setBgm('victory');
      } else {
        if (snapshot.stats.scrapEarned > 0) {
          save = defaultStorage.addScrap(snapshot.stats.scrapEarned);
        }
        setBgm('defeat');
      }
      progression = defaultStorage.applyMatchProgression(
        buildProgressionReport(snapshot, won, snapshot.stats.scrapEarned),
      );
      save = progression.save;
      announceProgression(progression);
    } else if (snapshot.mode === 'test_range') {
      // No permanent progression in test range.
    } else if (isLocal2P) {
      setBgm('victory');
    } else {
      const outcome =
        snapshot.winner === 'player' ? 'win' : snapshot.winner === 'draw' ? 'draw' : 'loss';
      const partyBonus =
        snapshot.rules.pvpRuleMode === 'party' && snapshot.stats.pickupsCollected >= 3 ? 15 : 0;
      const totalScrap = snapshot.stats.scrapEarned + partyBonus;
      if (partyBonus > 0) {
        scrapOverride = totalScrap;
      }
      save = defaultStorage.recordPvpResult(outcome, totalScrap);
      progression = defaultStorage.applyMatchProgression(
        buildProgressionReport(snapshot, outcome === 'win', totalScrap),
      );
      save = progression.save;
      announceProgression(progression);
      setBgm(outcome === 'loss' ? 'defeat' : 'victory');
    }

    const afterUnlocked = getUnlockedPartIdSet(save);
    const newlyUnlockedNames = ALL_PARTS.filter(
      (p) => !beforeUnlocked.has(p.id) && afterUnlocked.has(p.id),
    ).map((p) => p.name);

    const canUpgrade =
      snapshot.mode !== 'pvp' &&
      snapshot.mode !== 'test_range' &&
      canAffordAnyBlueprintUpgrade(defaultStorage.getActiveBlueprint(), save);
    syncTitleProgress();
    battleHud.openResult({
      snapshot,
      isLocal2P,
      hasNextStage: snapshot.mode === 'pve' && Boolean(getNextStageId(snapshot.stageId)),
      newlyUnlockedNames,
      canUpgrade,
      scrapEarnedOverride: scrapOverride,
      progression,
    });
  };

  // Mount persistent battle stage hidden underneath view overlays + global career modal + toasts.
  root.appendChild(battleStage);
  root.appendChild(careerModal.dialog);
  root.appendChild(toastContainer);

  const inviteParam = new URLSearchParams(window.location.search).get('room');
  const inviteCode = inviteParam ? extractRoomCode(inviteParam) : '';
  if (inviteCode.length === 4) {
    navigate('arena_select');
    const view = ensureArenaSelect();
    view.enterOnlineMode(inviteCode);
    void onlineClient.joinRoom(inviteCode, view.getLocalBlueprint()).catch(() => {
      clearRoomQueryParam();
    });
  } else {
    navigate('title');
  }

  window.addEventListener('resize', () => {
    if (currentRoute === 'title') titleView.resize();
    if (currentRoute === 'battle' || currentRoute === 'result') resizeBattleCanvas();
  });

  window.addEventListener('beforeunload', () => {
    onlineClient.dispose();
  });

  let lastFrameMs = performance.now();
  const frame = (nowMs: number) => {
    const rawDtSec = (nowMs - lastFrameMs) / 1000;
    lastFrameMs = nowMs;
    const dtSec = Math.max(0.001, Math.min(0.05, rawDtSec));
    const dtMs = dtSec * 1000;

    switch (currentRoute) {
      case 'title':
        titleView.render(dtSec);
        break;
      case 'garage':
        garageView?.render(dtSec);
        break;
      case 'emblem':
        emblemView?.render(dtSec);
        break;
      case 'stage_select':
        stageSelectView?.render(dtSec);
        break;
      case 'arena_select':
        arenaSelectView?.render(dtSec);
        break;
      case 'arcade_hub':
        arcadeHubView?.render(dtSec);
        break;
      case 'battle':
      case 'result': {
        if (isOnlineMatch) {
          const snap = onlineClient.getInterpolatedSnapshot(nowMs);
          if (snap) {
            if (currentRoute === 'battle' && !onlineMenuOpen && onlineSeat) {
              const myTeam: TeamSide = onlineSeat === 'p1' ? 'player' : 'p2';
              const me = snap.entities.find((e) => e.team === myTeam);
              const aimRef = me
                ? {
                    screenX: me.x - snap.cameraX,
                    screenY: me.y - snap.cameraY + me.height * 0.4,
                    facing: me.facing,
                    cameraX: snap.cameraX,
                    cameraY: snap.cameraY,
                  }
                : undefined;
              const sampled = input.sample(aimRef, me?.facing ?? 1);
              onlineClient.pushInput(sampled.p1, nowMs);
            }

            const ptrOnline = input.getPointerState();
            const showCrosshairOnline =
              currentRoute === 'battle' &&
              !onlineMenuOpen &&
              ptrOnline.active &&
              !document.querySelector('dialog[open]');
            battleStage.classList.toggle('is-aiming', showCrosshairOnline);

            if (battleCtx) {
              const scaleX = battleCanvas.width / LOGICAL_WIDTH;
              const scaleY = battleCanvas.height / LOGICAL_HEIGHT;
              const renderSnap = applyRenderPreferences(snap, save.preferences);
              battleCtx.save();
              battleCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
              renderer.renderBattle(battleCtx, { ...renderSnap, vfxEvents: [] }, dtSec);
              if (showCrosshairOnline && onlineSeat) {
                const myTeam: TeamSide = onlineSeat === 'p1' ? 'player' : 'p2';
                const me = snap.entities.find((e) => e.team === myTeam);
                drawAimCrosshair(battleCtx, ptrOnline.logicalX, ptrOnline.logicalY, nowMs * 0.001, {
                  firingPrimary: ptrOnline.firingPrimary,
                  firingSecondary: ptrOnline.firingSecondary,
                  shielding: ptrOnline.shielding,
                  ...(me && me.alive && me.blueprint.primaryId === 'primary_mortar'
                    ? {
                        mortarPreview: {
                          originX: me.x,
                          originY: me.y + me.height * 0.4,
                          cameraX: snap.cameraX,
                          cameraY: snap.cameraY,
                          groundY: snap.groundY,
                        },
                      }
                    : {}),
                });
              }
              battleCtx.restore();
            }
            battleHud.update(snap, false, {
              seat: onlineSeat ?? 'p1',
              pingMs: onlinePingMs,
            });
          }
          break;
        }

        let snap = session.getSnapshot();
        if (currentRoute === 'battle' && !session.isPaused() && !session.isFinished()) {
          const p1 = snap.entities.find((e) => e.team === 'player');
          const p2 = snap.entities.find((e) => e.team === 'p2');
          const aimRef = p1
            ? {
                screenX: p1.x - snap.cameraX,
                screenY: p1.y - snap.cameraY + p1.height * 0.4,
                facing: p1.facing,
                cameraX: snap.cameraX,
                cameraY: snap.cameraY,
              }
            : undefined;
          const sampled = input.sample(aimRef, p2?.facing ?? -1);
          snap = session.step(dtMs, sampled.p1, isLocal2P ? sampled.p2 : undefined);

          const drained = session.drainEvents();
          if (drained.vfx.length > 0) renderer.pushVfxEvents(drained.vfx);
          if (drained.audio.length > 0) audio.playBatch(drained.audio);

          if (snap.mode === 'pve' && snap.isBossZone && !bossBgmActivated) {
            bossBgmActivated = true;
            setBgm('boss');
          }

          if (session.isFinished()) {
            handleMatchFinished(snap);
          }
        }

        const ptrLocal = input.getPointerState();
        const showCrosshairLocal =
          currentRoute === 'battle' &&
          !isLocal2P &&
          !session.isPaused() &&
          !session.isFinished() &&
          ptrLocal.active &&
          !document.querySelector('dialog[open]');
        battleStage.classList.toggle('is-aiming', showCrosshairLocal);

        if (battleCtx) {
          const scaleX = battleCanvas.width / LOGICAL_WIDTH;
          const scaleY = battleCanvas.height / LOGICAL_HEIGHT;
          const renderSnap = applyRenderPreferences(snap, save.preferences);
          battleCtx.save();
          battleCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
          renderer.renderBattle(battleCtx, { ...renderSnap, vfxEvents: [] }, dtSec);
          if (showCrosshairLocal) {
            const p1 = snap.entities.find((e) => e.team === 'player');
            drawAimCrosshair(battleCtx, ptrLocal.logicalX, ptrLocal.logicalY, nowMs * 0.001, {
              firingPrimary: ptrLocal.firingPrimary,
              firingSecondary: ptrLocal.firingSecondary,
              shielding: ptrLocal.shielding,
              ...(p1 && p1.alive && p1.blueprint.primaryId === 'primary_mortar'
                ? {
                    mortarPreview: {
                      originX: p1.x,
                      originY: p1.y + p1.height * 0.4,
                      cameraX: snap.cameraX,
                      cameraY: snap.cameraY,
                      groundY: snap.groundY,
                    },
                  }
                : {}),
            });
          }
          battleCtx.restore();
        }
        battleHud.update(snap, isLocal2P);
        break;
      }
      case 'mode_select':
        break;
    }

    window.requestAnimationFrame(frame);
  };

  window.requestAnimationFrame(frame);
}

bootstrap();
