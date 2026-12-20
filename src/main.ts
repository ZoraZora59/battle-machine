import { createGameSession } from '@engine/gameLoop';
import { createAudioController } from '@render/audio';
import { createCanvasRenderer } from '@render/canvasRenderer';
import {
  ALL_PARTS,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PRESET_BLUEPRINTS,
  PVE_STAGES,
  cloneBlueprint,
  defaultStorage,
  isPartUnlockedByContext,
  type AiDifficulty,
  type BgmTrackId,
  type EmblemConfig,
  type GameConfig,
  type GameSnapshot,
  type PveStageId,
  type PvpArenaId,
  type SaveData,
  type ScreenRoute,
  type VehicleBlueprint,
} from '@shared/index';
import { BattleHudView } from '@ui/battleHud';
import { EmblemEditorView } from '@ui/emblemEditor';
import { GarageView } from '@ui/garageView';
import { UI_ICONS } from '@ui/icons';
import { InputManager } from '@ui/input';
import { ModeSelectView } from '@ui/modeSelectView';
import '@ui/styles.css';
import { TitleScreenView } from '@ui/titleScreen';

const ART_PRELOAD_URLS = [
  '/assets/art/title-bg.png',
  '/assets/art/bg-ruins.png',
  '/assets/art/bg-foundry.png',
  '/assets/art/bg-fortress.png',
  '/assets/art/bg-arena.png',
];

const ROUTE_TITLES: Record<ScreenRoute, string> = {
  title: 'Battle Machine · 钢铁战车大擂台',
  mode_select: '模式选择 | Battle Machine',
  garage: '战车车库 | Battle Machine',
  emblem: '徽章工坊 | Battle Machine',
  stage_select: 'PVE 闯关 | Battle Machine',
  arena_select: 'PVP 大擂台 | Battle Machine',
  battle: '战斗中 | Battle Machine',
  result: '结算 | Battle Machine',
};

function getUnlockedPartIdSet(save: SaveData): Set<string> {
  const ctx = {
    unlockedPartIds: save.unlockedPartIds,
    clearedStageIds: save.clearedStageIds,
    pvpWins: save.pvpRecord.wins,
    sandboxAllUnlocked: save.sandboxAllUnlocked,
  };
  return new Set(ALL_PARTS.filter((p) => isPartUnlockedByContext(p, ctx)).map((p) => p.id));
}

function getNextStageId(current?: PveStageId): PveStageId | null {
  if (!current) return null;
  const idx = PVE_STAGES.findIndex((s) => s.id === current);
  if (idx < 0 || idx >= PVE_STAGES.length - 1) return null;
  return PVE_STAGES[idx + 1]!.id;
}

function createModeHub(
  onPve: () => void,
  onPvp: () => void,
  onBack: () => void,
): HTMLElement {
  const el = document.createElement('div');
  el.className = 'screen-layer screen-shell';
  el.innerHTML = `
    <header class="top-bar">
      <button type="button" class="bm-btn bm-btn--sm" data-back>${UI_ICONS.back()}<span>返回</span></button>
      <h1 class="top-bar__title">选择模式</h1>
    </header>
    <main class="mode-hub">
      <div class="mode-hub__grid">
        <button type="button" class="steel-panel mode-hub__card" data-pve>
          ${UI_ICONS.swords()}
          <span class="dialog-title">PVE 闯关</span>
        </button>
        <button type="button" class="steel-panel mode-hub__card" data-pvp>
          ${UI_ICONS.arena()}
          <span class="dialog-title">PVP 擂台</span>
        </button>
      </div>
    </main>
  `;
  el.querySelector('[data-back]')!.addEventListener('click', onBack);
  el.querySelector('[data-pve]')!.addEventListener('click', onPve);
  el.querySelector('[data-pvp]')!.addEventListener('click', onPvp);
  return el;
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

  void renderer.preloadAssets(ART_PRELOAD_URLS).catch(() => {
    // Renderer draws procedural industrial fallbacks if art fails to load.
  });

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
  let emblemReturnRoute: ScreenRoute = 'garage';
  let lastBgmTrack: BgmTrackId | null = null;
  let activeConfig: GameConfig | null = null;
  let isLocal2P = false;
  let resultRecorded = false;
  let bossBgmActivated = false;
  let uiEventSeq = 1;

  const playUiSfx = (type: 'ui_click' | 'ui_equip' | 'ui_unlock') => {
    audio.play({ id: uiEventSeq++, type });
  };

  const setBgm = (track: BgmTrackId) => {
    if (lastBgmTrack === track) return;
    lastBgmTrack = track;
    audio.playBgm(track);
  };

  const toggleMute = () => {
    const nextMuted = audio.toggleMute();
    save = defaultStorage.setMuted(nextMuted);
    titleView.updateState({ muted: nextMuted });
    garageView?.updateSave(save, nextMuted);
    emblemView?.updateMute(nextMuted);
    stageSelectView?.updateSave(save, nextMuted);
    arenaSelectView?.updateSave(save, nextMuted);
    battleHud.setMuted(nextMuted);
  };

  const syncSandbox = (enabled: boolean): SaveData => {
    save = defaultStorage.setSandboxAllUnlocked(enabled);
    titleView.updateState({ sandboxAllUnlocked: enabled });
    return save;
  };

  const input = new InputManager({
    onFirstGesture: () => {
      void audio.unlock();
      if (lastBgmTrack) {
        audio.playBgm(lastBgmTrack);
      }
    },
    onTogglePause: () => {
      if (currentRoute !== 'battle' || session.isFinished()) return;
      const nowPaused = session.togglePause();
      if (nowPaused) {
        input.reset();
        battleHud.openPause();
      } else {
        battleHud.closePause();
      }
    },
    onQuickRestart: () => {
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
  let modeHubView: HTMLElement | null = null;

  const battleHud = new BattleHudView(renderer, save.muted, {
    onResume: () => {
      session.resume();
      input.reset();
    },
    onRestart: () => {
      if (activeConfig) startBattle(activeConfig);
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
      navigate('garage');
    },
    onGoMenu: () => {
      battleHud.closePause();
      battleHud.closeResult();
      session.reset();
      navigate('title');
    },
    onTogglePause: () => {
      if (currentRoute !== 'battle' || session.isFinished()) return;
      const nowPaused = session.togglePause();
      if (nowPaused) {
        input.reset();
        battleHud.openPause();
      } else {
        battleHud.closePause();
      }
    },
    onToggleMute: () => toggleMute(),
  });

  const getActiveBlueprintWithEmblem = (): VehicleBlueprint => {
    const bp = defaultStorage.getActiveBlueprint() ?? PRESET_BLUEPRINTS[0]!;
    const em = defaultStorage.getActiveEmblem();
    const copy = cloneBlueprint(bp);
    if (em) {
      copy.emblem = { ...em, pixelGrid: [...em.pixelGrid] };
    }
    return copy;
  };

  const titleView = new TitleScreenView(
    renderer,
    {
      scrap: save.scrap,
      muted: save.muted,
      sandboxAllUnlocked: save.sandboxAllUnlocked,
      leftBlueprint: defaultStorage.getActiveBlueprint() ?? PRESET_BLUEPRINTS[0]!,
      rightBlueprint: defaultStorage.getP2Blueprint() ?? PRESET_BLUEPRINTS[1]!,
    },
    {
      onNavigatePve: () => {
        playUiSfx('ui_click');
        navigate('stage_select');
      },
      onNavigatePvp: () => {
        playUiSfx('ui_click');
        navigate('arena_select');
      },
      onNavigateGarage: () => {
        playUiSfx('ui_click');
        navigate('garage');
      },
      onNavigateEmblem: () => {
        playUiSfx('ui_click');
        emblemReturnRoute = 'title';
        navigate('emblem');
      },
      onToggleMute: () => toggleMute(),
      onToggleSandbox: (enabled) => {
        syncSandbox(enabled);
        playUiSfx('ui_click');
      },
    },
  );

  const ensureGarage = (): GarageView => {
    if (!garageView) {
      garageView = new GarageView(renderer, save, {
        onBack: () => navigate('title'),
        onOpenEmblem: (bp) => {
          emblemReturnRoute = 'garage';
          emblemView?.updateTargetVehicle(bp, save);
          navigate('emblem');
        },
        onDeployPve: () => navigate('stage_select'),
        onSaveBlueprint: (bp) => {
          save = defaultStorage.saveBlueprint(bp);
          titleView.updateState({ leftBlueprint: bp });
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
          titleView.updateState({ leftBlueprint: defaultStorage.getActiveBlueprint() });
          return save;
        },
        onSelectBlueprint: (id) => {
          save = defaultStorage.setActiveBlueprint(id);
          titleView.updateState({ leftBlueprint: defaultStorage.getActiveBlueprint() });
          return save;
        },
        onUnlockPart: (partId) => {
          const res = defaultStorage.unlockPart(partId);
          save = res.save;
          titleView.updateState({ scrap: save.scrap });
          return { ok: res.ok, save };
        },
        onToggleSandbox: (enabled) => syncSandbox(enabled),
        onToggleMute: () => toggleMute(),
        onUiClick: () => playUiSfx('ui_click'),
        onUiEquip: () => playUiSfx('ui_equip'),
        onUiUnlock: () => playUiSfx('ui_unlock'),
      });
    } else {
      garageView.updateSave(save, audio.isMuted());
    }
    return garageView;
  };

  const ensureEmblem = (): EmblemEditorView => {
    const vehicle = getActiveBlueprintWithEmblem();
    if (!emblemView) {
      emblemView = new EmblemEditorView(renderer, save, vehicle, audio.isMuted(), {
        onBack: () => navigate(emblemReturnRoute),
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
          const bp = cloneBlueprint(defaultStorage.getActiveBlueprint());
          bp.emblem = { ...em, pixelGrid: [...em.pixelGrid] };
          save = defaultStorage.saveBlueprint(bp);
          titleView.updateState({ leftBlueprint: bp });
          return save;
        },
        onToggleMute: () => toggleMute(),
        onUiClick: () => playUiSfx('ui_click'),
        onUiEquip: () => playUiSfx('ui_equip'),
      });
    } else {
      emblemView.updateTargetVehicle(vehicle, save);
      emblemView.updateMute(audio.isMuted());
    }
    return emblemView;
  };

  const createSelectCallbacks = (backRoute: ScreenRoute) => ({
    onBack: () => navigate(backRoute),
    onOpenGarage: () => navigate('garage'),
    onOpenEmblem: () => {
      emblemReturnRoute = currentRoute;
      navigate('emblem');
    },
    onToggleMute: () => toggleMute(),
    onSelectBlueprint: (id: string) => {
      save = defaultStorage.setActiveBlueprint(id);
      titleView.updateState({ leftBlueprint: defaultStorage.getActiveBlueprint() });
      return save;
    },
    onSelectP2Blueprint: (id: string) => {
      save = defaultStorage.setP2Blueprint(id);
      titleView.updateState({ rightBlueprint: defaultStorage.getP2Blueprint() });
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
    onStartPve: (stageId: PveStageId, bp: VehicleBlueprint) => {
      startBattle({
        mode: 'pve',
        pveStageId: stageId,
        playerBlueprint: bp,
        sandboxMode: save.sandboxAllUnlocked,
      });
    },
    onStartPvp: (opts: {
      arenaId: PvpArenaId;
      opponentType: 'ai' | 'local2p';
      aiDifficulty: AiDifficulty;
      p1Blueprint: VehicleBlueprint;
      p2Blueprint: VehicleBlueprint;
    }) => {
      startBattle({
        mode: 'pvp',
        pvpArenaId: opts.arenaId,
        pvpOpponentType: opts.opponentType,
        aiDifficulty: opts.aiDifficulty,
        playerBlueprint: opts.p1Blueprint,
        opponentBlueprint: opts.p2Blueprint,
        sandboxMode: save.sandboxAllUnlocked,
      });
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
        createSelectCallbacks('title'),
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
        createSelectCallbacks('title'),
      );
    } else {
      arenaSelectView.updateSave(save, audio.isMuted());
    }
    return arenaSelectView;
  };

  const ensureModeHub = (): HTMLElement => {
    if (!modeHubView) {
      modeHubView = createModeHub(
        () => navigate('stage_select'),
        () => navigate('arena_select'),
        () => navigate('title'),
      );
    }
    return modeHubView;
  };

  const hideAllScreens = () => {
    battleStage.hidden = true;
    battleHud.element.remove();
    titleView.element.remove();
    garageView?.element.remove();
    emblemView?.element.remove();
    stageSelectView?.element.remove();
    arenaSelectView?.element.remove();
    modeHubView?.remove();
  };

  const resizeBattleCanvas = () => {
    renderer.resize(window.innerWidth, window.innerHeight);
  };

  const navigate = (route: ScreenRoute) => {
    currentRoute = route;
    document.title = ROUTE_TITLES[route];
    save = defaultStorage.load();
    hideAllScreens();

    const activeBattle = route === 'battle' || route === 'result';
    input.setMode({ battleActive: route === 'battle', local2P: activeBattle && isLocal2P });
    input.reset();

    switch (route) {
      case 'title':
        titleView.updateState({
          scrap: save.scrap,
          muted: audio.isMuted(),
          sandboxAllUnlocked: save.sandboxAllUnlocked,
          leftBlueprint: defaultStorage.getActiveBlueprint(),
          rightBlueprint: defaultStorage.getP2Blueprint(),
        });
        root.appendChild(titleView.element);
        setBgm('title');
        break;
      case 'mode_select':
        root.appendChild(ensureModeHub());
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
      case 'battle':
      case 'result':
        battleStage.hidden = false;
        root.appendChild(battleHud.element);
        battleHud.setMuted(audio.isMuted());
        resizeBattleCanvas();
        break;
    }
  };

  const startBattle = (config: GameConfig) => {
    activeConfig = {
      ...config,
      playerBlueprint: cloneBlueprint(config.playerBlueprint),
      opponentBlueprint: config.opponentBlueprint ? cloneBlueprint(config.opponentBlueprint) : undefined,
    };
    isLocal2P = config.mode === 'pvp' && config.pvpOpponentType === 'local2p';
    resultRecorded = false;
    bossBgmActivated = false;

    renderer.clearVfx();
    const initialSnap = session.start(activeConfig);
    resizeBattleCanvas();

    navigate('battle');
    battleHud.update(initialSnap, isLocal2P);

    if (config.mode === 'pvp') {
      setBgm('pvp');
    } else {
      setBgm(config.pveStageId ?? 'ruins');
    }
  };

  const handleMatchFinished = (snapshot: GameSnapshot) => {
    if (resultRecorded) return;
    resultRecorded = true;
    currentRoute = 'result';
    document.title = ROUTE_TITLES.result;
    input.setMode({ battleActive: false, local2P: false });
    input.reset();

    const beforeUnlocked = getUnlockedPartIdSet(defaultStorage.load());

    if (snapshot.mode === 'pve') {
      if (snapshot.winner === 'player' && snapshot.stageId) {
        save = defaultStorage.recordStageClear(
          snapshot.stageId,
          snapshot.stats.durationSec,
          snapshot.stats.scrapEarned,
        );
        setBgm('victory');
      } else {
        if (snapshot.stats.scrapEarned > 0) {
          save = defaultStorage.addScrap(snapshot.stats.scrapEarned);
        }
        setBgm('defeat');
      }
    } else {
      const outcome =
        snapshot.winner === 'player' ? 'win' : snapshot.winner === 'draw' ? 'draw' : 'loss';
      save = defaultStorage.recordPvpResult(outcome, snapshot.stats.scrapEarned);
      setBgm(snapshot.winner === 'draw' ? 'victory' : snapshot.winner === 'player' ? 'victory' : 'defeat');
    }

    const afterUnlocked = getUnlockedPartIdSet(save);
    const newlyUnlockedNames = ALL_PARTS.filter(
      (p) => !beforeUnlocked.has(p.id) && afterUnlocked.has(p.id),
    ).map((p) => p.name);

    titleView.updateState({ scrap: save.scrap });
    battleHud.openResult({
      snapshot,
      isLocal2P,
      hasNextStage: Boolean(getNextStageId(snapshot.stageId)),
      newlyUnlockedNames,
    });
  };

  // Mount persistent battle stage hidden underneath view overlays.
  root.appendChild(battleStage);
  navigate('title');

  window.addEventListener('resize', () => {
    if (currentRoute === 'title') titleView.resize();
    if (currentRoute === 'battle' || currentRoute === 'result') resizeBattleCanvas();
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
      case 'battle':
      case 'result': {
        let snap = session.getSnapshot();
        if (currentRoute === 'battle' && !session.isPaused() && !session.isFinished()) {
          const p1 = snap.entities.find((e) => e.team === 'player');
          const p2 = snap.entities.find((e) => e.team === 'p2');
          const aimRef = p1
            ? {
                screenX: p1.x - snap.cameraX,
                screenY: p1.y - snap.cameraY + p1.height * 0.4,
                facing: p1.facing,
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

        if (battleCtx) {
          const scaleX = battleCanvas.width / LOGICAL_WIDTH;
          const scaleY = battleCanvas.height / LOGICAL_HEIGHT;
          battleCtx.save();
          battleCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
          renderer.renderBattle(battleCtx, snap, dtSec);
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
